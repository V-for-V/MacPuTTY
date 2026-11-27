const { contextBridge, ipcRenderer } = require('electron');

const on = (ch) => (fn) => ipcRenderer.on(ch, (_e, ...a) => fn(...a));

contextBridge.exposeInMainWorld('api', {
  // Configurazione
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  loadSession: (n) => ipcRenderer.invoke('sessions:load', n),
  saveSession: (n, c) => ipcRenderer.invoke('sessions:save', n, c),
  deleteSession: (n) => ipcRenderer.invoke('sessions:delete', n),
  initialSettings: () => ipcRenderer.invoke('sessions:initial'),
  listSerial: () => ipcRenderer.invoke('serial:list'),
  pickKeyFile: () => ipcRenderer.invoke('dialog:keyfile'),
  open: (cfg) => ipcRenderer.invoke('session:open', cfg),
  closeWindow: () => ipcRenderer.invoke('app:close'),
  about: () => ipcRenderer.invoke('app:about'),

  // Terminale
  init: () => ipcRenderer.invoke('term:init'),
  start: (cols, rows) => ipcRenderer.send('term:start', cols, rows),
  input: (d) => ipcRenderer.send('term:input', d),
  resize: (c, r) => ipcRenderer.send('term:resize', c, r),
  menu: () => ipcRenderer.send('term:menu'),
  bell: () => ipcRenderer.send('term:bell'),
  eventLog: () => ipcRenderer.invoke('term:log'),
  saveText: (t) => ipcRenderer.invoke('term:savetext', t),
  pickLogFile: (p) => ipcRenderer.invoke('dialog:logfile', p),
  copy: (t) => ipcRenderer.send('clipboard:write', t),
  paste: () => ipcRenderer.invoke('clipboard:read'),
  onData: on('term:data'),
  onClosed: on('term:closed'),
  onAction: on('term:action'),
});
