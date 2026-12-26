'use strict';

// Discord Rich Presence ("Activity") for MeowLify.
//
// Important behaviour:
//  - Discord must be running as the DESKTOP app (not just the browser site) on this PC.
//  - @xhayper/discord-rpc has no automatic reconnect, so this module owns reconnecting.
//  - While something is playing we keep a light timer alive that reconnects and/or
//    re-sends the activity, so starting Discord after MeowLify (or restarting Discord,
//    waking the PC from sleep, ...) does not leave the activity missing.
//  - Updates are coalesced and rate limited (Discord allows 5 activity updates / 20 s).
//  - Every attempt / failure is written to presence.log (in %APPDATA%\MeowLify) so
//    problems are visible even when the app runs without a console window.

const { Client } = require('@xhayper/discord-rpc');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Discord application used for the activity. The application's name is what Discord
// shows above the activity ("Listening to MeowLify"), so this is MeowLify's own
// Developer Portal application. Override with MEOWLIFY_DISCORD_CLIENT_ID if needed.
const CLIENT_ID = process.env.MEOWLIFY_DISCORD_CLIENT_ID || '1586000113489150054';
const ASSET_KEY = 'logo'; // Rich Presence art asset key (optional)
// Discord cannot read images from this PC, so song artwork is uploaded (once per
// cover, result cached locally) to a public image host and Discord shows it from the URL.
// Hosts are tried in order; each one's reply is parsed for the public https URL.
// Hosts with a limited lifetime set ttlMs, so the cache entry expires and the cover is
// uploaded again when needed (ttlMs 0 = the image stays online).
const plainUrl = (text) => (/^https:\/\/\S+$/i.test(text) && text.length <= 256 ? text : '');
const ARTWORK_HOSTS = [
  {
    // primary: direct hotlinkable URL, no account needed
    url: 'https://pomf2.lain.la/upload.php',
    fields: {},
    fileField: 'files[]',
    parse: (text) => {
      const data = JSON.parse(text);
      const file = data && data.success !== false && Array.isArray(data.files) ? data.files[0] : null;
      return plainUrl(file && typeof file.url === 'string' ? file.url : '');
    },
    ttlMs: 0,
  },
  {
    url: process.env.MEOWLIFY_ART_UPLOAD_URL || 'https://catbox.moe/user/api.php',
    fields: { reqtype: 'fileupload' },
    fileField: 'fileToUpload',
    parse: plainUrl,
    ttlMs: 0,
  },
  {
    url: 'https://litterbox.catbox.moe/resources/internals/api.php',
    fields: { reqtype: 'fileupload', time: '72h' },
    fileField: 'fileToUpload',
    parse: plainUrl,
    ttlMs: 72 * 60 * 60 * 1000,
  },
];
const ART_CACHE_MARGIN_MS = 12 * 60 * 60 * 1000; // re-upload temporary artwork this long before it expires
const ARTWORK_UPLOAD_TIMEOUT_MS = 30000;
const ARTWORK_CHECK_TIMEOUT_MS = 15000;
// Some hosts reset the connection when the request has no browser-like User-Agent.
const ARTWORK_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const UPDATE_GAP_MS = Number(process.env.MEOWLIFY_RPC_GAP) || 4000;      // min gap between SET_ACTIVITY
const KEEPALIVE_MS = Number(process.env.MEOWLIFY_RPC_KEEPALIVE) || 15000; // watch-dog while playing
const CONNECT_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 10000;

let client = null;
let ready = false;
let connecting = null;

let desired = null;       // activity the player wants shown, or null
let sentKey = null;       // key of the activity Discord currently has from us
let lastSentAt = 0;
let missingAsset = false;
let pumpTimer = null;
let pumpDue = 0;
let pumping = false;
let keepAliveTimer = null;

const status = {
  state: 'idle',          // idle | connecting | ready | disconnected
  lastError: null,
  lastSentAt: 0,
  connectedAt: 0,
  sent: null,             // { title, artist, paused } currently shown in Discord
};

// ---------- logging ----------

let logFile = null;
let artCacheFile = null;

