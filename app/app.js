(() => {
'use strict';
const ORIGIN = location.origin, CLIENT = ORIGIN + '/', REDIRECT = ORIGIN + location.pathname;
const LS = 'ahome_tokens';
/* Icon-Adressen versionieren: HA liefert /local/ mit 31 Tagen Cache aus, und index.html bleibt bewusst fest.
   Ohne neue Adresse nähme iOS beim „Zum Home-Bildschirm“ womöglich das alte Icon aus dem Cache. Bei Icon-Wechsel hochzählen. */
const ICON_REV = 'c1';
document.querySelector('link[rel=apple-touch-icon]')?.setAttribute('href', 'icon-180.png?r=' + ICON_REV);
document.querySelector('link[rel=manifest]')?.setAttribute('href', 'manifest.webmanifest?r=' + ICON_REV);
const app = document.getElementById('app'), overlay = document.getElementById('overlay'), scroller = document.getElementById('scroller');
/* Knopfzeile liegt außerhalb des Scrollbereichs (der hat oben eine weiche Maske, die sie sonst mit ausblenden würde) */
const nav = document.createElement('div'); document.body.insertBefore(nav, overlay);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const svg = (n, c = '') => `<svg class="ic ${c}" viewBox="0 0 24 24"><path d="${ICONS[n] || ICONS['help-circle']}"/></svg>`;
const fmt = (v, d = 1) => Number(v).toLocaleString('de-DE', { maximumFractionDigits: d });

/* ---------- Anmeldung (HA-OAuth) ---------- */
async function tokenReq(p) {
  const r = await fetch(ORIGIN + '/auth/token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT, ...p }) });
  if (!r.ok) { const e = new Error('token ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
const saveTokens = t => localStorage.setItem(LS, JSON.stringify(t));
function startLogin() {
  const state = btoa(JSON.stringify({ r: Math.random() }));
  location.href = `${ORIGIN}/auth/authorize?response_type=code&client_id=${encodeURIComponent(CLIENT)}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=${encodeURIComponent(state)}`;
  return new Promise(() => {});
}
async function accessToken() {
  let t = JSON.parse(localStorage.getItem(LS) || 'null');
  if (!t) return startLogin();
  if (t.expires < Date.now() + 30000) {
    try {
      const n = await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
      t = { ...t, access_token: n.access_token, expires: Date.now() + n.expires_in * 1000 }; saveTokens(t);
    } catch (e) {
      if (e.status === 400 || e.status === 401) { localStorage.removeItem(LS); return startLogin(); }
      throw e;
    }
  }
  return t.access_token;
}
async function handleCallback() {
  const code = new URLSearchParams(location.search).get('code');
  if (!code) return;
  const n = await tokenReq({ grant_type: 'authorization_code', code });
  saveTokens({ access_token: n.access_token, refresh_token: n.refresh_token, expires: Date.now() + n.expires_in * 1000 });
  history.replaceState(null, '', location.pathname + location.hash);
}

/* ---------- WebSocket ---------- */
let ws, nextId = 1, pending = new Map(), states = {}, firstLoad, firstLoadDone, retryTimer, pingTimer;
firstLoad = new Promise(r => firstLoadDone = r);
const send = msg => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, ...msg })); });
const call = (domain, service, data = {}, entity) => window.__DEMO ? window.__DEMO.call(domain, service, data, entity, states, schedule) :
  send({ type: 'call_service', domain, service, service_data: data, ...(entity ? { target: { entity_id: entity } } : {}) }).catch(console.error);
/* Meldung erst nach 4 s ohne Verbindung: beim Öffnen der App aus dem Hintergrund ist die alte Verbindung tot und
   wird sofort neu aufgebaut; das dauert ~1 s und soll keine Fehlermeldung zeigen */
let bannerTimer;
function banner(show) {
  const b = document.querySelector('.banner');
  if (!show) { clearTimeout(bannerTimer); bannerTimer = null; if (b) b.remove(); return; }
  if (!b && !bannerTimer) bannerTimer = setTimeout(() => { bannerTimer = null; document.body.appendChild(el('div', 'banner', 'Keine Verbindung zu Home Assistant')); }, 4000);
}
async function loadStates() {
  const [list, areas, devices, entities] = await Promise.all(['get_states', 'config/area_registry/list',
    'config/device_registry/list', 'config/entity_registry/list_for_display'].map(type => send({ type })));
  states = {}; list.forEach(s => states[s.entity_id] = s);
  const changed = await updateLayout({ areas, devices, entities: entities.entities });
  firstLoadDone(); schedule(); loadPrefs(); loadBg();
  if (rendered) loadAccess().then(ch => { if ((ch || changed) && !editing) renderKeep(); });
}
/* Neue/geänderte Geräte, Räume oder Entitäten: kurz warten (HA meldet viele Änderungen am Stück), dann neu laden */
let reloadTimer;
const reloadSoon = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => loadStates().catch(console.error), 3000); };
async function connect() {
  clearTimeout(retryTimer);
  let tok;
  try { tok = await accessToken(); } catch (e) { retryTimer = setTimeout(connect, 3000); return; }
  const sock = ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/websocket');
  sock.onmessage = async ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'auth_required') sock.send(JSON.stringify({ type: 'auth', access_token: tok }));
    else if (m.type === 'auth_invalid') { localStorage.removeItem(LS); startLogin(); }
    else if (m.type === 'auth_ok') {
      pending.clear(); nextId = 1; banner(false);
      ['state_changed', 'entity_registry_updated', 'device_registry_updated', 'area_registry_updated']
        .forEach(event_type => send({ type: 'subscribe_events', event_type }).catch(() => {}));
      loadStates().catch(e => { console.error(e); sock.close(); });
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (sock.readyState === 1) sock.send(JSON.stringify({ id: nextId++, type: 'ping' })); }, 25000);
    } else if (m.type === 'result') {
      const p = pending.get(m.id); if (p) { pending.delete(m.id); m.success ? p.res(m.result) : p.rej(m.error); }
    } else if (m.type === 'event') {
      if (m.event.event_type !== 'state_changed') return reloadSoon();
      const d = m.event.data;
      if (d.new_state) states[d.entity_id] = d.new_state; else delete states[d.entity_id];
      if (!d.old_state) reloadSoon();  // neue Entität (auch solche ohne Registry-Eintrag)
      schedule();
    }
  };
  sock.onclose = () => { if (sock !== ws) return; banner(true); retryTimer = setTimeout(connect, 2500); };
  sock.onerror = () => sock.close();
}
document.addEventListener('visibilitychange', () => { if (window.__DEMO) return;
  if (document.hidden) return;
  if (!ws || ws.readyState > 1) connect(); else if (ws.readyState === 1) loadStates().catch(() => ws.close());
});

/* ---------- Räume und Geräte aus Home Assistant ----------
   setup = Hausspezifisches aus config.json (setup.json); reg = Bereichs-, Geräte- und Entitäts-Register */
let setup, layoutSig = '';
function makeLayout(setup, reg, states) {
  const re = p => (p ? new RegExp(p) : null), test = (r, s) => !!r && r.test(s);
  const noise = re(setup.noise), tempRe = re(setup.temp_re), humRe = re(setup.hum_re), switchRe = re(setup.switch_re), mediaRe = re(setup.media_re);
  const include = new Set(setup.include || []), extra = setup.room_entities || {}, extraAll = new Set(Object.values(extra).flat());
  const names = setup.names || {};
  const attrs = e => states[e].attributes || {}, dom = e => e.split('.')[0], dc = e => attrs(e).device_class;
  const name = e => names[e] || attrs(e).friendly_name || e;
  const mdi = i => (i || '').replace(/^mdi:/, '');

  const devArea = Object.fromEntries(reg.devices.map(d => [d.id, d.area_id]));
  const byArea = {}, off = new Set();
  // Kurzfassung des Entitäts-Registers: ei = ID, ai = Bereich, di = Gerät, ec = Kategorie, hb = ausgeblendet
  // (deaktivierte Entitäten sind darin nicht enthalten)
  reg.entities.forEach(e => {
    if (e.hb) off.add(e.ei);
    if (e.hb || e.ec !== undefined || !states[e.ei]) return;
    const a = e.ai || devArea[e.di];
    if (a) (byArea[a] = byArea[a] || []).push(e.ei);
  });
  // Entitäten ohne Registry-Eintrag (z. B. Docker-Schalter, kein Bereich möglich) laut config einem Raum zuordnen
  Object.entries(extra).forEach(([a, ents]) => {
    const l = byArea[a] = byArea[a] || [];
    ents.forEach(e => { if (states[e] && !l.includes(e)) l.push(e); });
  });
  const pick = (area, domain, pred = () => true) => (byArea[area] || []).filter(e => dom(e) === domain && !test(noise, e) && pred(e)).sort();

  // Reihenfolge: erst die Räume aus der config, danach alle weiteren Bereiche wie in Home Assistant
  const cfg = setup.rooms || {}, skip = new Set(setup.exclude_rooms || []), areas = Object.fromEntries(reg.areas.map(a => [a.area_id, a]));
  const order = [...Object.keys(cfg), ...reg.areas.map(a => a.area_id).filter(id => !cfg[id])];
  const SN = { temperature: 'Temperatur', humidity: 'Luftfeuchtigkeit', carbon_dioxide: 'CO₂' };
  const rooms = [];
  order.forEach(area => {
    if (skip.has(area) || !byArea[area]) return;
    const [icon, rname] = cfg[area] || [mdi((areas[area] || {}).icon) || 'floor-plan', (areas[area] || {}).name || area];
    const item = (e, t, more) => ({ id: e, t, name: name(e), ...more });
    const lights = pick(area, 'light');
    const items = [
      ...lights.map(e => item(e, 'light', { dim: (attrs(e).supported_color_modes || []).some(m => m !== 'onoff') })),
      ...pick(area, 'switch', e => (test(switchRe, e) || include.has(e) || extraAll.has(e))
        && !lights.some(l => l.split('.')[1].startsWith(e.split('.')[1]))).map(e => item(e, 'switch')),
      ...pick(area, 'cover').map(e => item(e, 'cover', {
        kind: dc(e) === 'garage' ? 'garage' : e.includes('markise') || dc(e) === 'awning' ? 'awning' : 'shutter',
        pos: !!((attrs(e).supported_features || 0) & 4) })),
      ...pick(area, 'climate').map(e => item(e, 'climate')),
      ...pick(area, 'lock').map(e => item(e, 'lock')),
      ...pick(area, 'media_player', e => test(mediaRe, e)).map(e => item(e, 'media')),
      ...pick(area, 'lawn_mower').map(e => item(e, 'mower')),
      ...pick(area, 'binary_sensor', e => ['window', 'door', 'opening', 'garage_door'].includes(dc(e))).map(e => item(e, 'contact', { kind: dc(e) })),
    ];
    const temps = pick(area, 'sensor', e => dc(e) === 'temperature' && test(tempRe, e));
    const hums = pick(area, 'sensor', e => dc(e) === 'humidity' && test(humRe, e));
    const co2 = pick(area, 'sensor', e => dc(e) === 'carbon_dioxide');
    [...temps, ...hums, ...co2].forEach(e => items.push({ id: e, t: 'sensor', name: SN[dc(e)] || name(e) }));
    if (items.length) rooms.push({ id: area, name: rname, icon, temp: temps[0] || null, hum: hums[0] || null, items });
  });

  const byId = {};
  rooms.forEach(r => r.items.forEach(i => byId[i.id] = i));
  // Szenen: nur echte Home-Assistant-Szenen (scene.*), keine Skripte
  const scenes = Object.keys(states).filter(e => dom(e) === 'scene' && !off.has(e))
    .sort((a, b) => name(a).localeCompare(name(b), 'de'))
    .map(e => ({ name: name(e), icon: mdi(attrs(e).icon) || 'palette-outline', domain: 'scene', service: 'turn_on', entities: [e] }));
  return {
    title: setup.title || 'Zuhause', weather: setup.weather, outdoor: setup.outdoor, persons: setup.persons || [],
    favorites: (setup.favorites || []).filter(f => byId[f]).map(f => ({ ...byId[f] })),
    scenes, forecast: setup.forecast || {}, loadpoints: setup.loadpoints || [], rooms,
  };
}
/* Icons, die nicht im mitgelieferten Satz sind (neue Räume/Szenen), aus dem HA-Frontend nachladen */
let mdiParts;
async function ensureIcons(names) {
  const missing = [...new Set(names)].filter(n => n && !ICONS[n]);
  if (!missing.length) return;
  try {
    const get = async f => (await fetch(`${ORIGIN}/static/mdi/${f}.json`)).json();
    mdiParts = mdiParts || (await get('iconMetadata')).parts;
    const files = new Set(missing.map(n => mdiParts.reduce((f, p) => (p.start === undefined || n >= p.start ? p.file : f), mdiParts[0].file)));
    for (const f of files) { const set = await get(f); missing.forEach(n => { if (set[n]) ICONS[n] = set[n]; }); }
  } catch (e) { console.error(e); }
}
async function updateLayout(reg) {
  const next = makeLayout(setup, reg, states), sig = JSON.stringify(next);
  if (sig === layoutSig) return false;
  await ensureIcons([...next.rooms.map(r => r.icon), ...next.scenes.map(s => s.icon)]);
  layoutSig = sig; fullLayout = next;
  if (window.__DEMO) window.__DEMO.built = sig;  // zum Prüfen in der Demo
  buildLayout();
  return true;
}

