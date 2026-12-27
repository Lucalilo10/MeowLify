const audio = document.getElementById("audio");
const content = document.getElementById("content");
const searchInput = document.getElementById("searchInput");
const progress = document.getElementById("progress");
const volume = document.getElementById("volume");
const $ = id => document.getElementById(id);

/* ---------------------------- state ---------------------------- */

let tracks = [];
let queue = [];            // current playback context, in the order it will actually play
let queueSource = [];      // the same context in its original order (restored when shuffle is turned off)
let queueIndex = -1;
let queueLabel = "All songs"; // name of the list the context came from (shown in the queue panel)
let upNext = [];           // songs queued with "Play next" / "Add to queue", in play order
let upNextCurrent = null;  // set while a song from upNext is playing; the context resumes afterwards
let queueOpen = false;     // queue panel visible
let view = "home";         // home | library | favorites | playlist | spotify
let currentPlaylistId = null;
let playlistQuery = "";     // search text inside the open playlist
let playlistQueryFor = null; // playlist id the search text belongs to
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
  return upNextCurrent || queue[queueIndex] || null;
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

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function playFromList(list, index, label = "All songs") {
  if (!list[index]) return;
  queueSource = list.slice();
  if (shuffled) {
    // With shuffle on, the picked song plays first and the rest of the list follows in shuffled order.
    const picked = list[index];
    const rest = list.filter((_, i) => i !== index);
    queue = [picked, ...shuffleInPlace(rest)];
    queueIndex = 0;
  } else {
    queue = list.slice();
    queueIndex = index;
  }
  queueLabel = label || "All songs";
  upNextCurrent = null;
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
  renderQueuePanel();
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
  // Songs queued with "Play next" / "Add to queue" always play before the context continues.
  if (upNext.length) {
    upNextCurrent = upNext.shift();
    return playCurrent();
  }

  if (!queue.length) {
    // Only an explicitly queued song was playing and nothing comes after it.
    if (fromEnded && repeatMode === "all" && upNextCurrent) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
    }
    return;
  }

  // Shuffle is baked into the order of `queue`, so advancing is the same either way.
  let i = queueIndex + 1;
  if (i >= queue.length) {
    if (fromEnded && repeatMode !== "all") return; // stop at end when not repeating
    i = 0;
  }
  upNextCurrent = null;
  queueIndex = i;
  playCurrent();
}

function previous() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (upNextCurrent) {
    // Go back to the context track that the queued song interrupted.
    upNextCurrent = null;
    if (queue[queueIndex]) return playCurrent();
    renderQueuePanel();
    return;
  }
  if (!queue.length) return;
  queueIndex = queueIndex <= 0 ? queue.length - 1 : queueIndex - 1;
  playCurrent();
}

function refreshQueue() {
  upNext = upNext.map(t => trackById(t.id) || t);
  if (upNextCurrent) upNextCurrent = trackById(upNextCurrent.id) || upNextCurrent;
  queueSource = queueSource.map(t => trackById(t.id) || t);
  if (queue.length) {
    const cur = upNextCurrent ? null : queue[queueIndex];
    queue = queue.map(t => trackById(t.id) || t);
    if (cur) {
      const i = queue.findIndex(t => t.id === cur.id);
      if (i >= 0) queueIndex = i;
    }
  }
  renderQueuePanel();
}

/* ---------------------------- shuffle ---------------------------- */

function setShuffle(on) {
  on = !!on;
  if (shuffled === on) return;
  shuffled = on;

  if (shuffled) {
    // Keep what already played and the current song in place; shuffle everything that comes next.
    const start = queueIndex + 1;
    if (start < queue.length) queue = queue.slice(0, start).concat(shuffleInPlace(queue.slice(start)));
  } else if (queueSource.length) {
    // Back to the original list order, staying on the same song.
    const cur = upNextCurrent ? null : queue[queueIndex];
    queue = queueSource.slice();
    if (cur) {
      const i = queue.findIndex(t => t.id === cur.id);
      if (i >= 0) queueIndex = i;
    }
  }

  updateShuffleUI();
  renderQueuePanel();
  toast(shuffled ? "Shuffle on" : "Shuffle off");
}

function updateShuffleUI() {
  const btn = $("shuffleBtn");
  if (btn) {
    btn.classList.toggle("active", shuffled);
    btn.title = shuffled ? "Shuffle on" : "Shuffle off";
    btn.setAttribute("aria-pressed", String(shuffled));
  }
  const chip = $("qShuffleBtn");
  if (chip) {
    chip.classList.toggle("on", shuffled);
    chip.title = shuffled ? "Shuffle is on — click to turn off" : "Shuffle is off — click to turn on";
    chip.setAttribute("aria-pressed", String(shuffled));
  }
}

/* ---------------------------- queue ---------------------------- */

function enqueue(track, mode) { // mode: "next" (plays right after the current song) | "end"
  if (!track) return;
  if (!currentTrack() && !upNext.length) {
    // Nothing is playing yet — start this song right away.
    playFromList([track], 0, "Queue");
    toast(`Playing “${track.title}”`);
    return;
  }
  if (mode === "next") upNext.unshift(track);
  else upNext.push(track);
  renderQueuePanel();
  toast(mode === "next" ? `“${track.title}” plays next` : `Added “${track.title}” to queue`);
}

function playNext(track) { enqueue(track, "next"); }
function addToQueue(track) { enqueue(track, "end"); }

function removeFromUpNext(i) {
  if (i < 0 || i >= upNext.length) return;
  const [t] = upNext.splice(i, 1);
  renderQueuePanel();
  toast(`Removed “${t.title}” from queue`);
}

function clearUpNext() {
  if (!upNext.length) return;
  upNext = [];
  renderQueuePanel();
  toast("Queue cleared");
}

function playQueueTrack(kind, index) {
  if (kind === "upnext") {
    const t = upNext.splice(index, 1)[0];
    if (!t) return;
    upNextCurrent = t;
    return playCurrent();
  }
  if (kind === "context") {
    if (!queue[index]) return;
    upNextCurrent = null;
    queueIndex = index;
    playCurrent();
  }
}

function moveUpNext(from, to) {
  if (from === to || from < 0 || to < 0 || from >= upNext.length || to >= upNext.length) return;
  const [t] = upNext.splice(from, 1);
  upNext.splice(to, 0, t);
  renderQueuePanel();
}

function updateQueueToggle() {
  const btn = $("queueBtn");
  const badge = $("queueCount");
  if (!btn || !badge) return;
  const n = upNext.length;
  badge.textContent = n > 99 ? "99+" : String(n);
  badge.classList.toggle("show", n > 0);
  btn.classList.toggle("active", queueOpen);
  btn.title = queueOpen ? "Close queue" : "Queue";
  btn.setAttribute("aria-expanded", String(queueOpen));
}