// Called from the main process once the app's data folder is known.
function configure({ logFile: file, artworkCacheFile } = {}) {
  logFile = file ? String(file) : null;
  artCacheFile = artworkCacheFile ? String(artworkCacheFile) : (logFile ? path.join(path.dirname(logFile), 'presence-artwork.json') : null);
  artCacheLoaded = false;
  artCache = {};
}

function resolveLogFile() {
  if (!logFile) return null;
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); } catch {}
  return logFile;
}

function writeLine(line) {
  try { console.log(line); } catch {}
  try {
    const file = resolveLogFile();
    if (!file) return;
    try {
      if (fs.statSync(file).size > 128 * 1024) fs.truncateSync(file, 0);
    } catch {}
    fs.appendFileSync(file, line + '\r\n');
  } catch {}
}

const logSeen = new Map();

// Logs a message; an identical message for the same key is suppressed for `everyMs`.
function log(msg, key = 'general', everyMs = 60000) {
  const now = Date.now();
  const prev = logSeen.get(key);
  if (everyMs > 0 && prev && prev.msg === msg && now - prev.at < everyMs) return;
  logSeen.set(key, { msg, at: now });
  writeLine(`[${new Date().toISOString()}] [presence] ${msg}`);
}

function errText(e) {
  if (!e) return 'unknown error';
  const msg = e.message || String(e);
  return e.code !== undefined && !msg ? `${msg} (code ${e.code})` : (e.code !== undefined ? `${msg} (code ${e.code})` : msg);
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error('request timed out')), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ---------- artwork hosting ----------

// local artwork file key (path + size + mtime) -> public https URL
let artCache = {};
let artCacheLoaded = false;

function loadArtCache() {
  if (artCacheLoaded) return;
  artCacheLoaded = true;
  if (!artCacheFile) return;
  try {
    const data = JSON.parse(fs.readFileSync(artCacheFile, 'utf8'));
    if (data && typeof data === 'object') artCache = data;
  } catch {}
}

function saveArtCache() {
  if (!artCacheFile) return;
  try {
    fs.mkdirSync(path.dirname(artCacheFile), { recursive: true });
    fs.writeFileSync(artCacheFile, JSON.stringify(artCache, null, 2));
  } catch {}
}

function artworkMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return { mime: 'image/png', name: 'cover.png' };
  if (ext === '.webp') return { mime: 'image/webp', name: 'cover.webp' };
  if (ext === '.gif') return { mime: 'image/gif', name: 'cover.gif' };
  return { mime: 'image/jpeg', name: 'cover.jpg' };
}

// Builds the multipart/form-data body by hand: fetch's own FormData streams the file
// without a usable length and catbox then stores a 0-byte file.
function buildMultipart(fields, file) {
  const boundary = '----MeowLifyBoundary' + crypto.randomBytes(12).toString('hex');
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
  chunks.push(file.buf);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

// Uploads the image to one host and checks the host really stored every byte.
async function uploadTo(host, buf, mime, name) {
  const { body, contentType } = buildMultipart(host.fields, { buf, mime, name, field: host.fileField });
  const res = await withTimeout(fetch(host.url, { method: 'POST', headers: { 'Content-Type': contentType, 'User-Agent': ARTWORK_USER_AGENT, Accept: '*/*' }, body }), ARTWORK_UPLOAD_TIMEOUT_MS);
  const text = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`image host answered ${res.status}: ${text.slice(0, 80) || '(empty reply)'}`);
  }
  let url = '';
  try { url = host.parse(text); } catch { url = ''; }
  if (!url) {
    throw new Error(`image host gave no usable link: ${text.slice(0, 80) || '(empty reply)'}`);
  }
  const check = await withTimeout(fetch(url, { method: 'HEAD', headers: { 'User-Agent': ARTWORK_USER_AGENT } }), ARTWORK_CHECK_TIMEOUT_MS);
  const len = Number(check.headers.get('content-length'));
  if (!check.ok || len !== buf.length) {
    throw new Error(`image host stored ${Number.isFinite(len) ? len : '?'} of ${buf.length} bytes`);
  }
  return url;
}