/* ---------- Zustandshilfen ---------- */
const st = id => (states[id] || {}).state;
const at = (id, k) => ((states[id] || {}).attributes || {})[k];
const HVAC = { off: 'Aus', heat: 'Heizen', cool: 'Kühlen', heat_cool: 'Auto', auto: 'Auto', dry: 'Entfeuchten', fan_only: 'Lüften' };
const WX = { 'clear-night': ['Klar', 'weather-night'], cloudy: ['Bewölkt', 'weather-cloudy'], exceptional: ['Unwetter', 'weather-sunny-alert'],
  fog: ['Nebel', 'weather-fog'], hail: ['Hagel', 'weather-hail'], lightning: ['Gewitter', 'weather-lightning'],
  'lightning-rainy': ['Gewitter', 'weather-lightning-rainy'], partlycloudy: ['Teilweise bewölkt', 'weather-partly-cloudy'], pouring: ['Starkregen', 'weather-pouring'],
  rainy: ['Regen', 'weather-rainy'], snowy: ['Schnee', 'weather-snowy'], 'snowy-rainy': ['Schneeregen', 'weather-snowy-rainy'],
  sunny: ['Sonnig', 'weather-sunny'], windy: ['Windig', 'weather-windy'], 'windy-variant': ['Windig', 'weather-windy-variant'] };
/* Gruppenfarben wie in Apple Home */
const C = { light: '#ffcc06', other: '#ffcc0f', climate: '#00c0e8', security: '#00cbbf', energy: '#34c759', vacuum: '#ff9500', media: '#ffffff',
  heat: '#ff8d13', cool: '#48a0ff', auto: '#34c759' };

/* Heizungs-Schalter (Fußboden-/Stallheizung); nicht jede ID mit „heiz“, sonst wäre die Steckdose im Heizraum eine Heizung */
const isHeater = id => /fussbodenheizung|stallheizung/.test(id);
function describe(it) {
  const s = st(it.id), unav = s === undefined || s === 'unavailable';
  const d = { icon: 'help-circle', on: false, status: '', unav, color: C.other };
  switch (it.t) {
    case 'light': {
      d.on = s === 'on'; d.icon = d.on ? 'lightbulb' : 'lightbulb-outline'; d.color = C.light;
      const b = at(it.id, 'brightness');
      d.status = d.on ? (it.dim && b != null ? `${Math.max(1, Math.round(b / 2.55))} %` : 'Ein') : 'Aus'; break;
    }
    case 'switch':
      d.on = s === 'on'; d.color = isHeater(it.id) ? C.heat : C.other;
      d.icon = isHeater(it.id) ? 'heating-coil' : d.on ? 'power-plug' : 'power-plug-off'; d.status = d.on ? 'Ein' : 'Aus'; break;
    case 'cover': {
      const pos = at(it.id, 'current_position');
      d.on = s !== 'closed';
      if (it.kind === 'garage') { d.icon = d.on ? 'garage-open-variant' : 'garage-variant'; d.color = C.security; }
      else if (it.kind === 'awning') { d.icon = d.on ? 'awning' : 'awning-outline'; d.color = C.climate; }
      else { d.icon = d.on ? 'roller-shade' : 'roller-shade-closed'; d.color = C.climate; }
      if (s === 'opening') d.status = it.kind === 'awning' ? 'Fährt aus …' : 'Öffnet …';
      else if (s === 'closing') d.status = it.kind === 'awning' ? 'Fährt ein …' : 'Schließt …';
      else if (it.kind === 'awning') d.status = s === 'closed' ? 'Eingefahren' : (pos != null && pos < 100 ? `${pos} % ausgefahren` : 'Ausgefahren');
      else d.status = s === 'closed' ? 'Geschlossen' : (pos != null && pos < 100 ? `${pos} % geöffnet` : 'Geöffnet');
      break;
    }
    case 'lock':
      d.on = s !== 'locked'; d.color = C.security; d.icon = s === 'locked' ? 'lock' : 'lock-open-variant';
      d.status = { locked: 'Verriegelt', unlocked: 'Entriegelt', locking: 'Verriegeln …', unlocking: 'Entriegeln …', jammed: 'Blockiert', open: 'Geöffnet' }[s] || s; break;
    case 'climate': {
      d.on = s !== 'off'; d.icon = s === 'cool' ? 'snowflake' : s === 'heat' ? 'fire' : 'air-conditioner';
      d.color = s === 'cool' ? C.cool : s === 'heat' ? C.heat : s === 'off' ? C.climate : C.auto;
      const t = at(it.id, 'temperature');
      d.big = at(it.id, 'current_temperature');
      d.status = s === 'off' ? 'Aus' : `${HVAC[s] || s}${t != null ? ' auf ' + fmt(t) + '°' : ''}`; break;
    }
    case 'media':
      d.on = !['off', 'standby'].includes(s); d.icon = /homepod/.test(it.id) ? 'speaker' : 'television-play'; d.color = C.media;
      d.status = { playing: 'Wiedergabe', paused: 'Pausiert', idle: 'Bereit', off: 'Aus', standby: 'Standby', on: 'Ein' }[s] || s; break;
    case 'mower':
      d.on = s === 'mowing'; d.icon = 'robot-mower'; d.color = C.vacuum;
      d.status = { docked: 'Angedockt', mowing: 'Mäht', returning: 'Kehrt zurück', paused: 'Pausiert', error: 'Fehler', idle: 'Bereit' }[s] || s; break;
    case 'contact': {
      const open = s === 'on', door = it.kind === 'door';
      d.on = open; d.color = C.security; d.icon = door ? (open ? 'door-open' : 'door-closed') : (open ? 'window-open-variant' : 'window-closed-variant');
      d.status = open ? 'Geöffnet' : 'Geschlossen'; break;
    }
    case 'sensor': {
      const dcl = at(it.id, 'device_class'), u = at(it.id, 'unit_of_measurement') || '';
      d.color = dcl === 'temperature' ? C.climate : C.security;
      d.icon = dcl === 'temperature' ? 'thermometer' : dcl === 'humidity' ? 'water-percent' : dcl === 'carbon_dioxide' ? 'molecule-co2' : 'thermometer';
      d.status = `${fmt(s, dcl === 'humidity' ? 0 : 1)}${u === '°C' ? '°' : ' ' + u}`; break;
    }
  }
  if (unav) { d.status = 'Keine Antwort'; d.on = false; }
  return d;
}

/* ---------- Aktionen ---------- */
function toggle(it) {
  const id = it.id, s = st(id);
  if (s === undefined || s === 'unavailable') return;
  switch (it.t) {
    case 'light': case 'switch': return call(it.t, 'toggle', {}, id);
    case 'cover':
      if (it.kind === 'garage' && !confirm(s === 'closed' ? 'Garagentor öffnen?' : 'Garagentor schließen?')) return;
      if (s === 'opening' || s === 'closing') return call('cover', 'stop_cover', {}, id);
      return call('cover', s === 'closed' ? 'open_cover' : 'close_cover', {}, id);
    case 'lock':
      if (s === 'locked') { if (!confirm(`${it.name} entriegeln?`)) return; return call('lock', 'unlock', {}, id); }
      return call('lock', 'lock', {}, id);
    case 'climate': return call('climate', s === 'off' ? 'turn_on' : 'turn_off', {}, id);
    case 'media': return call('media_player', s === 'off' ? 'turn_on' : 'turn_off', {}, id);
    case 'mower': return call('lawn_mower', s === 'mowing' ? 'dock' : 'start_mowing', {}, id);
  }
}
const hasDetail = it => ['light', 'cover', 'climate'].includes(it.t);
const isInfo = it => it.t === 'contact' || it.t === 'sensor';

function bindPress(node, { tap, long }) {
  let timer, x0, y0, active = false, fired = false;
  const release = () => node.classList.remove('pressing');
  node.addEventListener('pointerdown', ev => {
    active = true; fired = false; x0 = ev.clientX; y0 = ev.clientY;
    if (!editing) node.classList.add('pressing');  // Kachel gibt über die Haltezeit langsam nach (wie iOS)
    if (long) timer = setTimeout(() => { fired = true; active = false; navigator.vibrate && navigator.vibrate(10); long(); release(); }, 450);
  });
  node.addEventListener('pointermove', ev => { if (active && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) { active = false; clearTimeout(timer); release(); } });
  node.addEventListener('pointerup', ev => { clearTimeout(timer); release(); if (active && !fired) { active = false; tap && tap(ev); } });
  ['pointercancel', 'pointerleave'].forEach(n => node.addEventListener(n, () => { active = false; clearTimeout(timer); release(); }));
  node.addEventListener('contextmenu', e => e.preventDefault());
}

/* ---------- Live-Updates ---------- */
let live = [], sheetLive = [], raf = 0;
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; live.forEach(f => f()); sheetLive.forEach(f => f()); }); }

