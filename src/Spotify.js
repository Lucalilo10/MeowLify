const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");
const http = require("http");

const REDIRECT_PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const SCOPES = "playlist-read-private playlist-read-collaborative";

let clientId = "";
let tokens = null; // { accessToken, refreshToken, expiresAt }

function configPath() {
  return path.join(app.getPath("userData"), "spotify.json");
}

async function load() {
  try {
    const data = JSON.parse(await fs.readFile(configPath(), "utf8"));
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

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><body style="font-family:system-ui;background:#121212;color:#eee;
        display:grid;place-items:center;height:100vh;margin:0">
        <div style="text-align:center">
          <h2 style="color:#1ed760">✓ Connected</h2>
          <p>You can close this window and return to MeowLify.</p>
        </div></body>`);

      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      const returnedState = u.searchParams.get("state");

      if (err) return finish({ ok: false, error: err });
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

function registerSpotifyIpc() {
  ipcMain.handle("spotify-status", async () => ({
    hasClientId: !!clientId,
    clientId,
    loggedIn: !!tokens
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
      const data = await api(endpoint);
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
    let endpoint = `/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100`;
    while (endpoint) {
      const data = await api(endpoint);
      for (const item of data.items || []) {
        const t = item?.track;
        if (!t || t.is_local) continue;
        out.push({
          title: t.name || "",
          artists: (t.artists || []).map(a => a.name),
          album: t.album?.name || "",
          durationMs: t.duration_ms || 0
        });
      }
      endpoint = data.next ? data.next.replace("https://api.spotify.com/v1", "") : null;
    }
    return out;
  });
}

module.exports = { load, registerSpotifyIpc };