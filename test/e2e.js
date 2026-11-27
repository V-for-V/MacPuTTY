// Test end-to-end dei motori di connessione contro server locali finti (eseguire con electron).
const { app } = require('electron');
const net = require('net');
const crypto = require('crypto');
const { Server, utils } = require('ssh2');
const path = require('path');
app.setPath('userData', path.join(require('os').tmpdir(), 'macputty-test'));
const { create } = require('../src/connection');
const { DEFAULTS } = require('../src/store');

const hostKey = utils.generateKeyPairSync('ed25519').private;

function sshServer(port) {
  return new Promise((res) => {
    const srv = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => {
        if (ctx.method === 'password' && ctx.username === 'mario' && ctx.password === 'segreta') return ctx.accept();
        if (ctx.method === 'keyboard-interactive') {
          return ctx.prompt([{ prompt: 'Password: ', echo: false }], (ans) => (ans[0] === 'segreta' ? ctx.accept() : ctx.reject()));
        }
        ctx.reject(['keyboard-interactive', 'password']);
      });
      client.on('ready', () => {
        client.on('tcpip', (accept, reject, info) => {
          const ch = accept();
          const s = net.connect(info.destPort, info.destIP, () => s.pipe(ch).pipe(s));
        });
        client.on('session', (accept) => {
          const s = accept();
          let pty;
          s.on('pty', (a, r, info) => { pty = info; a && a(); });
          s.on('window-change', (a, r, info) => { s._ch && s._ch.write(`RESIZE ${info.cols}x${info.rows}\r\n`); });
          s.on('shell', (acc) => {
            const ch = acc();
            s._ch = ch;
            ch.write(`Benvenuto! term=${pty.term} ${pty.cols}x${pty.rows}\r\n$ `);
            ch.on('data', (d) => {
              const t = d.toString();
              if (t.includes('exit')) { ch.exit(0); ch.end(); }
              else ch.write(`eco:${t}`);
            });
          });
        });
      });
    });
    srv.listen(port, '127.0.0.1', () => res(srv));
  });
}

function run(cfg, script) {
  return new Promise((resolve) => {
    let out = '', log = [];
    const conn = create({ ...DEFAULTS, ...cfg }, {
      write: (d) => { out += d.toString(); script(out, conn); },
      log: (m) => log.push(m),
      title: () => {},
      closed: (info) => resolve({ out, log, info }),
      hostKeyPrompt: async (i) => { log.push('HOSTKEY ' + i.fingerprint); return 'once'; },
    });
    conn.start();
    setTimeout(() => { conn.close(); }, 6000);
  });
}

app.whenReady().then(async () => {
  let ok = true;
  const check = (name, cond) => { console.log((cond ? 'OK   ' : 'FAIL ') + name); ok = ok && cond; };

  await sshServer(22999);
  // SSH: login as + password prompt nel terminale
  const steps = new Set();
  const r1 = await run({ protocol: 'ssh', host: '127.0.0.1', port: 22999, useAgent: false, tryKeyboard: false }, (out, c) => {
    const once = (k, f) => { if (!steps.has(k)) { steps.add(k); setTimeout(f, 10); } };
    if (out.endsWith('login as: ')) once('u', () => c.input('mario\r'));
    if (out.includes("mario@127.0.0.1's password: ")) once('p', () => c.input('segreta\r'));
    if (out.includes('$ ')) once('cmd', () => { c.input('ls'); c.resize(100, 30); });
    if (out.includes('RESIZE')) once('x', () => c.input('exit'));
  });
  check('SSH login as/password', r1.out.includes('Benvenuto! term=xterm-256color 80x24'));
  check('SSH input/eco', r1.out.includes('eco:ls'));
  check('SSH resize', r1.out.includes('RESIZE 100x30'));
  check('SSH password non visualizzata', !r1.out.includes('segreta'));
  check('SSH host key prompt', r1.log.some((l) => l.startsWith('HOSTKEY SHA256:')));
  check('SSH chiusura pulita', r1.info.clean === true);

  // SSH keyboard-interactive con username preimpostato
  const s2 = new Set();
  const r2 = await run({ protocol: 'ssh', host: '127.0.0.1', port: 22999, username: 'mario', useAgent: false }, (out, c) => {
    if (out.includes("password: ") && !s2.has('p')) { s2.add('p'); setTimeout(() => c.input('segreta\r'), 10); }
    if (out.includes('$ ') && !s2.has('e')) { s2.add('e'); setTimeout(() => c.input('exit'), 10); }
  });
  check('SSH keyboard-interactive', r2.out.includes('Benvenuto!'));

  // SSH tunnel locale
  const echo = net.createServer((s) => s.pipe(s)).listen(23111, '127.0.0.1');
  const s3 = new Set();
  let tunnelOk = false;
  await run({ protocol: 'ssh', host: '127.0.0.1', port: 22999, username: 'mario', useAgent: false, tryKeyboard: false,
    tunnels: [{ type: 'L', srcPort: 23112, dest: '127.0.0.1:23111' }] }, (out, c) => {
    if (out.includes('password: ') && !s3.has('p')) { s3.add('p'); setTimeout(() => c.input('segreta\r'), 10); }
    if (out.includes('$ ') && !s3.has('t')) {
      s3.add('t');
      setTimeout(() => {
        const sock = net.connect(23112, '127.0.0.1', () => sock.write('ciao-tunnel'));
        sock.on('data', (d) => { tunnelOk = d.toString() === 'ciao-tunnel'; sock.end(); c.input('exit'); });
        sock.on('error', () => c.input('exit'));
      }, 200);
    }
  });
  check('SSH local port forwarding', tunnelOk);
  // Nota: per -L il server ssh2 finto deve accettare 'tcpip' -> aggiunto sotto se fallisce

  // Telnet con negoziazione
  const tel = net.createServer((s) => {
    s.write(Buffer.from([255, 251, 1, 255, 251, 3, 255, 253, 31, 255, 253, 24]));
    s.write('login: ');
    let got = Buffer.alloc(0);
    s.on('data', (d) => {
      got = Buffer.concat([got, d]);
      const naws = got.indexOf(Buffer.from([255, 250, 31]));
      if (naws >= 0 && got.length >= naws + 9 && !s.n) { s.n = 1; s.write(`NAWS ${got.readUInt16BE(naws + 3)}x${got.readUInt16BE(naws + 5)}\r\n`); }
      if (got.includes('root\r')) { s.write('ok\r\n'); s.end(); }
    });
  }).listen(23222, '127.0.0.1');
  const r4 = await run({ protocol: 'telnet', host: '127.0.0.1', port: 23222 }, (out, c) => {
    if (out.includes('login: ') && !c.sent) { c.sent = 1; setTimeout(() => c.input('root\r'), 50); }
  });
  check('Telnet IAC filtrati', !r4.out.includes('\xff'));
  check('Telnet NAWS', r4.out.includes('NAWS 80x24'));
  check('Telnet echo remoto (no eco locale)', !r4.out.includes('root'));
  check('Telnet sessione', r4.out.includes('ok'));

  console.log(ok ? '\nTUTTI I TEST OK' : '\nCI SONO ERRORI');
  app.exit(ok ? 0 : 1);
});