// Tries each host (with one retry each). Resolves to { url, exp } where exp = 0 means
// the image stays online forever.
async function uploadArtwork(file) {
  const buf = fs.readFileSync(file);
  const { mime, name } = artworkMime(file);
  let lastErr = null;
  for (const host of ARTWORK_HOSTS) {
    let err = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const url = await uploadTo(host, buf, mime, name);
        return { url, exp: host.ttlMs ? Date.now() + host.ttlMs : 0 };
      } catch (e) {
        err = e;
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1200));
    }
    lastErr = err;
    let hostName = host.url;
    try { hostName = new URL(host.url).hostname; } catch {}
    log(`artwork host ${hostName} did not accept the image: ${errText(err)}`, `arthost:${host.url}`, 120000);
  }
  throw lastErr || new Error('upload failed');
}

// Returns a public https URL for the local image, or '' when it cannot be hosted.
async function resolveArtworkUrl(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0) return '';
    if (st.size > 20 * 1024 * 1024) return '';
    loadArtCache();
    const key = `${file}|${st.size}|${Math.round(st.mtimeMs)}`;
    const cached = artCache[key];
    if (cached && typeof cached.url === 'string' && /^https:\/\//i.test(cached.url)) {
      const exp = Number(cached.exp) || 0;
      if (!exp || exp - ART_CACHE_MARGIN_MS > Date.now()) return cached.url;
    }

    const { url, exp } = await uploadArtwork(file);
    artCache[key] = { url, exp };
    saveArtCache();
    log(`hosted artwork: ${url}`, 'artok', 0);
    return url;
  } catch (e) {
    log(`could not host artwork (using the app logo instead): ${errText(e)}`, 'arterr', 120000);
    return '';
  }
}

// ---------- connection ----------

// The library does NOT reliably emit "disconnected" when Discord closes the pipe
// (its transport close() bails out early when the socket is already dead and leaves the
// heartbeat interval running), so health is checked directly and connections are torn
// down manually.
function isAlive() {
  if (!ready || !client || !client.user) return false;
  try { return client.isConnected === true && !!(client.transport && client.transport.isOpen); } catch { return false; }
}

function hardClose(c) {
  if (!c) return;
  try {
    const t = c.transport;
    if (t) {
      if (t.heartbeatTimer) { clearInterval(t.heartbeatTimer); t.heartbeatTimer = undefined; }
      if (t.timeoutTimer) { clearTimeout(t.timeoutTimer); t.timeoutTimer = undefined; }
      t.heartbeatUUID = undefined;
      const sock = t.socket;
      t.socket = undefined;
      t.isConnected = false;
      t.workingBuffer = Buffer.alloc(0);
      if (sock) {
        try { sock.removeAllListeners('close'); sock.removeAllListeners('data'); sock.removeAllListeners('readable'); } catch {}
        try { sock.on('error', () => {}); } catch {}
        try { sock.destroy(); } catch {}
      }
    }
  } catch {}
  try { Promise.resolve(c.destroy()).catch(() => {}); } catch {}
}

function onDisconnected(c, reason) {
  if (client !== c) return; // event from an old client we already replaced
  const wasReady = ready;
  client = null;
  ready = false;
  sentKey = null;
  status.state = 'disconnected';
  if (wasReady) {
    status.sent = null;
    log(`Discord connection closed${reason ? ` (${reason})` : ''}`, 'disconnected', 5000);
  }
  hardClose(c);
  if (desired) armKeepAlive();
}

function dropConnection(reason) {
  const c = client;
  if (!c) { ready = false; sentKey = null; return; }
  onDisconnected(c, reason);
}

