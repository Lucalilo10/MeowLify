const audio = document.getElementById("audio");
const content = document.getElementById("content");
const searchInput = document.getElementById("searchInput");
const progress = document.getElementById("progress");
const volume = document.getElementById("volume");
const $ = id => document.getElementById(id);

/* ---------------------------- state ---------------------------- */

let tracks = [];
let queue = [];            // current playback context (array of track objects)
let queueIndex = -1;
let view = "home";         // home | library | favorites | playlist
let currentPlaylistId = null;
let shuffled = false;
let repeatMode = "off";    // off | all | one
let isScanning = false;

// table sorting
let sortBy = null;          // null | 'title' | 'album' | 'duration'
let sortDir = "asc";        // 'asc' | 'desc'

function sortList(list) {
  if (!sortBy) return list.slice();
  const dir = sortDir === "asc" ? 1 : -1;
  return list.slice().sort((a, b) => {
    let va, vb;
    if (sortBy === "title") { va = a.title || ""; vb = b.title || ""; }
    else if (sortBy === "album") { va = a.album || ""; vb = b.album || ""; }
    else if (sortBy === "duration") { va = a.duration || 0; vb = b.duration || 0; }
    else return 0;
    if (typeof va === "string") return va.localeCompare(vb) * dir;
    return (va - vb) * dir;
  });
}

// Earlier builds wrote their state under the "localify-" prefix; carry it over once.
function migrateLegacyKeys() {
  for (const name of ["history", "favorites", "playlists", "folder", "lastPlaylist", "volume"]) {
    const key = `meowlify-${name}`;
    if (localStorage.getItem(key) !== null) continue;
    const legacy = localStorage.getItem(`localify-${name}`);
    if (legacy !== null) localStorage.setItem(key, legacy);
  }
}
migrateLegacyKeys();

let history = safeJSON("meowlify-history", []);
let favorites = new Set(safeJSON("meowlify-favorites", []));
let playlists = safeJSON("meowlify-playlists", []);
let musicFolder = localStorage.getItem("meowlify-folder") || "";
let lastUsedPlaylist = localStorage.getItem("meowlify-lastPlaylist") || null;

function safeJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}

function saveState() {
  localStorage.setItem("meowlify-history", JSON.stringify(history.slice(0, 30)));
  localStorage.setItem("meowlify-favorites", JSON.stringify([...favorites]));
  localStorage.setItem("meowlify-playlists", JSON.stringify(playlists));
  if (musicFolder) localStorage.setItem("meowlify-folder", musicFolder);
  if (lastUsedPlaylist) localStorage.setItem("meowlify-lastPlaylist", lastUsedPlaylist);
}

/* ---------------------------- helpers ---------------------------- */

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  }[c]));
}

function artHTML(track, cls = "art") {
  return track?.artwork
    ? `<div class="${cls}"><img src="${escapeHTML(track.artwork)}" alt=""></div>`
    : `<div class="${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`;
}

function trackById(id) {
  return tracks.find(t => t.id === id) || null;
}

function currentTrack() {
  return queue[queueIndex] || null;
}

function togglePlay() {
  if (queueIndex < 0) {
    if (tracks.length) playFromList(tracks, 0);
    else chooseFolder();
    return;
  }
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

/* ---------------------------- playback ---------------------------- */

function playFromList(list, index) {
  if (!list[index]) return;
  queue = list.slice();
  queueIndex = index;
  playCurrent();
}

function playCurrent() {
  const track = currentTrack();
  if (!track) return;
  audio.src = track.url;
  audio.play().catch(() => {});
  setCurrentUI(track);
  updateMediaSession(track);

  history = [track.id, ...history.filter(id => id !== track.id)].slice(0, 30);
  saveState();
  highlightCurrent();
}

/* ---------------------------- Discord Rich Presence ---------------------------- */

function sendPresence() {
  const bridge = window.meowlify;
  if (!bridge?.updatePresence) return;
  const track = currentTrack();
  if (!track) { bridge.updatePresence(null); return; }
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (track.duration || 0);
  bridge.updatePresence({
    title: track.title,
    artist: track.artist || "",
    album: track.album || "",
    artwork: track.artwork || "",
    position: audio.currentTime || 0,
    duration,
    paused: audio.paused,
  });
}

function next(fromEnded = false) {
  if (!queue.length) return;

  if (shuffled && queue.length > 1) {
    let idx;
    do { idx = Math.floor(Math.random() * queue.length); }
    while (idx === queueIndex);
    queueIndex = idx;
    return playCurrent();
  }

  let i = queueIndex + 1;
  if (i >= queue.length) {
    if (fromEnded && repeatMode !== "all") return; // stop at end when not repeating
    i = 0;
  }
  queueIndex = i;
  playCurrent();
}

function previous() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (!queue.length) return;
  queueIndex = queueIndex <= 0 ? queue.length - 1 : queueIndex - 1;
  playCurrent();
}

