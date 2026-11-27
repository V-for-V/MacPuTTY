const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const DEFAULT_PORTS = { ssh: 22, telnet: 23, raw: 0 };

let cfg = {};
let tunnels = [];
let sessions = [];

// ---------- Albero categorie
$$('#tree li').forEach((li) =>
  li.addEventListener('click', () => {
    $$('#tree li').forEach((x) => x.classList.toggle('sel', x === li));
    $$('section[data-panel]').forEach((s) => (s.hidden = s.dataset.panel !== li.dataset.p));
  })
);

// ---------- Binding dei campi
function radioNames() {
  return [...new Set($$('input[type=radio]').map((r) => r.name))].filter((n) => n !== 'tType');
}

function fill(c) {
  cfg = { ...c };
  $$('[data-key]').forEach((el) => {
    const v = c[el.dataset.key];
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v ?? '';
  });
  for (const n of radioNames()) {
    const r = $(`input[name=${n}][value="${c[n]}"]`);
    if (r) r.checked = true;
  }
  tunnels = (c.tunnels || []).map((t) => ({ ...t }));
  renderTunnels();
  updateProtocol();
  updatePreview();
}

function collect() {
  const out = { ...cfg };
  $$('[data-key]').forEach((el) => {
    const k = el.dataset.key;
    if (el.type === 'checkbox') out[k] = el.checked;
    else if (el.type === 'number') out[k] = el.value === '' ? 0 : Number(el.value);
    else out[k] = el.value;
  });
  for (const n of radioNames()) {
    const r = $(`input[name=${n}]:checked`);
    if (r) out[n] = r.value;
  }
  out.host = out.host.trim();
  out.tunnels = tunnels;
  return out;
}

// Campi duplicati (es. Serial line in Session e in Serial) restano sincronizzati.
$$('[data-key]').forEach((el) =>
  el.addEventListener('input', () => {
    $$(`[data-key="${el.dataset.key}"]`).forEach((o) => o !== el && (o.value = el.value));
    updatePreview();
  })
);

function updateProtocol(changed) {
  const p = $('input[name=protocol]:checked')?.value;
  document.body.classList.toggle('serial', p === 'serial');
  if (changed && p in DEFAULT_PORTS && DEFAULT_PORTS[p]) $('[data-key=port]').value = DEFAULT_PORTS[p];
}
$$('input[name=protocol]').forEach((r) => r.addEventListener('change', () => updateProtocol(true)));

function updatePreview() {
  const p = $('#colourPreview');
  const get = (k) => $(`[data-key=${k}]`).value;
  p.style.background = get('background');
  p.style.color = get('foreground');
  p.querySelector('b').style.background = get('cursorColor');
}

// ---------- Sessioni salvate
async function refreshSessions(select) {
  sessions = await api.listSessions();
  const list = $('#sessList');
  list.innerHTML = '';
  for (const n of ['Default Settings', ...sessions]) list.add(new Option(n, n));
  if (select) list.value = select;
}

async function loadSelected() {
  const n = $('#sessList').value;
  if (!n) return;
  fill(await api.loadSession(n));
  $('#sessName').value = n === 'Default Settings' ? '' : n;
}

$('#sessList').addEventListener('change', () => {
  $('#sessName').value = $('#sessList').value === 'Default Settings' ? '' : $('#sessList').value;
});
$('#sessList').addEventListener('dblclick', async () => {
  await loadSelected();
  openSession();
});
$('#load').addEventListener('click', loadSelected);
$('#save').addEventListener('click', async () => {
  const name = $('#sessName').value.trim() || $('#sessList').value;
  if (!name) return;
  await api.saveSession(name, collect());
  await refreshSessions(name);
  $('#sessName').value = name === 'Default Settings' ? '' : name;
});
$('#delete').addEventListener('click', async () => {
  const n = $('#sessList').value;
  if (!n || n === 'Default Settings') return;
  await api.deleteSession(n);
  await refreshSessions();
  $('#sessName').value = '';
});

// ---------- Tunnel
function renderTunnels() {
  const l = $('#tunnelList');
  l.innerHTML = '';
  tunnels.forEach((t, i) => l.add(new Option(`${t.type}${t.srcPort}\t${t.type === 'D' ? '' : t.dest}`, i)));
}
$('#tunnelAdd').addEventListener('click', () => {
  const type = $('input[name=tType]:checked').value;
  const srcPort = Number($('#tSrc').value);
  const dest = $('#tDest').value.trim();
  if (!srcPort || (type !== 'D' && !/:\d+$/.test(dest))) {
    $(type !== 'D' && srcPort ? '#tDest' : '#tSrc').focus();
    return;
  }
  tunnels.push({ type, srcPort, dest: type === 'D' ? '' : dest });
  $('#tSrc').value = '';
  $('#tDest').value = '';
  renderTunnels();
});
$('#tunnelRemove').addEventListener('click', () => {
  const i = $('#tunnelList').selectedIndex;
  if (i < 0) return;
  tunnels.splice(i, 1);
  renderTunnels();
});

// ---------- Logging
function updateLogPreview() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const host = $('#host').value.replace(/^.*@/, '') || 'host';
  const name = $('[data-key=logFile]').value.replace(/&([HPYMDT&])/g, (_m, k) => ({
    H: host, P: $('[data-key=port]').value, Y: d.getFullYear(), M: p(d.getMonth() + 1), D: p(d.getDate()),
    T: p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()), '&': '&',
  })[k]);
  $('#logPreview').textContent = 'Esempio: ' + name;
}
$('[data-key=logFile]').addEventListener('input', updateLogPreview);
$('#tree li[data-p=logging]').addEventListener('click', updateLogPreview);
$('#browseLog').addEventListener('click', async () => {
  const f = await api.pickLogFile($('[data-key=logFile]').value);
  if (f) {
    $('[data-key=logFile]').value = f;
    updateLogPreview();
  }
});

// ---------- Varie
$('#browseKey').addEventListener('click', async () => {
  const f = await api.pickKeyFile();
  if (f) $('[data-key=keyFile]').value = f;
});

function openSession() {
  const c = collect();
  if (c.protocol === 'serial' ? !c.serialLine : !c.host) {
    $('#tree li[data-p=session]').click();
    (c.protocol === 'serial' ? $('.serial-only [data-key=serialLine]') : $('#host')).focus();
    return;
  }
  if (c.protocol !== 'serial' && !c.port) c.port = DEFAULT_PORTS[c.protocol] || 22;
  // Supporto "utente@host" come in PuTTY
  const m = /^([^@]+)@(.+)$/.exec(c.host);
  if (m) [, c.username, c.host] = m;
  api.open(c);
}

$('#open').addEventListener('click', openSession);
$('#cancel').addEventListener('click', () => api.closeWindow());
$('#about').addEventListener('click', () => api.about());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && e.target.id !== 'sessName') openSession();
  if (e.key === 'Escape') api.closeWindow();
});

(async () => {
  const ports = await api.listSerial();
  ports.forEach((p) => $('#serialPorts').append(new Option('', p)));
  await refreshSessions();
  fill((await api.initialSettings()) || (await api.loadSession('Default Settings')));
  $('#host').focus();
})();
