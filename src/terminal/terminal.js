(async () => {
  const cfg = await api.init();
  const baseFont = cfg.fontSize;
  document.title = `${cfg.title || cfg.host || cfg.serialLine} - MacPuTTY`;
  document.documentElement.style.setProperty('--term-bg', cfg.background);

  const term = new Terminal({
    fontFamily: `"${cfg.fontFamily}", Menlo, monospace`,
    fontSize: cfg.fontSize,
    cursorStyle: cfg.cursorStyle,
    cursorBlink: cfg.cursorBlink,
    scrollback: cfg.scrollback,
    // Option resta libero per i caratteri della tastiera italiana (@, #, [, ]...)
    macOptionIsMeta: false,
    macOptionClickForcesSelection: true,
    rightClickSelectsWord: false,
    theme: {
      background: cfg.background,
      foreground: cfg.foreground,
      cursor: cfg.cursorColor,
      cursorAccent: cfg.background,
      selectionBackground: 'rgba(120, 140, 200, 0.45)',
    },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon());
  term.open(document.getElementById('term'));
  if (!cfg.autoWrap) term.write('\x1b[?7l');
  fit.fit();
  term.focus();

  term.onData((d) => api.input(d));
  term.onResize(({ cols, rows }) => api.resize(cols, rows));
  term.onTitleChange((t) => t && (document.title = t));
  term.onBell(() => {
    if (cfg.bell === 'system') api.bell();
    else if (cfg.bell === 'visual') {
      document.body.classList.remove('flash');
      void document.body.offsetWidth;
      document.body.classList.add('flash');
    }
  });
  term.onSelectionChange(() => {
    if (cfg.copyOnSelect && term.hasSelection()) api.copy(term.getSelection());
  });

  new ResizeObserver(() => fit.fit()).observe(document.getElementById('term'));

  const paste = async () => {
    const t = await api.paste();
    if (t) term.paste(t);
    term.focus();
  };

  // Come PuTTY: tasto destro incolla, Ctrl+clic (o tasto destro se disattivato) apre il menu.
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (cfg.rightClickPaste && !e.ctrlKey) paste();
    else api.menu();
  });
  document.addEventListener('auxclick', (e) => e.button === 1 && paste());

  const setFont = (s) => {
    term.options.fontSize = Math.max(6, Math.min(48, s));
    fit.fit();
  };

  const logEl = document.getElementById('log');
  const showLog = async () => {
    document.getElementById('logText').textContent = (await api.eventLog()).join('\n');
    logEl.hidden = false;
  };
  document.getElementById('logClose').onclick = () => {
    logEl.hidden = true;
    term.focus();
  };
  document.getElementById('logCopy').onclick = () => api.copy(document.getElementById('logText').textContent);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && !logEl.hidden && document.getElementById('logClose').click());

  const allText = () => {
    const b = term.buffer.active;
    const lines = [];
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      const t = l?.translateToString(true) ?? '';
      // Le righe andate a capo automaticamente vengono riunite
      if (l?.isWrapped && lines.length) lines[lines.length - 1] += t;
      else lines.push(t);
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  };

  api.onAction((a) => {
    switch (a) {
      case 'copy':
        if (!logEl.hidden) document.execCommand('copy');
        else if (term.hasSelection()) api.copy(term.getSelection());
        break;
      case 'paste': return paste();
      case 'selectAll': return term.selectAll();
      case 'copyall': return api.copy(allText());
      case 'savetext': return api.saveText(allText());
      case 'clear': return term.clear();
      case 'reset': return term.reset();
      case 'fontup': return setFont(term.options.fontSize + 1);
      case 'fontdown': return setFont(term.options.fontSize - 1);
      case 'fontreset': return setFont(baseFont);
      case 'eventlog': return showLog();
      case 'restarted':
        term.write('\r\n');
        term.focus();
        break;
    }
  });

  api.onData((d) => term.write(d));

  api.start(term.cols, term.rows);
})();
