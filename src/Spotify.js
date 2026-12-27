const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");
const http = require("http");

const REDIRECT_PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const SCOPES = "playlist-read-private playlist-read-collaborative";

// Only these Spotify-owned https hosts may be opened in the user's browser.
const EXTERNAL_HOSTS = new Set([
  "open.spotify.com",
  "developer.spotify.com",
  "accounts.spotify.com"
]);

let clientId = "";
let tokens = null; // { accessToken, refreshToken, expiresAt }

function configPath() {
  return path.join(app.getPath("userData"), "spotify.json");
}

async function load() {
  try {
    const raw = await fs.readFile(configPath(), "utf8");
    const data = JSON.parse(raw.replace(/^\uFEFF/, "")); // tolerate a UTF-8 BOM
    clientId = data.clientId || "";
    tokens = data.tokens || null;
  } catch {}
}

async function save() {
  try {
    await fs.writeFile(configPath(), JSON.stringify({ clientId, tokens }));
  } catch (err) {
    console.error("spotify save failed:", err);
  }
}

function b64url(buf) {
  return buf.toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function login() {
  if (!clientId) return { ok: false, error: "No Spotify Client ID configured." };

  const verifier = b64url(crypto.randomBytes(64));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  return new Promise((resolve) => {
    let settled = false;
    let authWin = null;
    const server = http.createServer();

    const finish = async (result) => {
      if (settled) return;
      settled = true;
      try { server.close(); } catch {}
      if (authWin && !authWin.isDestroyed()) authWin.close();
      if (result.ok) await save();
      resolve(result);
    };

    server.on("request", async (req, res) => {
      const u = new URL(req.url, `http://127.0.0.1:${REDIRECT_PORT}`);
      if (u.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }

      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      const returnedState = u.searchParams.get("state");

      const okPage = !err && !!code && returnedState === state;
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><body style="font-family:system-ui;background:#121212;color:#eee;
        display:grid;place-items:center;height:100vh;margin:0">
        <div style="text-align:center">
          <h2 style="color:${okPage ? "#1ed760" : "#ff2d55"}">${okPage ? "✓ Connected" : "✕ Not connected"}</h2>
          <p>${okPage ? "You can close this window and return to MeowLify." : "Login did not finish. Return to MeowLify and try again."}</p>
        </div></body>`);

      if (err) return finish({ ok: false, error: err });
      if (!code) return finish({ ok: false, error: "No authorization code returned." });
      if (returnedState !== state) return finish({ ok: false, error: "State mismatch — aborting." });

      try {
        const r = await fetch("https://accounts.spotify.com/api/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT_URI,
            client_id: clientId,
            code_verifier: verifier
          })
        });
        const data = await r.json();
        if (!r.ok) {
          return finish({ ok: false, error: data.error_description || "Token exchange failed." });
        }
        tokens = {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt: Date.now() + (data.expires_in - 60) * 1000
        };
        finish({ ok: true });
      } catch (e) {
        finish({ ok: false, error: String(e?.message || e) });
      }
    });

    server.on("error", (e) => finish({ ok: false, error: `Port ${REDIRECT_PORT} busy: ${e.message}` }));

    server.listen(REDIRECT_PORT, "127.0.0.1", () => {
      const authUrl = new URL("https://accounts.spotify.com/authorize");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
      authUrl.searchParams.set("scope", SCOPES);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("state", state);

      authWin = new BrowserWindow({
        width: 520, height: 740, title: "Log in to Spotify",
        autoHideMenuBar: true,
        parent: BrowserWindow.getAllWindows()[0] || undefined,
        webPreferences: { nodeIntegration: false, contextIsolation: true }
      });
      authWin.loadURL(authUrl.toString());
      authWin.on("closed", () => finish({ ok: false, error: "Login cancelled." }));
    });
  });
}

async function api(endpoint) {
  if (!tokens) throw new Error("Not connected to Spotify.");

  if (Date.now() > tokens.expiresAt) {
    const r = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
        client_id: clientId
      })
    });
    const data = await r.json();
    if (!r.ok) {
      tokens = null;
      await save();
      throw new Error("Spotify session expired. Please reconnect.");
    }
    tokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || tokens.refreshToken,
      expiresAt: Date.now() + (data.expires_in - 60) * 1000
    };
    await save();
  }

  const r = await fetch("https://api.spotify.com/v1" + endpoint, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` }
  });
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`Spotify ${r.status}: ${text.slice(0, 180)}`);
  }
  return r.json();
}

function isLimitError(err) {
  return /Invalid limit|Spotify 400/i.test(String(err?.message || err));
}

// GET an endpoint, retrying with a page size of 10 when Spotify rejects the requested limit.
// Development Mode apps (apps created since Feb 2026) cap several endpoints at 10 items.
async function apiLimitSafe(endpoint) {
  try {
    return await api(endpoint);
  } catch (err) {
    if (!isLimitError(err)) throw err;
    const fixed = endpoint.replace(/([?&]limit=)\d+/, "$110");
    if (fixed === endpoint) throw err;
    return api(fixed);
  }
}