function connect() {
  if (isAlive()) return Promise.resolve(true);
  if (connecting) return connecting;

  const c = new Client({ clientId: CLIENT_ID });
  client = c;
  status.state = 'connecting';
  c.on('disconnected', () => onDisconnected(c));

  connecting = (async () => {
    let timer;
    try {
      await Promise.race([
        c.login(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out waiting for Discord')), CONNECT_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      clearTimeout(timer);
      if (client === c) { client = null; ready = false; }
      status.state = 'disconnected';
      status.lastError = 'connect: ' + errText(e);
      log(`could not reach Discord: ${errText(e)} - is the Discord desktop app running?`, 'connect', 120000);
      hardClose(c);
      return false;
    }
    clearTimeout(timer);
    if (client !== c) { hardClose(c); return false; }
    if (!c.user) {
      client = null;
      ready = false;
      status.state = 'disconnected';
      status.lastError = 'handshake finished without a user';
      log('Discord answered the handshake without a user - check the application ID', 'connect', 120000);
      hardClose(c);
      return false;
    }
    ready = true;
    sentKey = null;
    status.state = 'ready';
    status.connectedAt = Date.now();
    status.lastError = null;
    // Watch the pipe ourselves - the library silently misses peer-side closes.
    try {
      const sock = c.transport && c.transport.socket;
      if (sock && typeof sock.once === 'function') {
        sock.once('close', () => onDisconnected(c, 'socket closed'));
        sock.once('error', () => onDisconnected(c, 'socket error'));
      }
    } catch {}
    log(`connected to Discord as ${c.user.username || c.user.id}`, 'connected', 0);
    return true;
  })().finally(() => { connecting = null; });

  return connecting;
}

// ---------- activity ----------

function buildActivity(a) {
  const now = Date.now();
  const pos = Math.max(0, a.position || 0);
  const dur = a.duration || 0;
  const act = {
    type: 2, // Listening (allowed over RPC: 0, 2, 3, 5)
    details: String(a.title).slice(0, 128),
    instance: false,
  };
  if (a.paused) {
    act.state = (a.artist ? `${a.artist} · Paused` : 'Paused').slice(0, 128);
  } else {
    const sub = a.artist ? `by ${a.artist}` : (a.album ? `on ${a.album}` : '');
    if (sub) act.state = sub.slice(0, 128);
    if (dur > 0) {
      act.startTimestamp = new Date(now - Math.min(pos, dur) * 1000);
      act.endTimestamp = new Date(now + Math.max(0, dur - pos) * 1000);
    } else if (pos > 0) {
      act.startTimestamp = new Date(now - pos * 1000);
    }
  }
  if (a.artUrl) {
    // Song / album artwork hosted on the image host (Discord proxies external https URLs).
    act.largeImageKey = a.artUrl;
    act.largeImageText = (a.album ? String(a.album) : 'MeowLify').slice(0, 128);
  } else if (!missingAsset) {
    act.largeImageKey = ASSET_KEY;
    act.largeImageText = 'MeowLify';
  }
  return act;
}

function activityKey(a) {
  if (!a) return 'none';
  return [
    a.title,
    a.artist || '',
    a.album || '',
    a.paused ? 'paused' : 'playing',
    Math.round(a.position || 0),
    Math.round(a.duration || 0),
    a.artUrl || (missingAsset ? 'noimg' : 'img'),
  ].join('|');
}

function armKeepAlive() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    if (!desired) { stopKeepAlive(); return; }
    if (pumping || connecting) return;
    if (ready && !isAlive()) dropConnection('connection is no longer alive');
    if (isAlive() && sentKey === activityKey(desired)) return; // in sync
    pump();
  }, KEEPALIVE_MS);
}

function stopKeepAlive() {
  if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
}

function schedulePump(delay = 0) {
  const wait = Math.max(0, delay);
  const due = Date.now() + wait;
  if (pumpTimer && pumpDue <= due) return;
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpDue = due;
  pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, wait);
}

function isConnectionError(e) {
  if (!e) return false;
  const code = e.code;
  return code === 0 || code === 1 || code === 2 || code === 3 || code === 4 || code === 5 || // custom transport codes
    /not connected|timed out|connection|closed|socket|EPIPE|ECONN/i.test(String(e.message || ''));
}

