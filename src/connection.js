// Motori di connessione: SSH, Telnet, Raw, Serial.
// Ogni connessione scambia dati con la finestra terminale tramite callback.
const net = require('net');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Client } = require('ssh2');
const store = require('./store');

class Connection {
  constructor(cfg, ui) {
    this.cfg = cfg;
    this.ui = ui; // { write(str), log(str), title(str), closed(info), hostKeyPrompt(info) => Promise<'accept'|'once'|'cancel'> }
    this.cols = cfg.cols;
    this.rows = cfg.rows;
    this.lineReader = null;
    this.alive = false;
    this.clean = false;
    this.localEcho = cfg.localEcho === 'on';
  }

  log(msg) {
    this.ui.log(msg);
  }

  // Lettura di una riga direttamente nel terminale (come "login as:" di PuTTY).
  prompt(text, echo) {
    this.ui.write(text);
    return new Promise((resolve, reject) => {
      this.lineReader = { buf: '', echo, resolve, reject };
    });
  }

  handleLineInput(data) {
    const r = this.lineReader;
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        this.lineReader = null;
        this.ui.write('\r\n');
        r.resolve(r.buf);
        return;
      } else if (ch === '\x7f' || ch === '\b') {
        if (r.buf.length) {
          r.buf = r.buf.slice(0, -1);
          if (r.echo) this.ui.write('\b \b');
        }
      } else if (ch === '\x03' || ch === '\x04') {
        this.lineReader = null;
        this.ui.write('\r\n');
        r.reject(new Error('Login annullato'));
        return;
      } else if (ch === '\x15') {
        if (r.echo) this.ui.write('\b \b'.repeat(r.buf.length));
        r.buf = '';
      } else if (ch >= ' ') {
        r.buf += ch;
        if (r.echo) this.ui.write(ch);
      }
    }
  }

  input(data) {
    if (this.lineReader) return this.handleLineInput(data);
    if (!this.alive) return;
    if (this.cfg.backspace === 'ctrlh') data = data.replace(/\x7f/g, '\b');
    if (this.localEcho) this.ui.write(data.replace(/\r/g, '\r\n'));
    this.send(data);
  }

  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.onResize?.(cols, rows);
  }

  finish(err) {
    if (this.finished) return;
    this.finished = true;
    this.alive = false;
    if (this.lineReader) {
      this.lineReader.reject(new Error('closed'));
      this.lineReader = null;
    }
    if (err) this.log(err.message || String(err));
    this.ui.closed({ clean: this.clean && !err, error: err ? err.message || String(err) : null });
  }

  close() {
    this.clean = true;
    this.destroy?.();
  }
}

