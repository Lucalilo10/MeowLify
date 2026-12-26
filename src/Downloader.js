// Audio downloads for Spotify search results, using yt-dlp + ffmpeg like MeowTube.
// MeowLify asks yt-dlp to find the song on YouTube ("ytsearch1:...") and saves an MP3
// (with tags + cover art) into the user's music folder so it becomes a normal library track.
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { ipcMain } = require("electron");

const jobs = new Map();
const AUDIO_EXTS = [".mp3", ".m4a", ".opus", ".ogg", ".wav", ".flac", ".webm", ".aac"];
let toolsCache = null; // { ytdlp, ffmpeg, ytdlpCmd, ffmpegCmd, checkedAt }

function uid() {
  return crypto.randomBytes(6).toString("hex");
}

function runCapture(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, error: String(err?.message || err) });
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, error: "timeout" });
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish({ ok: false, error: e.code === "ENOENT" ? "not found" : String(e.message || e) }));
    child.on("close", (code) => finish({ ok: code === 0, out, err }));
  });
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

// PATH is normally enough (that is how MeowTube finds yt-dlp); these extra places cover
// pip --user / WinGet installs when MeowLify is started without the full user PATH.
function candidatePaths(name) {
  const list = [];
  const appData = process.env.APPDATA || "";
  const localAppData = process.env.LOCALAPPDATA || "";
  const pyRoot = path.join(appData, "Python");
  for (const d of listDir(pyRoot)) {
    if (d.isDirectory() && /^Python\d+/i.test(d.name)) list.push(path.join(pyRoot, d.name, "Scripts", name + ".exe"));
  }
  const localPy = path.join(localAppData, "Programs", "Python");
  for (const d of listDir(localPy)) {
    if (d.isDirectory() && /^Python\d+/i.test(d.name)) list.push(path.join(localPy, d.name, "Scripts", name + ".exe"));
  }
  list.push(path.join(localAppData, "Microsoft", "WinGet", "Links", name + ".exe"));
  return list.filter((p) => { try { return fs.existsSync(p); } catch { return false; } });
}

async function resolveTool(name, args) {
  const onPath = await runCapture(name, args);
  if (onPath.ok) return { ok: true, cmd: name, out: onPath.out };
  for (const p of candidatePaths(name)) {
    const r = await runCapture(p, args);
    if (r.ok) return { ok: true, cmd: p, out: r.out };
  }
  return { ok: false, cmd: name, error: onPath.error || "not found" };
}

async function checkTools(force = false) {
  if (!force && toolsCache && Date.now() - toolsCache.checkedAt < 60000) return toolsCache;
  const [y, f] = await Promise.all([resolveTool("yt-dlp", ["--version"]), resolveTool("ffmpeg", ["-version"])]);
  toolsCache = {
    ytdlp: y.ok,
    ffmpeg: f.ok,
    ytdlpCmd: y.cmd,
    ffmpegCmd: f.cmd,
    ytdlpVersion: y.ok ? String(y.out || "").trim().split(/\r?\n/)[0] : "",
    checkedAt: Date.now()
  };
  return toolsCache;
}

//  [download]  42.3% of  35.20MiB at  2.40MiB/s ETA 00:05
function parseProgress(line) {
  const m = line.match(/(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+\s*\w+)/);
  if (m) return { percent: parseFloat(m[1]), size: m[2] };
  const p = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
  return p ? { percent: parseFloat(p[1]), size: "" } : null;
}

function safeFileName(s, max = 110) {
  let out = String(s || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "")
    .trim();
  if (out.length > max) out = out.slice(0, max).trim();
  return out || "download";
}

function cleanError(text) {
  const lines = String(text || "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errLine = lines.find((l) => /^ERROR:/i.test(l)) || lines[lines.length - 1] || "";
  return errLine.replace(/^ERROR:\s*/i, "").slice(0, 300) || "yt-dlp failed";
}

function findDownloadedFile(folder, base) {
  let best = null;
  let bestTime = -1;
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return null; }
  const lowerBase = base.toLowerCase();
  for (const name of names) {
    const lower = name.toLowerCase();
    if (!lower.startsWith(lowerBase + ".")) continue;
    const ext = path.extname(lower);
    if (!AUDIO_EXTS.includes(ext)) continue;
    // the base name is unique per job, so only files that really belong to this job match
    if (lower !== lowerBase + ext && !/^ \(\d+\)$/.test(lower.slice(lowerBase.length, lower.length - ext.length))) continue;
    const full = path.join(folder, name);
    let t = 0;
    try { t = fs.statSync(full).mtimeMs; } catch { continue; }
    if (ext === ".mp3" && (!best || path.extname(best).toLowerCase() !== ".mp3")) { best = full; bestTime = t; continue; }
    if (!best || (path.extname(best).toLowerCase() !== ".mp3" && t > bestTime)) { best = full; bestTime = t; }
  }
  return best;
}

