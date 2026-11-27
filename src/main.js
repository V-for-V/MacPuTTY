const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell } = require('electron');
const path = require('path');
const store = require('./store');
const fs = require('fs');
const { create } = require('./connection');
const { SessionLogger, expandName } = require('./logger');

app.setName('MacPuTTY');

const terms = new Map(); // webContents.id -> { win, cfg, conn, log[] }

function createConfigWindow(initial) {
  const win = new BrowserWindow({
    width: 620,
    height: 560,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    title: 'MacPuTTY Configuration',
    backgroundColor: '#ececec',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.initial = initial || null;
  win.loadFile(path.join(__dirname, 'config', 'config.html'));
  return win;
}

function cellSize(cfg) {
  return { w: Math.ceil(cfg.fontSize * 0.602), h: Math.ceil(cfg.fontSize * 1.18) };
}

function createTerminalWindow(cfg) {
  const c = cellSize(cfg);
  const win = new BrowserWindow({
    width: Math.max(320, cfg.cols * c.w + 24),
    height: Math.max(200, cfg.rows * c.h + 40),
    title: windowTitle(cfg, cfg.title || cfg.host || cfg.serialLine),
    backgroundColor: cfg.background,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  const entry = { win, cfg, conn: null, log: [], alive: false };
  const id = win.webContents.id;
  terms.set(id, entry);
  win.loadFile(path.join(__dirname, 'terminal', 'terminal.html'));

  win.on('close', (e) => {
    if (entry.conn && entry.alive && cfg.warnOnClose && !entry.forceClose) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['OK', 'Annulla'],
        defaultId: 0,
        cancelId: 1,
        message: 'MacPuTTY Exit Confirmation',
        detail: 'Are you sure you want to close this session?',
      });
      if (r !== 0) return e.preventDefault();
    }
    entry.conn?.close();
    stopLogging(entry);
  });
  win.on('closed', () => {
    entry.conn?.close();
    stopLogging(entry);
    terms.delete(id);
  });
  return win;
}

function windowTitle(cfg, name) {
  return `${name} - MacPuTTY`;
}

function startConnection(entry) {
  const { win, cfg } = entry;
  const send = (ch, ...a) => !win.isDestroyed() && win.webContents.send(ch, ...a);
  const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
  entry.alive = false;
  entry.logger?.close();
  entry.logger = null;
  if (cfg.logType !== 'none') openLog(entry, cfg);
  const conn = create(cfg, {
    write: (d) => {
      entry.logger?.data(d);
      send('term:data', typeof d === 'string' ? d : new Uint8Array(d));
    },
    log: (m) => {
      entry.log.push(`${stamp()}\t${m}`);
      entry.logger?.event(m);
    },
    title: (t) => {
      entry.alive = true;
      if (!cfg.title && !win.isDestroyed()) win.setTitle(windowTitle(cfg, t));
    },
    closed: ({ clean, error }) => {
      entry.alive = false;
      entry.log.push(`${stamp()}\t${error ? 'Connection closed: ' + error : 'Session closed'}`);
      if (entry.conn !== conn) return;
      entry.logger?.close();
      entry.logger = null;
      if (win.isDestroyed()) return;
      win.setTitle('MacPuTTY (inactive)');
      send('term:closed', { clean, error });
      const shouldClose = cfg.closeOnExit === 'always' || (cfg.closeOnExit === 'clean' && clean);
      if (shouldClose) {
        entry.forceClose = true;
        win.close();
      } else if (!clean) {
        dialog.showMessageBox(win, {
          type: 'error',
          message: 'MacPuTTY Fatal Error',
          detail: error ? `Network error: ${error}` : 'Remote side unexpectedly closed network connection',
        });
      }
    },
    hostKeyPrompt: async (info) => {
      const detail = info.changed
        ? `WARNING - POTENTIAL SECURITY BREACH!\n\nThe host key does not match the one MacPuTTY has cached for this server (${info.host}). This means that either the server administrator has changed the host key, or you have actually connected to another computer pretending to be the server.\n\nThe new ${info.keyType} key fingerprint is:\n${info.fingerprint}\n\nOld fingerprint:\n${info.old}\n\nIf you were expecting this change and trust the new key, press "Accept" to update the cache and continue connecting.`
        : `The host key is not cached for this server:\n  ${info.host} (port ${info.port})\n\nYou have no guarantee that the server is the computer you think it is.\n\nThe server's ${info.keyType} key fingerprint is:\n  ${info.fingerprint}\n\nIf you trust this host, press "Accept" to add the key to MacPuTTY's cache and carry on connecting.\nIf you want to carry on connecting just once, without adding the key to the cache, press "Connect Once".\nIf you do not trust this host, press "Cancel" to abandon the connection.`;
      if (win.isDestroyed()) return 'cancel';
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Accept', 'Connect Once', 'Cancel'],
        defaultId: 2,
        cancelId: 2,
        message: 'MacPuTTY Security Alert',
        detail,
      });
      return ['accept', 'once', 'cancel'][r.response];
    },
  });
  entry.conn = conn;
  conn.start();
}

