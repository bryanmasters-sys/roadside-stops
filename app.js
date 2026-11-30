{
'use strict';

const OSRM = 'https://router.project-osrm.org';
const PHOTON = 'https://photon.komoot.io/api/';
const WEEK = 10080;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NEAR_PAGE = 12;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const store = {
  get(k, d) { try { const v = localStorage.getItem('rs.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('rs.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const S = {
  places: [],
  checked: '',
  tab: store.get('tab', 'near'),
  me: null,
  near: null,
  nearShown: NEAR_PAGE,
  trip: null,
  visited: store.get('visited', {}),
  hideBeen: store.get('hideBeen', false),
  maxDetour: store.get('maxDetour', 15),
  recent: store.get('recentDest', []),
  q: '',
};

/* ---------- geometry and routing ---------- */
function miles(a, b) {
  const R = 3958.8, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Rough road estimate used when the routing service can't be reached.
const estSec = (mi) => (mi * 1.3) / 50 * 3600;

async function getJSON(url, ms = 12000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

async function table(coords, sources, destinations) {
  const path = coords.map((c) => c.lng.toFixed(5) + ',' + c.lat.toFixed(5)).join(';');
  const url = `${OSRM}/table/v1/driving/${path}?sources=${sources.join(';')}&destinations=${destinations.join(';')}&annotations=duration,distance`;
  const j = await getJSON(url);
  if (j.code !== 'Ok') throw new Error(j.code || 'routing failed');
  return j;
}

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('unsupported')); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      (e) => reject(e),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 120000 });
  });
}

/* ---------- opening hours ---------- */
function ranges(p) {
  if (!p.hours || !p.hours.length) return null;
  return p.hours.map((h) => {
    if (!h.close) return [0, WEEK * 2]; // open 24 hours
    const s = h.open.day * 1440 + h.open.hour * 60 + h.open.minute;
    let e = h.close.day * 1440 + h.close.hour * 60 + h.close.minute;
    if (e <= s) e += WEEK;
    return [s, e];
  });
}
const fmtCache = {};
function weekMinute(ms, tz) {
  const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }));
  const parts = f.formatToParts(new Date(ms));
  const g = (t) => parts.find((x) => x.type === t).value;
  return DAYS.indexOf(g('weekday')) * 1440 + (+g('hour') % 24) * 60 + +g('minute');
}
function clock(min) {
  const m = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 || 12, ap = h < 12 ? 'AM' : 'PM';
  if (h === 0 && mm === 0) return 'midnight';
  if (h === 12 && mm === 0) return 'noon';
  return mm ? `${h12}:${String(mm).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
}
function statusAt(p, ms) {
  const R = ranges(p);
  if (!R) return { state: 'unknown', text: 'Hours not listed' };
  const t = weekMinute(ms, p.tz);
  for (const [s, e] of R) {
    for (const tt of [t, t + WEEK]) {
      if (tt >= s && tt < e) {
        if (e - s >= WEEK) return { state: 'open', text: 'Open 24 hours' };
        const left = e - tt;
        return left <= 45
          ? { state: 'soon', text: `Closes ${clock(e)} (${left} min)` }
          : { state: 'open', text: `Open until ${clock(e)}` };
      }
    }
  }
  let wait = Infinity;
  for (const [s] of R) { let d = s - t; while (d < 0) d += WEEK; wait = Math.min(wait, d); }
  const at = t + wait;
  const dayDiff = Math.floor(at / 1440) - Math.floor(t / 1440);
  const when = dayDiff === 0 ? clock(at) : dayDiff === 1 ? 'tomorrow ' + clock(at) : DAYS[Math.floor(at / 1440) % 7] + ' ' + clock(at);
  return { state: 'closed', text: `Closed · opens ${when}` };
}
const localTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/* ---------- formatting ---------- */
const fmtMin = (sec) => { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ' ' + (m % 60) + ' min' : ''}`; };
const fmtMi = (mi) => (mi < 10 ? mi.toFixed(1) : Math.round(mi)) + ' mi';
const why = (p) => p.sources.map((s) => (s.rank ? `${s.label} #${s.rank}` : s.label)).join(' · ');
const telHref = (ph) => 'tel:+1' + ph.replace(/\D/g, '');
const today = () => new Date().toLocaleDateString('en-CA');

