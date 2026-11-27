// Avvia l'app reale, apre una sessione verso un server SSH finto e cattura le finestre.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { Server, utils } = require('ssh2');
app.setPath('userData', path.join(require('os').tmpdir(), 'macputty-shot'));
require('../src/main.js');
const out = process.argv[process.argv.length - 1];
const key = utils.generateKeyPairSync('ed25519').private;
const blob = utils.parseKey(key).getPublicSSH();
const fp = 'SHA256:' + require('crypto').createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
fs.mkdirSync(app.getPath('userData'), { recursive: true });
fs.writeFileSync(path.join(app.getPath('userData'), 'known_hosts.json'), JSON.stringify({ '127.0.0.1:22998': { fingerprint: fp } }));
const srv = new Server({ hostKeys: [key] }, (c) => {
  c.on('authentication', (ctx) => (ctx.method === 'password' && ctx.password === 'x' ? ctx.accept() : ctx.reject(['password'])));
  c.on('ready', () => c.on('session', (acc) => {
    const s = acc();
    s.on('pty', (a) => a());
    s.on('shell', (a) => {
      const ch = a();
      ch.write('Linux demo 6.8.0 x86_64\r\n\r\nLast login: Mon Oct 13 15:20:01 2026\r\n\x1b[1;32mmario@demo\x1b[0m:\x1b[1;34m~\x1b[0m$ ls --color\r\n\x1b[1;34mDocumenti\x1b[0m  \x1b[1;32mscript.sh\x1b[0m  note.txt\r\n\x1b[1;32mmario@demo\x1b[0m:\x1b[1;34m~\x1b[0m$ ');
      ch.on('data', (d) => ch.write(d.toString() === '\r' ? '\r\nciao\r\n\x1b[1;32mmario@demo\x1b[0m:~$ ' : d));
    });
  }));
}).listen(22998, '127.0.0.1');
const snap = async (w, name) => fs.writeFileSync(path.join(out, name), (await w.webContents.capturePage()).toPNG());
app.whenReady().then(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  const cfgWin = BrowserWindow.getAllWindows()[0];
  await snap(cfgWin, 'config.png');
  await cfgWin.webContents.executeJavaScript(`document.querySelector('#tree li[data-p=tunnels]').click()`);
  await snap(cfgWin, 'tunnels.png');
  await cfgWin.webContents.executeJavaScript(`
    document.querySelector('#host').value='mario@127.0.0.1';
    document.querySelector('#tree li[data-p=logging]').click();
    document.querySelector('input[name=logType][value=printable]').checked = true;
    document.querySelector('[data-key=logFile]').value = '${out}/&H-&Y&M&D.log';
    document.querySelector('[data-key=logFile]').dispatchEvent(new Event('input'));`);
  await snap(cfgWin, 'logging.png');
  await cfgWin.webContents.executeJavaScript(`
    document.querySelector('#tree li[data-p=session]').click();
    document.querySelector('#host').value='mario@127.0.0.1';
    document.querySelector('[data-key=port]').value='22998';
    document.querySelector('#open').click();`);
  await new Promise((r) => setTimeout(r, 1500));
  const t = BrowserWindow.getAllWindows()[0];
  await snap(t, 'term-password.png');
  await t.webContents.executeJavaScript(`api.input('x\\r')`);
  await new Promise((r) => setTimeout(r, 1000));
  console.log('TITLE', t.getTitle());
  await snap(t, 'term.png');
  await t.webContents.executeJavaScript(`api.input('echo ciao')`);
  await t.webContents.executeJavaScript(`api.input('\\r')`);
  await new Promise((r) => setTimeout(r, 500));
  t.destroy();
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(out, 'done'), '');
  app.exit(0);
});