function renderQueuePanel() {
  updateQueueToggle();
  if (!queueOpen) return;
  const body = $("queueBody");
  if (!body) return;

  const cur = currentTrack();
  const upcoming = queueIndex >= 0 ? queue.slice(queueIndex + 1) : queue.slice();
  const MAX_CONTEXT_ROWS = 100;

  if (!cur && !upNext.length && !upcoming.length) {
    body.innerHTML = `<div class="q-empty">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="12" y2="12"/><line x1="3" y1="18" x2="9" y2="18"/><polygon points="16 10 22 13 16 16 16 10" fill="currentColor" stroke="none"/></svg>
      <strong>Your queue is empty</strong>
      <p>Right-click any song and choose <b>Play next</b> or <b>Add to queue</b> to line it up here.</p>
    </div>`;
    return;
  }

  const rowMeta = (t) => `
    ${artHTML(t, "q-art")}
    <div class="q-meta">
      <div class="track-title">${escapeHTML(t.title)}</div>
      <div class="track-album">${escapeHTML(t.artist || "Unknown artist")}</div>
    </div>`;

  let html = "";

  if (cur) {
    html += `<div class="queue-section-head"><h3>Now playing</h3></div>
      <div class="q-now">
        ${rowMeta(cur)}
        <span class="q-eq ${audio.paused ? "paused" : ""}" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>`;
  }

  if (upNext.length) {
    html += `<div class="queue-section-head">
        <h3>Next in queue</h3>
        <button class="queue-clear" id="queueClearBtn">Clear</button>
      </div>
      <div class="q-list" id="qUpNext">${upNext.map((t, i) => `
        <div class="q-item" draggable="true" data-kind="upnext" data-index="${i}" title="Click to play now · drag to reorder">
          <span class="q-grip" title="Drag to reorder"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
          ${rowMeta(t)}
          <span class="q-time">${formatTime(t.duration)}</span>
          <button class="q-remove" data-remove="${i}" title="Remove from queue" aria-label="Remove ${escapeHTML(t.title)} from queue"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>`).join("")}
      </div>`;
  }

  if (upcoming.length) {
    const base = queueIndex + 1;
    const show = upcoming.slice(0, MAX_CONTEXT_ROWS);
    html += `<div class="queue-section-head">
        <h3>Next from <span>${escapeHTML(queueLabel)}</span></h3>
        ${shuffled ? `<span class="q-shuf-tag" title="Shuffle is on — this list is in shuffle order"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="4" y1="4" x2="9" y2="9"/></svg><span>on</span></span>` : ""}
      </div>
      <div class="q-list" id="qContext">${show.map((t, i) => `
        <div class="q-item" data-kind="context" data-index="${base + i}" title="Click to play now">
          ${rowMeta(t)}
          <span class="q-time">${formatTime(t.duration)}</span>
        </div>`).join("")}
        ${upcoming.length > show.length ? `<div class="q-note">…and ${upcoming.length - show.length} more in ${escapeHTML(queueLabel)}</div>` : ""}
      </div>`;
  } else if (cur && !upNext.length) {
    html += `<div class="q-note" style="text-align:center;padding:18px 10px">End of queue — nothing else is lined up.</div>`;
  }

  body.innerHTML = html;
  wireQueuePanel();
}

function wireQueuePanel() {
  const body = $("queueBody");
  if (!body) return;

  const clearBtn = $("queueClearBtn");
  if (clearBtn) clearBtn.onclick = clearUpNext;

  body.querySelectorAll(".q-item").forEach(el => {
    const kind = el.dataset.kind;
    const idx = Number(el.dataset.index);
    el.onclick = (e) => {
      if (e.target.closest(".q-remove, .q-grip")) return;
      playQueueTrack(kind, idx);
    };
  });

  body.querySelectorAll(".q-remove").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      removeFromUpNext(Number(btn.dataset.remove));
    };
  });

  // Drag & drop reordering for the "Next in queue" songs.
  const list = $("qUpNext");
  if (!list) return;
  let dragFrom = null;
  const clearMarks = () => list.querySelectorAll(".drop-before, .drop-after")
    .forEach(x => x.classList.remove("drop-before", "drop-after"));
  const dropAfter = (el, e) => {
    const rect = el.getBoundingClientRect();
    return e.clientY > rect.top + rect.height / 2;
  };

  list.querySelectorAll('.q-item[data-kind="upnext"]').forEach(el => {
    el.addEventListener("dragstart", (e) => {
      dragFrom = Number(el.dataset.index);
      el.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", String(dragFrom)); } catch {}
    });
    el.addEventListener("dragend", () => {
      el.classList.remove("dragging");
      clearMarks();
      dragFrom = null;
    });
    el.addEventListener("dragover", (e) => {
      if (dragFrom === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      clearMarks();
      el.classList.add(dropAfter(el, e) ? "drop-after" : "drop-before");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop-before", "drop-after"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      if (dragFrom === null) return;
      const from = dragFrom;
      let to = Number(el.dataset.index) + (dropAfter(el, e) ? 1 : 0);
      if (from < to) to -= 1; // the dragged row is removed before it is re-inserted
      dragFrom = null;
      clearMarks();
      if (to !== from) moveUpNext(from, to);
    });
  });
}

function setQueueOpen(open) {
  queueOpen = !!open;
  const panel = $("queuePanel");
  if (panel) {
    panel.classList.toggle("open", queueOpen);
    panel.setAttribute("aria-hidden", String(!queueOpen));
  }
  updateQueueToggle();
  if (queueOpen) renderQueuePanel();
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

  if (view === "spotify") { renderSpotifyPage(); highlightCurrent(); return; }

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
  wireTableRows(sortList(filtered).slice(0, 50), "All songs");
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
  wireTableRows(sorted, title);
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

function wireTableRows(list, label = "All songs") {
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
      playFromList(list, idx, label);
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      openTrackMenu(e.clientX, e.clientY, list, idx, label);
    };
  });
  document.querySelectorAll(".row-menu-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      openTrackMenu(rect.right - 180, rect.bottom + 4, list, Number(btn.dataset.row), label);
    };
  });
}

/* --- playlist view --- */