function directionsTo(p) {
  const q = new URLSearchParams({ api: '1', destination: [p.name, p.address || p.city + ', KS'].join(', '), travelmode: 'driving' });
  if (p.google_place_id) q.set('destination_place_id', p.google_place_id);
  return 'https://www.google.com/maps/dir/?' + q;
}
function addStop(p, dest) {
  const q = new URLSearchParams({ api: '1', destination: dest.lat + ',' + dest.lng, waypoints: [p.name, p.address || p.city + ', KS'].join(', '), travelmode: 'driving' });
  if (p.google_place_id) q.set('waypoint_place_ids', p.google_place_id);
  return 'https://www.google.com/maps/dir/?' + q;
}

function card(p, opt = {}) {
  const been = S.visited[p.id];
  const st = opt.status || statusAt(p, Date.now());
  const where = p.address || `${p.city}, KS` + (p.location_precision === 'town center' ? ' (town only)' : '');
  const alias = p.google_name ? `<span class="alias">Listed on Google as ${esc(p.google_name)}</span>` : '';
  const time = opt.time ? `<div class="time">${opt.time}</div>` : '';
  const hours = p.hours_text ? `<ul>${p.hours_text.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : '<p class="note">No hours listed.</p>';
  const notes = [
    p.tz === 'America/Denver' ? 'On Mountain Time (one hour behind Wichita).' : '',
    p.match === 'unresolved' ? p.match_note : '',
    p.prior_hours_note ? 'Earlier note: ' + p.prior_hours_note : '',
    p.notes || '',
  ].filter(Boolean).map((n) => `<p class="note">${esc(n)}</p>`).join('')
    + (p.alt_phone ? `<p class="note">Other phone: <a href="${esc(telHref(p.alt_phone))}">${esc(p.alt_phone)}</a></p>` : '');
  const call = p.phone ? `<a class="btn" href="${esc(telHref(p.phone))}">Call ${esc(p.phone)}</a>` : '';
  const rating = p.rating ? `<p class="rating"><b>★ ${p.rating.toFixed(1)}</b> <span>(${Number(p.rating_count || 0).toLocaleString()} Google reviews)</span></p>` : '';
  const about = p.summary ? `<p class="about">${esc(p.summary)}</p>` : '';
  const site = p.website && /^https:\/\//.test(p.website)
    ? `<a href="${esc(p.website)}">${/facebook\.com/.test(p.website) ? 'Facebook' : 'Website'}</a>` : '';
  const menu = 'https://www.google.com/search?q=' + encodeURIComponent(`${p.name} ${p.city} KS menu`);
  const links = `<p class="links"><a href="${esc(menu)}">Menu</a>${site}<a href="${esc(p.maps_url)}">Reviews &amp; photos</a></p>`;
  const stop = opt.dest ? `<a class="btn primary" href="${esc(addStop(p, opt.dest))}">Add as stop</a>` : `<a class="btn primary" href="${esc(directionsTo(p))}">Go</a>`;
  return `<article class="card${been ? ' been' : ''}">
    <div class="main">
      <h3>${esc(p.name)}</h3>${alias}
      <p class="where">${esc(where)}</p>
      <p class="food">${esc(p.cuisine)}</p>${rating}${about}
      <p class="status ${st.state}">${esc(st.text)}</p>
      <p class="why">${esc(why(p))}</p>
    </div>${time}${links}
    <div class="actions">${stop}${call}<a class="btn" href="${esc(p.maps_url)}">Maps</a>
      <button class="btn been-btn" data-been="${esc(p.id)}" aria-pressed="${been ? 'true' : 'false'}">${been ? '✓ Been there' : 'Been there'}</button></div>
    <details><summary>Hours and notes</summary>${hours}${notes}<p class="note">Checked ${esc(p.checked)}.</p></details>
  </article>`;
}
const visible = (p) => !(S.hideBeen && S.visited[p.id]);

/* ---------- maps ---------- */
const KANSAS = [[36.99, -102.05], [40.0, -94.6]];
const PIN = { open: '#16893f', soon: '#d08a00', closed: '#c62f26', unknown: '#7b8794' };
const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
});
const pinStyle = (state, been) => ({ radius: 9, color: '#ffffff', weight: 2, opacity: been ? 0.6 : 1, fillColor: PIN[state], fillOpacity: been ? 0.35 : 0.95 });
function popup(p, st, dest) {
  const been = S.visited[p.id];
  const go = dest ? `<a class="btn primary" href="${esc(addStop(p, dest))}">Add as stop</a>` : `<a class="btn primary" href="${esc(directionsTo(p))}">Go</a>`;
  return `<h3>${esc(p.name)}</h3>
    <p class="where">${esc(p.address || p.city + ', KS')}</p>
    <p class="food">${esc(p.cuisine)}</p>
    <p class="status ${st.state}">${esc(st.text)}</p>
    <p class="why">${esc(why(p))}</p>
    <div class="actions">${go}${p.phone ? `<a class="btn" href="${esc(telHref(p.phone))}">Call ${esc(p.phone)}</a>` : ''}<a class="btn" href="${esc(p.maps_url)}">Maps</a>
    <button class="btn been-btn" data-been="${esc(p.id)}" aria-pressed="${been ? 'true' : 'false'}">${been ? '✓ Been there' : 'Been there'}</button></div>`;
}
function meDot(layer) {
  if (!S.me) return;
  L.circleMarker([S.me.lat, S.me.lng], { radius: 14, stroke: false, fillColor: '#1a73e8', fillOpacity: 0.18, interactive: false }).addTo(layer);
  L.circleMarker([S.me.lat, S.me.lng], { radius: 7, color: '#ffffff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).bindTooltip('You').addTo(layer);
}

const M = { map: null, layer: null, placed: false };
function renderMap() {
  if (!window.L) { $('#map').innerHTML = '<p class="empty">The map couldn\'t load.</p>'; return; }
  if (!M.map) {
    M.map = L.map('map', { zoomSnap: 0.5 }).fitBounds(KANSAS);
    tiles().addTo(M.map);
    M.layer = L.layerGroup().addTo(M.map);
  }
  M.layer.clearLayers();
  const now = Date.now();
  for (const p of S.places) {
    if (!visible(p)) continue;
    const st = statusAt(p, now);
    L.circleMarker([p.lat, p.lng], pinStyle(st.state, !!S.visited[p.id])).bindPopup(() => popup(p, st)).addTo(M.layer);
  }
  meDot(M.layer);
  setTimeout(() => {
    M.map.invalidateSize();
    if (!M.placed && S.me) { M.map.setView([S.me.lat, S.me.lng], 9); M.placed = true; }
  }, 0);
}
async function mapCenterMe() {
  const msg = $('#map-msg');
  msg.className = 'msg'; msg.textContent = 'Finding you…';
  try { S.me = await locate(); } catch (e) {
    msg.className = 'msg warn';
    msg.textContent = e && e.code === 1 ? 'Location is blocked. Allow it for this site in Chrome settings.' : 'Couldn\'t get your location. Try again.';
    return;
  }
  msg.textContent = '';
  M.placed = true;
  renderMap();
  M.map.setView([S.me.lat, S.me.lng], 10);
}

const T = { map: null, layer: null };
function renderTripMap(rows) {
  const el = $('#trip-map');
  if (!window.L || !S.trip) { el.hidden = true; return; }
  el.hidden = false;
  if (!T.map) {
    T.map = L.map(el, { scrollWheelZoom: false, zoomSnap: 0.5 });
    tiles().addTo(T.map);
    T.layer = L.layerGroup().addTo(T.map);
  }
  T.layer.clearLayers();
  const { dest, origin, line, depart } = S.trip;
  const path = line || [[origin.lat, origin.lng], [dest.lat, dest.lng]];
  L.polyline(path, { color: '#1b4d8f', weight: 5, opacity: 0.75, dashArray: line ? null : '8 10' }).addTo(T.layer);
  L.circleMarker([dest.lat, dest.lng], { radius: 8, color: '#ffffff', weight: 3, fillColor: '#141a22', fillOpacity: 1 }).bindTooltip(dest.label).addTo(T.layer);
  for (const r of rows) {
    const st = statusAt(r.p, depart + r.to * 1000);
    const txt = `Arrive ~${localTime(depart + r.to * 1000)} · ${st.state === 'closed' ? st.text.replace('Closed', 'Closed when you arrive') : st.text} · +${fmtMin(r.detour)}`;
    L.circleMarker([r.p.lat, r.p.lng], pinStyle(st.state, !!S.visited[r.p.id])).bindPopup(() => popup(r.p, { state: st.state, text: txt }, dest)).addTo(T.layer);
  }
  meDot(T.layer);
  setTimeout(() => {
    T.map.invalidateSize();
    if (!S.trip.fitted) { T.map.fitBounds(L.latLngBounds(path).pad(0.1)); S.trip.fitted = true; }
  }, 0);
}

/* ---------- Near me ---------- */
async function runNear() {
  const msg = $('#near-msg');
  msg.className = 'msg'; msg.textContent = 'Finding you…';
  try { S.me = await locate(); } catch (e) {
    msg.className = 'msg warn';
    msg.textContent = e && e.code === 1 ? 'Location is blocked. Allow it for this site in Chrome settings.' : 'Couldn\'t get your location. Try again.';
    return;
  }
  msg.textContent = 'Getting drive times…';
  const cand = S.places.map((p) => ({ p, mi: miles(S.me, p) })).sort((a, b) => a.mi - b.mi).slice(0, 40);
  let rows, est = false;
  try {
    const j = await table([S.me, ...cand.map((c) => c.p)], [0], cand.map((_, i) => i + 1));
    rows = cand.map((c, i) => ({ p: c.p, sec: j.durations[0][i], mi: j.distances[0][i] / 1609.34 }));
  } catch {
    est = true;
    rows = cand.map((c) => ({ p: c.p, sec: estSec(c.mi), mi: c.mi * 1.3 }));
  }
  S.near = { rows: rows.filter((r) => r.sec != null).sort((a, b) => a.sec - b.sec), est, at: Date.now() };
  S.nearShown = NEAR_PAGE;
  msg.textContent = est ? 'Drive times are rough estimates (no connection to the routing service).' : `Updated ${localTime(S.near.at)}`;
  $('#near-go').textContent = 'Refresh';
  renderNear();
}
function renderNear() {
  const box = $('#near-list');
  if (!S.near) { box.innerHTML = '<p class="empty">Tap "Use my location" to see your saved places sorted by drive time.</p>'; $('#near-more').hidden = true; return; }
  const rows = S.near.rows.filter((r) => visible(r.p));
  const tilde = S.near.est ? '~' : '';
  box.innerHTML = rows.slice(0, S.nearShown).map((r) => card(r.p, {
    time: `<b>${tilde}${fmtMin(r.sec)}</b><span>${tilde}${fmtMi(r.mi)}</span>`,
  })).join('') || '<p class="empty">Nothing to show.</p>';
  $('#near-more').hidden = rows.length <= S.nearShown;
}

/* ---------- On my way ---------- */
async function searchDest(q) {
  const picks = $('#trip-picks');
  picks.innerHTML = '<p class="msg">Searching…</p>';
  let list = [];
  try {
    const j = await getJSON(`${PHOTON}?q=${encodeURIComponent(q)}&limit=8&lat=38.5&lon=-98&lang=en`);
    list = (j.features || []).filter((f) => (f.properties.countrycode || '').toUpperCase() === 'US').slice(0, 5).map((f) => {
      const pr = f.properties;
      const line1 = pr.name || [pr.housenumber, pr.street].filter(Boolean).join(' ');
      const line2 = [pr.housenumber && pr.name ? [pr.housenumber, pr.street].join(' ') : '', pr.city || pr.county, pr.state].filter(Boolean).join(', ');
      return { label: line1 || line2, sub: line1 ? line2 : '', lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
    });
  } catch {
    picks.innerHTML = '<p class="msg warn">Search needs a connection. Try again when you have signal.</p>';
    return;
  }
  // Saved places whose name matches can be destinations too.
  const ql = q.toLowerCase();
  const saved = S.places.filter((p) => p.name.toLowerCase().includes(ql)).slice(0, 3)
    .map((p) => ({ label: p.name, sub: p.city + ', KS', lat: p.lat, lng: p.lng }));
  showPicks([...saved, ...list], 'No matches. Try a town name.');
}
function showPicks(list, emptyText) {
  S.pickList = list;
  $('#trip-picks').innerHTML = list.length
    ? list.map((d, i) => `<button type="button" class="pick" data-pick="${i}">${esc(d.label)}${d.sub ? `<small>${esc(d.sub)}</small>` : ''}</button>`).join('')
    : (emptyText ? `<p class="msg">${esc(emptyText)}</p>` : '');
}
function showRecent() {
  if (S.trip || !S.recent.length) { $('#trip-picks').innerHTML = ''; return; }
  showPicks(S.recent, '');
}
function departMs() {
  const v = $('#trip-leave').value;
  if (!v) return Date.now();
  const [h, m] = v.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() - 30 * 60000) d.setDate(d.getDate() + 1);
  return d.getTime();
}
async function runTrip(dest) {
  const msg = $('#trip-msg');
  $('#trip-picks').innerHTML = '';
  S.recent = [dest, ...S.recent.filter((r) => r.label !== dest.label)].slice(0, 5);
  store.set('recentDest', S.recent);
  msg.className = 'msg'; msg.textContent = 'Finding you…';
  try { S.me = await locate(); } catch (e) {
    msg.className = 'msg warn';
    msg.textContent = e && e.code === 1 ? 'Location is blocked. Allow it for this site in Chrome settings.' : 'Couldn\'t get your location. Try again.';
    return;
  }
  msg.textContent = 'Checking the route…';
  const O = S.me, D = dest, direct = miles(O, D);
  // Generous straight-line prefilter; the routing service decides.
  const cand = S.places.map((p) => ({ p, extra: miles(O, p) + miles(p, D) - direct }))
    .filter((c) => c.extra < 55).sort((a, b) => a.extra - b.extra).slice(0, 90);
  let rows = [], base, est = false, line = null;
  const routeReq = getJSON(`${OSRM}/route/v1/driving/${O.lng.toFixed(5)},${O.lat.toFixed(5)};${D.lng.toFixed(5)},${D.lat.toFixed(5)}?overview=simplified&geometries=geojson`)
    .then((j) => { line = j.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]); })
    .catch(() => {});
  try {
    const n = cand.length;
    const coords = [O, D, ...cand.map((c) => c.p)];
    const src = [0, ...cand.map((_, i) => i + 2)], dst = [1, ...cand.map((_, i) => i + 2)];
    const j = await table(coords, src, dst);
    base = j.durations[0][0];
    for (let k = 1; k <= n; k++) {
      const to = j.durations[0][k], from = j.durations[k][0];
      if (to == null || from == null) continue;
      rows.push({ p: cand[k - 1].p, to, detour: Math.max(0, to + from - base), mi: j.distances[0][k] / 1609.34 });
    }
  } catch {
    est = true;
    base = estSec(direct);
    rows = cand.map((c) => ({ p: c.p, to: estSec(miles(O, c.p)), detour: estSec(c.extra), mi: miles(O, c.p) * 1.3 }));
  }
  await routeReq;
  S.trip = { dest, origin: O, line, rows, base, est, depart: departMs(), fitted: false };
  renderTrip();
}
function renderTrip() {
  const msg = $('#trip-msg'), box = $('#trip-list');
  if (!S.trip) { box.innerHTML = ''; $('#trip-map').hidden = true; showRecent(); return; }
  const { dest, base, est, depart } = S.trip;
  const tilde = est ? '~' : '';
  const rows = S.trip.rows.filter((r) => r.detour <= S.maxDetour * 60 && visible(r.p)).sort((a, b) => a.to - b.to);
  msg.className = 'msg';
  msg.innerHTML = `<span class="dest">To <b>${esc(dest.label)}</b>: ${tilde}${esc(fmtMin(base))} direct.</span> ` +
    (est ? 'Times are rough estimates (no connection to the routing service). ' : '') +
    `${rows.length} saved place${rows.length === 1 ? '' : 's'} within ${S.maxDetour} min of your route, in the order you'd reach them.`;
  box.innerHTML = rows.map((r) => {
    const arrive = depart + r.to * 1000;
    const st = statusAt(r.p, arrive);
    const label = st.state === 'unknown' ? 'Hours not listed' : st.state === 'closed' ? st.text.replace('Closed', 'Closed when you arrive') : st.text;
    return card(r.p, {
      dest,
      status: { state: st.state, text: `Arrive ~${localTime(arrive)} · ${label}` },
      time: `<b class="plus">+${tilde}${fmtMin(r.detour)}</b><span>${tilde}${fmtMin(r.to)} away</span>`,
    });
  }).join('') || '<p class="empty">None of your saved places are that close to this route. Try a bigger limit.</p>';
  renderTripMap(rows);
}