function refreshQueue() {
  if (!queue.length) return;
  const cur = currentTrack();
  queue = queue.map(t => trackById(t.id) || t);
  if (cur) {
    const i = queue.findIndex(t => t.id === cur.id);
    if (i >= 0) queueIndex = i;
  }
}

/* ---------------------------- current UI ---------------------------- */

function setCurrentUI(track) {
  $("nowTitle").textContent = track?.title || "Nothing playing";
  $("nowArtist").textContent = track?.artist || "Choose a song from your library";
  const liked = track && favorites.has(track.id);
  $("likeCurrent").innerHTML = liked
    ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
  $("likeCurrent").style.color = liked ? "var(--accent)" : "";
  const miniArt = $("miniArt");
  miniArt.innerHTML = track?.artwork ? `<img src="${escapeHTML(track.artwork)}" alt="">` : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
  miniArt.classList.toggle("playing", !!track);
}

function highlightCurrent() {
  const cur = currentTrack();
  document.querySelectorAll("tbody tr").forEach(row => {
    row.classList.toggle("playing", !!cur && row.dataset.trackId === cur.id);
  });
}

function updateMediaSession(track) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.artwork
        ? [{ src: track.artwork, sizes: "512x512", type: "image/jpeg" }]
        : []
    });
  } catch {}
}

if ("mediaSession" in navigator) {
  try {
    navigator.mediaSession.setActionHandler("play", () => audio.play());
    navigator.mediaSession.setActionHandler("pause", () => audio.pause());
    navigator.mediaSession.setActionHandler("nexttrack", () => next());
    navigator.mediaSession.setActionHandler("previoustrack", () => previous());
  } catch {}
}

/* ---------------------------- rendering ---------------------------- */