function renderPlaylist() {
  const pl = playlists.find(p => p.id === currentPlaylistId);
  if (!pl) { view = "home"; currentPlaylistId = null; render(); return; }

  if (playlistQueryFor !== pl.id) { playlistQuery = ""; playlistQueryFor = pl.id; }

  const list = pl.trackIds.map(trackById).filter(Boolean);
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
    ${list.length ? `<div class="pl-toolbar">
      <div class="search pl-search">
        <span class="search-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></span>
        <input id="plSearchInput" type="search" placeholder="Search in this playlist..." spellcheck="false" autocomplete="off" value="${escapeHTML(playlistQuery)}" aria-label="Search in this playlist">
        <button class="pl-search-clear" id="plSearchClear" type="button" title="Clear search" aria-label="Clear search" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <span class="pl-count" id="plCount"></span>
    </div>
    <div id="plTable"></div>` : `<div class="empty" style="min-height:28vh"><div>
      <h2>This playlist is empty</h2>
      <p>Right-click any song and choose “Add to playlist”.</p>
    </div></div>`}
  `;

  if (list.length) wirePlaylistSearch(pl, list);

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
  if (playBtn) playBtn.onclick = () => playFromList(sortList(list), 0, pl.name);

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

function playlistMatches(list, query) {
  const words = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter(t => {
    const hay = `${t.title} ${t.artist} ${t.album || ""}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

function updatePlaylistTable(pl, list) {
  const host = $("plTable");
  if (!host) return;
  const q = playlistQuery.trim();
  const filtered = sortList(playlistMatches(list, q));

  const clearBtn = $("plSearchClear");
  if (clearBtn) clearBtn.hidden = !q;
  const countEl = $("plCount");
  if (countEl) {
    countEl.textContent = q
      ? `${filtered.length} of ${list.length} ${list.length === 1 ? "song" : "songs"}`
      : `${list.length} ${list.length === 1 ? "song" : "songs"}`;
  }

  if (!filtered.length) {
    host.innerHTML = `<div class="empty pl-empty"><div>
      <h2>No songs match ${escapeHTML(q)}</h2>
      <p>Try a different title, artist or album, or clear the search to see the whole playlist.</p>
      <button class="ghost" id="plEmptyClear">Clear search</button>
    </div></div>`;
    const emptyClear = $("plEmptyClear");
    if (emptyClear) {
      emptyClear.onclick = () => {
        playlistQuery = "";
        const input = $("plSearchInput");
        if (input) { input.value = ""; input.focus(); }
        updatePlaylistTable(pl, list);
      };
    }
    return;
  }

  host.innerHTML = tableHTML(filtered);
  wireTableRows(filtered, pl.name);
}

function wirePlaylistSearch(pl, list) {
  const input = $("plSearchInput");
  updatePlaylistTable(pl, list);
  if (!input) return;

  input.oninput = () => {
    playlistQuery = input.value;
    updatePlaylistTable(pl, list);
  };
  input.onkeydown = (e) => {
    if (e.key === "Escape" && input.value) {
      e.preventDefault();
      e.stopPropagation();
      input.value = "";
      playlistQuery = "";
      updatePlaylistTable(pl, list);
    }
  };
  const clearBtn = $("plSearchClear");
  if (clearBtn) {
    clearBtn.onclick = () => {
      playlistQuery = "";
      input.value = "";
      updatePlaylistTable(pl, list);
      input.focus();
    };
  }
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

function openTrackMenu(x, y, list, index, label = "All songs") {
  const track = list[index];
  if (!track) return;

  const menu = $("contextMenu");
  const liked = favorites.has(track.id);
  const inPlaylist = view === "playlist" && currentPlaylistId;

  menu.innerHTML = `
    <div class="ctx-item" data-act="play"><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg><span>Play</span></div>
    <div class="ctx-item" data-act="play-next"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg><span>Play next</span></div>
    <div class="ctx-item" data-act="add-queue"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="13" y2="6"/><line x1="3" y1="12" x2="11" y2="12"/><line x1="3" y1="18" x2="9" y2="18"/><line x1="18" y1="10" x2="18" y2="18"/><line x1="14" y1="14" x2="22" y2="14"/></svg><span>Add to queue</span></div>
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

      if (act === "play") playFromList(list, index, label);
      else if (act === "play-next") playNext(track);
      else if (act === "add-queue") addToQueue(track);
      else if (act === "like") toggleLike(track.id);
      else if (act === "repeat-one") {
        repeatMode = "one";
        updateRepeatBtn();
        playFromList([track], 0, "Single song");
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
  const sb = $("spotifyBtn");
  if (sb) sb.setAttribute("aria-expanded", "false");
}

document.addEventListener("click", (e) => {
  const menu = $("contextMenu");
  if (menu.style.display === "block" && !menu.contains(e.target)) hideMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { hideMenu(); closeModal(); if (queueOpen) setQueueOpen(false); }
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

$("queueBtn").onclick = () => setQueueOpen(!queueOpen);
$("queueCloseBtn").onclick = () => setQueueOpen(false);

$("shuffleBtn").onclick = () => setShuffle(!shuffled);
$("qShuffleBtn").onclick = () => setShuffle(!shuffled);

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
updateShuffleUI();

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
const syncQueueEq = () => document.querySelectorAll(".q-eq").forEach(el => el.classList.toggle("paused", audio.paused));
audio.addEventListener("play", () => { if (previewId) stopSpotifyPreview(); $("playBtn").innerHTML = PAUSE_SVG; $("miniArt")?.classList.add("playing"); syncQueueEq(); sendPresence(); });
audio.addEventListener("pause", () => { $("playBtn").innerHTML = PLAY_SVG; $("miniArt")?.classList.remove("playing"); syncQueueEq(); sendPresence(); });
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

searchInput.oninput = () => {
  // On the Spotify page the top search bar is a Spotify search box, not a library filter.
  if (view === "spotify") {
    spotifyQuery = searchInput.value;
    const box = $("spSearchInput");
    if (box) box.value = spotifyQuery;
    return;
  }
  render();
};
searchInput.onkeydown = (e) => {
  if (e.key === "Enter" && view === "spotify") {
    e.preventDefault();
    spotifyQuery = searchInput.value;
    doSpotifySearch(spotifyQuery);
  }
};

document.querySelectorAll(".nav-item[data-view]").forEach(btn => {
  btn.onclick = () => {
    view = btn.dataset.view;
    currentPlaylistId = null;
    render();
    if (view === "spotify") afterSpotifyViewOpened();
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

/* ---------------------------- spotify ---------------------------- */

const spotify = window.meowlify.spotify;

function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`´]/g, "")
    .replace(/&/g, " and ")
    // drop non-identity suffixes: (Official Video), [Lyrics], (Remastered 2011), (Radio Edit)…
    .replace(/\s*[\(\[]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyrics?|lyric\s+video|visuali[sz]er|hd|hq|explicit|clean)\s*[\)\]]/g, "")
    .replace(/\s*[\(\[]\s*(?:radio\s+edit|single\s+version|album\s+version|remaster(?:ed)?(?:\s+\d{4})?)\s*[\)\]]/g, "")
    .replace(/\s*[\(\[]\s*(?:feat|ft|with)\.?.*?[\)\]]/g, "")
    .replace(/\s+(?:feat\.?|ft\.|featuring)\s+.*$/g, "")
    .replace(/\s+(?:official\s+)?(?:music\s+video|video|audio|lyric\s+video|lyrics|visuali[sz]er)\s*$/g, "")
    .replace(/\s*-\s*(?:remaster(?:ed)?(?:\s+\d{4})?|radio edit|single version|album version).*$/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function matchTokens(s) {
  const n = normalizeForMatch(s);
  return n ? n.split(" ") : [];
}

// Word-level comparison (never inside a word, so "Me" can no longer match "Home").
function tokensEqual(a, b) {
  return a.length > 0 && a.length === b.length && a.every((x, i) => x === b[i]);
}

function tokensContain(hay, needle) {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

// Local files often keep "A, B" / "A feat. B" / "A & B" in one artist tag.
function localArtistTokens(artist) {
  return String(artist || "")
    .split(/\s*(?:,|;|\/|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bvs\.?\b)\s*/i)
    .map(matchTokens)
    .filter(t => t.length && !/^(unknown( artist)?|various artists|va)$/.test(t.join(" ")));
}

function artistsOverlap(localArtists, wantArtists) {
  for (const la of localArtists) {
    for (const wa of wantArtists) {
      if (tokensEqual(la, wa)) return "exact";
      if ((tokensContain(la, wa) || tokensContain(wa, la)) && Math.min(la.length, wa.length) >= 1 && Math.max(la.length, wa.length) >= 2) return "loose";
    }
  }
  return "none";
}

// Match a Spotify track to a local file. A match needs BOTH the title and the artist to agree;
// the duration is used to confirm and break ties. Same title by a different artist never matches.
function matchAgainstLibrary(spTrack, library) {
  const wantTitle = matchTokens(spTrack.title);
  if (!wantTitle.length) return null;
  const wantArtists = (spTrack.artists || []).map(matchTokens).filter(t => t.length);
  const spDur = Number(spTrack.durationMs || 0) / 1000;

  let best = null;
  let bestRank = 0;

  for (const local of library) {
    const t = matchTokens(local.title);
    if (!t.length) continue;

    const titleExact = tokensEqual(t, wantTitle);
    // Partial titles only count when they differ by a single trailing word at most
    // ("Song (Live)" vs "Song"), never "Stay" vs "Stay With Me".
    const titleLoose = !titleExact
      && Math.abs(t.length - wantTitle.length) <= 1
      && (tokensContain(t, wantTitle) || tokensContain(wantTitle, t));
    if (!titleExact && !titleLoose) continue;

    const localArtists = localArtistTokens(local.artist);
    const artistConflict = localArtists.length > 0 && wantArtists.length > 0 && artistsOverlap(localArtists, wantArtists) === "none";
    if (artistConflict) continue; // right title, wrong artist → not your song

    const art = localArtists.length && wantArtists.length ? artistsOverlap(localArtists, wantArtists) : "none";
    const localDur = Number(local.duration || 0);
    const durKnown = localDur > 0 && spDur > 0;
    const durDiff = durKnown ? Math.abs(localDur - spDur) : Infinity;

    let rank = 0;
    if (titleExact) {
      if (art === "exact" && (!durKnown || durDiff <= 12)) rank = durKnown && durDiff <= 3 ? 5 : 4;
      else if (art === "loose" && (!durKnown || durDiff <= 6)) rank = durKnown && durDiff <= 3 ? 4 : 3;
      else if (art === "none" && durKnown && durDiff <= 3) rank = 3; // no usable artist tag → confirm by length
    } else if (art === "exact" && durKnown && durDiff <= 4) {
      rank = 2; // e.g. local "Song (Live)" vs "Song" only when the length agrees
    }

    if (rank > bestRank) {
      bestRank = rank;
      best = local;
    }
  }

  return best;
}

/* ---------------------------- spotify: state & helpers ---------------------------- */

const SPOTIFY_LOGO_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>';
const SPOTIFY_DEV_URL = "https://developer.spotify.com/dashboard";
const SPOTIFY_REDIRECT_FALLBACK = "http://127.0.0.1:8888/callback";
const CLIENT_ID_RE = /^[a-f0-9]{32}$/i;

let spotifyStatus = { hasClientId: false, clientId: "", loggedIn: false, redirectUri: SPOTIFY_REDIRECT_FALLBACK };
let spotifyQuery = "";            // text currently in the Spotify search box
let spotifySubmitted = "";        // the query whose results are shown
let spotifyResults = [];
let spotifyTotal = 0;
let spotifyPlaylists = [];        // public playlists in the current search (anyone's)
let spotifyPlaylistsTotal = 0;
let spotifyShowPlaylists = localStorage.getItem("meowlify-sp-playlists") !== "0"; // toggle: include playlists in search
let spotifySearchState = "idle";  // idle | loading | done | error
let spotifySearchError = "";
let spotifySearchSeq = 0;
let previewAudio = null;          // 30-second preview player (only when Spotify returns a preview URL)
let previewId = null;

function spotifyRedirectUri() {
  return spotifyStatus.redirectUri || SPOTIFY_REDIRECT_FALLBACK;
}

function spotifyStateLabel() {
  if (!spotify) return "Unavailable";
  if (spotifyStatus.loggedIn) return "Connected";
  if (spotifyStatus.hasClientId) return "Not logged in";
  return "Not set up yet";
}

async function refreshSpotifyStatus() {
  if (!spotify) { updateSpotifyUI(); return spotifyStatus; }
  try {
    const s = await spotify.status();
    spotifyStatus = {
      hasClientId: !!s.hasClientId,
      clientId: s.clientId || "",
      loggedIn: !!s.loggedIn,
      redirectUri: s.redirectUri || SPOTIFY_REDIRECT_FALLBACK
    };
  } catch (err) {
    console.error("Spotify status failed:", err);
  }
  updateSpotifyUI();
  return spotifyStatus;
}

function updateSpotifyUI() {
  const state = !spotify ? "off" : !spotifyStatus.hasClientId ? "setup" : spotifyStatus.loggedIn ? "on" : "off";
  const label = "Spotify — " + spotifyStateLabel().toLowerCase();
  const btn = $("spotifyBtn");
  if (btn) {
    btn.dataset.state = state;
    btn.title = label;
    btn.setAttribute("aria-label", label + " (menu)");
    btn.classList.toggle("connected", state === "on");
  }
  const dot = $("spotifyDot");
  if (dot) dot.className = "spotify-dot " + state;
  const navDot = $("spotifyNavDot");
  if (navDot) navDot.className = "spotify-nav-dot " + state;
  const navBtn = document.querySelector('.nav-item[data-view="spotify"]');
  if (navBtn) navBtn.title = label;
}

async function openSpotifyLink(url) {
  if (!spotify) return;
  try {
    const res = await spotify.openExternal(url);
    if (!res || !res.ok) toast((res && res.error) || "Couldn't open the link");
  } catch (err) {
    toast("Couldn't open the link");
  }
}

/* ---------------------------- spotify: 30-second previews ---------------------------- */

function syncPreviewButtons() {
  document.querySelectorAll("#spResults [data-act='preview']").forEach(btn => {
    const row = btn.closest(".sp-row");
    const on = !!row && row.dataset.id === previewId;
    btn.classList.toggle("on", on);
    btn.textContent = on ? "Stop preview" : "Preview 30s";
  });
}

function stopSpotifyPreview() {
  if (previewAudio) {
    try { previewAudio.pause(); } catch {}
    previewAudio.onended = null;
    previewAudio = null;
  }
  previewId = null;
  syncPreviewButtons();
}

function toggleSpotifyPreview(track) {
  if (previewId === track.id) { stopSpotifyPreview(); return; }
  stopSpotifyPreview();
  if (!track.previewUrl) { toast("No preview available for this song"); return; }
  if (!audio.paused) audio.pause();
  const p = new Audio(track.previewUrl);
  p.volume = Number(volume.value) || 0.8;
  previewAudio = p;
  previewId = track.id;
  p.onended = () => stopSpotifyPreview();
  p.onerror = () => { stopSpotifyPreview(); toast("Couldn't play the preview"); };
  p.play().then(() => {
    syncPreviewButtons();
    toast("Playing a 30-second Spotify preview");
  }).catch(() => {
    stopSpotifyPreview();
    toast("Couldn't play the preview");
  });
  syncPreviewButtons();
}

/* ---------------------------- spotify: downloads (yt-dlp, like MeowTube) ---------------------------- */

const dlApi = window.meowlify.downloads || null;
const spotifyDownloads = new Map(); // Spotify track id → { jobId, status, percent, error, title }
let dlPollTimer = null;
let dlPollBusy = false;

function isDlActive(d) {
  return !!d && (d.status === "starting" || d.status === "downloading" || d.status === "processing");
}

function dlButtonLabel(d) {
  if (d.status === "starting") return "Starting…";
  if (d.status === "downloading") return `Downloading ${Math.round(d.percent || 0)}%`;
  if (d.status === "processing") return "Converting…";
  return "Download";
}

function ensureDlPolling() {
  if (dlPollTimer) return;
  dlPollTimer = setInterval(pollSpotifyDownloads, 600);
}

async function pollSpotifyDownloads() {
  if (dlPollBusy) return;
  const active = [...spotifyDownloads.entries()].filter(([, d]) => isDlActive(d) && d.jobId);
  if (!active.length) {
    const stillStarting = [...spotifyDownloads.values()].some(d => isDlActive(d));
    if (!stillStarting && dlPollTimer) { clearInterval(dlPollTimer); dlPollTimer = null; }
    return;
  }
  dlPollBusy = true;
  let changed = false;
  const finished = [];
  try {
    for (const [trackId, d] of active) {
      let job = null;
      try { job = await dlApi.status(d.jobId); } catch { job = null; }
      if (!job) { spotifyDownloads.delete(trackId); changed = true; continue; }
      const before = `${d.status}|${Math.round(d.percent || 0)}|${d.error || ""}`;
      d.status = job.status;
      d.percent = job.percent || 0;
      d.error = job.error || "";
      if (`${d.status}|${Math.round(d.percent || 0)}|${d.error || ""}` !== before) changed = true;
      if (job.status === "done") {
        finished.push({ trackId, title: d.title || "Song", fileName: job.fileName || "" });
      } else if (job.status === "cancelled") {
        spotifyDownloads.delete(trackId);
        changed = true;
      } else if (job.status === "error") {
        toast(`Download failed: ${d.error || "unknown error"}`);
      }
    }
  } finally {
    dlPollBusy = false;
  }

  for (const f of finished) {
    spotifyDownloads.delete(f.trackId);
    changed = true;
    toast(`Downloaded “${f.title}” — adding it to your library`);
  }
  if (changed) renderSpotifyResults();
  if (finished.length) refreshLibraryAfterDownload();
}

async function refreshLibraryAfterDownload() {
  while (isScanning) await new Promise(r => setTimeout(r, 250));
  if (!musicFolder) return;
  await scan();
}

async function startSpotifyDownload(track) {
  if (!dlApi) { toast("Downloads are not available in this build"); return; }
  const existing = spotifyDownloads.get(track.id);
  if (isDlActive(existing)) return;
  if (!musicFolder) {
    toast("Choose a music folder first — downloads are saved there");
    return;
  }

  spotifyDownloads.set(track.id, { jobId: "", status: "starting", percent: 0, error: "", title: track.title });
  renderSpotifyResults();

  let res;
  try {
    res = await dlApi.start({
      title: track.title,
      artists: track.artists || [],
      album: track.album || "",
      folder: musicFolder
    });
  } catch (err) {
    res = { ok: false, error: String(err?.message || err) };
  }
  if (!res || !res.ok) {
    if (spotifyDownloads.get(track.id)?.status === "starting") spotifyDownloads.delete(track.id);
    toast((res && res.error) || "Couldn't start the download");
    renderSpotifyResults();
    return;
  }
  const entry = spotifyDownloads.get(track.id);
  if (!entry) {
    // The user cancelled while the job was being created.
    try { await dlApi.cancel(res.job.id); } catch {}
    return;
  }
  entry.jobId = res.job.id;
  entry.status = res.job.status || "downloading";
  entry.percent = res.job.percent || 0;
  ensureDlPolling();
  renderSpotifyResults();
}

async function cancelSpotifyDownload(track) {
  const d = spotifyDownloads.get(track.id);
  if (!d) return;
  spotifyDownloads.delete(track.id);
  renderSpotifyResults();
  if (d.jobId) {
    try { await dlApi.cancel(d.jobId); } catch {}
  }
  toast("Download cancelled");
}

/* ---------------------------- spotify: top-right menu ---------------------------- */

const SP_ICONS = {
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
  login: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>'
};

function spotifyMenuHTML() {
  const st = spotifyStatus;
  const item = (act, icon, label) => `<div class="ctx-item" data-sp="${act}" role="menuitem">${SP_ICONS[icon]}<span>${label}</span></div>`;
  const items = [item("search", "search", "Search Spotify…")];

  if (!spotify) {
    // nothing else to offer
  } else if (st.loggedIn) {
    items.push(item("import", "list", "Import a playlist…"));
    items.push('<div class="ctx-sep"></div>');
    items.push(item("logout", "logout", "Log out"));
    items.push(item("client-id", "key", "Change Client ID…"));
  } else if (st.hasClientId) {
    items.push(item("login", "login", "Log in with Spotify"));
    items.push(item("import", "list", "Import a playlist…"));
    items.push('<div class="ctx-sep"></div>');
    items.push(item("client-id", "key", "Change Client ID…"));
  } else {
    items.push(item("client-id", "key", "Set up Client ID…"));
  }

  return `<div class="sp-menu-head">
      <span class="sp-menu-logo">${SPOTIFY_LOGO_SVG}</span>
      <div class="sp-menu-title"><strong>Spotify</strong><small>${escapeHTML(spotifyStateLabel())}</small></div>
    </div>
    <div class="ctx-sep"></div>
    ${items.join("")}`;
}

function showSpotifyMenu() {
  const menu = $("contextMenu");
  const anchor = $("spotifyBtn");
  menu.innerHTML = spotifyMenuHTML();
  menu.setAttribute("role", "menu");
  menu.style.display = "block";
  menu.classList.add("open");
  menu.style.visibility = "hidden";
  menu.style.left = "0px";
  menu.style.top = "0px";
  const mr = menu.getBoundingClientRect();
  const ar = anchor ? anchor.getBoundingClientRect() : { right: window.innerWidth - 8, bottom: 56 };
  const x = Math.max(8, Math.min(ar.right - mr.width, window.innerWidth - mr.width - 8));
  const y = Math.max(8, Math.min(ar.bottom + 6, window.innerHeight - mr.height - 8));
  menu.style.left = x + "px";
  menu.style.top = y + "px";
  menu.style.visibility = "visible";
  if (anchor) anchor.setAttribute("aria-expanded", "true");

  menu.querySelectorAll(".ctx-item[data-sp]").forEach(el => {
    el.onclick = async () => {
      const act = el.dataset.sp;
      hideMenu();
      if (act === "search") await goToSpotifySearch();
      else if (act === "import") await openSpotifyModal();
      else if (act === "login") spotifyLoginModal("search");
      else if (act === "logout") {
        try { await spotify.logout(); } catch {}
        await refreshSpotifyStatus();
        stopSpotifyPreview();
        spotifyResults = []; spotifySubmitted = ""; spotifySearchState = "idle";
        toast("Logged out of Spotify");
        if (view === "spotify") render();
      } else if (act === "client-id") spotifyClientIdPrompt();
    };
  });
}

async function goToSpotifySearch() {
  view = "spotify";
  currentPlaylistId = null;
  await refreshSpotifyStatus();
  render();
  await afterSpotifyViewOpened(true);
}

async function toggleSpotifyMenu() {
  const menu = $("contextMenu");
  if (menu.style.display === "block" && menu.querySelector(".sp-menu-head")) { hideMenu(); return; }
  await refreshSpotifyStatus();
  showSpotifyMenu();
}

const spotifyBtn = $("spotifyBtn");
if (spotifyBtn) {
  spotifyBtn.onclick = (e) => {
    e.stopPropagation(); // don't let the document "click outside" handler close it right away
    toggleSpotifyMenu();
  };
}

/* ---------------------------- spotify: connect / import modals ---------------------------- */

async function openSpotifyModal() {
  if (!spotify) { toast("Spotify is not available in this build"); return; }
  await refreshSpotifyStatus();
  if (!spotifyStatus.hasClientId) return spotifyClientIdPrompt();
  if (!spotifyStatus.loggedIn) return spotifyLoginModal("picker");
  await showPlaylistPicker();
}

function spotifyLoginModal(next = "search") {
  openModal(`
    <h3>Connect to Spotify</h3>
    <p class="modal-sub">Client ID: <code>${escapeHTML(spotifyStatus.clientId)}</code></p>
    <p class="modal-sub">A Spotify window will open so you can log in and approve read-only access to your playlists. MeowLify never sees your password and never uploads your local files.</p>
    <div class="modal-actions">
      <button class="ghost" id="spChangeId">Change Client ID</button>
      <button class="primary" id="spLogin">Log in with Spotify</button>
    </div>
  `);
  $("spChangeId").onclick = () => spotifyClientIdPrompt();
  $("spLogin").onclick = async () => {
    const btn = $("spLogin");
    btn.textContent = "Waiting for Spotify…";
    btn.disabled = true;
    let res;
    try { res = await spotify.login(); } catch (err) { res = { ok: false, error: String(err?.message || err) }; }
    await refreshSpotifyStatus();
    if (!res || !res.ok) {
      toast((res && res.error) || "Login failed");
      const b = $("spLogin");
      if (b) { b.textContent = "Log in with Spotify"; b.disabled = false; }
      if (view === "spotify") render();
      return;
    }
    toast("Connected to Spotify");
    closeModal();
    if (!spotifyStatus.loggedIn) return;
    if (next === "picker") {
      if (view === "spotify") render();
      await showPlaylistPicker();
    } else {
      await goToSpotifySearch();
    }
  };
}

function spotifyClientIdPrompt() {
  openModal(`
    <h3>Spotify Client ID</h3>
    <p class="modal-sub">
      Create a free app at
      <a href="#" id="spDevLink" style="color:var(--accent)">developer.spotify.com/dashboard</a>,
      add redirect URI <code>${escapeHTML(spotifyRedirectUri())}</code>, then paste the Client ID below.
    </p>
    <input type="text" id="spIdInput" placeholder="e.g. 4a1b2c3d…" spellcheck="false" autocomplete="off" value="${escapeHTML(spotifyStatus.clientId || "")}">
    <div class="sp-err" id="spIdErr"></div>
    <div class="modal-actions">
      <button class="ghost" id="spIdCancel">Cancel</button>
      <button class="primary" id="spIdSave">Save</button>
    </div>
  `);
  const input = $("spIdInput");
  setTimeout(() => input.focus(), 20);
  input.onkeydown = (e) => { if (e.key === "Enter") $("spIdSave").click(); };
  $("spDevLink").onclick = (e) => { e.preventDefault(); openSpotifyLink(SPOTIFY_DEV_URL); };
  $("spIdCancel").onclick = closeModal;
  $("spIdSave").onclick = async () => {
    const id = input.value.trim();
    if (!CLIENT_ID_RE.test(id)) {
      $("spIdErr").textContent = "A Client ID is 32 letters and numbers — copy it from your Spotify app's settings.";
      input.focus();
      return;
    }
    if (!spotify) { toast("Spotify is not available in this build"); return; }
    await spotify.setClientId(id);
    await refreshSpotifyStatus();
    closeModal();
    toast("Client ID saved — now log in with Spotify");
    if (view === "spotify") render();
  };
}

/* ---------------------------- spotify: search page ---------------------------- */

async function afterSpotifyViewOpened(focusSearch = false) {
  if (!spotify) return;
  const before = JSON.stringify(spotifyStatus);
  await refreshSpotifyStatus();
  if (view !== "spotify") return;
  if (JSON.stringify(spotifyStatus) !== before) render();
  if (focusSearch && spotifyStatus.loggedIn) {
    const box = $("spSearchInput");
    if (box) box.focus();
  }
}

function fmtSpotifyDur(ms) {
  const sec = Math.round((ms || 0) / 1000);
  if (!sec) return "";
  return formatTime(sec);
}

function renderSpotifyPage() {
  if (!spotify) {
    content.innerHTML = `<div class="hero"><h1>Spotify</h1><p>Spotify support is not available in this build.</p></div>`;
    return;
  }

  const st = spotifyStatus;

  if (!st.hasClientId) {
    content.innerHTML = `
      <div class="sp-page">
        <div class="sp-hero">
          <div class="sp-hero-icon">${SPOTIFY_LOGO_SVG}</div>
          <div>
            <div class="eyebrow">Spotify</div>
            <h1>Connect your Spotify</h1>
            <p>Use your own Spotify app (free to create) to search Spotify from MeowLify and import your playlists.</p>
          </div>
        </div>
        <div class="sp-card">
          <div class="sp-step"><span class="sp-step-n">1</span><div>
            <h3>Create a Spotify app</h3>
            <p>Open the <a href="#" id="spDevLink">Spotify Developer Dashboard</a>, sign in, click <strong>Create app</strong>, and add this Redirect URI to it:</p>
            <div class="sp-copy-row"><code id="spRedirect">${escapeHTML(spotifyRedirectUri())}</code><button class="ghost sp-copy-btn" id="spCopyRedirect">Copy</button></div>
          </div></div>
          <div class="sp-step"><span class="sp-step-n">2</span><div>
            <h3>Paste the Client ID</h3>
            <p>Open your new app → <strong>Settings</strong> → copy the <strong>Client ID</strong> and paste it here.</p>
            <div class="sp-setup-row">
              <input type="text" id="spSetupId" placeholder="Client ID (32 letters and numbers)" spellcheck="false" autocomplete="off">
              <button class="primary" id="spSetupSave">Save Client ID</button>
            </div>
            <div class="sp-err" id="spSetupErr"></div>
          </div></div>
          <p class="sp-note">The Client ID is not a password — it is stored only on this PC. MeowLify never sees your Spotify password.</p>
        </div>
        <div class="sp-limits">
          <div><strong>What you can do here</strong><span>Search Spotify's catalogue, open any song in the Spotify app, import a playlist, and play a local copy of a song right here when you have one.</span></div>
          <div><strong>What Spotify doesn't allow</strong><span>Downloading songs through its API isn't permitted, and full-length Spotify playback can't run inside MeowLify — Premium listening happens in the Spotify app that “Open in Spotify” launches.</span></div>
        </div>
      </div>`;

    $("spDevLink").onclick = (e) => { e.preventDefault(); openSpotifyLink(SPOTIFY_DEV_URL); };
    $("spCopyRedirect").onclick = async () => {
      try { await navigator.clipboard.writeText(spotifyRedirectUri()); toast("Redirect URI copied"); }
      catch { toast("Copy failed — select it and copy manually"); }
    };
    const input = $("spSetupId");
    input.onkeydown = (e) => { if (e.key === "Enter") $("spSetupSave").click(); };
    $("spSetupSave").onclick = async () => {
      const id = input.value.trim();
      if (!CLIENT_ID_RE.test(id)) {
        $("spSetupErr").textContent = "A Client ID is 32 letters and numbers — copy it from your Spotify app's settings.";
        input.focus();
        return;
      }
      await spotify.setClientId(id);
      await refreshSpotifyStatus();
      toast("Client ID saved");
      render();
    };
    return;
  }

  if (!st.loggedIn) {
    content.innerHTML = `
      <div class="sp-page">
        <div class="sp-hero">
          <div class="sp-hero-icon">${SPOTIFY_LOGO_SVG}</div>
          <div>
            <div class="eyebrow">Spotify</div>
            <h1>Log in to Spotify</h1>
            <p>Your Client ID is saved. One more step: allow MeowLify to read your playlists and search Spotify for you.</p>
          </div>
        </div>
        <div class="sp-card sp-card-center">
          <div class="sp-login-row">
            <button class="primary" id="spPageLogin">Log in with Spotify</button>
            <button class="ghost" id="spPageChangeId">Change Client ID</button>
          </div>
          <p class="sp-note">Client ID: <code>${escapeHTML(st.clientId)}</code></p>
          <p class="sp-note">If Spotify shows a redirect-URI error, add <code>${escapeHTML(spotifyRedirectUri())}</code> to your app in the Spotify Developer Dashboard.</p>
        </div>
        <div class="sp-limits">
          <div><strong>What you can do here</strong><span>Search Spotify's catalogue, open any song in the Spotify app, import a playlist, and play a local copy of a song right here when you have one.</span></div>
          <div><strong>What Spotify doesn't allow</strong><span>Downloading songs through its API isn't permitted, and full-length Spotify playback can't run inside MeowLify — Premium listening happens in the Spotify app that “Open in Spotify” launches.</span></div>
        </div>
      </div>`;
    $("spPageLogin").onclick = () => spotifyLoginModal("search");
    $("spPageChangeId").onclick = () => spotifyClientIdPrompt();
    return;
  }

  // Logged in: search UI. Only the shell is rebuilt here; results live in #spResults.
  content.innerHTML = `
    <div class="sp-page">
      <div class="sp-hero sp-hero-compact">
        <div class="sp-hero-icon">${SPOTIFY_LOGO_SVG}</div>
        <div>
          <div class="eyebrow">Spotify · Connected</div>
          <h1>Search Spotify</h1>
          <p>Find any song or public playlist on Spotify. Press <strong>Open in Spotify</strong> to listen in the Spotify app (with your Premium), <strong>Download</strong> to save a song as an MP3 into your music folder, <strong>Play local</strong> when the song is already on your PC, or <strong>Import</strong> on a playlist to bring its songs that you own into MeowLify.</p>
        </div>
      </div>
      <form class="sp-search" id="spSearchForm" autocomplete="off">
        <span class="sp-search-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></span>
        <input id="spSearchInput" type="text" placeholder="${escapeHTML(spotifySearchPlaceholder())}" spellcheck="false" value="${escapeHTML(spotifyQuery)}">
        <button class="primary" id="spSearchGo" type="submit">Search</button>
      </form>
      <button type="button" class="sp-pl-toggle" id="spPlToggle" role="switch" aria-checked="${spotifyShowPlaylists ? "true" : "false"}" title="Include public playlists made by anyone on Spotify in search results">
        <span class="sp-pl-switch" aria-hidden="true"></span>
        <span>Show playlists in search results</span>
      </button>
      <div class="sp-results" id="spResults"></div>
    </div>`;

  const form = $("spSearchForm");
  const box = $("spSearchInput");
  box.oninput = () => { spotifyQuery = box.value; if (searchInput.value !== box.value) searchInput.value = ""; };
  form.onsubmit = (e) => {
    e.preventDefault();
    spotifyQuery = box.value.trim();
    doSpotifySearch(spotifyQuery);
  };
  $("spPlToggle").onclick = () => setSpotifyShowPlaylists(!spotifyShowPlaylists);

  renderSpotifyResults();
}

function spotifySearchPlaceholder() {
  return spotifyShowPlaylists
    ? "Search songs, artists, albums or playlists on Spotify…"
    : "Search songs, artists, albums on Spotify…";
}

// Turn the "Show playlists in search results" switch on/off. The choice is remembered,
// and the results on screen are refreshed so they match the new setting.
function setSpotifyShowPlaylists(on) {
  spotifyShowPlaylists = !!on;
  localStorage.setItem("meowlify-sp-playlists", spotifyShowPlaylists ? "1" : "0");
  const btn = $("spPlToggle");
  if (btn) btn.setAttribute("aria-checked", spotifyShowPlaylists ? "true" : "false");
  const box = $("spSearchInput");
  if (box) box.placeholder = spotifySearchPlaceholder();
  if (!spotifyShowPlaylists) { spotifyPlaylists = []; spotifyPlaylistsTotal = 0; }
  if (spotifySubmitted && spotifySearchState !== "loading") {
    // Re-run the current search (a finished or failed one) with the new setting.
    doSpotifySearch(spotifySubmitted);
  } else if (view === "spotify") {
    renderSpotifyResults();
  }
}

function spotifyResultsHTML() {
  const state = spotifySearchState;
  if (state === "loading") {
    return `<div class="sp-state"><span class="sp-spinner" aria-hidden="true"></span>Searching Spotify for “${escapeHTML(spotifySubmitted)}”…</div>`;
  }
  if (state === "error") {
    return `<div class="sp-state sp-state-error">
        <div><strong>Couldn't search Spotify</strong><div class="sp-state-detail">${escapeHTML(spotifySearchError)}</div></div>
        <button class="ghost" id="spRetry">Try again</button>
      </div>`;
  }
  if (state === "idle") {
    const what = spotifyShowPlaylists ? "song, artist, album or playlist" : "song, artist or album";
    const plNote = spotifyShowPlaylists
      ? " Playlists made by anyone on Spotify show up too, and you can import them into MeowLify."
      : "";
    return `<div class="sp-empty">
        <div class="sp-empty-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></div>
        <h3>Search Spotify</h3>
        <p>Type a ${what} above and press Enter. Songs open in the Spotify app, can be downloaded as an MP3 into your music folder, and any song you already have on your PC can play right here.${plNote}</p>
      </div>`;
  }
  if (state === "done" && !spotifyResults.length && !(spotifyShowPlaylists && spotifyPlaylists.length)) {
    const none = spotifyShowPlaylists ? "no songs or playlists" : "no songs";
    return `<div class="sp-empty"><h3>No results found</h3><p>Spotify had ${none} for “${escapeHTML(spotifySubmitted)}”. Try a different spelling or fewer words.</p></div>`;
  }

  if (state !== "done") return "";

  const rows = spotifyResults.map(t => {
    const local = matchAgainstLibrary(t, tracks);
    const artists = (t.artists || []).join(", ") || "Unknown artist";
    const art = t.image
      ? `<img src="${escapeHTML(t.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    const previewOn = previewId === t.id;
    const dl = spotifyDownloads.get(t.id);
    const dlActive = isDlActive(dl);
    const dlFailed = !!dl && dl.status === "error";
    const dlPct = Math.max(3, Math.min(100, Math.round((dl && dl.percent) || 0)));
    return `<div class="sp-row" data-id="${escapeHTML(t.id)}" data-title="${escapeHTML(t.title)}">
        <div class="sp-row-art">${art}</div>
        <div class="sp-row-main">
          <div class="sp-row-title">${escapeHTML(t.title)}</div>
          <div class="sp-row-sub">${escapeHTML(artists)}${t.album ? ` · <span>${escapeHTML(t.album)}</span>` : ""}</div>
          ${local ? `<div class="sp-in-lib"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>In your library — plays right here</div>` : ""}
          ${dlActive ? `<div class="sp-dl-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${dlPct}"><span style="width:${dlPct}%"></span></div>` : ""}
          ${dlFailed && !local ? `<div class="sp-dl-err">${escapeHTML(dl.error || "Download failed")}</div>` : ""}
        </div>
        <div class="sp-row-dur">${escapeHTML(fmtSpotifyDur(t.durationMs))}</div>
        <div class="sp-row-actions">
          ${local ? `<button class="sp-btn sp-btn-local" data-act="local" title="Play your local copy in MeowLify">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="7 4 20 12 7 20 7 4"/></svg>Play local</button>` : ""}
          ${!local ? (dlActive
            ? `<button class="sp-btn sp-btn-dl active" data-act="dl-cancel" title="Click to cancel the download">${escapeHTML(dlButtonLabel(dl))} · Cancel</button>`
            : `<button class="sp-btn sp-btn-dl${dlFailed ? " failed" : ""}" data-act="download" title="${dlFailed ? "Try downloading again" : "Download this song as an MP3 into your music folder (found on YouTube with yt-dlp)"}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>${dlFailed ? "Retry" : "Download"}</button>`) : ""}
          ${t.previewUrl ? `<button class="sp-btn${previewOn ? " on" : ""}" data-act="preview" title="Play a 30-second preview">${previewOn ? "Stop preview" : "Preview 30s"}</button>` : ""}
          <button class="sp-btn sp-btn-open" data-act="open" title="Listen in the Spotify app">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>Open in Spotify</button>
        </div>
      </div>`;
  }).join("");

  const count = spotifyTotal > spotifyResults.length
    ? `Top ${spotifyResults.length} of about ${spotifyTotal}`
    : `${spotifyResults.length} ${spotifyResults.length === 1 ? "song" : "songs"}`;

  const visiblePlaylists = spotifyShowPlaylists ? spotifyPlaylists : [];
  const plRows = visiblePlaylists.map(p => {
    const art = p.image
      ? `<img src="${escapeHTML(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    const meta = [p.owner ? `by ${p.owner}` : "", `${p.trackCount} ${p.trackCount === 1 ? "track" : "tracks"}`].filter(Boolean).join(" · ");
    return `<div class="sp-row sp-pl-row" data-pid="${escapeHTML(p.id)}" data-pname="${escapeHTML(p.name)}">
        <div class="sp-row-art sp-pl-art">${art}</div>
        <div class="sp-row-main">
          <div class="sp-row-title">${escapeHTML(p.name)}</div>
          <div class="sp-row-sub">${escapeHTML(meta)}</div>
        </div>
        <div class="sp-row-actions">
          <button class="sp-btn sp-btn-local" data-pact="import" title="Import this playlist: MeowLify matches its songs against your local library">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><polyline points="7 8 12 3 17 8"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>Import</button>
          <button class="sp-btn sp-btn-open" data-pact="open" title="Open this playlist in the Spotify app">Open in Spotify</button>
        </div>
      </div>`;
  }).join("");

  const plCount = spotifyPlaylistsTotal > visiblePlaylists.length
    ? `Top ${visiblePlaylists.length} of about ${spotifyPlaylistsTotal}`
    : `${visiblePlaylists.length} ${visiblePlaylists.length === 1 ? "playlist" : "playlists"}`;

  const playlistsHTML = visiblePlaylists.length
    ? `<div class="sp-results-head">
      <h2>Playlists for “${escapeHTML(spotifySubmitted)}”</h2>
      <span class="sp-results-count">${plCount} · from Spotify</span>
    </div>
    <div class="sp-rows">${plRows}</div>`
    : "";

  const songsHTML = spotifyResults.length
    ? `<div class="sp-results-head sp-results-head-songs">
      <h2>${visiblePlaylists.length ? "Songs" : `Results for “${escapeHTML(spotifySubmitted)}”`}</h2>
      <span class="sp-results-count">${count} · from Spotify</span>
    </div>
    <div class="sp-rows">${rows}</div>`
    : "";

  const footData = spotifyShowPlaylists ? "Song and playlist data" : "Song data";
  const footOpen = spotifyShowPlaylists
    ? `“Open in Spotify” launches the Spotify app where your Premium account can play the full track or playlist. “Import” matches a playlist's songs against your local library and creates a MeowLify playlist with the ones you have.`
    : `“Open in Spotify” launches the Spotify app where your Premium account can play the full track.`;
  return `${playlistsHTML}${songsHTML}
    <p class="sp-footnote">${footData} and artwork come from Spotify. ${footOpen} “Download” finds the song on YouTube with yt-dlp and saves an MP3 in your music folder — only download songs you have the right to.</p>`;
}

function renderSpotifyResults() {
  const host = $("spResults");
  if (!host) return;
  host.innerHTML = spotifyResultsHTML();

  const retry = $("spRetry");
  if (retry) retry.onclick = () => doSpotifySearch(spotifySubmitted);

  host.querySelectorAll(".sp-row [data-act]").forEach(btn => {
    btn.onclick = async () => {
      const row = btn.closest(".sp-row");
      const track = spotifyResults.find(t => t.id === row?.dataset.id);
      if (!track) return;
      const act = btn.dataset.act;

      if (act === "open") {
        await openSpotifyLink(track.url || `https://open.spotify.com/track/${encodeURIComponent(track.id)}`);
      } else if (act === "preview") {
        toggleSpotifyPreview(track);
      } else if (act === "local") {
        const local = matchAgainstLibrary(track, tracks);
        if (!local) { toast("That song is no longer in your library"); return; }
        stopSpotifyPreview();
        const idx = tracks.findIndex(x => x.id === local.id);
        if (idx >= 0) {
          playFromList(tracks, idx, "All songs");
          toast(`Playing your local copy of “${local.title}”`);
        }
      } else if (act === "download") {
        await startSpotifyDownload(track);
      } else if (act === "dl-cancel") {
        await cancelSpotifyDownload(track);
      }
    };
  });

  host.querySelectorAll(".sp-pl-row [data-pact]").forEach(btn => {
    btn.onclick = async () => {
      const row = btn.closest(".sp-pl-row");
      const pl = spotifyPlaylists.find(p => p.id === row?.dataset.pid);
      if (!pl) return;
      const act = btn.dataset.pact;
      if (act === "open") {
        await openSpotifyLink(pl.url || `https://open.spotify.com/playlist/${encodeURIComponent(pl.id)}`);
      } else if (act === "import") {
        importSpotifyPlaylist(pl.id, pl.name);
      }
    };
  });
}

async function doSpotifySearch(raw) {
  const q = String(raw ?? spotifyQuery ?? "").trim();
  spotifyQuery = q;
  const box = $("spSearchInput");
  if (box && box.value !== q) box.value = q;

  if (!q) {
    spotifySearchSeq++;
    spotifySubmitted = ""; spotifyResults = []; spotifyTotal = 0;
    spotifyPlaylists = []; spotifyPlaylistsTotal = 0;
    spotifySearchState = "idle"; spotifySearchError = "";
    renderSpotifyResults();
    return;
  }
  if (!spotify) return;

  const seq = ++spotifySearchSeq;
  spotifySubmitted = q;
  spotifyResults = [];
  spotifyTotal = 0;
  spotifyPlaylists = [];
  spotifyPlaylistsTotal = 0;
  spotifySearchError = "";
  spotifySearchState = "loading";
  stopSpotifyPreview();
  renderSpotifyResults();

  const includePlaylists = spotifyShowPlaylists;
  let res;
  try { res = await spotify.search(q, { includePlaylists }); }
  catch (err) { res = { ok: false, error: String(err?.message || err) }; }
  if (seq !== spotifySearchSeq) return; // a newer search replaced this one
  if (includePlaylists !== spotifyShowPlaylists) { doSpotifySearch(q); return; } // the toggle changed mid-search

  if (res && res.ok) {
    spotifyResults = Array.isArray(res.tracks) ? res.tracks : [];
    spotifyTotal = res.total || spotifyResults.length;
    spotifyPlaylists = includePlaylists && Array.isArray(res.playlists) ? res.playlists : [];
    spotifyPlaylistsTotal = spotifyPlaylists.length ? (res.playlistsTotal || spotifyPlaylists.length) : 0;
    spotifySearchState = "done";
    renderSpotifyResults();
    return;
  }

  spotifySearchError = humanSpotifyError(res && res.error);
  spotifySearchState = "error";
  renderSpotifyResults();

  if (res && res.loggedOut) {
    // Session expired or logged out elsewhere — show the login screen again.
    await refreshSpotifyStatus();
    if (view === "spotify") { spotifySearchState = "idle"; spotifySubmitted = ""; render(); }
  }
}

function humanSpotifyError(msg) {
  const m = String(msg || "Search failed");
  if (/session expired|not connected/i.test(m)) return "Your Spotify session has ended. Log in again from the menu.";
  if (/Spotify 401|Spotify 403/.test(m)) return "Spotify refused the request. Try logging out and logging in again.";
  if (/Spotify 429/.test(m)) return "Too many searches in a row — wait a few seconds and try again.";
  if (/Spotify 400/.test(m)) return "Spotify didn't accept this request. Try a different search or log in again.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network|Failed to fetch/i.test(m)) return "Couldn't reach Spotify. Check your internet connection and try again.";
  return m.length > 220 ? m.slice(0, 220) + "…" : m;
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
    $("spLogout2").onclick = async () => {
      try { await spotify.logout(); } catch {}
      await refreshSpotifyStatus();
      closeModal();
      if (view === "spotify") render();
    };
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

  const many = lists.length > 1;
  openModal(`
    <h3>Import a Spotify playlist</h3>
    <p class="modal-sub">MeowLify will match each track against your local library.</p>
    ${many ? `<input id="spListSearch" class="sp-picker-search" type="search" placeholder="Search your playlists..." aria-label="Search your playlists" spellcheck="false" autocomplete="off">
    <div class="sp-list-meta" id="spListCount"></div>` : ""}
    <div class="sp-list" id="spList"></div>
    <div class="modal-actions">
      <button class="ghost" id="spLogout">Log out</button>
      <button class="primary" id="spCancel">Cancel</button>
    </div>
  `);

  const renderPickerList = (raw) => {
    const host = $("spList");
    if (!host) return;
    const q = String(raw || "").trim();
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = words.length
      ? lists.filter(p => {
          const hay = `${p.name} ${p.owner || ""}`.toLowerCase();
          return words.every(w => hay.includes(w));
        })
      : lists;
    host.innerHTML = shown.length
      ? shown.map(p => `
        <div class="sp-item" data-id="${escapeHTML(p.id)}" data-name="${escapeHTML(p.name)}">
          <div class="sp-art">${p.image ? `<img src="${escapeHTML(p.image)}" alt="">` : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
          <div class="sp-info">
            <div class="sp-name">${escapeHTML(p.name)}</div>
            <div class="sp-sub">${p.trackCount} tracks · ${escapeHTML(p.owner)}</div>
          </div>
        </div>`).join("")
      : `<div class="sp-list-empty">No playlists match "${escapeHTML(q)}".</div>`;
    host.querySelectorAll(".sp-item").forEach(el => {
      el.onclick = () => importSpotifyPlaylist(el.dataset.id, el.dataset.name);
    });
    const countEl = $("spListCount");
    if (countEl) {
      countEl.textContent = words.length
        ? `${shown.length} of ${lists.length} playlists`
        : `${lists.length} playlists`;
    }
  };

  renderPickerList("");
  const pickerSearch = $("spListSearch");
  if (pickerSearch) {
    pickerSearch.oninput = () => renderPickerList(pickerSearch.value);
    pickerSearch.onkeydown = (e) => {
      if (e.key === "Escape" && pickerSearch.value) {
        e.preventDefault();
        e.stopPropagation();
        pickerSearch.value = "";
        renderPickerList("");
      }
    };
    pickerSearch.focus();
  }

  $("spCancel").onclick = closeModal;
  $("spLogout").onclick = async () => {
    try { await spotify.logout(); } catch {}
    await refreshSpotifyStatus();
    closeModal();
    toast("Logged out of Spotify");
    if (view === "spotify") render();
  };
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
    toast(`Imported ${matched.length} ${matched.length === 1 ? "track" : "tracks"} to "${pl.name}"`);
    currentPlaylistId = pl.id;
    view = "playlist";
    render();
  };
}

/* ---------------------------- boot ---------------------------- */

$("folderLabel").textContent = musicFolder || "No folder selected";
updateNav();
updateQueueToggle();
if (musicFolder) scan();
else render();
refreshSpotifyStatus();