function registerSpotifyIpc() {
  ipcMain.handle("spotify-status", async () => ({
    hasClientId: !!clientId,
    clientId,
    loggedIn: !!tokens,
    redirectUri: REDIRECT_URI
  }));

  ipcMain.handle("spotify-set-client-id", async (_e, id) => {
    clientId = String(id || "").trim();
    tokens = null;
    await save();
    return { ok: true };
  });

  ipcMain.handle("spotify-login", () => login());

  ipcMain.handle("spotify-logout", async () => {
    tokens = null;
    await save();
    return { ok: true };
  });

  ipcMain.handle("spotify-playlists", async () => {
    const out = [];
    let endpoint = "/me/playlists?limit=50";
    while (endpoint) {
      const data = await apiLimitSafe(endpoint);
      for (const p of data.items || []) {
        if (!p) continue;
        out.push({
          id: p.id,
          name: p.name,
          trackCount: p.tracks?.total ?? 0,
          owner: p.owner?.display_name || "",
          image: p.images?.[0]?.url || null
        });
      }
      endpoint = data.next ? data.next.replace("https://api.spotify.com/v1", "") : null;
    }
    return out;
  });

  ipcMain.handle("spotify-playlist-tracks", async (_e, playlistId) => {
    const out = [];
    const id = encodeURIComponent(playlistId);
    let data;
    try {
      // Current API (Feb 2026+): /items with rows shaped { item: {...} }.
      data = await apiLimitSafe(`/playlists/${id}/items?limit=100`);
    } catch (err) {
      if (!/Spotify 40[04]/.test(String(err?.message || err))) throw err;
      // Older apps still use /tracks with rows shaped { track: {...} }.
      data = await apiLimitSafe(`/playlists/${id}/tracks?limit=100`);
    }
    let guard = 0;
    while (data && guard++ < 200) {
      for (const row of data.items || []) {
        if (!row || row.is_local) continue;
        const t = row.item ?? row.track; // "item" = new shape, "track" = old shape
        if (!t || t.is_local) continue;
        out.push({
          title: t.name || "",
          artists: (t.artists || []).map(a => a.name),
          album: t.album?.name || "",
          durationMs: t.duration_ms || 0
        });
      }
      const next = data.next ? data.next.replace("https://api.spotify.com/v1", "") : null;
      data = next ? await apiLimitSafe(next) : null;
    }
    return out;
  });

  // Search the Spotify catalogue. Returns { ok, tracks, total, playlists, playlistsTotal }
  // or { ok: false, error, loggedOut }. opts.includePlaylists = false searches songs only.
  ipcMain.handle("spotify-search", async (_e, query, opts) => {
    const q = String(query || "").trim().slice(0, 200);
    const includePlaylists = opts?.includePlaylists !== false;
    if (!q) return { ok: true, tracks: [], total: 0, playlists: [], playlistsTotal: 0 };
    if (!tokens) return { ok: false, loggedOut: true, error: "Not connected to Spotify." };

    try {
      // 10 is the maximum Spotify accepts for Development Mode apps (limit=11+ → 400 "Invalid limit")
      // and is valid for every app type. playlists are public playlists made by anyone.
      const type = includePlaylists ? "track,playlist" : "track";
      const data = await api(`/search?q=${encodeURIComponent(q)}&type=${type}&limit=10`);
      const tracks = (data.tracks?.items || []).filter(Boolean).map((t) => {
        const images = t.album?.images || [];
        return {
          id: t.id,
          title: t.name || "",
          artists: (t.artists || []).map(a => a.name).filter(Boolean),
          album: t.album?.name || "",
          image: images[1]?.url || images[0]?.url || null,
          durationMs: t.duration_ms || 0,
          url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
          previewUrl: t.preview_url || null
        };
      });
      const playlists = (!includePlaylists ? [] : (data.playlists?.items || [])).filter(Boolean).map((p) => ({
        id: p.id,
        name: p.name || "",
        owner: p.owner?.display_name || "",
        trackCount: p.tracks?.total ?? 0,
        image: p.images?.[0]?.url || null,
        url: p.external_urls?.spotify || `https://open.spotify.com/playlist/${p.id}`
      }));
      return {
        ok: true,
        tracks, total: data.tracks?.total || tracks.length,
        playlists, playlistsTotal: includePlaylists ? (data.playlists?.total || playlists.length) : 0
      };
    } catch (err) {
      return { ok: false, loggedOut: !tokens, error: String(err?.message || err) };
    }
  });

  // Open a Spotify page in the user's default browser / Spotify app.
  ipcMain.handle("spotify-open-external", async (_e, url) => {
    try {
      const u = new URL(String(url || ""));
      if (u.protocol !== "https:" || !EXTERNAL_HOSTS.has(u.hostname)) {
        return { ok: false, error: "Link blocked: not a Spotify address." };
      }
      await shell.openExternal(u.toString());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });
}

module.exports = { load, registerSpotifyIpc };