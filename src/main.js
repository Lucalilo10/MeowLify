const { app, BrowserWindow, ipcMain, dialog, Menu } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");
const crypto = require("crypto");
const { pathToFileURL, fileURLToPath } = require("url");
const mm = require("music-metadata");
const presence = require("./presence");
const spotify = require("./Spotify");
const downloads = require("./Downloader");

const APP_NAME = "MeowLify";
const APP_ROOT = path.join(__dirname, "..");
const iconPath = path.join(APP_ROOT, "assets", "icon.ico");

// Keep a fixed app name / data folder so dev runs and the packaged .exe agree.
app.setName(APP_NAME);
app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
presence.configure({ logFile: path.join(app.getPath("userData"), "presence.log") });
// Give Windows a stable AppUserModelID so the taskbar button uses this app's
// own icon/grouping instead of the generic Electron one.
app.setAppUserModelId("com.meowlify.app");

// Older builds were called "Localify" and kept the library cache, artwork and UI
// state in %APPDATA%\localify. Bring whatever MeowLify is still missing over.
const LEGACY_DATA_ITEMS = ["metadata-cache.json", "artwork-cache", "Local Storage"];

function migrateLegacyUserData() {
  try {
    const legacy = path.join(app.getPath("appData"), "localify");
    if (!fsSync.existsSync(legacy)) return;

    const target = app.getPath("userData");
    fsSync.mkdirSync(target, { recursive: true });

    for (const item of LEGACY_DATA_ITEMS) {
      const from = path.join(legacy, item);
      const to = path.join(target, item);
      if (fsSync.existsSync(from) && !fsSync.existsSync(to)) {
        fsSync.cpSync(from, to, { recursive: true });
      }
    }
  } catch (err) {
    console.error("Could not migrate the old Localify data folder:", err);
  }
}

// Only one MeowLify window at a time.
if (!app.requestSingleInstanceLock()) app.quit();

const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".webm", ".aiff", ".alac"
]);

const CACHE_VERSION = 1;
const PARSE_CONCURRENCY = 8;

let win = null;
let cacheFile = "";
let artDir = "";
let metadataCache = { version: CACHE_VERSION, entries: {} };

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1050,
    minHeight: 650,
    backgroundColor: "#121212",
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  Menu.setApplicationMenu(null);
  try { win.setIcon(iconPath); } catch (e) { console.error('setIcon failed', e); }
  win.loadFile(path.join(__dirname, "index.html"));
}

async function initPaths() {
  const dir = app.getPath("userData");
  cacheFile = path.join(dir, "metadata-cache.json");
  artDir = path.join(dir, "artwork-cache");
  await fs.mkdir(artDir, { recursive: true });

  try {
    const raw = await fs.readFile(cacheFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed.version === CACHE_VERSION && parsed.entries) metadataCache = parsed;
  } catch {
    // no cache yet, or corrupted — start fresh
  }
}

async function saveCache() {
  try {
    await fs.writeFile(cacheFile, JSON.stringify(metadataCache));
  } catch (err) {
    console.error("Failed to save metadata cache:", err);
  }
}

async function clearCache() {
  metadataCache = { version: CACHE_VERSION, entries: {} };
  try { await fs.rm(cacheFile, { force: true }); } catch {}
  try {
    const files = await fs.readdir(artDir);
    await Promise.all(files.map(f => fs.rm(path.join(artDir, f), { force: true })));
  } catch {}
  return true;
}

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  const subdirs = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) subdirs.push(full);
    else if (AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }

  // Parallel descent so deep libraries don't serialize.
  const results = await Promise.all(subdirs.map(d => walk(d).catch(() => [])));
  for (const r of results) out.push(...r);
  return out;
}

function fallbackTrack(file) {
  const base = path.basename(file, path.extname(file));
  return {
    id: file,
    path: file,
    url: pathToFileURL(file).href,
    title: base,
    artist: "Unknown artist",
    album: "Unknown album",
    year: "",
    duration: 0,
    artwork: null
  };
}

async function readTrack(file) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return fallbackTrack(file);
  }

  const cached = metadataCache.entries[file];
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.track;
  }

  const track = await parseTrack(file, stat);
  metadataCache.entries[file] = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    track
  };
  return track;
}

async function parseTrack(file, stat) {
  try {
    const metadata = await mm.parseFile(file, { duration: true, skipCovers: false });
    const common = metadata.common || {};
    let artwork = null;

    if (common.picture?.[0]) {
      const pic = common.picture[0];
      const rawExt = (pic.format || "image/jpeg").split("/")[1] || "jpg";
      const ext = rawExt.replace(/[^a-z0-9]/gi, "") || "jpg";
      const hash = crypto.createHash("sha1").update(file).digest("hex").slice(0, 16);
      const name = `${hash}-${stat.mtimeMs.toString(36)}.${ext}`;
      const outPath = path.join(artDir, name);

      try {
        await fs.access(outPath);
      } catch {
        try { await fs.writeFile(outPath, pic.data); } catch {}
      }
      artwork = pathToFileURL(outPath).href;
    }

    return {
      id: file,
      path: file,
      url: pathToFileURL(file).href,
      title: common.title || path.basename(file, path.extname(file)),
      artist: common.artist || "Unknown artist",
      album: common.album || "Unknown album",
      year: common.year || "",
      duration: Number(metadata.format?.duration || 0),
      artwork
    };
  } catch {
    return fallbackTrack(file);
  }
}

ipcMain.handle("choose-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose your music folder",
    properties: ["openDirectory"]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("scan-folder", async (event, folder) => {
  if (!folder) return { tracks: [], error: null };

  try {
    const files = await walk(folder);
    const total = files.length;
    const tracks = new Array(total);
    let done = 0;
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const i = cursor++;
        if (i >= total) return;
        tracks[i] = await readTrack(files[i]);
        done++;
        if (done % 5 === 0 || done === total) {
          event.sender.send("scan-progress", { done, total });
        }
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(PARSE_CONCURRENCY, total); i++) workers.push(worker());
    await Promise.all(workers);

    tracks.sort((a, b) =>
      a.artist.localeCompare(b.artist) ||
      a.album.localeCompare(b.album) ||
      a.title.localeCompare(b.title)
    );

    // Drop cache entries for files that vanished.
    const live = new Set(files);
    for (const key of Object.keys(metadataCache.entries)) {
      if (!live.has(key)) delete metadataCache.entries[key];
    }

    await saveCache();
    return { tracks, error: null };
  } catch (err) {
    return { tracks: [], error: String(err?.message || err) };
  }
});

ipcMain.handle("clear-cache", async () => {
  await clearCache();
  return true;
});

// Discord Rich Presence: the renderer sends the current track (or null to clear it).
ipcMain.on("presence-update", (_event, payload) => {
  if (!payload || !payload.title) { presence.clear(); return; }
  let artworkPath = null;
  if (typeof payload.artwork === "string" && payload.artwork.startsWith("file:")) {
    try { artworkPath = fileURLToPath(payload.artwork); } catch { artworkPath = null; }
  }
  presence.setListening({ ...payload, artworkPath });
});

app.whenReady().then(async () => {
  migrateLegacyUserData();
  await initPaths();
  await spotify.load();
  spotify.registerSpotifyIpc();
  downloads.registerDownloadsIpc();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on("before-quit", () => {
  try { downloads.killAll(); } catch {}
});

app.on("window-all-closed", async () => {
  if (process.platform === "darwin") return;
  // Clear the Discord activity and close the pipe before exiting (bounded wait).
  try { await presence.shutdown(); } catch {}
  app.quit();
});

