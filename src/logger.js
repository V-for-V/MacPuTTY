// Log della sessione su file, come "Session > Logging" di PuTTY.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StringDecoder } = require('string_decoder');

const pad = (n) => String(n).padStart(2, '0');

// Segnaposto di PuTTY: &H host, &P porta, &Y anno, &M mese, &D giorno, &T ora, &&.
function expandName(pattern, cfg, now = new Date()) {
  const host = cfg.protocol === 'serial' ? path.basename(cfg.serialLine || 'serial') : cfg.host;
  const map = {
    H: host,
    P: String(cfg.port),
    Y: String(now.getFullYear()),
    M: pad(now.getMonth() + 1),
    D: pad(now.getDate()),
    T: pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()),
    '&': '&',
  };
  const name = pattern.replace(/&([HPYMDT&])/g, (_m, k) => map[k].replace(/[/:]/g, '_'));
  return path.resolve(name.replace(/^~(?=$|\/)/, os.homedir()));
}

// Rimuove sequenze di escape e caratteri di controllo, lasciando il testo leggibile.
const ANSI = /\x1b(?:\[[0-9;?<=>!]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[()*+][0-9A-Za-z]|[@-Z\\-_=>78])/g;

class SessionLogger {
  constructor(file, cfg, append) {
    this.file = file;
    this.type = cfg.logType;
    this.flush = cfg.logFlush;
    this.decoder = new StringDecoder('utf8');
    this.pending = '';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.fd = fs.openSync(file, append ? 'a' : 'w', 0o600);
    const d = new Date();
    const stamp = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    this.out(`=~=~=~=~=~=~=~=~=~=~=~= MacPuTTY log ${stamp} =~=~=~=~=~=~=~=~=~=~=~=\n`);
  }

  out(s) {
    if (this.fd == null) return;
    if (this.flush) return fs.writeSync(this.fd, s);
    this.buf = (this.buf || '') + s;
    if (!this.timer) this.timer = setTimeout(() => this.drain(), 500);
  }

  drain() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.buf && this.fd != null) fs.writeSync(this.fd, this.buf);
    this.buf = '';
  }

  data(chunk) {
    if (this.type === 'all') {
      return this.out(typeof chunk === 'string' ? chunk : this.decoder.write(Buffer.from(chunk)));
    }
    if (this.type !== 'printable') return;
    // Tiene da parte un'eventuale sequenza di escape spezzata fra due blocchi.
    let s = this.pending + (typeof chunk === 'string' ? chunk : this.decoder.write(Buffer.from(chunk)));
    const cut = s.lastIndexOf('\x1b');
    if (cut >= 0 && s.length - cut < 64 && !/[@-~]/.test(s.slice(cut + 2))) {
      this.pending = s.slice(cut);
      s = s.slice(0, cut);
    } else this.pending = '';
    // Un \r finale potrebbe essere seguito da \n nel blocco successivo.
    const crs = /\r+$/.exec(s);
    if (crs) {
      this.pending = crs[0] + this.pending;
      s = s.slice(0, crs.index);
    }
    s = s
      .replace(ANSI, '')
      .replace(/\r+\n/g, '\n')
      .replace(/[^\n]*\r(?!\n)/g, '') // ritorno carrello: la riga viene riscritta
      .replace(/[^\n\b]\x08/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    if (s) this.out(s);
  }

  event(msg) {
    if (this.type === 'events') this.out(msg + '\n');
  }

  close() {
    if (this.fd == null) return;
    this.drain();
    fs.closeSync(this.fd);
    this.fd = null;
  }
}

module.exports = { SessionLogger, expandName };