/* ---------- Eigene Ansicht (pro angemeldetem HA-Benutzer, serverseitig in HA gespeichert) ---------- */
/* prefs = { fav: [entity_id…] (fehlt = Standard-Favoriten), order: { <raum-id>: [entity_id…] } } */
const PREFS_KEY = 'apple_home', PREFS_LS = 'ahome_prefs';
let prefs = (() => { try { return JSON.parse(localStorage.getItem(PREFS_LS)) || {}; } catch (e) { return {}; } })();
let editing = false, rendered = false, saveTimer, page = 'home';
const prefsJson = () => JSON.stringify(prefs);
function savePrefs() {
  localStorage.setItem(PREFS_LS, prefsJson());
  if (window.__DEMO) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => send({ type: 'frontend/set_user_data', key: PREFS_KEY, value: prefs }).catch(console.error), 300);
}
async function loadPrefs() {
  if (window.__DEMO) return;
  try {
    const r = await send({ type: 'frontend/get_user_data', key: PREFS_KEY });
    const next = r && r.value && typeof r.value === 'object' ? r.value : null;
    if (next && JSON.stringify(next) !== prefsJson()) {
      prefs = next; localStorage.setItem(PREFS_LS, prefsJson());
      if (rendered && !editing) renderKeep();
    } else if (!next && Object.keys(prefs).length) savePrefs(); // lokale Einstellungen erstmals auf den Server
  } catch (e) { console.error(e); }
}
/* ---------- Eigenes Hintergrundbild pro Benutzer ---------- */
// Liegt verkleinert als JPEG in den HA-Benutzerdaten (eigener Schlüssel): nur für den Benutzer lesbar, beim
// Ersetzen bleibt nichts liegen, Admin-Rechte sind nicht nötig. Zwischenspeicher im Gerät für den Start.
const BG_KEY = 'apple_home_bg', BG_LS = 'ahome_bg';
function applyBg() {
  let b = null;
  try { b = JSON.parse(localStorage.getItem(BG_LS)); } catch (e) { /* kein eigenes Bild */ }
  const own = b && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.img);
  const bg = document.getElementById('bg');
  // leicht abgedunkelt (oben stärker), damit Schrift und Knöpfe auf jedem Foto lesbar bleiben
  bg.style.background = own ? `linear-gradient(180deg,rgba(0,0,0,.45),rgba(0,0,0,.22) 200px,rgba(0,0,0,.28)),url("${b.img}") center/cover no-repeat` : '';
  document.documentElement.style.backgroundColor = own && /^#[0-9a-f]{6}$/.test(b.top) ? b.top : '';
}
function storeBg(value) {
  if (value) localStorage.setItem(BG_LS, JSON.stringify(value)); else localStorage.removeItem(BG_LS);
  applyBg();
}
async function saveBg(value) {
  if (!window.__DEMO) await send({ type: 'frontend/set_user_data', key: BG_KEY, value });
  storeBg(value);
}
async function loadBg() {
  if (window.__DEMO) return;
  try { const r = await send({ type: 'frontend/get_user_data', key: BG_KEY }); storeBg(r && r.value && r.value.img ? r.value : null); }
  catch (e) { console.error(e); }
}
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'), ctx = c.getContext('2d');
    for (const [max, q] of [[1920, .82], [1600, .75], [1280, .7]]) {
      const f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.round(img.naturalWidth * f); c.height = Math.round(img.naturalHeight * f);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', q);
      if (data.length < 900000 || max === 1280) {
        // Farbe der Oberkante (abgedunkelt wie der Verlauf) für den Streifen an der Statusleiste
        const one = document.createElement('canvas'); one.width = one.height = 1;
        const o = one.getContext('2d'); o.drawImage(c, 0, 0, c.width, Math.max(1, c.height * .08), 0, 0, 1, 1);
        const top = '#' + [...o.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => Math.round(v * .55).toString(16).padStart(2, '0')).join('');
        return { img: data, top };
      }
    }
  } finally { URL.revokeObjectURL(url); }
}
function pickBg() {
  const inp = el('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none';
  inp.onchange = async () => {
    const file = inp.files[0]; inp.remove(); if (!file) return;
    try { await saveBg(await shrinkImage(file)); }
    catch (e) { console.error(e); alert('Das Bild konnte nicht gespeichert werden.'); }
  };
  document.body.appendChild(inp); inp.click();
}
const openBgMenu = () => openMenu('Hintergrundbild', [['image-outline', 'Foto wählen', pickBg],
  ...(localStorage.getItem(BG_LS) ? [['restore', 'Standard-Hintergrund', () => saveBg(null).catch(console.error)]] : [])]);
applyBg();

const byId = id => { const f = layout.favorites.find(x => x.id === id); if (f) return f; const r = layout.rooms.find(r => r.items.some(i => i.id === id)); return r && r.items.find(i => i.id === id); };
const favIds = () => prefs.fav || layout.favorites.map(f => f.id);
const favItems = () => favIds().map(byId).filter(Boolean);
const isFav = id => favIds().includes(id);
/* Kachelgröße pro Benutzer: prefs.size = { entity_id: 'tall' | 'normal' }; Standard: Klima und Schloss hoch */
const tallDefault = it => it.t === 'climate' || it.t === 'lock';
const isTall = it => { const v = (prefs.size || {})[it.id]; return v ? v === 'tall' : tallDefault(it); };
function toggleSize(it) {
  const want = isTall(it) ? 'normal' : 'tall', size = { ...(prefs.size || {}) };
  if ((want === 'tall') === tallDefault(it)) delete size[it.id]; else size[it.id] = want;
  prefs.size = size; savePrefs(); renderKeep();
}
/* Auf der Startseite ausgeblendete Geräte (in Räumen weiter sichtbar): prefs.hidden = [entity_id…] */
const isHidden = id => (prefs.hidden || []).includes(id);
function toggleHidden(id) {
  const h = (prefs.hidden || []).slice(), i = h.indexOf(id);
  if (i >= 0) h.splice(i, 1); else h.push(id);
  prefs.hidden = h; savePrefs(); renderKeep();
}
function toggleFav(id) {
  const ids = favIds().slice(), i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1); else ids.push(id);
  prefs.fav = ids; savePrefs(); renderKeep();
}
const orderBy = (items, key) => {
  const o = (prefs.order || {})[key]; if (!o) return items;
  const rank = i => { const k = o.indexOf(i.id); return k < 0 ? 1e6 : k; };
  return items.map((it, n) => [it, n]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
};
/* Eigene Kategorien (pro Benutzer): prefs.cats = [{ id, name, items: [entity_id…] }]
   Abschnitts-Reihenfolge der Startseite: prefs.sections = ['c:<id>' | 'r:<raum-id>', …] */
const userCats = () => prefs.cats || [];
const catById = id => userCats().find(c => c.id === id);
function newCat(firstItem) {
  const name = (prompt('Name der neuen Kategorie:', '') || '').trim(); if (!name) return null;
  const c = { id: 'u' + Date.now().toString(36), name, items: firstItem ? [firstItem] : [] };
  prefs.cats = [...userCats(), c];
  if (prefs.sections) prefs.sections = ['c:' + c.id, ...prefs.sections];
  savePrefs(); renderKeep(); return c;
}
function toggleCatItem(cid, id) {
  const c = catById(cid); if (!c) return;
  const i = c.items.indexOf(id); if (i >= 0) c.items.splice(i, 1); else c.items.push(id);
  savePrefs(); renderKeep();
}
function renameCat(cid) {
  const c = catById(cid); if (!c) return;
  const name = (prompt('Kategorie umbenennen:', c.name) || '').trim(); if (!name) return;
  c.name = name; savePrefs(); renderKeep();
}
function deleteCat(cid) {
  const c = catById(cid); if (!c || !confirm(`Kategorie „${c.name}“ löschen? Die Geräte bleiben in ihren Räumen.`)) return;
  prefs.cats = userCats().filter(x => x.id !== cid);
  if (prefs.sections) prefs.sections = prefs.sections.filter(k => k !== 'c:' + cid);
  savePrefs(); renderKeep();
}
/* Standard: eigene Kategorien zuerst, dann Räume; gespeicherte Reihenfolge gewinnt, Neues hinten bzw. vorn */
function sectionKeys() {
  const def = [...userCats().map(c => 'c:' + c.id), ...layout.rooms.map(r => 'r:' + r.id)];
  const saved = (prefs.sections || []).filter(k => def.includes(k));
  return [...saved, ...def.filter(k => !saved.includes(k))];
}
function moveSection(key, dir) {
  const keys = sectionKeys(), i = keys.indexOf(key), j = i + dir;
  if (i < 0 || j < 0 || j >= keys.length) return;
  [keys[i], keys[j]] = [keys[j], keys[i]];
  prefs.sections = keys; savePrefs(); renderKeep();
}

function resetPrefs() {
  if (!confirm('Eigene Favoriten und Anordnung zurücksetzen?')) return;
  prefs = {}; savePrefs(); editing = false; renderKeep();
}

/* ---------- Kachel ---------- */
function tileName(it, ctx) {
  if (ctx === 'room' || !it.room || it.name.includes(it.room.name) || ['Haustür', 'Garagentor', 'Markise'].includes(it.name)) return it.name;
  return `${it.room.name} ${it.name}`;
}
function makeTile(it, ctx) {
  const tall = isTall(it);
  const e = el('div', 'tile' + (tall ? ' tall' : ''), '<div class="ib"></div><div class="tx"><div class="tn"></div><div class="ts"></div></div>');
  const ib = e.children[0], tn = e.querySelector('.tn'), ts = e.querySelector('.ts');
  tn.textContent = tileName(it, ctx);
  tn.classList.toggle('one', !/\s/.test(tn.textContent));  // einzelnes Wort: eine Zeile mit „…“, nie mitten im Wort umbrechen
  const upd = () => {
    const d = describe(it);
    e.classList.toggle('on', d.on); e.classList.toggle('na', d.unav); e.classList.toggle('info', isInfo(it));
    e.style.setProperty('--c', d.color);
    if (it.t === 'climate' && d.big != null && !d.unav) { ib.className = 'ib temp'; ib.textContent = fmt(d.big) + '°'; }
    else { ib.className = 'ib'; ib.innerHTML = svg(d.icon); }
    ts.textContent = d.status;
  };
  live.push(upd); upd();
  e.dataset.id = it.id;
  bindPress(e, {
    tap: ev => {
      if (editing || isInfo(it)) return;
      const onIcon = ib.contains(ev.target);
      if (onIcon || !hasDetail(it)) toggle(it); else openDetail(it);
    },
    long: () => { if (!editing) openTileMenu(it, e); },
  });
  if (editing) {
    e.classList.toggle('j2', Math.random() < .5);
    e.style.animationDelay = `-${(Math.random() * .15).toFixed(3)}s`;
    e.style.animationDuration = `${(.12 + Math.random() * .04).toFixed(3)}s`;
    const star = el('button', 'fav-badge' + (isFav(it.id) ? ' on' : ''), svg(isFav(it.id) ? 'star' : 'star-outline'));
    star.setAttribute('aria-label', 'Favorit');
    star.addEventListener('pointerdown', ev => ev.stopPropagation());
    star.addEventListener('click', ev => { ev.stopPropagation(); toggleFav(it.id); });
    e.appendChild(star);
    if (ctx === 'room') {
      const hid = isHidden(it.id);
      const eye = el('button', 'fav-badge eye' + (hid ? '' : ' on'), svg(hid ? 'eye-off' : 'eye'));
      eye.setAttribute('aria-label', hid ? 'Auf Startseite einblenden' : 'Auf Startseite ausblenden');
      eye.addEventListener('pointerdown', ev => ev.stopPropagation());
      eye.addEventListener('click', ev => { ev.stopPropagation(); toggleHidden(it.id); });
      e.appendChild(eye);
    }
  }
  return e;
}

/* ---------- Kategorien ---------- */
/* ---------- Zugriff pro Benutzer (Geräte für Kinder ausblenden) ----------
   Regeln liegen zentral in HA (frontend/set_system_data, nur Admins schreiben, alle lesen):
   { users: { <HA-Benutzer-ID>: { restricted, rooms:{raum:true}, devices:{entity:bool}, scenes:{name:true}, tabs:{energy,charge} } } }
   Nur Ausblenden in dieser App (kein HA-Schutz). Admins sehen immer alles. */
const ACCESS_KEY = 'apple_home_access', ACCESS_LS = 'ahome_access';
let fullLayout, me = null, access = null;
const myRules = () => {
  if (!me) return { rooms: {}, devices: {}, scenes: {}, tabs: {} };  // Benutzer unbekannt → vorsichtshalber nichts zeigen
  if (me.is_admin) return null;
  const u = access && access.users && access.users[me.id];
  return u && u.restricted ? u : null;
};
const devAllowed = (rules, roomId, id) => { const d = (rules.devices || {})[id]; return d !== undefined ? d : !!(rules.rooms || {})[roomId]; };
const tabAllowed = r => { const u = myRules(); return !u || (r !== 'energy' && r !== 'charge') || !!(u.tabs || {})[r]; };
function buildLayout() {
  const rules = myRules(), full = fullLayout;
  const rooms = rules ? full.rooms.map(r => ({ ...r, items: r.items.filter(i => devAllowed(rules, r.id, i.id)) })).filter(r => r.items.length) : full.rooms;
  rooms.forEach(r => r.items.forEach(i => i.room = r));
  const favorites = full.favorites.filter(f => !rules || full.rooms.some(r => r.items.some(i => i.id === f.id) && devAllowed(rules, r.id, f.id)));
  favorites.forEach(f => { const r = rooms.find(r => r.items.some(i => i.id === f.id)); if (r) f.room = r; });
  const scenes = rules ? full.scenes.filter(sc => (rules.scenes || {})[sc.name]) : full.scenes;
  layout = { ...full, rooms, favorites, scenes };
}
let accessRetry;
async function loadAccess() {
  const before = JSON.stringify([me, access]);
  try {
    if (window.__DEMO) {
      const u = localStorage.getItem('ahome_demo_user');
      me = { id: u || 'admin', is_admin: !u }; access = JSON.parse(localStorage.getItem('ahome_access_demo') || 'null');
    } else {
      const [m, r] = await Promise.all([send({ type: 'auth/current_user' }), send({ type: 'frontend/get_system_data', key: ACCESS_KEY })]);
      me = { id: m.id, is_admin: !!m.is_admin, name: m.name }; access = r && r.value && typeof r.value === 'object' ? r.value : null;
      localStorage.setItem(ACCESS_LS, JSON.stringify({ me, access }));
    }
    clearTimeout(accessRetry);
  } catch (e) {
    console.error(e);
    if (!me) { try { const c = JSON.parse(localStorage.getItem(ACCESS_LS)); me = c.me; access = c.access; } catch (e2) { /* keine Zwischenspeicherung */ } }
    if (!me) accessRetry = setTimeout(() => loadAccess().then(ch => { if (ch && rendered) renderKeep(); }), 3000);
  }
  buildLayout();
  return before !== JSON.stringify([me, access]);
}
function saveAccess() {
  if (window.__DEMO) { localStorage.setItem('ahome_access_demo', JSON.stringify(access)); return; }
  clearTimeout(saveAccess.t);
  saveAccess.t = setTimeout(() => send({ type: 'frontend/set_system_data', key: ACCESS_KEY, value: access }).catch(console.error), 400);
}

let layout;
const allItems = () => layout.rooms.flatMap(r => r.items.map(i => ({ ...i, room: r })));
const openCover = i => st(i.id) !== undefined && !['closed', 'unavailable'].includes(st(i.id));
const CATS = [
  { id: 'climate', name: 'Klima', icon: 'thermometer', color: C.climate,
    pred: i => i.t === 'climate' || (i.t === 'switch' && isHeater(i.id)) || (i.t === 'sensor' && at(i.id, 'device_class') === 'temperature'),
    calc() {
      const t = allItems().filter(i => i.t === 'sensor' && at(i.id, 'device_class') === 'temperature' && i.room.id !== 'draussen' && !isNaN(parseFloat(st(i.id)))).map(i => parseFloat(st(i.id)));
      return { status: t.length ? `${fmt(Math.min(...t), 0)}–${fmt(Math.max(...t), 0)}°` : '' };
    } },
  { id: 'light', name: 'Licht', icon: 'lightbulb', color: C.light, pred: i => i.t === 'light' || (i.t === 'switch' && !isHeater(i.id)),
    calc() { const n = allItems().filter(i => i.t === 'light' && st(i.id) === 'on').length; return { status: n ? `${n} ein` : 'Aus' }; } },
  { id: 'cover', name: 'Rollläden', icon: 'roller-shade', color: C.climate, pred: i => i.t === 'cover' && i.kind !== 'garage',
    calc() { const n = allItems().filter(i => i.t === 'cover' && i.kind !== 'garage' && openCover(i)).length; return { status: n ? `${n} geöffnet` : 'Geschlossen' }; } },
  { id: 'security', name: 'Sicherheit', icon: 'lock', color: C.security, pred: i => i.t === 'lock' || i.t === 'contact' || (i.t === 'cover' && i.kind === 'garage'),
    calc() {
      const a = allItems();
      if (a.some(i => i.t === 'lock' && st(i.id) === 'unlocked')) return { icon: 'lock-open-variant', status: 'Entriegelt' };
      if (a.some(i => i.t === 'cover' && i.kind === 'garage' && openCover(i))) return { icon: 'garage-open-variant', status: 'Garage offen' };
      const n = a.filter(i => i.t === 'contact' && st(i.id) === 'on').length;
      return n ? { icon: 'window-open-variant', status: `${n} geöffnet` } : { status: 'Gesichert' };
    } },
];
function chipsRow(activeId) {
  const row = el('div', 'chips');
  CATS.forEach(c => {
    const b = el('button', 'chip' + (c.id === activeId ? ' on' : ''), '<span class="ci"></span><span class="ct"><b></b><span></span></span>');
    b.style.setProperty('--c', c.color); b.querySelector('b').textContent = c.name;
    live.push(() => { const r = c.calc(); b.querySelector('.ci').innerHTML = svg(r.icon || c.icon); b.querySelector('.ct span').textContent = r.status; });
    b.onclick = () => location.hash = c.id === activeId ? '#/' : '#/cat/' + c.id;
    row.appendChild(b);
  });
  return row;
}

/* ---------- Seitengerüst ---------- */
function header(title, back) {
  const bar = el('div', 'navbar', `<div class="nl"></div><div class="nt">${esc(title)}</div><div class="nr"></div>`);
  if (back) { const b = el('button', 'glass circle', svg('chevron-left')); b.onclick = back; bar.querySelector('.nl').appendChild(b); }
  const nr = bar.querySelector('.nr'); nr.appendChild(tabs());
  const m = el('button', 'glass circle', svg('dots-horizontal')); m.setAttribute('aria-label', 'Mehr'); m.onclick = openMore; nr.appendChild(m);
  if (editing) {
    const d = el('button', 'done-pill', 'Fertig'); d.onclick = () => setEditing(false);
    nr.insertBefore(d, nr.firstChild); bar.classList.add('editing'); bar.querySelector('.nt').replaceChildren();
  }
  nav.replaceChildren(bar);
  const h = el('h1', '', esc(title)); app.appendChild(h);
  return h;
}
function grid(items, ctx, key) {
  const g = el('div', 'grid'); items.forEach(i => g.appendChild(makeTile(i, ctx)));
  if (editing && key && key.startsWith('c:')) g.querySelectorAll('.tile').forEach(t => {
    const m = el('button', 'fav-badge rm', svg('minus')); m.setAttribute('aria-label', 'Aus Kategorie entfernen');
    m.addEventListener('pointerdown', ev => ev.stopPropagation());
    m.addEventListener('click', ev => { ev.stopPropagation(); toggleCatItem(key.slice(2), t.dataset.id); });
    t.appendChild(m);
  });
  if (editing && key) enableReorder(g, key);
  return g;
}
function sectionTitle(text, href) {
  const h = el('h2', '', esc(text) + (href ? svg('chevron-right') : ''));
  if (href) h.onclick = () => location.hash = href;
  return h;
}
const CONTROL = ['light', 'switch', 'cover', 'climate', 'lock', 'media', 'mower'];
const sortItems = items => items.slice().sort((a, b) => CONTROL.indexOf(a.t) - CONTROL.indexOf(b.t));

function homePage() {
  const h = header(layout.title);
  h.classList.add('pick'); h.innerHTML += svg('chevron-down'); h.onclick = openRooms;
  const sub = el('div', 'sub'); app.appendChild(sub);
  live.push(() => {
    const w = WX[st(layout.weather)] || ['', 'weather-partly-cloudy'], t = st(layout.outdoor);
    const home = layout.persons.filter(p => st(p) === 'home').map(p => (at(p, 'friendly_name') || '').split(' ')[0]);
    sub.innerHTML = `${svg(w[1])}<span>${t && t !== 'unavailable' ? fmt(t) + '°' : '–'}${w[0] ? ' · ' + w[0] : ''}</span>` +
      (home.length ? `<span class="dot">•</span><span>${esc(home.join(', '))} zuhause</span>` : '');
  });
  app.appendChild(chipsRow());

  /* Szenen: einzeln (prefs.hiddenScenes) oder ganz (prefs.scenesOff) ausblendbar; Einblenden im Bearbeiten-Modus */
  const hs = prefs.hiddenScenes || [];
  const scenes = layout.scenes.filter(s => editing || !hs.includes(s.name));
  if ((editing || !prefs.scenesOff) && scenes.length) {
    const sh = sectionTitle('Szenen');
    if (editing) {
      const box = el('span', 'stools'), off = !!prefs.scenesOff;
      const b = el('button', 'stool' + (off ? ' off' : ''), svg(off ? 'eye-off' : 'eye'));
      b.setAttribute('aria-label', off ? 'Szenen einblenden' : 'Szenen ausblenden');
      b.onclick = ev => { ev.stopPropagation(); prefs.scenesOff = !off; savePrefs(); renderKeep(); };
      box.appendChild(b); sh.classList.add('editable'); sh.appendChild(box);
    }
    app.appendChild(sh);
    const sc = el('div', 'grid scenes' + (editing && prefs.scenesOff ? ' muted' : ''));
    const toggleScene = name => { const h = hs.slice(), i = h.indexOf(name); if (i >= 0) h.splice(i, 1); else h.push(name); prefs.hiddenScenes = h; savePrefs(); renderKeep(); };
    scenes.forEach(s => {
      const b = el('div', 'tile scene', `<div class="ib">${svg(s.icon)}</div><div class="tx"><div class="tn">${esc(s.name)}</div></div>`);
      b.dataset.id = 'scene:' + s.name;
      bindPress(b, {
        tap: () => {
          if (editing) return;
          if (s.confirm && !confirm(s.confirm)) return;
          call(s.domain, s.service, { entity_id: s.entities });
          b.classList.add('on'); setTimeout(() => b.classList.remove('on'), 900);
        },
        long: () => { if (!editing) openMenu(s.name, [['eye-off', 'Auf Startseite ausblenden', () => toggleScene(s.name)], ['pencil', 'Ansicht bearbeiten', () => setEditing(true, b)]], b); },
      });
      if (editing) {
        const hid = hs.includes(s.name);
        if (hid) b.classList.add('muted');
        const eye = el('button', 'fav-badge eye' + (hid ? '' : ' on'), svg(hid ? 'eye-off' : 'eye'));
        eye.style.right = '8px';
        eye.setAttribute('aria-label', hid ? 'Szene einblenden' : 'Szene ausblenden');
        eye.addEventListener('pointerdown', ev => ev.stopPropagation());
        eye.addEventListener('click', ev => { ev.stopPropagation(); toggleScene(s.name); });
        b.appendChild(eye);
      }
      sc.appendChild(b);
    });
    app.appendChild(sc);
  }

  const favs = favItems();
  if (favs.length || editing) { app.appendChild(sectionTitle('Favoriten')); app.appendChild(favs.length ? grid(favs, undefined, 'fav') : el('div', 'sub', 'Keine Favoriten. Tippe bei einer Kachel auf den Stern.')); }

  const keys = sectionKeys();
  keys.forEach((key, idx) => {
    const [kind, id] = [key.slice(0, 1), key.slice(2)];
    let title, items, gctx, gkey, href;
    if (kind === 'c') {
      const c = catById(id); if (!c) return;
      title = c.name; items = c.items.map(byId).filter(Boolean); gctx = 'ucat'; gkey = key;
      if (!items.length && !editing) return;
    } else {
      const r = layout.rooms.find(x => x.id === id); if (!r) return;
      title = r.name; href = '#/room/' + r.id; gctx = 'room'; gkey = r.id;
      items = orderBy(sortItems(r.items.filter(i => CONTROL.includes(i.t))), r.id).filter(i => !isHidden(i.id));  // Einblenden nur in der Raumansicht
      if (!items.length) return;
    }
    const h = sectionTitle(title, editing ? null : href);
    if (editing) sectionTools(h, key, kind === 'c' ? id : null, idx, keys.length);
    app.appendChild(h);
    app.appendChild(items.length ? grid(items, gctx, gkey) : el('div', 'sub', 'Noch leer. Halte ein Gerät gedrückt → „Zu Kategorie …“.'));
  });
  if (editing) {
    const b = el('button', 'addcat glass', `${svg('folder-plus-outline')}<span>Neue Kategorie</span>`);
    b.onclick = () => newCat(); app.appendChild(b);
  }
}
/* Bearbeiten: Abschnitt hoch/runter, eigene Kategorie umbenennen/löschen */
function sectionTools(h, key, cid, idx, n) {
  const box = el('span', 'stools');
  const btn = (ic, label, fn, dis) => { const b = el('button', 'stool', svg(ic)); b.setAttribute('aria-label', label); b.disabled = !!dis;
    b.onclick = ev => { ev.stopPropagation(); fn(); }; box.appendChild(b); };
  btn('chevron-up', 'Nach oben', () => moveSection(key, -1), idx === 0);
  btn('chevron-down', 'Nach unten', () => moveSection(key, 1), idx === n - 1);
  if (cid) { btn('pencil-outline', 'Umbenennen', () => renameCat(cid)); btn('delete-outline', 'Löschen', () => deleteCat(cid)); }
  h.classList.add('editable'); h.appendChild(box);
}

function roomPage(id) {
  const r = layout.rooms.find(x => x.id === id); if (!r) return location.hash = '#/';
  header(r.name, () => history.length > 1 ? history.back() : location.hash = '#/');
  const sub = el('div', 'sub'); app.appendChild(sub);
  live.push(() => {
    const p = [];
    if (r.temp && st(r.temp) !== undefined && st(r.temp) !== 'unavailable') p.push(`${svg('thermometer')}<span>${fmt(st(r.temp))}°</span>`);
    if (r.hum && st(r.hum) !== undefined && st(r.hum) !== 'unavailable') p.push(`${svg('water-percent')}<span>${fmt(st(r.hum), 0)} %</span>`);
    sub.innerHTML = p.join('<span class="dot">•</span>');
  });
  const main = orderBy(sortItems(r.items.filter(i => CONTROL.includes(i.t))), r.id);
  const info = r.items.filter(isInfo);
  if (main.length) app.appendChild(grid(main, 'room', r.id));
  if (info.length) { app.appendChild(sectionTitle('Sensoren')); app.appendChild(grid(info, 'room')); }
  if (!main.length && !info.length) app.appendChild(el('div', 'sub', 'Keine Geräte in diesem Raum.'));
}

function roomsPage() {
  header('Räume');
  app.appendChild(el('div', 'sub', `${layout.rooms.length} Räume`));
  const g = el('div', 'grid');
  layout.rooms.forEach(r => {
    const t = el('div', 'tile room', `<div class="ib">${svg(r.icon)}</div><div class="tx"><div class="tn">${esc(r.name)}</div><div class="ts"></div></div>`);
    live.push(() => {
      const n = r.items.filter(i => i.t === 'light' && st(i.id) === 'on').length, p = [];
      if (r.temp && !isNaN(parseFloat(st(r.temp)))) p.push(fmt(st(r.temp)) + '°');
      if (n) p.push(`${n} Licht${n === 1 ? '' : 'er'} ein`);
      t.querySelector('.ts').textContent = p.join(' · ');
      t.classList.toggle('lit', n > 0);
    });
    bindPress(t, { tap: () => location.hash = '#/room/' + r.id });
    g.appendChild(t);
  });
  app.appendChild(g);
}

function catPage(id) {
  const c = CATS.find(x => x.id === id); if (!c) return location.hash = '#/';
  header(c.name, () => location.hash = '#/');
  app.appendChild(chipsRow(id));
  layout.rooms.forEach(r => {
    const items = sortItems(r.items.filter(c.pred)); if (!items.length) return;
    app.appendChild(sectionTitle(r.name, '#/room/' + r.id));
    app.appendChild(grid(items, 'room'));
  });
}

/* ---------- Energie (PV, Batterie, Netz, Verbrauch) ---------- */
/* Quellen kommen aus HAs Energie-Konfiguration (energy/get_prefs); Vorzeichen wie in HA:
   Netz + = Bezug, Batterie + = Entladen. Hausverbrauch = PV + Netz + Batterie. */
const EC = { pv: '#ffcc06', grid: '#b59cff', exp: '#30d158', batt: '#30d158', house: '#ffffff' };
const E = { prefs: null, day: null, curve: null, loadedAt: 0, busy: false };
const wsq = msg => window.__DEMO ? Promise.resolve(((window.__DEMO.ws || {})[msg.type + (msg.period ? ':' + msg.period : '')])) : send(msg);
const watt = id => {
  const v = parseFloat(st(id)); if (isNaN(v)) return null;
  const u = (at(id, 'unit_of_measurement') || 'W').toLowerCase();
  return u === 'kw' ? v * 1000 : u === 'mw' ? v * 1e6 : v;
};
const fmtW = w => w == null ? '–' : Math.abs(w) < 1000 ? `${fmt(Math.round(Math.abs(w)), 0)} W` : `${fmt(Math.abs(w) / 1000, 1)} kW`;
const fmtKWh = k => k == null || isNaN(k) ? '–' : `${fmt(k, k < 10 ? 1 : 0)} kWh`;
function eSrc() {
  const s = (E.prefs && E.prefs.energy_sources) || [];
  const solar = s.find(x => x.type === 'solar') || {}, batt = s.find(x => x.type === 'battery') || {}, grid = s.find(x => x.type === 'grid') || {};
  return { solar, batt, grid,
    pv: solar.stat_rate, bat: batt.stat_rate, soc: batt.stat_soc,
    net: grid.stat_rate || (grid.power_config || {}).stat_rate, price: grid.entity_energy_price };
}
function eNow() {
  const s = eSrc();
  const pv = Math.max(0, watt(s.pv) || 0), g = watt(s.net) || 0, b = watt(s.bat) || 0;
  const house = Math.max(0, pv + g + b);
  const imp = Math.max(0, g), exp = Math.max(0, -g), dis = Math.max(0, b), chg = Math.max(0, -b);
  const pvHouse = Math.min(pv, house); let r = pv - pvHouse;
  const pvBatt = Math.min(r, chg); r -= pvBatt;
  const pvGrid = Math.min(r, exp);
  const battHouse = Math.min(dis, house - pvHouse);
  const gridHouse = Math.max(0, house - pvHouse - battHouse);
  const gridBatt = Math.max(0, chg - pvBatt);
  return { pv, g, b, house, imp, exp, dis, chg, soc: parseFloat(st(s.soc)), flows: { pvHouse, pvBatt, pvGrid, battHouse, gridHouse, gridBatt } };
}
async function loadEnergy(force) {
  if (E.busy || (!force && E.prefs && Date.now() - E.loadedAt < 5 * 60e3)) return;
  E.busy = true;
  try {
    if (!E.prefs) E.prefs = await wsq({ type: 'energy/get_prefs' });
    const s = eSrc(), start = new Date(); start.setHours(0, 0, 0, 0);
    const energyIds = [s.solar.stat_energy_from, s.grid.stat_energy_from, s.grid.stat_energy_to, s.batt.stat_energy_from, s.batt.stat_energy_to].filter(Boolean);
    const [day, curve] = await Promise.all([
      wsq({ type: 'recorder/statistics_during_period', start_time: start.toISOString(), period: 'day', types: ['change'], units: { energy: 'kWh' }, statistic_ids: energyIds }),
      wsq({ type: 'recorder/statistics_during_period', start_time: start.toISOString(), period: '5minute', types: ['mean'], units: { power: 'W' }, statistic_ids: [s.pv, s.net, s.bat, s.soc].filter(Boolean) }),
    ]);
    const ch = id => ((day || {})[id] || []).reduce((a, x) => a + (x.change || 0), 0);
    const pv = ch(s.solar.stat_energy_from), imp = ch(s.grid.stat_energy_from), exp = ch(s.grid.stat_energy_to);
    const dis = ch(s.batt.stat_energy_from), chg = ch(s.batt.stat_energy_to);
    const use = Math.max(0, pv + imp + dis - exp - chg);
    E.day = { pv, imp, exp, use, autarky: use ? Math.max(0, 1 - imp / use) : null, self: pv ? Math.max(0, 1 - exp / pv) : null };
    E.curve = curve || {}; E.loadedAt = Date.now();
  } catch (e) { console.error(e); }
  E.busy = false; schedule();
}

/* Energiefluss: Sonne oben, Netz links, Batterie rechts, Haus unten; Punkte laufen in Flussrichtung */
const FN = { pv: [200, 62], grid: [62, 196], batt: [338, 196], house: [200, 318] };
const FP = {
  pvHouse: 'M200 102 L200 278', pvGrid: 'M176 92 Q110 120 92 162', pvBatt: 'M224 92 Q290 120 308 162',
  gridHouse: 'M92 230 Q110 278 170 304', battHouse: 'M308 230 Q290 278 230 304', gridBatt: 'M102 196 L298 196',
};
function iconSvg(name, x, y, size, color) {
  return `<svg x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}" viewBox="0 0 24 24"><path fill="${color}" d="${ICONS[name] || ''}"/></svg>`;
}
function flowCard() {
  const card = el('div', 'ecard flow');
  card.innerHTML = `<svg viewBox="0 -36 400 446" class="fsvg">
    ${Object.entries(FP).map(([k, d]) => `<path class="fbase" d="${d}"/><path class="fdot" data-f="${k}" d="${d}"/>`).join('')}
    ${Object.entries(FN).map(([k, [x, y]]) => `<g data-n="${k}"><circle class="nbg" cx="${x}" cy="${y}" r="38"/>
      <circle class="nring" cx="${x}" cy="${y}" r="38" transform="rotate(-90 ${x} ${y})"/><g class="nic"></g>
      <text class="nval" x="${x}" y="${y + (k === 'pv' ? -66 : 62)}" text-anchor="middle"></text>
      <text class="ncap" x="${x}" y="${y + (k === 'pv' ? -48 : 80)}" text-anchor="middle"></text></g>`).join('')}
  </svg>`;
  const ring = 2 * Math.PI * 38;
  live.push(() => {
    if (!E.prefs) return;
    const n = eNow(), f = n.flows;
    const set = (k, icon, color, val, cap, frac) => {
      const g = card.querySelector(`[data-n="${k}"]`), [x, y] = FN[k];
      g.querySelector('.nic').innerHTML = iconSvg(icon, x, y, 34, color);
      const r = g.querySelector('.nring'); r.style.stroke = color;
      r.style.strokeDasharray = `${ring * Math.max(0, Math.min(1, frac))} ${ring}`;
      g.querySelector('.nval').textContent = val; g.querySelector('.ncap').textContent = cap;
    };
    set('pv', 'solar-power-variant', EC.pv, fmtW(n.pv), 'Solar', n.pv > 20 ? 1 : 0);
    set('grid', n.exp > 20 ? 'transmission-tower-export' : 'transmission-tower-import', n.exp > 20 ? EC.exp : EC.grid, fmtW(n.g),
      n.exp > 20 ? 'Einspeisung' : n.imp > 20 ? 'Netzbezug' : 'Netz', n.imp > 20 || n.exp > 20 ? 1 : 0);
    set('batt', n.chg > 20 ? 'battery-arrow-up' : n.dis > 20 ? 'battery-arrow-down' : 'battery-high', EC.batt,
      isNaN(n.soc) ? '–' : `${fmt(n.soc, 0)} %`, n.chg > 20 ? `lädt ${fmtW(n.chg)}` : n.dis > 20 ? `entlädt ${fmtW(n.dis)}` : 'Batterie', (n.soc || 0) / 100);
    set('house', 'home-lightning-bolt', EC.house, fmtW(n.house), 'Haus', 1);
    const col = { pvHouse: EC.pv, pvGrid: EC.pv, pvBatt: EC.pv, gridHouse: EC.grid, battHouse: EC.batt, gridBatt: EC.grid };
    card.querySelectorAll('.fdot').forEach(p => {
      const w = f[p.dataset.f] || 0, on = w > 20;
      p.classList.toggle('on', on); p.style.stroke = col[p.dataset.f];
      // mehr Leistung = schneller: 0,1 kW ≈ 4 s, 5 kW ≈ 0,7 s pro Strichlänge
      if (on) p.style.animationDuration = `${Math.max(.7, 4 - Math.log10(w / 100 + 1) * 4.4).toFixed(2)}s`;
    });
  });
  return card;
}

function statTile(icon, color, label) {
  const t = el('div', 'stat', `<div class="sic">${svg(icon)}</div><div class="sval"></div><div class="slab">${esc(label)}</div><div class="ssub"></div>`);
  t.style.setProperty('--c', color);
  return { t, set: (v, sub) => { t.querySelector('.sval').textContent = v; t.querySelector('.ssub').textContent = sub || ''; } };
}
function todayTiles() {
  const g = el('div', 'stats');
  const pv = statTile('weather-sunny', EC.pv, 'Solar heute'), use = statTile('home-lightning-bolt', '#ffffff', 'Verbrauch heute');
  const aut = statTile('leaf', EC.exp, 'Autarkie'), imp = statTile('transmission-tower-import', EC.grid, 'Netzbezug');
  const exp = statTile('transmission-tower-export', EC.exp, 'Einspeisung'), price = statTile('currency-eur', '#ff9f0a', 'Strompreis');
  [pv, use, aut, imp, exp, price].forEach(x => g.appendChild(x.t));
  live.push(() => {
    const d = E.day || {};
    const fcs = layout.forecast || {}, fc = parseFloat(st(fcs.today)), tm = parseFloat(st(fcs.tomorrow));
    pv.set(fmtKWh(d.pv), [!isNaN(fc) ? `Prognose ${fmtKWh(fc)}` : '', !isNaN(tm) ? `morgen ${fmtKWh(tm)}` : ''].filter(Boolean).join(' · '));
    use.set(fmtKWh(d.use), d.self != null && d.pv > .1 ? `${fmt(d.self * 100, 0)} % Eigenverbrauch` : '');
    aut.set(d.autarky == null ? '–' : `${fmt(d.autarky * 100, 0)} %`, 'aus eigenem Strom');
    imp.set(fmtKWh(d.imp), ''); exp.set(fmtKWh(d.exp), '');
    const p = parseFloat(st(eSrc().price));
    price.set(isNaN(p) ? '–' : `${fmt(p * 100, 1)} ct`, 'pro kWh, jetzt');
  });
  return g;
}

/* Tageskurve: Solar (Fläche), Verbrauch (Linie), Batterie-Ladestand (gestrichelt, eigene Skala) */
function chartCard() {
  const card = el('div', 'ecard chart', `<div class="ehead"><b>Heute</b><span class="legend">
    <i style="--c:${EC.pv}"></i>Solar <i style="--c:#fff"></i>Verbrauch <i class="dash" style="--c:${EC.batt}"></i>Batterie</span></div>
    <div class="cwrap"><div class="ymax"></div><svg viewBox="0 0 1440 300" preserveAspectRatio="none" class="csvg"></svg></div>
    <div class="xax"><span>0</span><span>6</span><span>12</span><span>18</span><span>24 Uhr</span></div>`);
  const svgEl = card.querySelector('svg'), ymax = card.querySelector('.ymax');
  let drawnAt = -1;
  live.push(() => {
    if (!E.curve || drawnAt === E.loadedAt) return; drawnAt = E.loadedAt;
    const s = eSrc(), c = E.curve, day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const series = id => (c[id] || []).map(p => [(p.start - day0) / 60000, p.mean]).filter(p => p[1] != null);
    const pv = series(s.pv), g = new Map(series(s.net).map(p => [p[0], p[1]])), b = new Map(series(s.bat).map(p => [p[0], p[1]]));
    const house = pv.map(([m, v]) => [m, Math.max(0, v + (g.get(m) || 0) + (b.get(m) || 0))]);
    const soc = series(s.soc);
    const max = Math.max(1000, ...pv.map(p => p[1]), ...house.map(p => p[1])) * 1.1;
    const y = w => 300 - (w / max) * 290;
    // Lücken > 15 min in der Statistik nicht überbrücken
    const path = (pts, fy) => pts.map(([m, v], i) => `${i && m - pts[i - 1][0] <= 15 ? 'L' : 'M'}${m.toFixed(1)} ${fy(v).toFixed(1)}`).join('');
    const line = pts => path(pts, y);
    const nowM = (Date.now() - day0) / 60000;
    svgEl.innerHTML = `<defs><linearGradient id="pvg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${EC.pv}" stop-opacity=".75"/><stop offset="1" stop-color="${EC.pv}" stop-opacity=".08"/></linearGradient></defs>
      ${[.25, .5, .75].map(f => `<line x1="0" x2="1440" y1="${300 - f * 290}" y2="${300 - f * 290}" class="grid"/>`).join('')}
      ${pv.length ? `<path d="${line(pv)}L${pv[pv.length - 1][0]} 300L${pv[0][0]} 300Z" fill="url(#pvg)"/><path d="${line(pv)}" class="lpv"/>` : ''}
      ${house.length ? `<path d="${line(house)}" class="lhouse"/>` : ''}
      ${soc.length ? `<path d="${path(soc, v => 300 - v / 100 * 290)}" class="lsoc"/>` : ''}
      <line x1="${nowM}" x2="${nowM}" y1="0" y2="300" class="now"/>`;
    ymax.textContent = fmtW(max / 1.1);
  });
  return card;
}

/* Verbraucher jetzt: die stärksten Einzelverbraucher aus der Energie-Konfiguration als Balken */
function consumersCard() {
  const card = el('div', 'ecard cons', '<div class="ehead"><b>Verbraucher jetzt</b><span class="csum"></span></div><div class="rows"></div>');
  const rows = card.querySelector('.rows');
  live.push(() => {
    if (!E.prefs) return;
    const devs = ((E.prefs && E.prefs.device_consumption) || []).filter(d => d.stat_rate)
      .map(d => ({ name: d.name || at(d.stat_rate, 'friendly_name') || d.stat_rate, w: watt(d.stat_rate) || 0 }));
    const n = eNow(), known = devs.reduce((a, d) => a + Math.max(0, d.w), 0);
    const top = devs.filter(d => d.w >= 5).sort((a, b) => b.w - a.w).slice(0, 8);
    const rest = Math.max(0, n.house - known);
    if (rest >= 5) top.push({ name: 'Übrige Verbraucher', w: rest, rest: true });
    const max = Math.max(1, ...top.map(d => d.w));
    rows.innerHTML = top.map(d => `<div class="crow${d.rest ? ' rest' : ''}"><span class="cn">${esc(d.name)}</span>
      <span class="cb"><i style="width:${(d.w / max * 100).toFixed(1)}%"></i></span><span class="cv">${fmtW(d.w)}</span></div>`).join('')
      || '<div class="sub">Gerade kein nennenswerter Verbrauch.</div>';
    card.querySelector('.csum').textContent = `gesamt ${fmtW(n.house)}`;
  });
  return card;
}

function energyPage() {
  header('Energie');
  const sub = el('div', 'sub'); app.appendChild(sub);
  live.push(() => {
    if (!E.prefs) return;
    const n = eNow();
    sub.innerHTML = `${svg('lightning-bolt')}<span>${n.pv > 20 ? `Sonne liefert ${fmtW(n.pv)}` : 'Keine Sonne'}</span><span class="dot">•</span><span>Haus braucht ${fmtW(n.house)}</span>`;
  });
  const top = el('div', 'etop'); top.appendChild(flowCard()); top.appendChild(todayTiles()); app.appendChild(top);
  app.appendChild(chartCard());
  app.appendChild(consumersCard());
  loadEnergy(true);
}
setInterval(() => { if ((location.hash || '').startsWith('#/energy') && !document.hidden) loadEnergy(); }, 60e3);

/* ---------- Laden (evcc-Ladepunkte über die evcc-Integration) ---------- */
/* Ladepunkte aus config.json („loadpoints“: evcc-Ladepunkt-IDs wie in den Entitäten sensor.evcc_<id>_…) */
const LPS = () => layout.loadpoints || [];
const MODES = [['off', 'Aus'], ['smart', 'Smart'], ['now', 'Sofort']];
const MODE_HINT = { off: 'Lädt nicht', smart: 'Lädt mit Sonnenstrom und günstigem Netzstrom', now: 'Lädt sofort mit voller Leistung',
  pv: 'Lädt nur mit Sonnenstrom', minpv: 'Lädt mit Minimum, mehr bei Sonne' };
const lpE = (lp, k) => {
  const pre = { mode: 'select', limit: 'select', vehicle: 'select', connected: 'binary_sensor', charging: 'binary_sensor', boost: 'switch' }[k] || 'sensor';
  const name = { mode: 'mode', limit: 'limit_soc', vehicle: 'vehicle_name', connected: 'connected', charging: 'charging', boost: 'battery_boost',
    power: 'charge_power', soc: 'vehicle_soc', range: 'vehicle_range', energy: 'session_energy', solar: 'session_solar_percentage',
    remaining: 'charge_remaining_duration', phases: 'phases_active' }[k];
  return `${pre}.evcc_${lp}_${name}`;
};
const ok = v => v !== undefined && v !== 'unavailable' && v !== 'unknown' && v !== '' && v !== 'null';
/* Fahrzeugname: evcc liefert „db:67“; den Klartext tragen die Fahrzeug-Sensoren (z. B. sensor.evcc_id_7_vehicle_capacity → „ID.7“) */
function vehicleTitle(v) {
  if (!ok(v)) return '';
  const cap = Object.keys(states).find(e => /^sensor\.evcc_.+_vehicle_capacity$/.test(e));
  const fn = cap && at(cap, 'friendly_name');
  return fn ? fn.replace(/\s*(Fahrzeug)?\s*(Batterie)?kapazität.*$/i, '').replace(/^evcc\s*-\s*/i, '').trim() || 'Auto' : 'Auto';
}
const fmtDur = s => { s = parseFloat(s); if (isNaN(s) || s <= 0) return '–'; const h = Math.floor(s / 3600), m = Math.round(s % 3600 / 60); return h ? `${h} h ${m} min` : `${m} min`; };

function lpCard(lp) {
  const card = el('div', 'ecard lp');
  card.innerHTML = `<div class="lphead"><div><b>${esc(lp.name)}</b><div class="lpstate"></div></div><span class="lppill"></span></div>
    <div class="lpbody">
      <div class="socwrap"><svg viewBox="0 0 200 200" class="socsvg">
        <circle cx="100" cy="100" r="84" class="soctrack"/><circle cx="100" cy="100" r="84" class="socbar" transform="rotate(-90 100 100)"/>
        <line class="soclim" x1="100" y1="8" x2="100" y2="30"/></svg>
        <div class="socin"><div class="socicon"></div><div class="socval"></div><div class="socsub"></div></div></div>
      <div class="lpctl">
        <div class="segment lpmode">${MODES.map(([m, l]) => `<button data-m="${m}">${l}</button>`).join('')}</div>
        <div class="lphint"></div>
        <div class="lplimit"><span>Laden bis</span><div class="stepper"><button class="dn">${svg('minus')}</button><b></b><button class="up">${svg('plus')}</button></div></div>
        <div class="lpfacts"></div>
        <button class="lpboost"><span class="bi">${svg('home-battery')}</span><span><b>Hausbatterie-Boost</b><small>Schnell aus der Hausbatterie laden</small></span><i class="tg"></i></button>
      </div>
    </div>`;
  const C2 = 2 * Math.PI * 84, bar = card.querySelector('.socbar'), lim = card.querySelector('.soclim');
  /* Auswahl bis zur Bestätigung durch evcc (meist ~1–3 s) festhalten, sonst springt sie kurz zurück */
  const hold = {}; const held = (k, cur) => hold[k] && Date.now() - hold[k].t < 6000 && hold[k].v !== cur ? hold[k].v : cur;
  card.querySelectorAll('.lpmode button').forEach(b => b.onclick = () => {
    if (!ok(st(lpE(lp.id, 'mode')))) return;
    hold.mode = { v: b.dataset.m, t: Date.now() };
    card.querySelectorAll('.lpmode button').forEach(x => x.classList.toggle('on', x === b));
    call('select', 'select_option', { option: b.dataset.m }, lpE(lp.id, 'mode'));
  });
  const stepLimit = dir => {
    const id = lpE(lp.id, 'limit'), opts = (at(id, 'options') || []).map(Number).filter(n => n >= 20).sort((a, b) => a - b);
    const cur = Number(held('limit', st(id))); if (!opts.length || isNaN(cur)) return;
    const next = dir > 0 ? opts.find(o => o > cur) : opts.slice().reverse().find(o => o < cur);
    if (next == null) return;
    hold.limit = { v: String(next), t: Date.now() };
    card.querySelector('.stepper b').textContent = `${next} %`;
    call('select', 'select_option', { option: String(next) }, id);
  };
  card.querySelector('.dn').onclick = () => stepLimit(-1);
  card.querySelector('.up').onclick = () => stepLimit(1);
  card.querySelector('.lpboost').onclick = () => { if (ok(st(lpE(lp.id, 'boost')))) call('switch', 'toggle', {}, lpE(lp.id, 'boost')); };

  live.push(() => {
    const v = k => st(lpE(lp.id, k));
    const avail = ok(v('mode'));
    const conn = v('connected') === 'on', charging = v('charging') === 'on';
    const kw = watt(lpE(lp.id, 'power')) || 0, soc = parseFloat(v('soc')), limit = parseFloat(held('limit', v('limit')));
    const veh = vehicleTitle(v('vehicle'));
    card.classList.toggle('charging', charging); card.classList.toggle('empty', !conn);
    card.querySelector('.lppill').textContent = !avail ? 'Keine Verbindung' : charging ? `Lädt · ${fmtW(kw)}` : conn ? 'Angesteckt' : 'Frei';
    card.querySelector('.lpstate').textContent = conn ? (veh || 'Fahrzeug') : 'Kein Fahrzeug angesteckt';
    card.querySelector('.socicon').innerHTML = svg(charging ? 'battery-charging-high' : conn ? 'car-electric' : 'ev-plug-type2');
    const hasSoc = conn && !isNaN(soc);
    card.querySelector('.socval').textContent = hasSoc ? `${fmt(soc, 0)} %` : conn ? '–' : '';
    const rng = parseFloat(v('range'));
    card.querySelector('.socsub').textContent = hasSoc && !isNaN(rng) ? `${fmt(rng, 0)} km` : conn ? '' : 'nicht angesteckt';
    bar.style.strokeDasharray = `${hasSoc ? C2 * soc / 100 : 0} ${C2}`; bar.style.opacity = hasSoc && soc > 0 ? 1 : 0;
    if (!isNaN(limit) && limit > 0) { lim.style.display = ''; lim.setAttribute('transform', `rotate(${limit * 3.6} 100 100)`); } else lim.style.display = 'none';
    const mode = held('mode', v('mode'));
    card.querySelectorAll('.lpmode button').forEach(b => { b.classList.toggle('on', b.dataset.m === mode); b.disabled = !avail; });
    card.querySelector('.lphint').textContent = avail ? (MODE_HINT[mode] || '') : 'evcc ist gerade nicht erreichbar';
    card.querySelector('.stepper b').textContent = isNaN(limit) || limit <= 0 ? '–' : `${fmt(limit, 0)} %`;
    const facts = [];
    if (charging || kw > 0) facts.push(['Leistung', fmtW(kw) + (ok(v('phases')) ? ` · ${v('phases')}-phasig` : '')]);
    if (conn && ok(v('energy'))) facts.push(['Geladen', fmtKWh(parseFloat(v('energy')))]);
    if (conn && ok(v('solar'))) facts.push(['Sonnenanteil', `${fmt(parseFloat(v('solar')), 0)} %`]);
    if (charging && ok(v('remaining'))) facts.push(['Restzeit', fmtDur(v('remaining'))]);
    card.querySelector('.lpfacts').innerHTML = facts.map(([k, x]) => `<div><small>${k}</small><b>${esc(x)}</b></div>`).join('');
    const boost = card.querySelector('.lpboost'); boost.classList.toggle('on', v('boost') === 'on'); boost.style.display = ok(v('boost')) ? '' : 'none';
  });
  return card;
}

function chargePage() {
  header('Laden');
  const sub = el('div', 'sub'); app.appendChild(sub);
  live.push(() => {
    const pv = watt('sensor.evcc_pv_power'), bs = parseFloat(st('sensor.evcc_battery_soc'));
    sub.innerHTML = `${svg('weather-sunny')}<span>Sonne ${fmtW(pv || 0)}</span>` + (isNaN(bs) ? '' : `<span class="dot">•</span>${svg('home-battery')}<span>Hausbatterie ${fmt(bs, 0)} %</span>`);
  });
  const wrap = el('div', 'lps'); LPS().forEach(lp => wrap.appendChild(lpCard(lp))); app.appendChild(wrap);
}

/* ---------- Bereichs-Umschalter oben rechts (statt schwebender Tab-Leiste unten) ---------- */
const TABS = [['', 'home', 'Zuhause'], ['rooms', 'floor-plan', 'Räume'], ['energy', 'lightning-bolt', 'Energie'], ['charge', 'ev-station', 'Laden']];
function tabs() {
  const route = (location.hash || '#/').replace(/^#\/?/, '');
  const bar = el('nav', 'tabs glass');
  TABS.filter(([r]) => tabAllowed(r)).forEach(([r, ic, label]) => {
    const b = el('button', 'tab', svg(ic)); b.setAttribute('aria-label', label); b.title = label;
    b.classList.toggle('on', r === route || (r === 'rooms' && route.startsWith('room/')));
    b.onclick = () => location.hash = '#/' + r; bar.appendChild(b);
  });
  return bar;
}

/* ---------- Detailansicht (Vollbild wie Apple Home) ---------- */
let overlayClear;
function closeDetail() {
  overlay.classList.remove('show'); sheetLive = [];
  clearTimeout(overlayClear);
  overlayClear = setTimeout(() => { if (!overlay.classList.contains('show')) { overlay.innerHTML = ''; showAnchor(); } }, 320);
}
function showOverlay(build, kind = 'detail') {
  clearTimeout(overlayClear);  // ein direkt folgendes Menü (z. B. „Zu Kategorie …“) nicht mit wegräumen
  showAnchor();
  overlay.innerHTML = `<div class="scrim"></div><div class="${kind}"></div>`;
  const box = overlay.lastChild; sheetLive = [];
  build(box);
  overlay.querySelector('.scrim').onclick = closeDetail;
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('show')));
  schedule();
}
function bigSlider({ get, set, color }) {
  const w = el('div', 'bigslider', '<div class="fill"></div>');
  w.style.setProperty('--c', color);
  let drag = false, last = 0, startY, startP;
  const draw = p => { w.firstChild.style.height = p + '%'; };
  w.addEventListener('pointerdown', ev => { drag = true; w.setPointerCapture(ev.pointerId); startY = ev.clientY; startP = get(); w.classList.add('drag'); });
  w.addEventListener('pointermove', ev => {
    if (!drag) return;
    const p = Math.max(0, Math.min(100, Math.round(startP + (startY - ev.clientY) / w.clientHeight * 100)));
    draw(p); w.dataset.p = p;
    if (Date.now() - last > 250) { last = Date.now(); set(p); }
  });
  const end = () => { if (!drag) return; drag = false; w.classList.remove('drag'); if (w.dataset.p != null) set(+w.dataset.p); delete w.dataset.p; };
  w.addEventListener('pointerup', end); w.addEventListener('pointercancel', end);
  return { el: w, update() { if (!drag) draw(get()); } };
}
const pill = (html, fn) => { const b = el('button', 'pill', html); b.onclick = fn; return b; };