/* ---------- All ---------- */
function renderAll() {
  const q = S.q.trim().toLowerCase();
  const list = S.places.filter((p) => visible(p) && (!q || [p.name, p.city, p.cuisine, p.google_name].join(' ').toLowerCase().includes(q)));
  let town = '', html = '';
  for (const p of list) {
    if (p.city !== town) { town = p.city; html += `<h2 class="town">${esc(town)}</h2>`; }
    const t = S.me ? `<b>~${fmtMi(miles(S.me, p))}</b><span>straight line</span>` : '';
    html += card(p, { time: t });
  }
  $('#all-list').innerHTML = html || '<p class="empty">No matches.</p>';
}

/* ---------- shell ---------- */
function render() {
  for (const t of ['near', 'trip', 'map', 'all']) {
    $('#view-' + t).hidden = S.tab !== t;
    $('#tab-' + t).setAttribute('aria-selected', String(S.tab === t));
  }
  if (S.tab === 'near') renderNear();
  if (S.tab === 'trip') renderTrip();
  if (S.tab === 'map') renderMap();
  if (S.tab === 'all') renderAll();
}

function wire() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    S.tab = b.dataset.tab; store.set('tab', S.tab); render(); window.scrollTo(0, 0);
  }));
  $('#near-go').addEventListener('click', runNear);
  $('#map-me').addEventListener('click', mapCenterMe);
  $('#near-more').addEventListener('click', () => { S.nearShown += NEAR_PAGE; renderNear(); });
  $('#trip-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#trip-to').value.trim();
    if (q) { S.trip = null; $('#trip-list').innerHTML = ''; $('#trip-msg').textContent = ''; searchDest(q); }
  });
  $('#trip-picks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    const d = S.pickList[+b.dataset.pick];
    $('#trip-to').value = d.label;
    runTrip(d);
  });
  const sel = $('#trip-detour');
  sel.value = String(S.maxDetour);
  sel.addEventListener('change', () => { S.maxDetour = +sel.value; store.set('maxDetour', S.maxDetour); renderTrip(); });
  $('#trip-leave').addEventListener('change', () => { if (S.trip) { S.trip.depart = departMs(); renderTrip(); } });
  $('#all-q').addEventListener('input', (e) => { S.q = e.target.value; renderAll(); });
  const hide = $('#hide-been');
  hide.checked = S.hideBeen;
  hide.addEventListener('change', () => { S.hideBeen = hide.checked; store.set('hideBeen', S.hideBeen); render(); });
  document.querySelector('main').addEventListener('click', (e) => {
    const b = e.target.closest('[data-been]');
    if (!b) return;
    const id = b.dataset.been;
    if (S.visited[id]) delete S.visited[id]; else S.visited[id] = today();
    store.set('visited', S.visited);
    render();
  });
  $('#backup-save').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ app: 'roadside-stops', saved: today(), visited: S.visited }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `roadside-stops-been-there-${today()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $('#backup-load').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      const v = j && j.visited;
      if (!v || typeof v !== 'object') throw new Error('bad file');
      const ids = new Set(S.places.map((p) => p.id));
      let n = 0;
      for (const [id, d] of Object.entries(v)) if (ids.has(id) && /^\d{4}-\d{2}-\d{2}$/.test(d)) { S.visited[id] = d; n++; }
      store.set('visited', S.visited);
      render();
      e.target.value = '';
      $('#checked').textContent = `Restored ${n} "been there" mark${n === 1 ? '' : 's'}.`;
    } catch { $('#checked').textContent = 'That file isn\'t a Roadside Stops backup.'; }
  });
}

async function start() {
  wire();
  try {
    const j = await getJSON('data/places.json', 20000);
    S.places = j.places.slice().sort((a, b) => a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
    S.checked = j.checked;
  } catch {
    document.querySelector('main').innerHTML = '<p class="empty">Couldn\'t load the place list. Check your connection and reopen the app.</p>';
    return;
  }
  $('#count').textContent = `${S.places.length} saved places`;
  $('#checked').textContent = `Details checked ${new Date(S.checked + 'T12:00').toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}.`;
  render();
  // Refresh "Near me" on open when location is already allowed.
  try {
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    if (perm.state === 'granted' && S.tab === 'near') runNear();
    if (perm.state === 'granted' && S.tab === 'map') mapCenterMe();
  } catch { /* permissions API unavailable */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
}