// ---------------------------------------------------------------- SSH
class SshConnection extends Connection {
  async start() {
    const cfg = this.cfg;
    let username = cfg.username;
    if (!username) {
      try {
        username = await this.prompt('login as: ', true);
      } catch (e) {
        return this.finish(e);
      }
    }
    this.username = username;
    this.log(`Looking up host "${cfg.host}"`);
    this.log(`Connecting to ${cfg.host} port ${cfg.port}`);

    const conn = new Client();
    this.client = conn;
    this.destroy = () => conn.end();

    let keyData = null;
    if (cfg.keyFile) {
      try {
        keyData = fs.readFileSync(cfg.keyFile.replace(/^~/, os.homedir()));
        this.log(`Reading key file "${cfg.keyFile}"`);
      } catch (e) {
        this.ui.write(`Unable to load key file "${cfg.keyFile}" (${e.message})\r\n`);
      }
    }
    const agent = cfg.useAgent && process.env.SSH_AUTH_SOCK ? process.env.SSH_AUTH_SOCK : undefined;

    const tried = new Set();
    const nextAuth = async (methodsLeft, cb) => {
      const can = (m) => !methodsLeft || methodsLeft.includes(m);
      try {
        if (keyData && can('publickey') && !tried.has('publickey')) {
          tried.add('publickey');
          let passphrase;
          if (/ENCRYPTED|Encryption: (?!none)/.test(keyData.toString('latin1')) || isEncryptedOpenSsh(keyData)) {
            passphrase = await this.prompt('Passphrase for key: ', false);
          }
          this.ui.write(`Authenticating with public key "${cfg.keyFile.split('/').pop()}"\r\n`);
          return cb({ type: 'publickey', username, key: keyData, passphrase });
        }
        if (agent && can('publickey') && !tried.has('agent')) {
          tried.add('agent');
          this.log('Trying Pageant/agent key authentication');
          return cb({ type: 'agent', username, agent });
        }
        if (cfg.tryKeyboard && can('keyboard-interactive') && !tried.has('ki')) {
          tried.add('ki');
          return cb({
            type: 'keyboard-interactive',
            username,
            prompt: async (name, instructions, lang, prompts, finish) => {
              try {
                if (name) this.ui.write(name + '\r\n');
                if (instructions) this.ui.write(instructions + '\r\n');
                const answers = [];
                for (const p of prompts) {
                  let text = p.prompt;
                  if (/^password:\s*$/i.test(text)) text = `${username}@${cfg.host}'s password: `;
                  answers.push(await this.prompt(text, p.echo));
                }
                finish(answers);
              } catch {
                finish([]);
                conn.end();
              }
            },
          });
        }
        if (can('password')) {
          if ([...tried].some((t) => t.startsWith('pw'))) this.ui.write('Access denied\r\n');
          tried.add('pw' + tried.size);
          if (tried.size > 6) return cb(false);
          const pw = await this.prompt(`${username}@${cfg.host}'s password: `, false);
          return cb({ type: 'password', username, password: pw });
        }
        cb(false);
      } catch (e) {
        cb(false);
        this.finish(e);
      }
    };
    // ssh2 tratta qualsiasi valore restituito come metodo di auth: niente Promise.
    const authHandler = (methodsLeft, _partial, cb) => {
      nextAuth(methodsLeft, cb);
    };

    const id = `${cfg.host}:${cfg.port}`;
    const hostVerifier = (key, verify) => {
      const fp = 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      const keyType = key.slice(4, 4 + key.readUInt32BE(0)).toString();
      this.log(`Host key fingerprint is: ${keyType} ${fp}`);
      const known = store.getHostKey(id);
      if (known && known.fingerprint === fp) return verify(true);
      this.ui
        .hostKeyPrompt({ host: cfg.host, port: cfg.port, keyType, fingerprint: fp, changed: !!known, old: known?.fingerprint })
        .then((ans) => {
          if (ans === 'accept') store.setHostKey(id, { fingerprint: fp, keyType });
          verify(ans === 'accept' || ans === 'once');
        });
    };

    conn.on('banner', (msg) => this.ui.write(msg.replace(/\r?\n/g, '\r\n')));
    conn.on('handshake', (n) => this.log(`Initialised ${n.cs.cipher} cipher, ${n.kex} key exchange`));
    conn.on('ready', () => {
      this.log('Access granted');
      const pty = { term: cfg.termType, cols: this.cols, rows: this.rows };
      const opts = { pty };
      if (cfg.agentForwarding && agent) opts.agentForward = true;
      const onStream = (err, stream) => {
        if (err) return this.finish(err);
        this.log('Opened main channel');
        this.alive = true;
        this.ui.title(`${username}@${cfg.host}`);
        this.send = (d) => stream.write(d);
        this.onResize = (c, r) => stream.setWindow(r, c, 0, 0);
        stream.on('data', (d) => this.ui.write(d));
        stream.stderr.on('data', (d) => this.ui.write(d));
        stream.on('exit', (code) => {
          this.log(`Server sent command exit status ${code}`);
          if (code === 0) this.clean = true;
        });
        stream.on('close', () => {
          this.clean = true;
          conn.end();
        });
      };
      if (cfg.remoteCommand) conn.exec(cfg.remoteCommand, opts, onStream);
      else conn.shell(pty, cfg.agentForwarding && agent ? { agentForward: true } : {}, onStream);
      this.setupTunnels(conn);
    });
    conn.on('tcp connection', (info, accept) => this.handleRemoteForward(info, accept));
    conn.on('error', (e) => {
      if (e.level === 'client-authentication') this.finish(new Error('No supported authentication methods available'));
      else this.finish(e);
    });
    conn.on('close', () => this.finish());

    conn.connect({
      host: cfg.host,
      port: Number(cfg.port) || 22,
      username,
      authHandler,
      hostVerifier,
      agent,
      keepaliveInterval: cfg.keepalive > 0 ? cfg.keepalive * 1000 : 0,
      readyTimeout: 30000,
      compress: cfg.compression ? 'force' : false,
      tryKeyboard: cfg.tryKeyboard,
    });
  }