// Apre il file di log; chiede cosa fare se esiste già (come PuTTY).
function openLog(entry, cfg, fixedFile) {
  const file = fixedFile || expandName(cfg.logFile, cfg);
  let append = cfg.logExisting === 'append';
  if (!fixedFile && fs.existsSync(file) && cfg.logExisting === 'ask') {
    const r = dialog.showMessageBoxSync(entry.win, {
      type: 'question',
      buttons: ['Overwrite', 'Append', "Don't log"],
      defaultId: 1,
      cancelId: 2,
      message: 'MacPuTTY Log to File',
      detail: `The session log file "${file}" already exists.\n\nYou can overwrite it with a new session log, append your session log to the end of it, or disable session logging for this session.`,
    });
    if (r === 2) return;
    append = r === 1;
  }
  if (fixedFile) append = fs.existsSync(file);
  try {
    entry.logger = new SessionLogger(file, cfg, append);
    entry.logFile = file;
    entry.log.push(`${new Date().toISOString().replace('T', ' ').slice(0, 19)}\tSession log (${cfg.logType}) ${append ? 'appended to' : 'written to'} "${file}"`);
  } catch (e) {
    dialog.showMessageBox(entry.win, { type: 'error', message: 'MacPuTTY Log to File', detail: `Unable to open log file "${file}":\n${e.message}` });
  }
}

async function startLoggingNow(t) {
  const name = expandName(t.cfg.logFile || store.DEFAULTS.logFile, t.cfg);
  const r = await dialog.showSaveDialog(t.win, { title: 'Start session logging', defaultPath: name, buttonLabel: 'Start Logging' });
  if (r.canceled) return;
  const type = t.cfg.logType === 'none' ? 'printable' : t.cfg.logType;
  openLog(t, { ...t.cfg, logType: type }, r.filePath);
}

function stopLogging(t) {
  t.logger?.close();
  t.logger = null;
}