function removePartialFiles(folder, base) {
  try {
    const lowerBase = base.toLowerCase();
    for (const name of fs.readdirSync(folder)) {
      const lower = name.toLowerCase();
      if (lower.startsWith(lowerBase + ".")) {
        try { fs.unlinkSync(path.join(folder, name)); } catch {}
      }
    }
  } catch {}
}

function killTree(child) {
  if (!child) return;
  try {
    if (process.platform === "win32" && child.pid) {
      // yt-dlp may have spawned ffmpeg; kill the whole process tree like a taskkill /T
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    try { child.kill(); } catch {}
  }
}

// Rewrite title/artist/album tags of the MP3 to the Spotify values so the file shows up
// under the right name and matches the Spotify result ("Play local") after rescanning.
function retagFile(ffmpegCmd, file, meta) {
  return new Promise((resolve) => {
    if (!/\.mp3$/i.test(file)) { resolve(false); return; }
    const tmp = file.replace(/(\.[^.\\/]+)$/, ".meowlify-tmp$1");
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", file,
      "-map", "0", "-c", "copy",
      "-metadata", `title=${meta.title}`,
      "-metadata", `artist=${meta.artist}`
    ];
    if (meta.album) args.push("-metadata", `album=${meta.album}`);
    args.push("-id3v2_version", "3", "-write_id3v1", "1", tmp);
    let child;
    try {
      child = spawn(ffmpegCmd || "ffmpeg", args, { windowsHide: true });
    } catch {
      resolve(false);
      return;
    }
    child.on("error", () => resolve(false));
    child.on("close", (code) => {
      if (code === 0) {
        try { fs.renameSync(tmp, file); resolve(true); return; } catch {}
      }
      try { fs.unlinkSync(tmp); } catch {}
      resolve(false);
    });
  });
}

function uniqueBase(folder, wanted) {
  const used = new Set();
  try { for (const n of fs.readdirSync(folder)) used.add(n.toLowerCase()); } catch {}
  const has = (b) => {
    const lb = b.toLowerCase();
    if (used.has(lb + ".mp3")) return true;
    for (const n of used) if (n.startsWith(lb + ".")) return true;
    return false;
  };
  let base = wanted;
  let n = 2;
  while (has(base)) {
    base = `${wanted} (${n++})`;
    if (n > 50) { base = `${wanted} (${crypto.randomBytes(3).toString("hex")})`; break; }
  }
  return base;
}

function publicJob(j) {
  return {
    id: j.id,
    status: j.status,
    percent: Math.round(j.percent || 0),
    title: j.title,
    artists: j.artists,
    file: j.file || null,
    fileName: j.fileName || null,
    error: j.error || null
  };
}