function openDetail(it) {
  showOverlay(box => {
    const top = el('div', 'dtop', '<div class="dib"></div><div class="dtx"><div class="dn"></div><div class="ds"></div></div>');
    const x = el('button', 'glass circle', svg('close')); x.onclick = closeDetail; top.appendChild(x);
    top.querySelector('.dn').textContent = it.name;
    box.appendChild(top);
    sheetLive.push(() => {
      const d = describe(it); top.style.setProperty('--c', d.color); top.classList.toggle('on', d.on);
      top.querySelector('.dib').innerHTML = svg(d.icon); top.querySelector('.ds').textContent = `${it.room ? it.room.name + ' · ' : ''}${d.status}`;
    });
    const mid = el('div', 'dmid'); box.appendChild(mid);
    const bottom = el('div', 'dbottom'); box.appendChild(bottom);

    if (it.t === 'light') {
      if (it.dim) {
        const sl = bigSlider({ color: C.light, get: () => st(it.id) === 'on' ? Math.round((at(it.id, 'brightness') || 0) / 2.55) : 0,
          set: p => p < 1 ? call('light', 'turn_off', {}, it.id) : call('light', 'turn_on', { brightness_pct: p }, it.id) });
        mid.appendChild(sl.el); sheetLive.push(sl.update);
      } else {
        const big = el('button', 'bigtoggle', svg('power')); big.onclick = () => toggle(it); mid.appendChild(big);
        sheetLive.push(() => { big.classList.toggle('on', st(it.id) === 'on'); big.style.setProperty('--c', C.light); });
      }
    } else if (it.t === 'cover') {
      const garage = it.kind === 'garage';
      if (it.pos && !garage) {
        const sl = bigSlider({ color: C.climate, get: () => at(it.id, 'current_position') || 0, set: p => call('cover', 'set_cover_position', { position: p }, it.id) });
        mid.appendChild(sl.el); sheetLive.push(sl.update);
      } else {
        const big = el('button', 'bigtoggle', svg(garage ? 'garage-variant' : 'roller-shade')); big.onclick = () => toggle(it); mid.appendChild(big);
        sheetLive.push(() => { big.classList.toggle('on', st(it.id) !== 'closed'); big.style.setProperty('--c', garage ? C.security : C.climate); });
      }
      if (!garage) {
        const aw = it.kind === 'awning';
        bottom.append(pill(svg('arrow-up') + (aw ? 'Ausfahren' : 'Öffnen'), () => call('cover', 'open_cover', {}, it.id)),
          pill(svg('stop') + 'Stopp', () => call('cover', 'stop_cover', {}, it.id)),
          pill(svg('arrow-down') + (aw ? 'Einfahren' : 'Schließen'), () => call('cover', 'close_cover', {}, it.id)));
      }
    } else if (it.t === 'climate') {
      const step = at(it.id, 'target_temp_step') || 0.5, mn = at(it.id, 'min_temp') || 16, mx = at(it.id, 'max_temp') || 30;
      const dial = el('div', 'dial', '<div class="dv"></div><div class="dc"></div>'); mid.appendChild(dial);
      const stp = el('div', 'stepper');
      const setT = dl => call('climate', 'set_temperature', { temperature: Math.min(mx, Math.max(mn, (at(it.id, 'temperature') || 21) + dl)) }, it.id);
      const m = el('button', 'glass circle big', svg('minus')), p = el('button', 'glass circle big', svg('plus'));
      m.onclick = () => setT(-step); p.onclick = () => setT(step); stp.append(m, p); mid.appendChild(stp);
      const modes = (at(it.id, 'hvac_modes') || []).filter(x => ['off', 'heat', 'cool', 'heat_cool'].includes(x));
      const seg = el('div', 'segment glass');
      const bs = modes.map(md => { const b = el('button', '', HVAC[md]); b.dataset.m = md; b.onclick = () => call('climate', 'set_hvac_mode', { hvac_mode: md }, it.id); seg.appendChild(b); return b; });
      bottom.appendChild(seg);
      sheetLive.push(() => {
        const s = st(it.id), t = at(it.id, 'temperature'), c = at(it.id, 'current_temperature');
        const col = s === 'cool' ? C.cool : s === 'heat' ? C.heat : s === 'off' ? '#8e8e93' : C.auto;
        dial.style.setProperty('--c', col);
        dial.querySelector('.dv').textContent = s === 'off' || t == null ? 'Aus' : fmt(t) + '°';
        dial.querySelector('.dc').textContent = c != null ? `Aktuell ${fmt(c)}°` : '';
        bs.forEach(b => b.classList.toggle('on', b.dataset.m === s));
      });
    }
  });
}
function openMenu(title, entries, anchor) {
  showOverlay(box => {
    box.appendChild(el('div', 'mtitle', esc(title)));
    entries.forEach(([ic, label, fn, cls]) => { const b = el('button', 'mitem' + (cls ? ' ' + cls : ''), svg(ic) + `<span>${esc(label)}</span>`); b.onclick = () => { closeDetail(); fn(); }; box.appendChild(b); });
    if (anchor && anchor.isConnected) placeAtAnchor(box, anchor);
  }, 'menu glass');
}
/* Kontextmenü wie in iOS: gehaltene Kachel bleibt scharf über dem Weichzeichner, Menü direkt darunter (oder darüber) */
let anchorHidden = null;
const showAnchor = () => { if (anchorHidden) { anchorHidden.style.visibility = ''; anchorHidden = null; } };
function placeAtAnchor(box, anchor) {
  const r = anchor.getBoundingClientRect(), o = overlay.getBoundingClientRect();
  // echte Layoutgröße (ohne Druck-Verkleinerung), damit der Inhalt der Kopie genauso umbricht wie die Kachel
  const w0 = anchor.offsetWidth, h0 = anchor.offsetHeight, cx = r.left + r.width / 2 - o.left, cy = r.top + r.height / 2 - o.top;
  const scale0 = r.width / w0 || 1;
  const cl = anchor.cloneNode(true);
  cl.querySelectorAll('.fav-badge').forEach(x => x.remove());
  cl.classList.add('menu-anchor'); cl.classList.remove('j2', 'pressing');
  Object.assign(cl.style, { left: cx - w0 / 2 + 'px', top: cy - h0 / 2 + 'px', width: w0 + 'px', height: h0 + 'px', animation: 'none', transition: 'none', transform: `scale(${scale0})` });
  overlay.insertBefore(cl, box);
  anchor.style.visibility = 'hidden'; anchorHidden = anchor;
  void cl.offsetWidth;  // Startzustand übernehmen, dann per CSS-Übergang zur Zielgröße
  cl.style.transition = ''; cl.style.transform = '';
  const vw = o.width, vh = o.height, top0 = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-t')) || 0;
  const w = Math.min(280, vw - 24), h = box.offsetHeight, gap = 10, bottom = cy + h0 / 2 * 1.03, topEdge = cy - h0 / 2 * 1.03;
  let left = Math.min(Math.max(12, cx - w0 / 2), vw - w - 12);
  let top = bottom + gap, origin = 'top';
  if (top + h > vh - 12) { top = topEdge - gap - h; origin = 'bottom'; }
  top = Math.max(top0 + 8, Math.min(top, vh - h - 12));
  Object.assign(box.style, { left: left + 'px', top: top + 'px', right: 'auto', width: w + 'px', transformOrigin: `${origin} ${cx - left < w / 2 ? 'left' : 'right'}` });
}
const openRooms = () => openMenu('Räume', [['home', 'Zuhause', () => location.hash = '#/'], ...layout.rooms.map(r => [r.icon, r.name, () => location.hash = '#/room/' + r.id])]);
const openMore = () => openMenu('Zuhause', [['refresh', 'Neu laden', () => location.reload()], ['image-outline', 'Hintergrundbild', openBgMenu], ...(me && me.is_admin ? [['account-child-outline', 'Benutzer-Zugriff', () => location.hash = '#/access']] : []), ...(Object.keys(prefs).length ? [['restore', 'Eigene Ansicht zurücksetzen', resetPrefs]] : []), ['logout', 'Abmelden', () => { localStorage.removeItem(LS); localStorage.removeItem(BG_LS); location.reload(); }]]);