  setupTunnels(conn) {
    this.servers = [];
    this.remoteFwd = {};
    for (const t of this.cfg.tunnels || []) {
      const srcPort = Number(t.srcPort);
      if (t.type === 'L') {
        const [dh, dp] = splitHostPort(t.dest);
        const srv = net.createServer((sock) => {
          conn.forwardOut('127.0.0.1', sock.remotePort || 0, dh, dp, (err, ch) => {
            if (err) return sock.destroy();
            sock.pipe(ch).pipe(sock);
            ch.on('error', () => sock.destroy());
            sock.on('error', () => ch.close());
          });
        });
        srv.on('error', (e) => this.log(`Local port ${srcPort} forwarding failed: ${e.message}`));
        srv.listen(srcPort, '127.0.0.1', () => this.log(`Local port ${srcPort} forwarding to ${dh}:${dp}`));
        this.servers.push(srv);
      } else if (t.type === 'D') {
        const srv = net.createServer((sock) => socks5(sock, conn, this));
        srv.on('error', (e) => this.log(`Dynamic port ${srcPort} failed: ${e.message}`));
        srv.listen(srcPort, '127.0.0.1', () => this.log(`Local port ${srcPort} SOCKS dynamic forwarding`));
        this.servers.push(srv);
      } else if (t.type === 'R') {
        const [dh, dp] = splitHostPort(t.dest);
        this.remoteFwd[srcPort] = [dh, dp];
        conn.forwardIn('127.0.0.1', srcPort, (err) => {
          if (err) this.log(`Remote port ${srcPort} forwarding refused: ${err.message}`);
          else this.log(`Remote port ${srcPort} forwarding to ${dh}:${dp}`);
        });
      }
    }
    const end = this.destroy;
    this.destroy = () => {
      this.servers.forEach((s) => s.close());
      end();
    };
  }

  handleRemoteForward(info, accept) {
    const dest = this.remoteFwd[info.destPort];
    if (!dest) return;
    const ch = accept();
    const sock = net.connect(dest[1], dest[0], () => sock.pipe(ch).pipe(sock));
    sock.on('error', () => ch.close());
    ch.on('error', () => sock.destroy());
  }
}

function isEncryptedOpenSsh(buf) {
  const m = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END/.exec(buf.toString());
  if (!m) return false;
  const raw = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  // magic "openssh-key-v1\0" + string ciphername
  const len = raw.readUInt32BE(15);
  return raw.slice(19, 19 + len).toString() !== 'none';
}

function splitHostPort(s) {
  const i = String(s).lastIndexOf(':');
  return [s.slice(0, i) || 'localhost', Number(s.slice(i + 1))];
}

// Server SOCKS4/5 minimale per il forwarding dinamico (-D).
function socks5(sock, conn, owner) {
  sock.once('data', (hello) => {
    if (hello[0] === 4) {
      const port = hello.readUInt16BE(2);
      let host = `${hello[4]}.${hello[5]}.${hello[6]}.${hello[7]}`;
      const parts = hello.slice(8).toString('latin1').split('\0');
      if (hello[4] === 0 && hello[5] === 0 && hello[6] === 0) host = parts[1];
      return open(host, port, (ok) => sock.write(Buffer.from([0, ok ? 0x5a : 0x5b, 0, 0, 0, 0, 0, 0])));
    }
    if (hello[0] !== 5) return sock.destroy();
    sock.write(Buffer.from([5, 0]));
    sock.once('data', (req) => {
      let host, off;
      if (req[3] === 1) { host = [...req.slice(4, 8)].join('.'); off = 8; }
      else if (req[3] === 3) { host = req.slice(5, 5 + req[4]).toString(); off = 5 + req[4]; }
      else if (req[3] === 4) { host = req.slice(4, 20).toString('hex').match(/.{4}/g).join(':'); off = 20; }
      else return sock.destroy();
      const port = req.readUInt16BE(off);
      open(host, port, (ok) => sock.write(Buffer.from([5, ok ? 0 : 5, 0, 1, 0, 0, 0, 0, 0, 0])));
    });
  });
  sock.on('error', () => {});
  function open(host, port, reply) {
    conn.forwardOut('127.0.0.1', 0, host, port, (err, ch) => {
      reply(!err);
      if (err) return sock.end();
      owner.log(`Opening SOCKS connection to ${host}:${port}`);
      sock.pipe(ch).pipe(sock);
      ch.on('error', () => sock.destroy());
    });
  }
}

// ---------------------------------------------------------------- Telnet
const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_ECHO = 1, OPT_SGA = 3, OPT_TTYPE = 24, OPT_NAWS = 31;

class TelnetConnection extends Connection {
  start() {
    const cfg = this.cfg;
    this.log(`Connecting to ${cfg.host} port ${cfg.port}`);
    const sock = net.connect(Number(cfg.port) || 23, cfg.host);
    this.sock = sock;
    this.destroy = () => sock.destroy();
    this.state = 0;
    this.sb = [];
    this.naws = false;
    if (cfg.localEcho === 'auto') this.localEcho = true;
    if (cfg.keepalive > 0) sock.setKeepAlive(true, cfg.keepalive * 1000);

    sock.on('connect', () => {
      this.alive = true;
      this.log('Connected');
      this.ui.title(cfg.host);
      this.cmd(DO, OPT_SGA);
      this.cmd(WILL, OPT_NAWS);
      this.cmd(WILL, OPT_TTYPE);
    });
    sock.on('data', (d) => this.ui.write(this.parse(d)));
    sock.on('error', (e) => this.finish(e));
    sock.on('close', () => {
      this.clean = true;
      this.finish();
    });
    // In UTF-8 il byte 0xFF non compare mai, quindi non serve l'escape di IAC.
    this.send = (d) => sock.write(Buffer.from(d, 'utf8'));
    this.onResize = () => this.naws && this.sendNaws();
  }