function getFiltered() {
  const q = searchInput.value.trim().toLowerCase();
  let list = tracks.filter(t =>
    !q || `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q)
  );
  if (view === "favorites") list = list.filter(t => favorites.has(t.id));
  return list;
}

function render() {
  renderPlaylistSidebar();
  updateNav();

  if (isScanning) {
    content.innerHTML = `<div class="empty"><div>
      <div class="empty-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>
      <h2>Scanning your music…</h2>
      <p id="scanStatus">Reading your library…</p>
    </div></div>`;
    return;
  }

  if (!tracks.length) { renderEmpty(); return; }

  if (view === "home") renderHome(getFiltered());
  else if (view === "favorites") renderLibrary(getFiltered(), "Liked Songs");
  else if (view === "library") renderLibrary(getFiltered(), "Your Library");
  else if (view === "playlist") renderPlaylist();

  highlightCurrent();
}

function renderEmpty() {
      content.innerHTML = `
    <div class="empty">
      <div class="empty-box">
        <div class="empty-icon"><img src="../assets/logo.png" alt="MeowLify" style="width:96px;height:96px;border-radius:24px;box-shadow:0 12px 40px rgba(34,211,238,0.35)"></div>
        <h2>Your music, your way.</h2>
        <p>Select a folder on your PC containing your music. MeowLify will scan it and build your personal music library.</p>
        <button class="primary" id="emptyChoose">Choose music folder</button>
      </div>
    </div>`;
  $("emptyChoose").onclick = chooseFolder;
}

function renderHome(filtered) {
  // Filter recently-played to match the current search, like everything else.
  const allowed = new Set(filtered.map(t => t.id));
  const recent = history
    .filter(id => allowed.has(id))
    .map(trackById)
    .filter(Boolean)
    .slice(0, 6);

  const albums = [];
  const seenAlbums = new Set();
  for (const t of filtered) {
    const key = `${t.artist}::${t.album}`;
    if (!seenAlbums.has(key)) {
      seenAlbums.add(key);
      albums.push(t);
    }
  }

  content.innerHTML = `
    <div class="hero">
      <h1>${greeting()}</h1>
      <p>${tracks.length} songs in your local library</p>
    </div>
    ${recent.length ? `
      <div class="section-heading"><h2>Recently played</h2></div>
      <div class="cards">${recent.map(cardHTML).join("")}</div>` : ""}
    <div class="section-heading"><h2>Your library</h2><button id="seeAll">SHOW ALL</button></div>
    <div class="cards">${albums.slice(0, 6).map(cardHTML).join("")}</div>
    <div class="section-heading"><h2>All songs</h2></div>
    ${tableHTML(sortList(filtered).slice(0, 50))}
  `;

  document.querySelectorAll(".card").forEach(c => {
    c.onclick = () => {
      const t = trackById(c.dataset.trackId);
      if (!t) return;
      // Play the whole filtered list starting at this track — matches user expectation.
      const idx = filtered.indexOf(t);
      playFromList(filtered, idx >= 0 ? idx : 0);
    };
  });
  $("seeAll").onclick = () => { view = "library"; render(); };
  wireTableRows(sortList(filtered).slice(0, 50));
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function cardHTML(track) {
  return `<div class="card" data-track-id="${escapeHTML(track.id)}">
    ${artHTML(track)}
    <div class="card-title">${escapeHTML(track.album || track.title)}</div>
    <div class="card-subtitle">${escapeHTML(track.artist)}</div>
  </div>`;
}

function renderLibrary(filtered, title) {
  const sorted = sortList(filtered);
  content.innerHTML = `
    <div class="hero"><h1>${escapeHTML(title)}</h1>
      <p>${filtered.length} ${filtered.length === 1 ? "song" : "songs"}</p>
    </div>
    ${tableHTML(sorted)}
  `;
  wireTableRows(sorted);
}

/* --- table --- */

function tableHTML(list) {
  if (!list.length) {
    return `<div class="empty" style="min-height:30vh"><div>
      <h2>No songs found</h2>
      <p>Try another search or add music to your library.</p>
    </div></div>`;
  }

  const arrow = (key) => (sortBy === key ? (sortDir === "asc" ? " ▲" : " ▼") : "");
  return `<table class="table">
    <thead><tr>
      <th data-sort="index" class="sortable" style="width:34px">#${arrow("index")}</th>
      <th data-sort="title" class="sortable">Title${arrow("title")}</th>
      <th data-sort="album" class="sortable">Album${arrow("album")}</th>
      <th data-sort="duration" class="sortable" style="width:64px">Time${arrow("duration")}</th>
      <th style="width:40px"></th>
    </tr></thead>
    <tbody>${list.map((t, i) => `
      <tr data-idx="${i}" data-track-id="${escapeHTML(t.id)}">
        <td>${i + 1}</td>
        <td><div class="track-cell">
          ${artHTML(t, "row-art")}
          <div class="track-meta">
            <div class="track-title">${escapeHTML(t.title)}</div>
            <div class="track-album">${escapeHTML(t.artist)}</div>
          </div>
        </div></td>
        <td class="muted-cell">${escapeHTML(t.album)}</td>
        <td class="muted-cell">${formatTime(t.duration)}</td>
        <td><button class="row-menu-btn" data-row="${i}" title="More"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button></td>
      </tr>`).join("")}
    </tbody>
  </table>`;
}

function wireTableRows(list) {
  document.querySelectorAll(".table thead th[data-sort]").forEach(th => {
    th.onclick = (e) => {
      e.stopPropagation();
      const key = th.dataset.sort;
      if (key === "index") { sortBy = null; sortDir = "asc"; }
      else {
        if (sortBy === key) sortDir = sortDir === "asc" ? "desc" : "asc";
        else { sortBy = key; sortDir = "asc"; }
      }
      render();
    };
  });
  document.querySelectorAll("tbody tr").forEach(row => {
    const idx = Number(row.dataset.idx);
    row.onclick = (e) => {
      if (e.target.closest(".row-menu-btn")) return;
      playFromList(list, idx);
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      openTrackMenu(e.clientX, e.clientY, list, idx);
    };
  });
  document.querySelectorAll(".row-menu-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      openTrackMenu(rect.right - 180, rect.bottom + 4, list, Number(btn.dataset.row));
    };
  });
}

/* --- playlist view --- */

function renderPlaylist() {
  const pl = playlists.find(p => p.id === currentPlaylistId);
  if (!pl) { view = "home"; currentPlaylistId = null; render(); return; }

  const list = pl.trackIds.map(trackById).filter(Boolean);
  const sorted = sortList(list);
  const total = list.reduce((s, t) => s + (t.duration || 0), 0);
  const cover = list.find(t => t.artwork)?.artwork;

  content.innerHTML = `
    <div class="hero playlist-hero">
      <div class="playlist-art">${cover ? `<img src="${escapeHTML(cover)}" alt="">` : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
      <div class="playlist-meta">
        <div class="eyebrow">PLAYLIST</div>
        <h1 id="playlistTitle" contenteditable="true" spellcheck="false">${escapeHTML(pl.name)}</h1>
        <p>${list.length} ${list.length === 1 ? "song" : "songs"} · ${formatTime(total)}</p>
        <div class="playlist-actions">
          <button class="primary" id="playPlaylist" ${list.length ? "" : "disabled"}><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg> Play</button>
          <button class="ghost danger" id="deletePlaylist">Delete playlist</button>
        </div>
      </div>
    </div>
    ${list.length ? tableHTML(sorted) : `<div class="empty" style="min-height:28vh"><div>
      <h2>This playlist is empty</h2>
      <p>Right-click any song and choose “Add to playlist”.</p>
    </div></div>`}
  `;

  if (list.length) wireTableRows(sorted);

  const titleEl = $("playlistTitle");
  titleEl.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); titleEl.blur(); }
    if (e.key === "Escape") { titleEl.textContent = pl.name; titleEl.blur(); }
  };
  titleEl.onblur = () => {
    const name = titleEl.textContent.trim() || pl.name;
    titleEl.textContent = name;
    if (name !== pl.name) {
      pl.name = name;
      saveState();
      renderPlaylistSidebar();
    }
  };

  const playBtn = $("playPlaylist");
  if (playBtn) playBtn.onclick = () => playFromList(sorted, 0);

  $("deletePlaylist").onclick = () => {
    if (!confirm(`Delete playlist "${pl.name}"?`)) return;
    playlists = playlists.filter(p => p.id !== pl.id);
    if (lastUsedPlaylist === pl.id) { lastUsedPlaylist = null; localStorage.removeItem("meowlify-lastPlaylist"); }
    currentPlaylistId = null;
    view = "home";
    saveState();
    render();
  };
}

/* --- playlist sidebar --- */

function renderPlaylistSidebar() {
  const el = $("playlistList");
  if (!playlists.length) {
    el.innerHTML = `<div class="sidebar-empty">No playlists yet</div>`;
    return;
  }
  el.innerHTML = playlists.map(p => `
    <button class="nav-item playlist-item ${view === "playlist" && currentPlaylistId === p.id ? "active" : ""}"
            data-playlist="${escapeHTML(p.id)}">
      <span class="pl-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span><span class="playlist-name">${escapeHTML(p.name)}</span>
    </button>
  `).join("");

  el.querySelectorAll(".playlist-item").forEach(btn => {
    btn.onclick = () => {
      currentPlaylistId = btn.dataset.playlist;
      view = "playlist";
      render();
    };
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      const pid = btn.dataset.playlist;
      const pl = playlists.find(p => p.id === pid);
      if (!pl) return;
      if (!confirm(`Delete playlist "${pl.name}"?`)) return;
      playlists = playlists.filter(p => p.id !== pid);
      if (currentPlaylistId === pid) { currentPlaylistId = null; view = "home"; }
      saveState();
      render();
    };
  });
}

/* ---------------------------- playlists ---------------------------- */

function createPlaylist(name, initialTrack = null) {
  const p = {
    id: "pl_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: name.trim() || "New playlist",
    trackIds: [],
    createdAt: Date.now()
  };
  if (initialTrack) p.trackIds.push(initialTrack.id);
  playlists.push(p);
  lastUsedPlaylist = p.id;
  saveState();
  renderPlaylistSidebar();
  return p;
}

function addToPlaylist(playlistId, trackId) {
  const p = playlists.find(x => x.id === playlistId);
  if (!p) return;
  if (p.trackIds.includes(trackId)) {
    toast(`Already in “${p.name}”`);
    return;
  }
  p.trackIds.push(trackId);
  lastUsedPlaylist = p.id;
  saveState();
  toast(`Added to “${p.name}”`);
  if (view === "playlist" && currentPlaylistId === playlistId) render();
}

function removeFromPlaylist(playlistId, trackId) {
  const p = playlists.find(x => x.id === playlistId);
  if (!p) return;
  const i = p.trackIds.indexOf(trackId);
  if (i < 0) return;
  p.trackIds.splice(i, 1);
  saveState();
  toast(`Removed from “${p.name}”`);
  if (view === "playlist" && currentPlaylistId === playlistId) render();
}

function toggleLike(trackId) {
  if (favorites.has(trackId)) favorites.delete(trackId);
  else favorites.add(trackId);
  saveState();

  const cur = currentTrack();
  if (cur && cur.id === trackId) setCurrentUI(cur);

  if (view === "favorites") render();
  else highlightCurrent();
}

/* ---------------------------- context menu ---------------------------- */

function openTrackMenu(x, y, list, index) {
  const track = list[index];
  if (!track) return;

  const menu = $("contextMenu");
  const liked = favorites.has(track.id);
  const inPlaylist = view === "playlist" && currentPlaylistId;

  menu.innerHTML = `
    <div class="ctx-item" data-act="play"><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg><span>Play</span></div>
    <div class="ctx-item" data-act="like">${liked ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>'}<span>${liked ? "Unlike" : "Like"}</span></div>
    <div class="ctx-item" data-act="repeat-one"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg><span>Repeat this song</span></div>
    <div class="ctx-sep"></div>
    <div class="ctx-label">Add to playlist</div>
    <div class="ctx-scroll">
      ${playlists.length
        ? playlists.map(p => {
            const has = p.trackIds.includes(track.id);
            return `<div class="ctx-item ${has ? "in-list" : ""}" data-playlist="${escapeHTML(p.id)}">
              <span class="ctx-dot">${has ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</span><span>${escapeHTML(p.name)}</span>
            </div>`;
          }).join("")
        : `<div class="ctx-empty">No playlists yet</div>`}
    </div>
    <div class="ctx-item" data-act="new-playlist"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>New playlist…</span></div>
    ${inPlaylist ? `
      <div class="ctx-sep"></div>
      <div class="ctx-item danger" data-act="remove"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg><span>Remove from this playlist</span></div>
    ` : ""}
  `;

  showMenuAt(menu, x, y);

  menu.querySelectorAll(".ctx-item").forEach(item => {
    item.onclick = () => {
      const act = item.dataset.act;
      const pid = item.dataset.playlist;
      hideMenu();

      if (act === "play") playFromList(list, index);
      else if (act === "like") toggleLike(track.id);
      else if (act === "repeat-one") {
        repeatMode = "one";
        updateRepeatBtn();
        playFromList([track], 0);
        toast(`Repeating: ${track.title}`);
      }
      else if (act === "new-playlist") openNewPlaylistModal(track);
      else if (act === "remove") removeFromPlaylist(currentPlaylistId, track.id);
      else if (pid) {
        const p = playlists.find(x => x.id === pid);
        if (p?.trackIds.includes(track.id)) removeFromPlaylist(pid, track.id);
        else addToPlaylist(pid, track.id);
      }
    };
  });
}

function showMenuAt(menu, x, y) {
  menu.classList.add("open");
  menu.style.display = "block";
  menu.style.visibility = "hidden";
  menu.style.left = "0px";
  menu.style.top = "0px";
  const rect = menu.getBoundingClientRect();
  const px = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const py = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = px + "px";
  menu.style.top = py + "px";
  menu.style.visibility = "visible";
}

function hideMenu() {
  const m = $("contextMenu");
  m.classList.remove("open");
  m.style.display = "none";
}

document.addEventListener("click", (e) => {
  const menu = $("contextMenu");
  if (menu.style.display === "block" && !menu.contains(e.target)) hideMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { hideMenu(); closeModal(); }
});
window.addEventListener("blur", hideMenu);

/* ---------------------------- modal ---------------------------- */

function openModal(html) {
  $("modal").innerHTML = `<div class="modal-card">${html}</div>`;
  $("modal").classList.add("open");
  $("modalBackdrop").classList.add("open");
}

function closeModal() {
  $("modal").classList.remove("open");
  $("modalBackdrop").classList.remove("open");
  $("modal").innerHTML = "";
}

$("modalBackdrop").onclick = closeModal;

function openNewPlaylistModal(trackToAdd = null) {
  openModal(`
    <h3>New playlist</h3>
    <p class="modal-sub">${trackToAdd ? `“${escapeHTML(trackToAdd.title)}” will be added.` : "Give it a name."}</p>
    <input type="text" id="npName" placeholder="Playlist name" maxlength="60">
    <div class="modal-actions">
      <button class="ghost" id="npCancel">Cancel</button>
      <button class="primary" id="npCreate">Create</button>
    </div>
  `);

  const input = $("npName");
  setTimeout(() => input.focus(), 20);
  input.onkeydown = (e) => { if (e.key === "Enter") $("npCreate").click(); };
  $("npCancel").onclick = closeModal;
  $("npCreate").onclick = () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    const p = createPlaylist(name, trackToAdd);
    closeModal();
    if (trackToAdd) toast(`Added to “${p.name}”`);
    else { currentPlaylistId = p.id; view = "playlist"; render(); }
  };
}

/* ---------------------------- toast ---------------------------- */

function toast(msg) {
  let el = $("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 1900);
}

/* ---------------------------- scanning ---------------------------- */

async function chooseFolder() {
  const folder = await window.meowlify.chooseFolder();
  if (!folder) return;
  musicFolder = folder;
  $("folderLabel").textContent = folder;
  await scan();
}

let removeProgressListener = null;

async function scan() {
  if (!musicFolder || isScanning) return;

  isScanning = true;
  render();

  if (removeProgressListener) removeProgressListener();
  removeProgressListener = window.meowlify.onScanProgress(({ done, total }) => {
    const el = document.getElementById("scanStatus");
    if (el) el.textContent = `${done} / ${total} files`;
  });

  const res = await window.meowlify.scanFolder(musicFolder);
  isScanning = false;

  if (removeProgressListener) { removeProgressListener(); removeProgressListener = null; }

  if (res.error) {
    content.innerHTML = `
      <div class="empty"><div class="empty-box">
        <div class="empty-icon" style="color:#e05252">!</div>
        <h2>Couldn't scan that folder</h2>
        <p>${escapeHTML(res.error)}</p>
        <button class="primary" id="retryBtn">Try again</button>
        <button class="ghost" id="pickAnother">Pick another folder</button>
      </div></div>`;
    $("retryBtn").onclick = scan;
    $("pickAnother").onclick = chooseFolder;
    return;
  }

  tracks = res.tracks;
  $("trackCountSide").textContent = `${tracks.length} ${tracks.length === 1 ? "song" : "songs"}`;
  saveState();
  refreshQueue();
  render();
}

/* ---------------------------- nav ---------------------------- */

function updateNav() {
  document.querySelectorAll(".nav-item[data-view]").forEach(b =>
    b.classList.toggle("active", b.dataset.view === view)
  );
  document.querySelectorAll(".playlist-item").forEach(b =>
    b.classList.toggle("active", view === "playlist" && b.dataset.playlist === currentPlaylistId)
  );
}

/* ---------------------------- wiring ---------------------------- */

$("chooseFolderBtn").onclick = chooseFolder;
$("rescanBtn").onclick = scan;
$("newPlaylistBtn").onclick = () => openNewPlaylistModal();

$("playBtn").onclick = togglePlay;
$("nextBtn").onclick = () => next(false);
$("prevBtn").onclick = previous;

$("shuffleBtn").onclick = () => {
  shuffled = !shuffled;
  $("shuffleBtn").style.color = shuffled ? "var(--accent)" : "";
  $("shuffleBtn").title = shuffled ? "Shuffle on" : "Shuffle off";
};

$("repeatBtn").onclick = () => {
  repeatMode = repeatMode === "off" ? "all" : repeatMode === "all" ? "one" : "off";
  updateRepeatBtn();
};

function updateRepeatBtn() {
  const btn = $("repeatBtn");
  btn.style.color = repeatMode === "off" ? "" : "var(--accent)";
  btn.classList.toggle("repeat-one", repeatMode === "one");
  btn.title = repeatMode === "off" ? "Repeat off" : repeatMode === "all" ? "Repeat all" : "Repeat one";
}
updateRepeatBtn();

$("likeCurrent").onclick = () => {
  const cur = currentTrack();
  if (cur) toggleLike(cur.id);
};

volume.value = localStorage.getItem("meowlify-volume") || "0.8";
audio.volume = Number(volume.value);
volume.oninput = () => {
  audio.volume = Number(volume.value);
  localStorage.setItem("meowlify-volume", volume.value);
};

progress.oninput = () => {
  if (audio.duration) audio.currentTime = (Number(progress.value) / 100) * audio.duration;
};

audio.addEventListener("timeupdate", () => {
  progress.value = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  $("currentTime").textContent = formatTime(audio.currentTime);
  $("totalTime").textContent = formatTime(audio.duration || currentTrack()?.duration || 0);
});

const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
audio.addEventListener("play", () => { $("playBtn").innerHTML = PAUSE_SVG; $("miniArt")?.classList.add("playing"); sendPresence(); });
audio.addEventListener("pause", () => { $("playBtn").innerHTML = PLAY_SVG; $("miniArt")?.classList.remove("playing"); sendPresence(); });
audio.addEventListener("seeked", sendPresence);
audio.addEventListener("loadedmetadata", sendPresence);

audio.addEventListener("ended", () => {
  sendPresence();
  if (repeatMode === "one") {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  next(true);
});

searchInput.oninput = render;

document.querySelectorAll(".nav-item[data-view]").forEach(btn => {
  btn.onclick = () => {
    view = btn.dataset.view;
    currentPlaylistId = null;
    render();
  };
});

$("backBtn").onclick = () => { view = "home"; currentPlaylistId = null; render(); };
$("forwardBtn").onclick = () => { view = "library"; currentPlaylistId = null; render(); };

document.addEventListener("keydown", (e) => {
  const tag = (e.target.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || e.target.isContentEditable) return;

  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.key === "/") { e.preventDefault(); searchInput.focus(); }
  else if (e.ctrlKey && e.key === "ArrowRight") { e.preventDefault(); next(false); }
  else if (e.ctrlKey && e.key === "ArrowLeft") { e.preventDefault(); previous(); }
});

/* ---------------------------- sidebar resize ---------------------------- */

const sidebarEl = document.querySelector(".sidebar");
const sidebarResizer = $("sidebarResizer");
let sidebarWidth = Number(localStorage.getItem("meowlify-sidebar-width")) || 240;
sidebarWidth = Math.max(160, Math.min(420, sidebarWidth));
if (sidebarEl) sidebarEl.style.width = sidebarWidth + "px";

let _resizingSidebar = false;
if (sidebarResizer) {
  sidebarResizer.addEventListener("mousedown", (e) => {
    _resizingSidebar = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
}
window.addEventListener("mousemove", (e) => {
  if (!_resizingSidebar || !sidebarEl) return;
  const appRect = document.querySelector(".app").getBoundingClientRect();
  let w = e.clientX - appRect.left;
  w = Math.max(160, Math.min(420, w));
  sidebarEl.style.width = w + "px";
});
window.addEventListener("mouseup", () => {
  if (!_resizingSidebar) return;
  _resizingSidebar = false;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  if (sidebarEl) localStorage.setItem("meowlify-sidebar-width", sidebarEl.style.width);
});

/* ---------------------------- boot ---------------------------- */

$("folderLabel").textContent = musicFolder || "No folder selected";
updateNav();
if (musicFolder) scan();
else render();

/* ---------------------------- spotify import ---------------------------- */

const spotify = window.meowlify.spotify;

function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*[\(\[]\s*(feat|ft|with)\.?.*?[\)\]]/g, "")
    .replace(/\s*-\s*(remaster|remastered|radio edit|single version|album version).*$/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function matchAgainstLibrary(spTrack, library) {
  const wantTitle = normalizeForMatch(spTrack.title);
  const wantArtist = normalizeForMatch(spTrack.artists[0] || "");
  if (!wantTitle) return null;

  let best = null;
  let bestScore = 0;

  for (const local of library) {
    const t = normalizeForMatch(local.title);
    const a = normalizeForMatch(local.artist);
    let score = 0;

    if (t === wantTitle) score += 60;
    else if (t.includes(wantTitle) || wantTitle.includes(t)) score += 34;
    else continue; // title must be at least loosely related

    if (wantArtist) {
      if (a === wantArtist) score += 30;
      else if (a.includes(wantArtist) || wantArtist.includes(a)) score += 18;
    }

    if (spTrack.durationMs && local.duration) {
      const diff = Math.abs(local.duration * 1000 - spTrack.durationMs);
      if (diff < 2000) score += 12;
      else if (diff < 7000) score += 6;
    }

    if (score > bestScore) {
      bestScore = score;
      best = local;
    }
  }

  return bestScore >= 55 ? best : null;
}

const spotifyBtn = $("spotifyBtn");
if (spotify && spotifyBtn) spotifyBtn.onclick = openSpotifyModal;

async function openSpotifyModal() {
  const status = await spotify.status();

  if (!status.hasClientId) return spotifyClientIdPrompt();

  if (!status.loggedIn) {
    openModal(`
      <h3>Connect to Spotify</h3>
      <p class="modal-sub">Client ID: <code>${escapeHTML(status.clientId)}</code></p>
      <p class="modal-sub">You'll be asked to log in and approve read-only access to your playlists. MeowLify never uploads your local files.</p>
      <div class="modal-actions">
        <button class="ghost" id="spChangeId">Change Client ID</button>
        <button class="primary" id="spLogin">Log in with Spotify</button>
      </div>
    `);
    $("spChangeId").onclick = spotifyClientIdPrompt;
    $("spLogin").onclick = async () => {
      $("spLogin").textContent = "Waiting for browser…";
      const res = await spotify.login();
      if (!res.ok) { toast(res.error || "Login failed"); closeModal(); return; }
      toast("Connected to Spotify");
      closeModal();
      openSpotifyModal();
    };
    return;
  }

  await showPlaylistPicker();
}

function spotifyClientIdPrompt() {
  openModal(`
    <h3>Spotify Client ID</h3>
    <p class="modal-sub">
      Create a free app at
      <a href="#" id="spDevLink" style="color:var(--accent)">developer.spotify.com/dashboard</a>,
      add redirect URI <code>http://127.0.0.1:8888/callback</code>, then paste the Client ID below.
    </p>
    <input type="text" id="spIdInput" placeholder="e.g. 4a1b2c3d…" spellcheck="false">
    <div class="modal-actions">
      <button class="ghost" id="spIdCancel">Cancel</button>
      <button class="primary" id="spIdSave">Save</button>
    </div>
  `);
  $("spIdCancel").onclick = closeModal;
  $("spIdSave").onclick = async () => {
    const id = $("spIdInput").value.trim();
    if (!id) return;
    await spotify.setClientId(id);
    closeModal();
    openSpotifyModal();
  };
}

async function showPlaylistPicker() {
  openModal(`<h3>Your Spotify playlists</h3>
    <p class="modal-sub">Loading…</p>`);

  let lists;
  try {
    lists = await spotify.playlists();
  } catch (err) {
    openModal(`<h3>Couldn't load playlists</h3>
      <p class="modal-sub">${escapeHTML(err.message || String(err))}</p>
      <div class="modal-actions">
        <button class="ghost" id="spLogout2">Log out</button>
        <button class="primary" id="spClose2">Close</button>
      </div>`);
    $("spLogout2").onclick = async () => { await spotify.logout(); closeModal(); };
    $("spClose2").onclick = closeModal;
    return;
  }

  if (!lists.length) {
    openModal(`<h3>No playlists found</h3>
      <p class="modal-sub">Your Spotify account has no playlists.</p>
      <div class="modal-actions"><button class="primary" id="spClose3">Close</button></div>`);
    $("spClose3").onclick = closeModal;
    return;
  }

  openModal(`
    <h3>Import a Spotify playlist</h3>
    <p class="modal-sub">MeowLify will match each track against your local library.</p>
    <div class="sp-list" id="spList">
      ${lists.map(p => `
        <div class="sp-item" data-id="${escapeHTML(p.id)}" data-name="${escapeHTML(p.name)}">
          <div class="sp-art">${p.image ? `<img src="${escapeHTML(p.image)}" alt="">` : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
          <div class="sp-info">
            <div class="sp-name">${escapeHTML(p.name)}</div>
            <div class="sp-sub">${p.trackCount} tracks · ${escapeHTML(p.owner)}</div>
          </div>
        </div>`).join("")}
    </div>
    <div class="modal-actions">
      <button class="ghost" id="spLogout">Log out</button>
      <button class="primary" id="spCancel">Cancel</button>
    </div>
  `);

  $("spCancel").onclick = closeModal;
  $("spLogout").onclick = async () => { await spotify.logout(); closeModal(); toast("Logged out of Spotify"); };

  document.querySelectorAll(".sp-item").forEach(el => {
    el.onclick = () => importSpotifyPlaylist(el.dataset.id, el.dataset.name);
  });
}

async function importSpotifyPlaylist(id, name) {
  openModal(`<h3>${escapeHTML(name)}</h3><p class="modal-sub" id="spProgress">Fetching tracks…</p>`);

  let spTracks;
  try {
    spTracks = await spotify.playlistTracks(id);
  } catch (err) {
    openModal(`<h3>Couldn't load tracks</h3>
      <p class="modal-sub">${escapeHTML(err.message || String(err))}</p>
      <div class="modal-actions"><button class="primary" id="spClose4">Close</button></div>`);
    $("spClose4").onclick = closeModal;
    return;
  }

  const matched = [];
  const missing = [];
  const seenIds = new Set();

  for (let i = 0; i < spTracks.length; i++) {
    const hit = matchAgainstLibrary(spTracks[i], tracks);
    if (hit && !seenIds.has(hit.id)) {
      seenIds.add(hit.id);
      matched.push(hit);
    } else if (!hit) {
      missing.push(spTracks[i]);
    }
    if (i % 20 === 0) {
      const p = $("spProgress");
      if (p) p.textContent = `Matching… ${i} / ${spTracks.length}`;
    }
  }

  openModal(`
    <h3>Import “${escapeHTML(name)}”</h3>
    <p class="modal-sub">
      <strong style="color:var(--accent)">${matched.length}</strong> matched ·
      <strong>${missing.length}</strong> not in your library
    </p>
    ${missing.length ? `
      <details class="sp-missing">
        <summary>Show ${missing.length} unmatched</summary>
        <div class="sp-missing-list">
          ${missing.slice(0, 80).map(t =>
            `<div>${escapeHTML(t.title)} — <span class="muted-cell">${escapeHTML(t.artists.join(", "))}</span></div>`
          ).join("")}
          ${missing.length > 80 ? `<div class="muted-cell">…and ${missing.length - 80} more</div>` : ""}
        </div>
      </details>` : ""}
    <div class="modal-actions">
      <button class="ghost" id="spBack">Back</button>
      <button class="primary" id="spImport" ${matched.length ? "" : "disabled"}>
        Create playlist (${matched.length})
      </button>
    </div>
  `);

  $("spBack").onclick = showPlaylistPicker;
  $("spImport").onclick = () => {
    const pl = createPlaylist(name);
    pl.trackIds = matched.map(t => t.id);
    lastUsedPlaylist = pl.id;
    saveState();
    closeModal();
    toast(`Imported ${matched.length} tracks to “${pl.name}”`);
    currentPlaylistId = pl.id;
    view = "playlist";
    render();
  };
}