/* ---------- Kachel-Menü (lange drücken) ---------- */
function openTileMenu(it, anchor) {
  const entries = [[isFav(it.id) ? 'star-off' : 'star', isFav(it.id) ? 'Aus Favoriten entfernen' : 'Als Favorit setzen', () => toggleFav(it.id)]];
  if (hasDetail(it)) entries.push(['tune-variant', 'Details', () => openDetail(it)]);
  if (it.room && it.room.items && it.room.items.some(x => x.id === it.id) && CONTROL.includes(it.t))
    entries.push([isHidden(it.id) ? 'eye' : 'eye-off', isHidden(it.id) ? 'Auf Startseite einblenden' : 'Auf Startseite ausblenden', () => toggleHidden(it.id)]);
  entries.push([isTall(it) ? 'arrow-collapse-vertical' : 'arrow-expand-vertical', isTall(it) ? 'Normale Größe' : 'Doppelte Höhe', () => toggleSize(it)]);
  entries.push(['tag-outline', 'Zu Kategorie …', () => setTimeout(() => openCatMenu(it, anchor), 30)]);
  entries.push(['pencil', 'Ansicht bearbeiten', () => setEditing(true, anchor)]);
  openMenu((anchor && anchor.querySelector('.tn')?.textContent) || it.name, entries, anchor);
}

