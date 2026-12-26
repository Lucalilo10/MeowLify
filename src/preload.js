const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("meowlify", {
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  scanFolder: (folder) => ipcRenderer.invoke("scan-folder", folder),
  clearCache: () => ipcRenderer.invoke("clear-cache"),
  updatePresence: (payload) => ipcRenderer.send("presence-update", payload),
  onScanProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on("scan-progress", listener);
    return () => ipcRenderer.removeListener("scan-progress", listener);
  }
});
