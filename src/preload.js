const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("meowlify", {
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  scanFolder: (folder) => ipcRenderer.invoke("scan-folder", folder),
  clearCache: () => ipcRenderer.invoke("clear-cache"),
  updatePresence: (payload) => ipcRenderer.send("presence-update", payload),
  spotify: {
    status: () => ipcRenderer.invoke("spotify-status"),
    setClientId: (id) => ipcRenderer.invoke("spotify-set-client-id", id),
    login: () => ipcRenderer.invoke("spotify-login"),
    logout: () => ipcRenderer.invoke("spotify-logout"),
    playlists: () => ipcRenderer.invoke("spotify-playlists"),
    playlistTracks: (playlistId) => ipcRenderer.invoke("spotify-playlist-tracks", playlistId),
    search: (query, opts) => ipcRenderer.invoke("spotify-search", query, opts),
    openExternal: (url) => ipcRenderer.invoke("spotify-open-external", url)
  },
  downloads: {
    tools: () => ipcRenderer.invoke("download-tools"),
    start: (payload) => ipcRenderer.invoke("download-start", payload),
    status: (id) => ipcRenderer.invoke("download-status", id),
    cancel: (id) => ipcRenderer.invoke("download-cancel", id)
  },
  onScanProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on("scan-progress", listener);
    return () => ipcRenderer.removeListener("scan-progress", listener);
  }
});
