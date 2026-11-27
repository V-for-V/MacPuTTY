// Persistenza di sessioni salvate e host key note (equivalente del registro di PuTTY).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  // Session
  protocol: 'ssh',
  host: '',
  port: 22,
  closeOnExit: 'clean', // always | never | clean
  // Logging
  logType: 'none', // none | printable | all | events
  logFile: '~/Documents/MacPuTTY Logs/&H-&Y&M&D-&T.log',
  logExisting: 'ask', // overwrite | append | ask
  logFlush: true,
  // Terminal
  autoWrap: true,
  localEcho: 'auto', // auto | on | off
  bell: 'visual', // none | visual | system
  // Keyboard
  backspace: 'del', // del (^?) | ctrlh (^H)
  // Window
  cols: 80,
  rows: 24,
  scrollback: 2000,
  title: '',
  // Appearance
  fontFamily: 'Menlo',
  fontSize: 13,
  cursorStyle: 'block', // block | underline | bar
  cursorBlink: false,
  // Colours
  foreground: '#bbbbbb',
  background: '#000000',
  cursorColor: '#00ff00',
  // Behaviour
  copyOnSelect: true,
  rightClickPaste: true,
  warnOnClose: true,
  // Connection
  keepalive: 0,
  termType: 'xterm-256color',
  username: '',
  // SSH
  compression: false,
  remoteCommand: '',
  // Auth
  keyFile: '',
  useAgent: true,
  agentForwarding: false,
  tryKeyboard: true,
  // Tunnels: [{ type: 'L'|'R'|'D', srcPort, dest }]
  tunnels: [],
  // Serial
  serialLine: '',
  baudRate: 9600,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  flowControl: 'xonxoff', // none | xonxoff | rtscts
};

function dataDir() {
  const d = app.getPath('userData');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), name), 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(name, data) {
  const file = path.join(dataDir(), name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

function listSessions() {
  const s = readJson('sessions.json', {});
  return Object.keys(s).filter((n) => n !== 'Default Settings').sort((a, b) => a.localeCompare(b));
}

function loadSession(name) {
  const s = readJson('sessions.json', {});
  const base = { ...DEFAULTS, ...(s['Default Settings'] || {}) };
  return name && name !== 'Default Settings' ? { ...base, ...(s[name] || {}) } : base;
}

function saveSession(name, cfg) {
  const s = readJson('sessions.json', {});
  s[name] = cfg;
  writeJson('sessions.json', s);
}

function deleteSession(name) {
  const s = readJson('sessions.json', {});
  delete s[name];
  writeJson('sessions.json', s);
}

function getHostKey(id) {
  return readJson('known_hosts.json', {})[id];
}

function setHostKey(id, entry) {
  const k = readJson('known_hosts.json', {});
  k[id] = entry;
  writeJson('known_hosts.json', k);
}

module.exports = { DEFAULTS, listSessions, loadSession, saveSession, deleteSession, getHostKey, setHostKey };