function openCatMenu(it, anchor) {
  const entries = userCats().map(c => [c.items.includes(it.id) ? 'checkbox-marked-circle' : 'checkbox-blank-circle-outline', c.name, () => toggleCatItem(c.id, it.id)]);
  entries.push(['plus', 'Neue Kategorie …', () => newCat(it.id)]);
  openMenu('Kategorien · ' + ((anchor && anchor.querySelector('.tn')?.textContent) || it.name), entries, anchor);
}

/* ---------- Kacheln anordnen (Bearbeiten-Modus): kurz halten, dann ziehen ---------- */
function enableReorder(g, key) {
  let drag = null;
  const tiles = () => [...g.children].filter(c => c.classList.contains('tile'));
  const block = ev => { if (drag) ev.preventDefault(); };
  document.addEventListener('touchmove', block, { passive: false });
  g.addEventListener('pointerdown', ev => {
    const t = ev.target.closest('.tile'); if (!t || ev.target.closest('.fav-badge') || drag) return;
    const x0 = ev.clientX, y0 = ev.clientY;
    const timer = setTimeout(() => {
      drag = { t, px: x0, py: y0 }; t.classList.add('dragging'); navigator.vibrate && navigator.vibrate(10);
      try { g.setPointerCapture(ev.pointerId); } catch (e) {}
      place();
    }, 180);
    const cancel = () => { clearTimeout(timer); t.removeEventListener('pointermove', early); };
    const early = e => { if (!drag && Math.hypot(e.clientX - x0, e.clientY - y0) > 8) cancel(); };
    t.addEventListener('pointermove', early);
    t.addEventListener('pointerup', cancel, { once: true }); t.addEventListener('pointercancel', cancel, { once: true });
  });
  function place() {
    const { t, px, py } = drag;
    t.style.transform = ''; const r = t.getBoundingClientRect();
    t.style.transform = `translate(${px - (r.left + r.width / 2)}px,${py - (r.top + r.height / 2)}px) scale(1.04)`;
  }
  g.addEventListener('pointermove', ev => {
    if (!drag) return;
    drag.px = ev.clientX; drag.py = ev.clientY;
    const t = drag.t, sr = scroller.getBoundingClientRect();
    if (ev.clientY < sr.top + 50) scroller.scrollTop -= 14; else if (ev.clientY > sr.bottom - 60) scroller.scrollTop += 14;
    const hit = tiles().find(o => { if (o === t) return false; const r = o.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; });
    if (hit) {
      const first = tiles().indexOf(hit) < tiles().indexOf(t);
      const r = hit.getBoundingClientRect();
      if (first || ev.clientX > r.left + r.width / 2) g.insertBefore(t, first ? hit : hit.nextSibling);
    }
    place();
  });
  const end = () => {
    if (!drag) return;
    const t = drag.t; drag = null; t.classList.remove('dragging'); t.style.transform = '';
    const ids = tiles().map(x => x.dataset.id).filter(Boolean);
    if (key === 'fav') prefs.fav = ids;
    else if (key.startsWith('c:')) { const c = catById(key.slice(2)); if (c) c.items = ids; }
    else (prefs.order = prefs.order || {})[key] = ids;
    savePrefs();
  };
  g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
}

