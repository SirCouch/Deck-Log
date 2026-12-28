// The only bridge between the page and the computer: a handful of named requests, no general file or shell access.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('decklogDesktop', {
  state: () => ipcRenderer.invoke('desk:state'),
  chooseFolder: () => ipcRenderer.invoke('desk:chooseFolder'),
  setAuto: on => ipcRenderer.invoke('desk:setAuto', !!on),
  listReplays: () => ipcRenderer.invoke('desk:list'),
  readReplay: rel => ipcRenderer.invoke('desk:read', String(rel)),
  refreshExpected: () => ipcRenderer.invoke('desk:expected'),
  onNewReplay: fn => { ipcRenderer.on('replays:new', (event, entry) => fn(entry)); },
  arena: () => ipcRenderer.invoke('desk:arena'),
  backup: {          // the copy of what is stored, record by record (src/main/backup.js)
    list: times => ipcRenderer.invoke('desk:backup', 'list', !!times),
    read: key => ipcRenderer.invoke('desk:backup', 'read', String(key)),
    put: (key, text, n) => ipcRenderer.invoke('desk:backup', 'put', String(key), String(text), Number(n) || 0),
    drop: key => ipcRenderer.invoke('desk:backup', 'drop', String(key)),
    clear: keep => ipcRenderer.invoke('desk:backup', 'clear', Array.isArray(keep) ? keep.map(String) : []),
  },
  onArena: fn => { ipcRenderer.on('arena:change', (event, arena) => fn(arena)); },
});