// ------------------------------------------------------------ IPC: config
ipcMain.handle('sessions:list', () => store.listSessions());
ipcMain.handle('sessions:load', (_e, name) => store.loadSession(name));
ipcMain.handle('sessions:save', (_e, name, cfg) => {
  store.saveSession(name, cfg);
  buildAppMenu();
});
ipcMain.handle('sessions:delete', (_e, name) => {
  store.deleteSession(name);
  buildAppMenu();
});
ipcMain.handle('sessions:initial', (e) => BrowserWindow.fromWebContents(e.sender)?.initial);
ipcMain.handle('serial:list', async () => {
  try {
    const { SerialPort } = require('serialport');
    return (await SerialPort.list()).map((p) => p.path);
  } catch {
    return [];
  }
});
ipcMain.handle('dialog:keyfile', async (e) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Select private key file',
    defaultPath: path.join(app.getPath('home'), '.ssh'),
    properties: ['openFile', 'showHiddenFiles'],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:logfile', async (e, current) => {
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Select session log file name',
    defaultPath: (current || store.DEFAULTS.logFile).replace(/^~(?=$|\/)/, app.getPath('home')),
  });
  if (r.canceled) return null;
  const home = app.getPath('home');
  return r.filePath.startsWith(home + '/') ? '~' + r.filePath.slice(home.length) : r.filePath;
});
ipcMain.handle('session:open', (e, cfg) => {
  createTerminalWindow({ ...store.DEFAULTS, ...cfg });
  BrowserWindow.fromWebContents(e.sender)?.close();
});
ipcMain.handle('app:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
ipcMain.handle('app:about', (e) => showAbout(BrowserWindow.fromWebContents(e.sender)));

// ------------------------------------------------------------ IPC: terminal
const entryOf = (e) => terms.get(e.sender.id);
ipcMain.handle('term:init', (e) => entryOf(e)?.cfg);
ipcMain.on('term:start', (e, cols, rows) => {
  const t = entryOf(e);
  if (!t) return;
  t.cfg.cols = cols;
  t.cfg.rows = rows;
  startConnection(t);
});
ipcMain.on('term:input', (e, d) => entryOf(e)?.conn?.input(d));
ipcMain.on('term:resize', (e, c, r) => entryOf(e)?.conn?.resize(c, r));
ipcMain.on('clipboard:write', (_e, text) => clipboard.writeText(text));
ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.handle('term:log', (e) => entryOf(e)?.log || []);
ipcMain.on('term:menu', (e) => {
  const t = entryOf(e);
  if (t) contextMenu(t).popup({ window: t.win });
});
ipcMain.handle('term:savetext', async (e, text) => {
  const t = entryOf(e);
  const r = await dialog.showSaveDialog(t.win, {
    title: 'Save scrollback to file',
    defaultPath: expandName(`~/Documents/MacPuTTY Logs/&H-scrollback-&Y&M&D-&T.txt`, t.cfg),
  });
  if (r.canceled) return;
  fs.mkdirSync(path.dirname(r.filePath), { recursive: true });
  fs.writeFileSync(r.filePath, text + '\n');
});
ipcMain.on('term:bell', (e) => shell.beep());

function restart(t) {
  if (t.alive) return;
  t.win.webContents.send('term:action', 'restarted');
  startConnection(t);
}

function sessionsSubmenu() {
  const names = store.listSessions();
  if (!names.length) return [{ label: '(nessuna)', enabled: false }];
  return names.map((n) => ({ label: n, click: () => createTerminalWindow(store.loadSession(n)) }));
}

function contextMenu(t) {
  const act = (a) => () => t.win.webContents.send('term:action', a);
  return Menu.buildFromTemplate([
    { label: 'Event Log', click: act('eventlog') },
    { type: 'separator' },
    { label: 'New Session...', click: () => createConfigWindow() },
    { label: 'Duplicate Session', click: () => createTerminalWindow({ ...t.cfg }) },
    { label: 'Saved Sessions', submenu: sessionsSubmenu() },
    { label: 'New Session with these Settings...', click: () => createConfigWindow(t.cfg) },
    { type: 'separator' },
    { label: 'Restart Session', enabled: !t.alive, click: () => restart(t) },
    { type: 'separator' },
    ...loggingItems(t),
    { type: 'separator' },
    { label: 'Copy', click: act('copy') },
    { label: 'Paste', click: act('paste') },
    { label: 'Copy All to Clipboard', click: act('copyall') },
    { label: 'Save Scrollback to File...', click: act('savetext') },
    { label: 'Clear Scrollback', click: act('clear') },
    { label: 'Reset Terminal', click: act('reset') },
    { type: 'separator' },
    { label: 'Full Screen', type: 'checkbox', checked: t.win.isFullScreen(), click: () => t.win.setFullScreen(!t.win.isFullScreen()) },
    { type: 'separator' },
    { label: 'About MacPuTTY', click: () => showAbout(t.win) },
  ]);
}

function loggingItems(t) {
  return [
    t.logger
      ? { label: 'Stop Logging', click: () => stopLogging(t) }
      : { label: 'Start Logging to File...', enabled: !!t.alive, click: () => startLoggingNow(t) },
    { label: 'Show Log File in Finder', enabled: !!t.logFile, click: () => shell.showItemInFolder(t.logFile) },
  ];
}

function showAbout(win) {
  dialog.showMessageBox(win, {
    type: 'info',
    message: 'MacPuTTY',
    detail: `Versione ${app.getVersion()}\n\nClient SSH, Telnet, Raw e Serial per macOS ispirato a PuTTY.\nElectron ${process.versions.electron} · xterm.js · ssh2`,
  });
}

function focusedTerm() {
  const w = BrowserWindow.getFocusedWindow();
  return w ? terms.get(w.webContents.id) : null;
}

function buildAppMenu() {
  const termAct = (a) => () => focusedTerm()?.win.webContents.send('term:action', a);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'MacPuTTY',
        submenu: [
          { label: 'About MacPuTTY', click: () => showAbout(BrowserWindow.getFocusedWindow()) },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'Session',
        submenu: [
          { label: 'New Session...', accelerator: 'CmdOrCtrl+N', click: () => createConfigWindow() },
          {
            label: 'Duplicate Session',
            accelerator: 'CmdOrCtrl+D',
            click: () => {
              const t = focusedTerm();
              if (t) createTerminalWindow({ ...t.cfg });
            },
          },
          { label: 'Saved Sessions', submenu: sessionsSubmenu() },
          {
            label: 'Restart Session',
            accelerator: 'CmdOrCtrl+R',
            click: () => {
              const t = focusedTerm();
              if (t) restart(t);
            },
          },
          { label: 'Event Log', accelerator: 'CmdOrCtrl+L', click: termAct('eventlog') },
          { type: 'separator' },
          {
            label: 'Start / Stop Logging',
            accelerator: 'CmdOrCtrl+Shift+L',
            click: () => {
              const t = focusedTerm();
              if (!t) return;
              if (t.logger) stopLogging(t);
              else if (t.alive) startLoggingNow(t);
            },
          },
          { label: 'Save Scrollback to File...', accelerator: 'CmdOrCtrl+S', click: termAct('savetext') },
          { label: 'Open Logs Folder', click: () => {
            const d = path.join(app.getPath('documents'), 'MacPuTTY Logs');
            fs.mkdirSync(d, { recursive: true });
            shell.openPath(d);
          } },
          { type: 'separator' },
          { role: 'close' },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: (_m, w) => sendOrRole(w, 'copy') },
          { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: (_m, w) => sendOrRole(w, 'paste') },
          { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: (_m, w) => sendOrRole(w, 'selectAll') },
          { type: 'separator' },
          { label: 'Copy All to Clipboard', click: termAct('copyall') },
          { label: 'Clear Scrollback', accelerator: 'CmdOrCtrl+K', click: termAct('clear') },
          { label: 'Reset Terminal', click: termAct('reset') },
        ],
      },
      {
        label: 'View',
        submenu: [
          { label: 'Bigger Font', accelerator: 'CmdOrCtrl+=', click: termAct('fontup') },
          { label: 'Smaller Font', accelerator: 'CmdOrCtrl+-', click: termAct('fontdown') },
          { label: 'Default Font Size', accelerator: 'CmdOrCtrl+0', click: termAct('fontreset') },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools', visible: !app.isPackaged },
        ],
      },
      { role: 'windowMenu' },
    ])
  );
}

// Nei terminali Copy/Paste passano per xterm; nelle altre finestre usano il comportamento standard.
function sendOrRole(win, action) {
  if (!win) return;
  if (terms.has(win.webContents.id)) return win.webContents.send('term:action', action);
  ({ copy: () => win.webContents.copy(), paste: () => win.webContents.paste(), selectAll: () => win.webContents.selectAll() })[action]();
}

app.whenReady().then(() => {
  buildAppMenu();
  createConfigWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createConfigWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