/* Live-Texte (Wetter-Zeile, Chips, Status) sofort statt erst im nächsten Frame setzen – sonst wächst das Layout danach nach */
const flushLive = () => { raf && cancelAnimationFrame(raf); raf = 0; live.forEach(f => f()); sheetLive.forEach(f => f()); };
function renderKeep() { const y = scroller.scrollTop; render(); flushLive(); scroller.scrollTop = y; }
/* Bearbeiten an/aus: eingeblendete Szenen/Knöpfe verschieben den Inhalt → die angefasste (oder oberste sichtbare)
   Kachel bleibt an derselben Stelle auf dem Bildschirm, statt wegzuspringen */
function setEditing(on, anchor) {
  /* Mittelpunkt der Kachel: bleibt beim Drücken (Verkleinern) und Wackeln (Drehen) exakt gleich und ist nicht gerundet */
  const lay = e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
  const all = () => [...app.querySelectorAll('[data-id]')];
  if (!anchor || !anchor.dataset || !anchor.dataset.id || !anchor.isConnected)
    anchor = all().find(e => !e.dataset.id.startsWith('scene:') && lay(e) + e.offsetHeight / 2 > scroller.getBoundingClientRect().top + 8);
  const id = anchor && anchor.dataset.id, idx = id ? all().filter(e => e.dataset.id === id).indexOf(anchor) : -1;
  const y0 = anchor ? lay(anchor) : 0;
  editing = on; renderKeep();
  if (idx < 0) return;
  const now = all().filter(e => e.dataset.id === id)[idx];
  if (now) {
    const want = scroller.scrollTop + lay(now) - y0;
    scroller.scrollTop = want;
    /* Ganz unten wird die Seite beim Beenden kürzer als nötig → Platz unten ergänzen, damit nichts nach oben rutscht */
    const miss = want - scroller.scrollTop;
    if (miss > 0.5) { app.style.paddingBottom = `calc(${getComputedStyle(app).paddingBottom} + ${Math.ceil(miss)}px)`; scroller.scrollTop = want; }
  }
  /* Die echte Kachel übernimmt das Zurückschrumpfen der Menü-Kopie selbst (Eigenschaft „scale“ läuft
     unabhängig vom Wackeln), statt dass die Kopie ausblendet und die Kachel darunter nachspringt */
  const cl = overlay.querySelector('.menu-anchor');
  if (cl && now) {
    cl.remove();
    now.style.scale = '1.03'; now.style.boxShadow = '0 14px 40px rgba(0,0,0,.35)';
    void now.offsetWidth;
    now.style.transition = 'scale .35s cubic-bezier(.25,.1,.25,1), box-shadow .35s';
    now.style.scale = ''; now.style.boxShadow = '';
    setTimeout(() => { now.style.transition = ''; }, 400);
  }
}