async function startDownload(payload) {
  const title = String(payload?.title || "").trim();
  const artists = Array.isArray(payload?.artists) ? payload.artists.map((a) => String(a || "").trim()).filter(Boolean) : [];
  const album = String(payload?.album || "").trim();
  const folder = String(payload?.folder || "").trim();
  if (!title) return { ok: false, error: "This track has no title to search for." };

  try {
    if (!folder || !fs.statSync(folder).isDirectory()) return { ok: false, error: "Choose a music folder first — downloads are saved there." };
  } catch {
    return { ok: false, error: "Your music folder was not found. Pick it again from the sidebar." };
  }

  const tools = await checkTools();
  if (!tools.ytdlp) return { ok: false, error: "yt-dlp was not found on this PC. Install it (for example: winget install yt-dlp) and try again." };
  if (!tools.ffmpeg) return { ok: false, error: "FFmpeg was not found on this PC. It is needed to convert the download to MP3." };

  const id = uid();
  const job = {
    id,
    title,
    artists,
    folder,
    status: "starting",
    percent: 0,
    file: null,
    fileName: null,
    error: null,
    _child: null,
    _base: ""
  };
  jobs.set(id, job);
  // keep the map small: drop the oldest finished jobs
  if (jobs.size > 60) {
    for (const [key, j] of jobs) {
      if (jobs.size <= 40) break;
      if (j.status === "done" || j.status === "error" || j.status === "cancelled") jobs.delete(key);
    }
  }

  (async () => {
    try {
      const query = `${artists.join(", ")} - ${title}`.replace(/^ - | - $/g, "").trim() || title;
      const base = uniqueBase(folder, safeFileName(artists.length ? `${title} - ${artists.join(", ")}` : title));
      job._base = base;
      const outTemplate = path.join(folder, base + ".%(ext)s");
      job.status = "downloading";

      const args = [
        "--no-playlist",
        "--newline",
        "-x",
        "--audio-format", "mp3",
        "--audio-quality", "0",
        "--embed-metadata",
        "--embed-thumbnail",
        "--convert-thumbnails", "jpg",
        "-o", outTemplate,
        "--print", "after_move:filepath"
      ];
      if (tools.ffmpegCmd && tools.ffmpegCmd !== "ffmpeg") args.push("--ffmpeg-location", path.dirname(tools.ffmpegCmd));
      args.push("--", `ytsearch1:${query}`);

      const child = spawn(tools.ytdlpCmd || "yt-dlp", args, {
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" }
      });
      job._child = child;

      let errText = "";
      let printedPath = "";

      child.stdout.on("data", (d) => {
        const text = d.toString("utf8");
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          if (line.startsWith("[download]")) {
            const p = parseProgress(line);
            if (p) {
              job.percent = Math.max(job.percent, p.percent);
              if (job.status === "starting") job.status = "downloading";
            }
          } else if (/^\[(ExtractAudio|Metadata|ThumbnailsConvertor|ModifyChapters|EmbedThumbnail|FFmpeg.*)\]/.test(line)) {
            // Download finished; yt-dlp is now converting/tagging with ffmpeg.
            if (job.status === "downloading" || job.status === "starting") {
              job.status = "processing";
              job.percent = 100;
            }
          } else if (/^[A-Za-z]:[\\/].+\.(mp3|m4a|opus|ogg|wav|flac|webm|aac)$/i.test(line)) {
            printedPath = line;
          }
        }
      });
      child.stderr.on("data", (d) => {
        errText = (errText + d.toString("utf8")).slice(-4000);
      });

      child.on("error", (e) => {
        if (job.status === "cancelled") return;
        job.status = "error";
        job.error = e.code === "ENOENT"
          ? "yt-dlp was not found on this PC. Install it (for example: winget install yt-dlp) and try again."
          : String(e.message || e);
      });

      child.on("close", async (code) => {
        if (job.status === "cancelled") return;
        if (code !== 0) {
          job.status = "error";
          job.error = cleanError(errText) || `yt-dlp failed (exit code ${code})`;
          removePartialFiles(folder, base);
          return;
        }
        let file = printedPath && fs.existsSync(printedPath) ? printedPath : null;
        if (!file) file = findDownloadedFile(folder, base);
        if (!file) {
          job.status = "error";
          job.error = "The downloaded file wasn't found in your music folder.";
          return;
        }
        if (job.status !== "cancelled" && /\.mp3$/i.test(file)) {
          await retagFile(tools.ffmpegCmd, file, { title, artist: artists.join(", ") || "Unknown artist", album });
        }
        if (job.status === "cancelled") return;
        job.status = "done";
        job.percent = 100;
        job.file = file;
        job.fileName = path.basename(file);
      });
    } catch (e) {
      job.status = "error";
      job.error = String(e?.message || e);
    }
  })();

  return { ok: true, job: publicJob(job) };
}

function getJob(id) {
  const j = jobs.get(id);
  return j ? publicJob(j) : null;
}

function cancelDownload(id) {
  const j = jobs.get(id);
  if (!j) return false;
  if (j.status === "done" || j.status === "error" || j.status === "cancelled") return true;
  j.status = "cancelled";
  killTree(j._child);
  // Remove the partial files shortly after the kill (Windows needs a moment to release them).
  const folder = j.folder;
  const base = j._base;
  if (folder && base) {
    removePartialFiles(folder, base);
    setTimeout(() => removePartialFiles(folder, base), 800);
  }
  return true;
}

function killAll() {
  for (const j of jobs.values()) {
    if (j.status === "downloading" || j.status === "processing" || j.status === "starting") {
      j.status = "cancelled";
      killTree(j._child);
      if (j.folder && j._base) removePartialFiles(j.folder, j._base);
    }
  }
}

function registerDownloadsIpc() {
  ipcMain.handle("download-tools", () => checkTools(true));
  ipcMain.handle("download-start", (_e, payload) => startDownload(payload));
  ipcMain.handle("download-status", (_e, id) => getJob(String(id || "")));
  ipcMain.handle("download-cancel", (_e, id) => cancelDownload(String(id || "")));
  ipcMain.handle("download-reveal", (_e, id) => {
    const j = jobs.get(String(id || ""));
    if (!j || j.status !== "done" || !j.file) return false;
    try {
      require("electron").shell.showItemInFolder(j.file);
      return true;
    } catch {
      return false;
    }
  });
}

module.exports = { registerDownloadsIpc, killAll, _test: { parseProgress, safeFileName, cleanError, uniqueBase, findDownloadedFile } };