  cmd(verb, opt) {
    this.sock.write(Buffer.from([IAC, verb, opt]));
  }

  sendNaws() {
    const b = Buffer.from([IAC, SB, OPT_NAWS, this.cols >> 8, this.cols & 255, this.rows >> 8, this.rows & 255, IAC, SE]);
    this.sock.write(b);
  }

  parse(buf) {
    const out = [];
    for (const c of buf) {
      switch (this.state) {
        case 0:
          if (c === IAC) this.state = 1;
          else out.push(c);
          break;
        case 1:
          if (c === IAC) { out.push(c); this.state = 0; }
          else if (c >= WILL && c <= DONT) { this.verb = c; this.state = 2; }
          else if (c === SB) { this.sb = []; this.state = 3; }
          else this.state = 0;
          break;
        case 2:
          this.negotiate(this.verb, c);
          this.state = 0;
          break;
        case 3:
          if (c === IAC) this.state = 4;
          else this.sb.push(c);
          break;
        case 4:
          if (c === SE) { this.subneg(this.sb); this.state = 0; }
          else { this.sb.push(c); this.state = 3; }
          break;
      }
    }
    return Buffer.from(out);
  }

  negotiate(verb, opt) {
    if (verb === DO) {
      if (opt === OPT_NAWS) { this.naws = true; this.sendNaws(); }
      else if (opt === OPT_TTYPE || opt === OPT_SGA) { /* già offerte */ }
      else this.cmd(WONT, opt);
    } else if (verb === WILL) {
      if (opt === OPT_ECHO) {
        this.cmd(DO, opt);
        if (this.cfg.localEcho === 'auto') this.localEcho = false;
      } else if (opt === OPT_SGA) { /* richiesta da noi */ }
      else this.cmd(DONT, opt);
    } else if (verb === WONT && opt === OPT_ECHO && this.cfg.localEcho === 'auto') {
      this.localEcho = true;
    }
  }

  subneg(sb) {
    if (sb[0] === OPT_TTYPE && sb[1] === 1) {
      const t = Buffer.from(this.cfg.termType.toUpperCase());
      this.sock.write(Buffer.concat([Buffer.from([IAC, SB, OPT_TTYPE, 0]), t, Buffer.from([IAC, SE])]));
    }
  }
}

// ---------------------------------------------------------------- Raw
class RawConnection extends Connection {
  start() {
    const cfg = this.cfg;
    this.log(`Connecting to ${cfg.host} port ${cfg.port}`);
    if (cfg.localEcho === 'auto') this.localEcho = true;
    const sock = net.connect(Number(cfg.port), cfg.host);
    this.destroy = () => sock.destroy();
    sock.on('connect', () => {
      this.alive = true;
      this.log('Connected');
      this.ui.title(cfg.host);
    });
    sock.on('data', (d) => this.ui.write(d));
    sock.on('error', (e) => this.finish(e));
    sock.on('close', () => { this.clean = true; this.finish(); });
    this.send = (d) => sock.write(d);
  }
}

// ---------------------------------------------------------------- Serial
class SerialConnection extends Connection {
  start() {
    const { SerialPort } = require('serialport');
    const cfg = this.cfg;
    if (cfg.localEcho === 'on') this.localEcho = true;
    this.log(`Opening serial device ${cfg.serialLine}`);
    const port = new SerialPort({
      path: cfg.serialLine,
      baudRate: Number(cfg.baudRate),
      dataBits: Number(cfg.dataBits),
      stopBits: Number(cfg.stopBits),
      parity: cfg.parity,
      xon: cfg.flowControl === 'xonxoff',
      xoff: cfg.flowControl === 'xonxoff',
      rtscts: cfg.flowControl === 'rtscts',
      autoOpen: false,
    });
    this.destroy = () => port.isOpen && port.close();
    port.open((err) => {
      if (err) return this.finish(err);
      this.alive = true;
      this.log(`Configuring baud rate ${cfg.baudRate}`);
      this.ui.title(`${cfg.serialLine} - ${cfg.baudRate}`);
    });
    port.on('data', (d) => this.ui.write(d));
    port.on('error', (e) => this.finish(e));
    port.on('close', () => { this.clean = true; this.finish(); });
    this.send = (d) => port.write(d);
  }
}

function create(cfg, ui) {
  const C = { ssh: SshConnection, telnet: TelnetConnection, raw: RawConnection, serial: SerialConnection }[cfg.protocol];
  return new C(cfg, ui);
}

module.exports = { create };