/* ---------- Benutzer-Zugriff (nur Admin) ---------- */
const accOpen = new Set();
async function accessPage() {
  header('Benutzer-Zugriff', () => location.hash = '#/');
  app.appendChild(el('div', 'sub', 'Eingeschränkte Benutzer sehen nur, was hier freigegeben ist. Nur Ausblenden in dieser App, kein Schutz in Home Assistant.'));
  let users;
  try {
    users = window.__DEMO ? [{ id: 'kind1', name: 'Kind 1' }, { id: 'kind2', name: 'Kind 2' }, { id: 'partner', name: 'Partner' }]
      : (await send({ type: 'config/auth/list' })).filter(u => u.is_active && !u.system_generated && (u.group_ids || []).includes('system-users'));
  } catch (e) { app.appendChild(el('div', 'sub', 'Benutzerliste nicht verfügbar')); return; }
  access = access && access.users ? access : { users: {} };
  const rule = id => (access.users[id] = access.users[id] || { restricted: false, rooms: {}, devices: {}, scenes: {}, tabs: {} });
  const change = () => { saveAccess(); draw(); };
  const sw = (label, on, fn, sub, cls) => {
    const r = el('button', 'arow' + (cls ? ' ' + cls : ''), `<span class="al">${label}${sub ? `<small>${sub}</small>` : ''}</span><i class="sw${on ? ' on' : ''}"></i>`);
    r.onclick = () => fn(!on); return r;
  };
  const wrap = el('div', 'accs'); app.appendChild(wrap);
  const draw = () => {
    const y = scroller.scrollTop; wrap.innerHTML = '';
    users.forEach(u => {
      const ru = rule(u.id), card = el('div', 'ecard acc');
      card.appendChild(sw(`<b>${esc(u.name)}</b>`, !!ru.restricted, v => { ru.restricted = v; change(); }, ru.restricted ? 'Eingeschränkt' : 'Sieht alles', 'ahead'));
      if (ru.restricted) {
        card.appendChild(el('div', 'asec', 'Reiter'));
        [['energy', 'Energie'], ['charge', 'Laden']].forEach(([k, l]) => card.appendChild(sw(l, !!ru.tabs[k], v => { ru.tabs[k] = v; change(); })));
        if (fullLayout.scenes.length) {
          card.appendChild(el('div', 'asec', 'Szenen'));
          fullLayout.scenes.forEach(sc => card.appendChild(sw(esc(sc.name), !!ru.scenes[sc.name], v => { ru.scenes[sc.name] = v; change(); })));
        }
        card.appendChild(el('div', 'asec', 'Räume und Geräte'));
        fullLayout.rooms.forEach(r => {
          const devs = r.items.filter(i => CONTROL.includes(i.t)), key = u.id + '/' + r.id, open = accOpen.has(key);
          const n = devs.filter(i => devAllowed(ru, r.id, i.id)).length;
          const row = el('div', 'aroom');
          const head = sw(esc(r.name), !!ru.rooms[r.id], v => { ru.rooms[r.id] = v; r.items.forEach(i => delete ru.devices[i.id]); change(); }, `${n} von ${devs.length} Geräten`);
          const more = el('button', 'amore' + (open ? ' open' : ''), svg('chevron-down')); more.setAttribute('aria-label', 'Geräte');
          more.onclick = ev => { ev.stopPropagation(); open ? accOpen.delete(key) : accOpen.add(key); draw(); };
          row.append(head, more); card.appendChild(row);
          if (open) devs.forEach(i => card.appendChild(sw(esc(i.name), devAllowed(ru, r.id, i.id), v => {
            if (v === !!ru.rooms[r.id]) delete ru.devices[i.id]; else ru.devices[i.id] = v; change();
          }, null, 'adev')));
        });
      }
      wrap.appendChild(card);
    });
    scroller.scrollTop = y;
  };
  draw();
}

/* ---------- Router ---------- */
function render() {
  live = []; closeDetail(); app.innerHTML = ''; app.style.paddingBottom = '';
  const route = (location.hash || '#/').replace(/^#\/?/, '');
  const [kind, id] = route.split('/');
  page = kind || 'home';
  if (((kind === 'energy' || kind === 'charge') && !tabAllowed(kind)) || (kind === 'access' && !(me && me.is_admin))) { location.hash = '#/'; return; }
  if (kind === 'access') accessPage(); else if (kind === 'room') roomPage(id); else if (kind === 'cat') catPage(id); else if (kind === 'energy') energyPage(); else if (kind === 'charge') chargePage(); else if (kind === 'rooms') roomsPage(); else homePage();
  document.body.classList.toggle('is-editing', editing);
  scroller.scrollTop = 0; rendered = true; schedule();
}
window.addEventListener('hashchange', render);

(async () => {
  app.innerHTML = '<div class="sub" style="margin-top:40vh;justify-content:center">Verbinde …</div>';
  try { await handleCallback(); } catch (e) { console.error(e); localStorage.removeItem(LS); history.replaceState(null, '', location.pathname); }
  setup = await (await fetch('setup.json?' + Date.now())).json();
  if (window.__DEMO) { states = window.__DEMO.states; await updateLayout(window.__DEMO.registry); firstLoadDone(); } else connect();
  await firstLoad;
  await loadAccess();
  render();
})();
})();