function looksLikeAssetError(e) {
  return /asset|image|large_image/i.test(String((e && e.message) || ''));
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      // Nothing should be shown -> clear once, then go idle.
      if (!desired) {
        stopKeepAlive();
        if (ready && !isAlive()) dropConnection('connection is no longer alive');
        if (isAlive() && sentKey !== null) {
          try {
            await withTimeout(client.user.clearActivity(), SEND_TIMEOUT_MS);
            log('cleared activity', 'clear', 5000);
          } catch (e) {
            if (isConnectionError(e)) { dropConnection(errText(e)); return; }
            log(`clearActivity failed: ${errText(e)}`, 'clearfail', 120000);
          }
        }
        sentKey = null;
        status.sent = null;
        return;
      }

      // Rate limit: Discord allows 5 activity updates per 20 s.
      const wait = lastSentAt + UPDATE_GAP_MS - Date.now();
      if (lastSentAt && wait > 0) {
        schedulePump(wait);
        return;
      }

      // Connect if needed (and drop a silently dead connection first).
      if (ready && !isAlive()) dropConnection('connection is no longer alive');
      if (!isAlive()) {
        const ok = await connect();
        if (!ok) { armKeepAlive(); return; }
        sentKey = null;
      }

      // Host the song artwork once we know Discord is reachable ('' = use the app logo).
      if (desired.artworkPath && desired.artUrl === undefined) {
        const p = desired.artworkPath;
        const url = await resolveArtworkUrl(p);
        if (desired && desired.artworkPath === p) desired.artUrl = url;
        continue;
      }

      const key = activityKey(desired);
      if (key === sentKey) { armKeepAlive(); return; } // already showing exactly this

      const snapshot = desired;
      const act = buildActivity(snapshot);
      lastSentAt = Date.now();
      try {
        await withTimeout(client.user.setActivity(act), SEND_TIMEOUT_MS);
        sentKey = key;
        status.state = 'ready';
        status.lastError = null;
        status.lastSentAt = lastSentAt;
        status.sent = { title: snapshot.title, artist: snapshot.artist || null, artwork: snapshot.artUrl || null, paused: snapshot.paused };
        log(`showing: ${act.details}${act.state ? ' - ' + act.state : ''}`, 'set', 0);
        armKeepAlive();
        return;
      } catch (e) {
        status.lastError = 'setActivity: ' + errText(e);
        log(`setActivity failed: ${errText(e)}`, 'seterr', 30000);
        if (looksLikeAssetError(e)) {
          if (desired && desired.artUrl) {
            // Discord refused the artwork URL -> fall back to the app logo for now.
            desired.artUrl = '';
            sentKey = null;
            log('Discord rejected the artwork URL - using the app logo instead', 'artrej', 0);
            continue;
          }
          if (!missingAsset) {
            // The configured art asset key may be missing in the Developer Portal -> retry without it.
            missingAsset = true;
            sentKey = null;
            log('retrying without the artwork asset', 'asset', 0);
            continue;
          }
        }
        if (isConnectionError(e)) { dropConnection(errText(e)); return; }
        armKeepAlive(); // transient error: the keep-alive tick retries
        return;
      }
    }
  } catch (e) {
    status.lastError = 'pump: ' + errText(e);
    log(`unexpected error: ${errText(e)}`, 'pump', 30000);
    if (desired) armKeepAlive();
  } finally {
    pumping = false;
  }
}

// ---------- public API ----------

async function setListening({ title, artist, album, artworkPath, position = 0, duration = 0, paused } = {}) {
  if (!title) { clear(); return; }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const art = artworkPath ? String(artworkPath) : '';
  desired = {
    title: String(title),
    artist: artist ? String(artist) : '',
    album: album ? String(album) : '',
    artworkPath: art,
    artUrl: art ? undefined : '', // resolved (hosted) in pump() before the activity is sent
    position: Math.max(0, num(position)),
    duration: Math.max(0, num(duration)),
    paused: !!paused,
  };
  status.state = status.state === 'idle' ? 'idle' : status.state;
  armKeepAlive();
  pump();
}

function clear() {
  desired = null;
  stopKeepAlive();
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
  pump();
}

// Called when the app is closing: clear the presence and close the pipe quickly.
async function shutdown() {
  desired = null;
  stopKeepAlive();
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
  const c = client;
  let alive = false;
  try { alive = !!(c && c.user && c.isConnected); } catch {}
  try {
    if (alive) await withTimeout(c.user.clearActivity(), 1200);
  } catch {}
  client = null;
  ready = false;
  sentKey = null;
  status.state = 'idle';
  status.sent = null;
  if (c) hardClose(c);
}

function getStatus() {
  return {
    state: status.state,
    ready,
    listening: desired ? { title: desired.title, artist: desired.artist || null, artwork: desired.artUrl || null, paused: desired.paused } : null,
    shownInDiscord: status.sent,
    connectedAt: status.connectedAt ? new Date(status.connectedAt).toISOString() : null,
    lastSentAt: status.lastSentAt ? new Date(status.lastSentAt).toISOString() : null,
    lastError: status.lastError,
    logFile: resolveLogFile(),
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { configure, setListening, clear, shutdown, getStatus };
