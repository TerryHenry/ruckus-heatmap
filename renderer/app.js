'use strict';

(function () {
  const H = window.Heat;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDbm = (v) => `${Math.round(v)} dBm`;

  // IPC returns {ok,data|error}; turn failures into exceptions.
  async function rpc(p) {
    const r = await p;
    if (!r || !r.ok) throw new Error((r && r.error) || 'Request failed');
    return r.data;
  }

  const prefs = {
    get(k, d) { try { const v = localStorage.getItem('hm:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('hm:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
  };

  const S = {
    settings: null,
    venues: [], venueId: '', plans: [], plan: null,
    demo: false, local: false,
    W: 0, H: 0,
    aps: [], apsVenue: '', clients: [], clientMac: '', liveReading: null,
    points: [], selected: null,
    source: 'scan', countMode: 'ap', apFilter: '', scanSeen: null, surveyDev: prefs.get('surveyDev', 'laptop'), viewDev: prefs.get('viewDev', 'laptop'),
    band: prefs.get('band', ''), layer: prefs.get('layer', 'measured'),
    reach: prefs.get('reach', 14) / 100, opacity: prefs.get('opacity', 72) / 100,
    banded: prefs.get('banded', false), showAps: true, showPoints: prefs.get('dots', true), showLabels: true,
    env: prefs.get('env', 'office'), mppOverride: null,
    surveying: false, scaling: null, busy: false, walk: null,
    view: { x: 0, y: 0, k: 1 }, fitK: 1, grid: null, areaPct: null
  };

  const profile = (id) => H.profileById(id);
  const planKey = () => `${S.venueId || 'local'}__${S.plan ? S.plan.id : 'none'}`;
  const mpp = () => S.mppOverride || (S.plan && H.scaleFromPlan(S.plan.scales, S.W, S.H)) || null;
  const planAps = () => S.aps.filter((a) => S.plan && a.floorplanId === S.plan.id && Number.isFinite(a.xPercent) && Number.isFinite(a.yPercent));
  // Every AP heard at a point (best per AP+band): from the saved perAp list, else from the scan list,
  // else just the serving AP (points taken with the R1-client source).
  const heardAt = (p) => p.perAp || (p.scan && p.scan.length ? H.perApFrom(p.scan) : (p.apName ? [{ ap: p.apName, band: H.normalizeBand(p.band), rssi: p.rssi }] : []));

  // Points as seen under the band and AP filters. Scan points carry the best signal per band, so a
  // band filter re-reads them instead of dropping them; an AP filter keeps only points where that AP
  // was heard and uses its signal alone.
  const visiblePoints = () => {
    if (S.apFilter) {
      return S.points.flatMap((p) => {
        const e = heardAt(p).filter((x) => x.ap === S.apFilter && (!S.band || x.band === S.band));
        if (!e.length) return [];
        const best = e.reduce((m, x) => (x.rssi > m.rssi ? x : m));
        return [{ ...p, rssi: best.rssi, band: best.band || p.band, ap: '', apName: S.apFilter }];
      });
    }
    if (!S.band) return S.points;
    return S.points.flatMap((p) => {
      if (p.bands) return p.bands[S.band] === undefined ? [] : [{ ...p, rssi: p.bands[S.band], band: S.band }];
      return p.band === S.band ? [p] : [];
    });
  };

  const apNamesSurveyed = () => [...new Set(S.points.flatMap((p) => heardAt(p).map((x) => x.ap)))].sort((x, y) => String(x).localeCompare(String(y)));

  let statusTimer;
  function status(msg, isErr = false, ms = 4500) {
    const el = $('status');
    el.textContent = msg || '';
    el.classList.toggle('err', isErr);
    clearTimeout(statusTimer);
    if (msg && ms) statusTimer = setTimeout(() => { el.textContent = ''; }, ms);
  }

  /* ---------- setup / pickers ---------- */

  function fillSelect(sel, items, value, empty) {
    sel.innerHTML = (empty ? `<option value="">${esc(empty)}</option>` : '') +
      items.map((i) => `<option value="${esc(i.value)}">${esc(i.label)}</option>`).join('');
    sel.value = value;
  }

  function initStaticPickers() {
    const devs = H.PROFILES.map((p) => ({ value: p.id, label: p.label }));
    fillSelect($('sel-survey-dev'), devs, S.surveyDev);
    fillSelect($('sel-view-dev'), devs, S.viewDev);
    fillSelect($('sel-env'), H.ENVIRONMENTS.map((e) => ({ value: e.id, label: e.label })), S.env);
    $('sel-layer').value = S.layer;
    $('rng-reach').value = Math.round(S.reach * 100);
    $('rng-opacity').value = Math.round(S.opacity * 100);
    $('chk-banded').checked = S.banded;
    updateDeviceHint();
    updateSliderLabels();
  }

  function updateDeviceHint() {
    const p = profile(S.viewDev);
    $('dev-hint').textContent = `${p.hint}. Readings from your survey device are shifted by the difference in transmit power.`;
  }
  function updateSliderLabels() {
    $('o-reach').textContent = `${Math.round(S.reach * 100)}%`;
    $('o-opacity').textContent = `${Math.round(S.opacity * 100)}%`;
  }

  /* ---------- RUCKUS One data ---------- */

  async function loadSettings() {
    S.settings = await rpc(window.api.settings.get());
    const regions = S.settings.regions || {};
    $('form-settings').region.innerHTML = Object.entries(regions).map(([k, v]) => `<option value="${esc(k)}">${esc(v.label)}</option>`).join('');
    const f = $('form-settings');
    f.region.value = S.settings.region || 'na';
    f.tenantId.value = S.settings.tenantId || '';
    f.clientId.value = S.settings.clientId || '';
    f.clientSecret.value = '';
    f.clientSecret.placeholder = S.settings.hasClientSecret ? '(saved — leave blank to keep)' : '';
  }

  const configured = () => S.settings && S.settings.tenantId && S.settings.clientId && S.settings.hasClientSecret;

  async function loadVenues() {
    if (!configured()) { status('Add your RUCKUS One credentials in ⚙ Settings.', false, 0); return; }
    status('Loading venues…', false, 0);
    try {
      S.venues = await rpc(window.api.r1.venues());
      fillSelect($('sel-venue'), S.venues.map((v) => ({ value: v.id, label: v.name + (v.city ? ` — ${v.city}` : '') })), '', S.venues.length ? 'Select a venue…' : 'No venues found');
      status(`${S.venues.length} venue(s) loaded.`);
      if (S.settings.lastVenueId && S.venues.some((v) => v.id === S.settings.lastVenueId)) {
        $('sel-venue').value = S.settings.lastVenueId;
        await selectVenue(S.settings.lastVenueId);
      }
    } catch (err) {
      status(`Could not load venues: ${err.message}`, true, 0);
    }
  }

  async function selectVenue(venueId) {
    S.demo = false;
    S.venueId = venueId;
    S.plans = []; S.aps = []; S.apsVenue = ''; S.clients = [];
    fillSelect($('sel-plan'), [], '', '—');
    $('sel-plan').disabled = true;
    if (!venueId) return;
    window.api.settings.save({ lastVenueId: venueId });
    status('Loading floor plans…', false, 0);
    try {
      S.plans = await rpc(window.api.r1.floorplans(venueId));
      S.plans.sort((a, b) => (a.floorNumber || 0) - (b.floorNumber || 0) || String(a.name).localeCompare(String(b.name)));
      fillSelect($('sel-plan'), S.plans.map((p) => ({ value: p.id, label: `${p.name}${Number.isFinite(p.floorNumber) ? ` (floor ${p.floorNumber})` : ''}` })), '', S.plans.length ? 'Select a floor plan…' : 'No floor plans in this venue');
      $('sel-plan').disabled = !S.plans.length;
      status(S.plans.length ? `${S.plans.length} floor plan(s).` : 'This venue has no floor plans — upload one in RUCKUS One, or use a local image.');
      if (S.settings.lastFloorplanId && S.plans.some((p) => p.id === S.settings.lastFloorplanId)) {
        $('sel-plan').value = S.settings.lastFloorplanId;
        await selectPlan(S.settings.lastFloorplanId);
      }
    } catch (err) {
      status(`Could not load floor plans: ${err.message}`, true, 0);
    }
  }

  async function selectPlan(planId) {
    const plan = S.plans.find((p) => p.id === planId);
    if (!plan) return;
    status('Downloading floor plan image…', false, 0);
    try {
      const url = S.demo ? window.Demo.imageUrl() : await rpc(window.api.r1.image(S.venueId, plan.imageId));
      S.local = false;
      await openPlan(plan, url);
      if (!S.demo) {
        window.api.settings.save({ lastFloorplanId: planId });
        loadApsAndClients();
      }
    } catch (err) {
      status(`Floor plan image failed: ${err.message}. You can still use “Use local image…”.`, true, 0);
    }
  }

  async function loadApsAndClients() {
    try {
      if (S.apsVenue !== S.venueId) { S.aps = await rpc(window.api.r1.aps(S.venueId)); S.apsVenue = S.venueId; }
      const n = planAps().length;
      $('plan-note').textContent = `${n} of ${S.aps.length} venue APs are placed on this plan.` + (n ? '' : ' Place APs on the floor plan in RUCKUS One to see them here.');
      renderAll();
    } catch (err) {
      $('plan-note').textContent = `APs unavailable: ${err.message}`;
    }
    refreshClients(true);
  }

  async function refreshClients(quiet) {
    if (S.demo) { S.clients = window.Demo.clients.map((c) => ({ ...c, rssi: null })); fillClients(); return; }
    if (!S.venueId) return;
    try {
      S.clients = await rpc(window.api.r1.clients(S.venueId));
      fillClients();
      if (!quiet) status(`${S.clients.length} connected client(s).`);
    } catch (err) {
      if (!quiet) status(`Clients unavailable: ${err.message}`, true);
      $('readout').textContent = `Could not load clients: ${err.message}`;
    }
  }

  function fillClients() {
    const q = $('client-filter').value.trim().toLowerCase();
    const rows = S.clients
      .filter((c) => !q || [c.hostname, c.mac, c.ip, c.username, c.model].some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => String(a.hostname || a.mac).localeCompare(String(b.hostname || b.mac)))
      .slice(0, 200);
    $('sel-client').innerHTML = rows.map((c) => `<option value="${esc(c.mac)}">${esc(c.hostname || c.model || c.os || 'device')} · ${esc(c.mac)}${c.ip ? ' · ' + esc(c.ip) : ''}</option>`).join('');
    if (S.clientMac && rows.some((c) => c.mac === S.clientMac)) $('sel-client').value = S.clientMac;
    updateReadout();
  }

  function guessProfile(c) {
    const t = `${c.os} ${c.deviceType} ${c.model}`.toLowerCase();
    if (/phone|ios|iphone|android/.test(t) && !/tablet|ipad/.test(t)) return /scan|handheld|zebra/.test(t) ? 'handheld' : 'phone';
    if (/tablet|ipad/.test(t)) return 'tablet';
    if (/scan|handheld|zebra|voip|voice/.test(t)) return 'handheld';
    if (/iot|sensor|camera|thermostat|printer/.test(t)) return 'iot';
    return 'laptop';
  }

  function ageText(iso) {
    if (!iso) return '';
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
  }

  function updateReadout() {
    const el = $('readout');
    if (S.demo) { el.innerHTML = S.clientMac ? 'Demo: the reading is <b>simulated</b> from where you click.' : 'Pick a demo device to simulate.'; return; }
    const c = S.liveReading || S.clients.find((x) => x.mac === S.clientMac);
    if (!S.clientMac || !c) { el.textContent = S.clients.length ? 'Pick the device you’re carrying.' : 'No connected clients loaded yet.'; return; }
    if (c.rssi == null) { el.innerHTML = `<b>No RSSI</b> reported for ${esc(c.hostname || c.mac)}.`; return; }
    const stale = c.updated && Date.now() - new Date(c.updated).getTime() > 180000;
    el.innerHTML = `<b>${fmtDbm(c.rssi)}</b> · ${esc(c.apName || 'AP')}${c.band ? ' · ' + esc(c.band) : ''}${c.channel ? ' ch ' + esc(c.channel) : ''}<br><span class="note${stale ? ' err' : ''}">updated ${esc(ageText(c.updated))}${stale ? ' — reading is stale' : ''}</span>`;
  }

  async function pollLive() {
    if (!S.surveying || S.source !== 'live' || !S.clientMac || S.demo || !S.venueId) return;
    try {
      const r = await rpc(window.api.r1.clientSignal(S.venueId, S.clientMac));
      if (r) { S.liveReading = r; updateReadout(); }
    } catch { /* surfaced on the next click */ }
  }
  setInterval(pollLive, 20000);

  /* ---------- plan loading / view ---------- */

  async function openPlan(plan, url) {
    const img = $('plan-img');
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('the image could not be displayed'));
      img.src = url;
    });
    S.plan = plan;
    S.W = img.naturalWidth || 1600;
    S.H = img.naturalHeight || 900;
    S.mppOverride = null;
    S.points = []; S.selected = null; S.scaling = null;
    const saved = await rpc(window.api.survey.load(planKey()));
    if (saved) {
      S.points = Array.isArray(saved.points) ? saved.points : [];
      S.mppOverride = saved.mppOverride || null;
      if (saved.env && H.ENVIRONMENTS.some((e) => e.id === saved.env)) { S.env = saved.env; $('sel-env').value = S.env; }
    }
    const plane = $('plan');
    plane.style.width = `${S.W}px`; plane.style.height = `${S.H}px`;
    $('ov').setAttribute('viewBox', `0 0 ${S.W} ${S.H}`);
    plane.hidden = false; $('empty').hidden = true;
    fitView();
    renderAll();
    status(`${plan.name}: ${S.points.length} saved point(s).`);
  }

  function stageSize() { const r = $('stage').getBoundingClientRect(); return { w: r.width, h: r.height }; }

  function fitView() {
    if (!S.W) return;
    const { w, h } = stageSize();
    S.fitK = Math.min(w / S.W, h / S.H) * 0.94;
    S.view.k = S.fitK;
    S.view.x = (w - S.W * S.view.k) / 2;
    S.view.y = (h - S.H * S.view.k) / 2;
    applyTransform();
  }

  function applyTransform() {
    $('plan').style.transform = `translate(${S.view.x}px, ${S.view.y}px) scale(${S.view.k})`;
    renderOverlay();
    positionTip();
  }

  function zoomAt(cx, cy, factor) {
    const k0 = S.view.k;
    const k = Math.min(S.fitK * 24, Math.max(S.fitK * 0.4, k0 * factor));
    S.view.x = cx - (cx - S.view.x) * (k / k0);
    S.view.y = cy - (cy - S.view.y) * (k / k0);
    S.view.k = k;
    applyTransform();
  }

  const toPlan = (clientX, clientY) => {
    const r = $('stage').getBoundingClientRect();
    return { x: (clientX - r.left - S.view.x) / S.view.k, y: (clientY - r.top - S.view.y) / S.view.k };
  };

  /* ---------- rendering ---------- */

  let raf = 0;
  function renderAll() {
    clearTimeout(raf);
    raf = setTimeout(() => { renderHeat(); renderOverlay(); renderStats(); renderScaleReadout(); updateButtons(); }, 0);
  }

  function renderHeat() {
    const canvas = $('heat');
    if (!S.W) return;
    const layer = S.layer;
    const m = mpp();
    const usePred = (layer === 'blend' || layer === 'predicted') && m;
    const pts = layer === 'predicted' ? [] : visiblePoints();
    const grid = H.buildGrid(pts.map((p) => ({ x: p.x, y: p.y, rssi: p.rssi, eirp: p.eirp, ap: p.ap })), {
      W: S.W, H: S.H, gw: 220, reach: S.reach, view: profile(S.viewDev),
      aps: planAps(), mpp: m, env: (H.ENVIRONMENTS.find((e) => e.id === S.env) || H.ENVIRONMENTS[1]).n,
      band: S.band || '5', predicted: Boolean(usePred), predAlpha: layer === 'predicted' ? 0.9 : 0.5
    });
    S.grid = grid;
    canvas.width = grid.gw; canvas.height = grid.gh;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(grid.gw, grid.gh);
    let covered = 0, ok = 0;
    for (let i = 0; i < grid.value.length; i++) {
      const v = grid.value[i];
      if (Number.isNaN(v) || grid.alpha[i] <= 0.01) continue;
      const c = layer === 'ap' ? (grid.apIdx[i] >= 0 ? H.apColor(grid.apIdx[i]) : [128, 128, 128]) : H.colorAt(v, S.banded);
      img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2];
      img.data[i * 4 + 3] = Math.round(Math.min(1, grid.alpha[i]) * 255);
      if (grid.alpha[i] > 0.5) { covered++; if (v >= H.BINS[2].min) ok++; }
    }
    ctx.putImageData(img, 0, 0);
    canvas.style.opacity = S.opacity;
    S.areaPct = covered ? Math.round(ok / covered * 100) : null;
    S.usedPrediction = Boolean(usePred);
    if ((layer === 'blend' || layer === 'predicted') && !m) status('Prediction needs a scale — click “Set scale”.', true);
  }

  const markerColor = (p) => H.binOf(H.adjustedRssi(p, profile(S.viewDev))).color;

  function renderOverlay() {
    const svg = $('ov');
    if (!S.W) { svg.innerHTML = ''; return; }
    const k = S.view.k, r = 7 / k, fs = 11.5 / k;
    let out = '';
    if (S.showAps) {
      for (const a of planAps()) {
        const x = a.xPercent / 100 * S.W, y = a.yPercent / 100 * S.H, s = 9 / k;
        out += `<g><rect x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}" rx="${2.5 / k}" fill="#0b1b2e" stroke="#4da3ff" stroke-width="${2 / k}"/>` +
          `<path d="M${x - s * .55} ${y + s * .12} q${s * .55} -${s * .7} ${s * 1.1} 0 M${x - s * .3} ${y + s * .42} q${s * .3} -${s * .35} ${s * .6} 0" stroke="#4da3ff" stroke-width="${1.6 / k}" fill="none" stroke-linecap="round"/>`;
        if (S.showLabels) out += `<text x="${x}" y="${y - s - 4 / k}" text-anchor="middle" font-size="${fs}" font-family="-apple-system,Helvetica,Arial" fill="#0b1b2e" stroke="#fff" stroke-width="${3 / k}" paint-order="stroke">${esc(a.name)}</text>`;
        out += `</g>`;
      }
    }
    if (S.showPoints) {
      for (const p of visiblePoints()) {
        const x = p.x / 100 * S.W, y = p.y / 100 * S.H;
        const adj = H.adjustedRssi(p, profile(S.viewDev));
        if (S.selected === p.id) out += `<circle cx="${x}" cy="${y}" r="${r * 1.9}" fill="none" stroke="#fff" stroke-width="${2 / k}" stroke-dasharray="${4 / k} ${3 / k}"/>`;
        out += `<circle cx="${x}" cy="${y}" r="${r}" fill="${markerColor(p)}" stroke="#111" stroke-width="${1.6 / k}"/>`;
        if (adj < H.BINS[3].min) out += `<path d="M${x - r * .5} ${y - r * .5} l${r} ${r} M${x + r * .5} ${y - r * .5} l${-r} ${r}" stroke="#fff" stroke-width="${1.6 / k}" stroke-linecap="round"/>`;
        if (S.showLabels && k > S.fitK * 1.6) out += `<text x="${x}" y="${y + r + 11 / k}" text-anchor="middle" font-size="${10 / k}" font-family="-apple-system,Helvetica,Arial" fill="#111" stroke="#fff" stroke-width="${3 / k}" paint-order="stroke">${Math.round(adj)}</text>`;
      }
    }
    if (S.walk && S.walk.a) {
      const w = S.walk, a = w.a, b = w.b;
      if (b) out += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#4da3ff" stroke-width="${3 / k}" stroke-dasharray="${9 / k} ${6 / k}"/>`;
      out += `<circle cx="${a.x}" cy="${a.y}" r="${7 / k}" fill="#3ecf8e" stroke="#fff" stroke-width="${2 / k}"/>`;
      if (b) out += `<circle cx="${b.x}" cy="${b.y}" r="${7 / k}" fill="#ff6b6b" stroke="#fff" stroke-width="${2 / k}"/>`;
    }
    if (S.scaling) {
      S.scaling.pts.forEach((p) => { out += `<circle cx="${p.x}" cy="${p.y}" r="${6 / k}" fill="#ff3cac" stroke="#fff" stroke-width="${1.5 / k}"/>`; });
      if (S.scaling.pts.length === 2) { const [a, b] = S.scaling.pts; out += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#ff3cac" stroke-width="${2.5 / k}"/>`; }
    }
    svg.innerHTML = out;
  }

  function renderScaleReadout() {
    const m = mpp();
    const el = $('scale-readout');
    el.textContent = !S.plan ? 'Scale: load a plan first'
      : m ? `Scale: 1 px = ${(m * 100).toFixed(1)} cm${S.mppOverride ? ' (manual)' : ' (from RUCKUS One)'}`
      : 'No scale on this plan — set one';
    el.classList.toggle('missing', Boolean(S.plan) && !m);
  }

  function renderStats() {
    const layer = S.layer;
    const eirp = profile(S.viewDev);
    if (layer === 'ap') {
      const aps = (S.grid && S.grid.apList) || [];
      $('legend').innerHTML = aps.map((serial, i) => {
        const a = S.aps.find((x) => x.serialNumber === serial);
        const c = H.apColor(i);
        return `<div class="lg"><i style="background:rgb(${c})"></i><span>${esc(a ? a.name : serial)}</span></div>`;
      }).join('') || '<p class="note">No points yet.</p>';
    } else {
      $('legend').innerHTML = H.BINS.map((b, i) => {
        const range = i === 0 ? `≥ ${b.min}` : i === H.BINS.length - 1 ? `< ${H.BINS[i - 1].min}` : `${b.min} to ${H.BINS[i - 1].min}`;
        return `<div class="lg"><i style="background:${b.color}"></i><span>${b.label}</span><span>${range} dBm</span></div>`;
      }).join('') + (S.usedPrediction ? '<div class="lg"><i style="background:repeating-linear-gradient(45deg,#888 0 3px,#444 3px 6px)"></i><span>Predicted (not measured)</span></div>' : '');
    }
    const pts = visiblePoints();
    const sum = H.summarize(pts, eirp);
    if (!sum.n) {
      $('stats').innerHTML = `<p class="note">No survey points${S.band ? ' on this band' : ''} yet. Start surveying and click the plan where you stand.</p>`;
      $('weak').innerHTML = '';
      return;
    }
    const bar = H.BINS.map((b) => `<i style="width:${sum.counts[b.id] / sum.n * 100}%;background:${b.color}" title="${b.label}: ${sum.counts[b.id]}"></i>`).join('');
    $('stats').innerHTML =
      `<div><b>${sum.n}</b> point${sum.n === 1 ? '' : 's'} · as <b>${esc(profile(S.viewDev).label)}</b>${S.apFilter ? ` · only <b>${esc(S.apFilter)}</b>` : ''}</div>` +
      `<div class="bar">${bar}</div>` +
      `<div>Fair or better at <b>${sum.usablePct}%</b> of points · median ${fmtDbm(sum.median)} · worst ${fmtDbm(sum.min)}</div>` +
      (S.areaPct != null && !S.usedPrediction ? `<div>Surveyed area at Fair or better: <b>${S.areaPct}%</b></div>` : '') +
      `<div class="note">${sum.counts.weak} weak · ${sum.counts.dead} dead</div>`;
    const bad = pts.map((p) => ({ p, v: H.adjustedRssi(p, eirp) })).filter((o) => o.v < H.BINS[2].min).sort((a, b) => a.v - b.v).slice(0, 8);
    $('weak').innerHTML = bad.length
      ? `<h2>Weakest spots</h2>` + bad.map((o) => `<button data-id="${esc(o.p.id)}"><span>● ${fmtDbm(o.v)}</span><span>${esc(o.p.apName || '')}</span></button>`).join('')
      : '<p class="note ok">No weak or dead spots at the surveyed points.</p>';
    $('weak').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => focusPoint(b.dataset.id)));
  }

  function updateButtons() {
    const has = Boolean(S.plan);
    $('btn-survey').disabled = !has;
    $('btn-png').disabled = !has; $('btn-csv').disabled = !S.points.length;
    $('btn-undo').disabled = !S.points.length; $('btn-clear').disabled = !S.points.length;
    $('btn-scale').disabled = !has; $('btn-walk').disabled = !has; $('btn-geo').disabled = !S.venueId;
    const sb = $('btn-survey');
    sb.textContent = S.surveying ? '■ Stop surveying' : '▶ Start surveying';
    sb.classList.toggle('on', S.surveying);
    $('mode-badge').hidden = !S.surveying;
    $('stage').classList.toggle('surveying', S.surveying);
    $('stage').classList.toggle('scaling', Boolean(S.scaling));
    $('toolbar').querySelectorAll('.bands button').forEach((b) => {
      const band = b.dataset.band;
      const n = band ? S.points.filter((p) => (p.bands ? p.bands[band] !== undefined : p.band === band)).length : S.points.length;
      b.classList.toggle('on', S.band === band);
      b.classList.toggle('empty', n === 0);
      b.setAttribute('aria-pressed', String(S.band === band));
      b.title = band ? `${n} point${n === 1 ? '' : 's'} with ${band} GHz data` : `All ${n} points (strongest signal on any band)`;
    });
    const apSel = $('sel-ap'), names = apNamesSurveyed(), sig = names.join('|');
    if (apSel.dataset.sig !== sig) {
      apSel.dataset.sig = sig;
      if (S.apFilter && !names.includes(S.apFilter)) S.apFilter = '';
      apSel.innerHTML = `<option value="">All APs (strongest)</option>` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    }
    apSel.value = S.apFilter; apSel.classList.toggle('active', Boolean(S.apFilter));
    apSel.disabled = !names.length;
    $('btn-dots').classList.toggle('off', !S.showPoints); $('btn-dots').setAttribute('aria-pressed', String(S.showPoints)); $('chk-points').checked = S.showPoints;
    $('env-box').style.display = (S.layer === 'blend' || S.layer === 'predicted') ? '' : 'none';   // environment only matters for prediction
  }

  /* ---------- survey points ---------- */

  let saveTimer;
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!S.plan) return;
      window.api.survey.save(planKey(), { points: S.points, mppOverride: S.mppOverride, env: S.env, savedAt: new Date().toISOString(), venueId: S.venueId, planName: S.plan.name });
    }, 300);
  }

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  async function addPointAt(plan) {
    if (S.busy) return;
    const x = plan.x / S.W * 100, y = plan.y / S.H * 100;
    if (x < 0 || y < 0 || x > 100 || y > 100) return;
    S.busy = true;
    let rec;
    try {
      if (S.source === 'manual') {
        const v = Number($('manual-dbm').value);
        if (!Number.isFinite(v) || v > -20 || v < -100) throw new Error('Enter a signal between -100 and -20 dBm.');
        rec = { rssi: v, ap: '', apName: '', band: S.band || '', channel: null, src: 'manual' };
      } else if (S.source === 'scan') {
        rec = await scanRecord(x, y);
      } else {
        if (!S.clientMac) throw new Error('Pick your device first (or switch to Manual dBm).');
        status('Reading signal…', false, 0);
        const r = S.demo ? window.Demo.signal(S.clientMac, x, y) : await rpc(window.api.r1.clientSignal(S.venueId, S.clientMac));
        if (!r) throw new Error('That device isn’t connected right now.');
        if (r.rssi == null) throw new Error('RUCKUS One has no usable RSSI for that device yet.');
        const last = [...S.points].reverse().find((p) => p.src === 'live' && p.mac === r.mac);
        if (!S.demo && last && r.updated && last.updated === r.updated &&
          !confirm('RUCKUS One hasn’t refreshed this device’s reading since your last point, so it would repeat the same signal.\n\nAdd it anyway?')) {
          status('Skipped — wait for a fresh reading, then click again.');
          return;
        }
        S.liveReading = r; updateReadout();
        rec = { rssi: r.rssi, ap: r.apSerial || '', apName: r.apName || '', band: H.normalizeBand(r.band), channel: r.channel || null, src: 'live', mac: r.mac, updated: r.updated || null };
      }
      const pt = { id: newId(), x, y, eirp: profile(S.surveyDev).eirp, dev: S.surveyDev, ts: new Date().toISOString(), ...rec };
      S.points.push(pt);
      S.selected = null; hideTip();
      persist(); renderAll();
      status(`Point ${S.points.length}: ${fmtDbm(pt.rssi)}${pt.apName ? ' on ' + pt.apName : ''}`);
    } catch (err) {
      status(err.message, true, 6000);
    } finally {
      S.busy = false;
    }
  }

  function hitPoint(clientX, clientY) {
    const r = $('stage').getBoundingClientRect();
    let best = null, bd = 11;
    for (const p of visiblePoints()) {
      const sx = r.left + S.view.x + p.x / 100 * S.W * S.view.k, sy = r.top + S.view.y + p.y / 100 * S.H * S.view.k;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function focusPoint(id) {
    const p = S.points.find((q) => q.id === id);
    if (!p) return;
    const { w, h } = stageSize();
    const k = Math.max(S.view.k, S.fitK * 2.2);
    S.view.k = k;
    S.view.x = w / 2 - p.x / 100 * S.W * k;
    S.view.y = h / 2 - p.y / 100 * S.H * k;
    selectPoint(id);
    applyTransform();
  }

  function selectPoint(id) {
    S.selected = id;
    showTip();
    renderOverlay();
  }

  function hideTip() { $('tip').hidden = true; S.selected = null; }

  // One line per AP per band (strongest reading). A radio broadcasting several SSIDs shows up as several
  // BSSIDs in a scan; they are the same AP and band, so collapse them.
  function heardList(p) {
    const rows = (p.perAp && p.perAp.length) ? p.perAp : (p.scan && p.scan.length ? H.perApFrom(p.scan) : []);
    if (!rows.length) return '';
    const more = p.heard > rows.length ? `<div class="note">${p.heard} networks heard in total</div>` : '';
    return `<div class="scanlist">${rows.slice(0, 6).map((n) => `<div class="ap"><b>${n.rssi}</b><span>${esc(n.ap)}</span><span>${esc(n.band ? n.band + ' GHz' : '')}</span></div>`).join('')}${more}</div>`;
  }

  function showTip() {
    const p = S.points.find((q) => q.id === S.selected);
    const tip = $('tip');
    if (!p) { tip.hidden = true; return; }
    const adj = H.adjustedRssi(p, profile(S.viewDev));
    const bin = H.binOf(adj);
    tip.innerHTML =
      `<div><b style="color:${bin.color}">${fmtDbm(adj)}</b> as ${esc(profile(S.viewDev).label)} <span class="note">(${bin.label})</span></div>` +
      `<div class="note">Measured ${fmtDbm(p.rssi)} with ${esc(profile(p.dev || 'laptop').label)}${p.apName ? ' · ' + esc(p.apName) : ''}${p.band ? ' · ' + esc(p.band) + ' GHz' : ''}${p.channel ? ' ch ' + esc(p.channel) : ''}<br>${esc(new Date(p.ts).toLocaleString())} · ${esc(p.src)}</div>` +
      heardList(p) +
      `<div class="row"><input id="tip-val" type="number" min="-100" max="-20" step="1" value="${Math.round(p.rssi)}" style="width:72px" aria-label="Measured dBm"><button id="tip-upd">Update</button><button id="tip-del" class="danger">Delete</button></div>`;
    tip.hidden = false;
    $('tip-del').onclick = () => { S.points = S.points.filter((q) => q.id !== p.id); hideTip(); persist(); renderAll(); };
    $('tip-upd').onclick = () => {
      const v = Number($('tip-val').value);
      if (!Number.isFinite(v) || v > -20 || v < -100) { status('Signal must be between -100 and -20 dBm.', true); return; }
      p.rssi = v; p.src = p.src === 'live' ? 'live (edited)' : p.src;
      persist(); showTip(); renderAll();
    };
    positionTip();
  }

  function positionTip() {
    const tip = $('tip');
    const p = S.points.find((q) => q.id === S.selected);
    if (tip.hidden || !p) return;
    const { w, h } = stageSize();
    const x = S.view.x + p.x / 100 * S.W * S.view.k, y = S.view.y + p.y / 100 * S.H * S.view.k;
    tip.style.left = `${Math.max(8, Math.min(w - tip.offsetWidth - 8, x + 16))}px`;
    tip.style.top = `${Math.max(8, Math.min(h - tip.offsetHeight - 8, y - tip.offsetHeight / 2))}px`;
  }

  /* ---------- pointer interaction ---------- */

  function setupStage() {
    const stage = $('stage');
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#zoom') || e.target.closest('#tip') || e.target.closest('#toolbar') || e.target.closest('#walkbar') || (e.button !== 0 && e.button !== 1)) return;
      stage.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y, moved: false };
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; stage.classList.add('panning'); }
      if (drag.moved) { S.view.x = drag.vx + dx; S.view.y = drag.vy + dy; applyTransform(); }
    });
    const end = (e) => {
      if (!drag) return;
      const wasClick = !drag.moved;
      drag = null; stage.classList.remove('panning');
      if (wasClick && e.type === 'pointerup' && S.plan) onStageClick(e);
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('wheel', (e) => {
      if (!S.plan) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)));
    }, { passive: false });
    $('z-in').onclick = () => { const { w, h } = stageSize(); zoomAt(w / 2, h / 2, 1.4); };
    $('z-out').onclick = () => { const { w, h } = stageSize(); zoomAt(w / 2, h / 2, 1 / 1.4); };
    $('z-fit').onclick = fitView;
    new ResizeObserver(() => { if (S.plan) { const wasFit = Math.abs(S.view.k - S.fitK) < 1e-6; if (wasFit) fitView(); else positionTip(); } }).observe(stage);
  }

  function onStageClick(e) {
    const pos = toPlan(e.clientX, e.clientY);
    if (S.walk) { if (S.walk.phase === 'pickStart' || S.walk.phase === 'pickEnd') walkClick(pos); return; }
    if (S.scaling) {
      S.scaling.pts.push(pos);
      renderOverlay();
      if (S.scaling.pts.length === 2) {
        $('dlg-scale').showModal();
        $('scale-dist').focus();
      }
      return;
    }
    const hit = hitPoint(e.clientX, e.clientY);
    if (hit) { selectPoint(hit.id); return; }
    hideTip();
    if (S.surveying) addPointAt(pos); else renderOverlay();
  }

  /* ---------- export ---------- */

  async function exportPng() {
    const scale = Math.min(1, 4000 / S.W);
    const cw = Math.round(S.W * scale), ch = Math.round(S.H * scale);
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch + 70;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage($('plan-img'), 0, 0, cw, ch);
    g.globalAlpha = S.opacity; g.imageSmoothingEnabled = true; g.drawImage($('heat'), 0, 0, cw, ch); g.globalAlpha = 1;
    const eirp = profile(S.viewDev);
    if (S.showAps) for (const a of planAps()) {
      const x = a.xPercent / 100 * cw, y = a.yPercent / 100 * ch;
      g.fillStyle = '#0b1b2e'; g.strokeStyle = '#4da3ff'; g.lineWidth = 3; g.fillRect(x - 10, y - 10, 20, 20); g.strokeRect(x - 10, y - 10, 20, 20);
      g.fillStyle = '#0b1b2e'; g.font = '600 15px Helvetica,Arial'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = '#fff'; g.strokeText(a.name, x, y - 16); g.fillText(a.name, x, y - 16);
    }
    if (S.showPoints) for (const p of visiblePoints()) {
      const x = p.x / 100 * cw, y = p.y / 100 * ch;
      g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fillStyle = markerColor(p); g.fill(); g.lineWidth = 2; g.strokeStyle = '#111'; g.stroke();
    }
    g.fillStyle = '#111'; g.textAlign = 'left'; g.font = '600 16px Helvetica,Arial';
    const title = `${S.plan.name} — as ${profile(S.viewDev).label}${S.apFilter ? ' · ' + S.apFilter : ''}${S.band ? ' · ' + S.band + ' GHz' : ''} · ${new Date().toLocaleDateString()}`;
    g.fillText(title, 12, ch + 26);
    let lx = 12;
    g.font = '13px Helvetica,Arial';
    for (const b of H.BINS) { g.fillStyle = b.color; g.fillRect(lx, ch + 38, 18, 14); g.fillStyle = '#111'; const t = `${b.label} ${b.min === -Infinity ? '' : '≥ ' + b.min}`; g.fillText(t, lx + 24, ch + 50); lx += 34 + g.measureText(t).width + 10; }
    void eirp;
    const name = `heatmap-${S.plan.name.replace(/[^\w.-]+/g, '_')}-${S.viewDev}.png`;
    try {
      const saved = await rpc(window.api.files.saveFile(name, c.toDataURL('image/png')));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Export failed: ${err.message}`, true); }
  }


  async function exportCsv() {
    const eirp = profile(S.viewDev);
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['id', 'x_pct', 'y_pct', 'measured_dbm', 'survey_device', 'survey_eirp_dbm', `as_${S.viewDev}_dbm`, 'bin', 'ap', 'ap_serial', 'band', 'channel', 'time', 'source', 'heard_aps']];
    for (const p of S.points) {
      const adj = H.adjustedRssi(p, eirp);
      rows.push([p.id, p.x.toFixed(2), p.y.toFixed(2), p.rssi, p.dev || '', p.eirp, adj.toFixed(1), H.binOf(adj).label, p.apName || '', p.ap || '', p.band || '', p.channel || '', p.ts, p.src, (p.scan || []).map((n) => `${n.apName || n.ssid || n.bssid}:${n.rssi}`).join(' ; ')]);
    }
    try {
      const saved = await rpc(window.api.files.saveFile(`survey-${S.plan.name.replace(/[^\w.-]+/g, '_')}.csv`, rows.map((r) => r.map(q).join(',')).join('\n')));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Export failed: ${err.message}`, true); }
  }

  /* ---------- wiring ---------- */



  /* ---------- walk-along mode ---------- */
  // Click START and END of a straight path, press Start, walk it at a steady
  // pace, press Finish. Scans are timestamped while you walk, then spread evenly
  // along the line by elapsed time (constant pace assumed) and averaged into dots.

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function beginWalk() {
    if (!S.plan) return;
    if (S.source !== 'scan') { status('Walk mode needs the “My radio” source (scans are fast enough to place dots while you move).', true, 6000); return; }
    setSurveying(false); hideTip(); S.scaling = null;
    S.walk = { phase: 'pickStart', a: null, b: null, scans: [], t0: 0, errors: 0 };
    renderWalk();
  }

  function cancelWalk() { if (S.walk) S.walk.phase = 'cancelled'; S.walk = null; renderWalk(); }

  function walkClick(pos) {
    const w = S.walk;
    const clamp = (v, m) => Math.max(0, Math.min(m, v));
    const pt = { x: clamp(pos.x, S.W), y: clamp(pos.y, S.H) };
    if (w.phase === 'pickStart') { w.a = pt; w.phase = 'pickEnd'; }
    else if (w.phase === 'pickEnd') { w.b = pt; w.phase = 'ready'; }
    renderWalk();
  }

  async function startWalking() {
    const w = S.walk;
    if (!w || w.phase !== 'ready') return;
    w.scans = []; w.errors = 0; w.phase = 'walking'; w.t0 = Date.now();
    if (!S.demo) { try { await rpc(window.api.wifi.start()); } catch (err) { status(err.message, true, 6000); w.phase = 'ready'; renderWalk(); return; } }
    renderWalk();
    const tickUi = setInterval(() => { if (S.walk === w && w.phase === 'walking') renderWalk(); else clearInterval(tickUi); }, 500);
    while (S.walk === w && w.phase === 'walking') {
      try {
        if (S.demo) { w.scans.push({ t: Date.now() }); await sleep(250); }
        else { const smp = await rpc(window.api.wifi.sample(1)); w.scans.push({ t: smp.ts, smp }); }
      } catch (err) {
        w.errors++;
        if (w.errors > 6) { status(`Scanning failed: ${err.message}`, true, 0); cancelWalk(); return; }
        await sleep(300);
      }
    }
  }

  function mergeSmps(list) {
    const acc = new Map();
    for (const smp of list) for (const n of smp.nets) {
      const a = acc.get(n.bssid) || { ...n, sum: 0, c: 0 };
      a.sum += n.rssi; a.c++; acc.set(n.bssid, a);
    }
    return { auth: list[0].auth, samples: list.length, nets: [...acc.values()].map(({ sum, c, ...n }) => ({ ...n, rssi: Math.round(sum / c) })) };
  }

  function finishWalk() {
    const w = S.walk;
    if (!w || w.phase !== 'walking') return;
    const t1 = Date.now();
    w.phase = 'done';
    const items = w.scans.filter((s) => s.t >= w.t0 && s.t <= t1 + 1500);
    if (items.length < 2) { status('Not enough scans captured — walk a little longer, then press Finish.', true, 6000); w.phase = 'ready'; renderWalk(); return; }
    const end = Math.max(t1, items[items.length - 1].t);
    const lenPx = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const m = mpp();
    const stepM = Number($('walk-space').value) || 2;
    const spacingPx = m ? stepM / m : S.W * 0.02 * stepM;
    const nBins = Math.max(2, Math.min(items.length, Math.round(lenPx / spacingPx)));
    const bins = Array.from({ length: nBins }, () => []);
    for (const it of items) bins[Math.min(nBins - 1, Math.floor((it.t - w.t0) / (end - w.t0 + 1) * nBins))].push(it);
    const walkId = newId();
    let added = 0, skipped = 0;
    bins.forEach((bin, k) => {
      if (!bin.length) return;
      const f = (k + 0.5) / nBins;
      const x = w.a.x + (w.b.x - w.a.x) * f, y = w.a.y + (w.b.y - w.a.y) * f;
      try {
        const xp = x / S.W * 100, yp = y / S.H * 100;
        const smp = S.demo ? mergeSmps(bin.map(() => window.Demo.scan(xp, yp))) : mergeSmps(bin.map((b) => b.smp));
        const rec = recordFromSmp(smp);
        S.points.push({ id: newId(), walkId, x: xp, y: yp, eirp: profile(S.surveyDev).eirp, dev: S.surveyDev, ts: new Date(bin[bin.length - 1].t).toISOString(), ...rec });
        added++;
      } catch { skipped++; }
    });
    S.walk = null;
    persist(); renderWalk(); renderAll();
    status(added ? `Walk added ${added} dot${added === 1 ? '' : 's'} from ${items.length} scans${skipped ? ` (${skipped} spot(s) skipped — no counted AP heard)` : ''}. “Remove last” undoes the whole walk.` : 'No dots added — no counted AP was heard along the path. Check “Count signal from”.', !added, 8000);
  }

  function renderWalk() {
    const w = S.walk, bar = $('walkbar');
    $('stage').classList.toggle('walking', Boolean(w));
    bar.hidden = !w;
    if (!w) { renderOverlay(); return; }
    const text = { pickStart: '<b>Walk a line · step 1 of 2</b><br>Click on the plan where your walk <b>starts</b>.',
      pickEnd: '<b>Walk a line · step 2 of 2</b><br>Now click where it <b>ends</b> (a straight hallway or aisle works best).',
      ready: '<b>Ready.</b> Stand at the start, press <b>Start walking</b>, then walk to the end at a <b>steady pace</b> and press <b>Finish</b> (Space).',
      walking: `<b>Walking…</b> ${w.scans.length} scans · ${Math.round((Date.now() - w.t0) / 1000)} s<br>Keep a steady pace; press <b>Finish</b> (Space) when you reach the end.` }[w.phase] || '';
    $('walk-text').innerHTML = text;
    const go = $('walk-go');
    go.hidden = !(w.phase === 'ready' || w.phase === 'walking');
    go.textContent = w.phase === 'walking' ? '■ Finish' : '▶ Start walking';
    $('walk-redo').hidden = w.phase === 'walking' || w.phase === 'pickStart';
    $('walk-space-l').hidden = w.phase === 'walking';
    renderOverlay();
  }


  /* ---------- AP location check ---------- */

  let geoResult = null, geoDiag = [];

  async function openGeoCheck() {
    if (!S.venueId) { status('Pick a venue (or Try demo) first.', true); return; }
    const dlg = $('dlg-geo');
    $('geo-verdict').className = 'verdict'; $('geo-verdict').innerHTML = '<b>Reading AP locations…</b>This asks RUCKUS One for each AP’s detail, a few at a time.';
    $('geo-stats').textContent = ''; $('geo-table').querySelector('tbody').innerHTML = '';
    dlg.showModal();
    try {
      const res = S.demo ? { aps: window.Demo.apLocations(), diag: [{ call: 'demo', ok: true, rows: 5 }] } : await rpc(window.api.r1.apLocations(S.venueId));
      geoDiag = res.diag || [];
      geoResult = window.Geo.analyze(res.aps, { mpp: mpp(), W: S.W, H: S.H, planId: S.plan && S.plan.id });
      renderGeo(geoResult);
    } catch (err) {
      geoResult = null;
      $('geo-verdict').className = 'verdict bad';
      $('geo-verdict').innerHTML = `<b>Couldn’t read AP locations</b>${esc(err.message)}`;
    }
  }

  function renderGeo(r) {
    const v = r.verdict;
    $('geo-verdict').className = `verdict ${v.level}`;
    $('geo-verdict').innerHTML = `<b>${{ good: 'Looks good', warn: 'Rough', bad: 'Not usable as-is', unknown: 'Can’t tell yet' }[v.level]}</b>${esc(v.text)}`;
    const bits = [`${r.withCoords} of ${r.total} APs have coordinates`, `${r.distinct} distinct`, r.afcCount ? `${r.afcCount} from AFC` : 'none from AFC'];
    if (r.medianUncertainty != null) bits.push(`median declared uncertainty ±${Math.round(r.medianUncertainty)} m`);
    if (r.withCoords > 1) bits.push(`coordinates span ${Math.round(r.spreadM)} m`);
    if (r.fit) bits.push(`${r.fit.inliers} of ${r.fit.n} APs fitted · RMS ${r.fit.rms.toFixed(1)} m${r.fit.outliers.length ? ` · ${r.fit.outliers.length} outlier${r.fit.outliers.length === 1 ? '' : 's'}` : ''} · plan top points ${Math.round(r.fit.planUpBearing)}° from north`);
    $('geo-stats').textContent = bits.join(' · ');
    const rows = [...r.rows].sort((a, b) => (b.onPlan - a.onPlan) || String(a.name).localeCompare(String(b.name)));
    $('geo-table').querySelector('tbody').innerHTML = rows.map((x) => {
      const c = x.coord;
      const fitCell = x.residual != null
        ? `<span class="${x.residual <= 5 ? 'ok-t' : x.residual <= 15 ? 'warn-t' : 'bad-t'}">${x.residual.toFixed(1)} m</span>${x.outlier ? ' <span class="note">outlier</span>' : ''}`
        : `<span class="mute">${x.onPlan ? (c ? '—' : '') : 'not on this plan'}</span>`;
      return `<tr><td>${esc(x.name)}<br><span class="note">${esc(x.model)}</span></td>` +
        (c ? `<td>${esc(c.source)}</td><td>${c.lat.toFixed(6)}</td><td>${c.lon.toFixed(6)}</td><td>${c.uncertainty != null ? Math.round(c.uncertainty) : ''}</td>`
           : `<td class="mute" colspan="4">${esc(x.note)}</td>`) + `<td>${fitCell}</td></tr>`;
    }).join('');
  }

  // What each call returned (keys + the geo-related values of the first row) — for debugging a tenant
  // whose responses differ from the spec. Contains AP coordinates, so it's only written when you click.
  async function saveGeoDiag() {
    if (!geoResult) return;
    const payload = { savedAt: new Date().toISOString(), calls: geoDiag, analysis: { verdict: geoResult.verdict, withCoords: geoResult.withCoords, total: geoResult.total },
      aps: geoResult.rows.map((x) => ({ name: x.name, model: x.model, source: x.coord && x.coord.source, lat: x.coord && x.coord.lat, lon: x.coord && x.coord.lon, note: x.note })) };
    try {
      const saved = await rpc(window.api.files.saveFile('ap-location-diagnostic.json', JSON.stringify(payload, null, 2)));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Save failed: ${err.message}`, true); }
  }

  async function exportGeoCsv() {
    if (!geoResult) return;
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['ap', 'serial', 'model', 'source', 'latitude', 'longitude', 'uncertainty_m', 'height_m', 'on_plan', 'fit_residual_m', 'note']];
    for (const x of geoResult.rows) {
      const c = x.coord || {};
      rows.push([x.name, x.serial, x.model, c.source || '', c.lat ?? '', c.lon ?? '', c.uncertainty ?? '', c.height ?? '', x.onPlan, x.residual == null ? '' : x.residual.toFixed(2), x.note]);
    }
    try {
      const saved = await rpc(window.api.files.saveFile('ap-locations.csv', rows.map((r) => r.map(q).join(',')).join('\n')));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Export failed: ${err.message}`, true); }
  }


  /* ---------- Wi-Fi analyzer ---------- */

  const SP = { tab: 'spectrum', band: '2.4', mine: false, hold: false, paused: false, timer: null, data: null, holdMap: {}, selected: null };

  const specMatch = (bssid) => H.matchAp(bssid, S.aps);
  const apIndexOf = (ap) => Math.max(0, S.aps.findIndex((a) => a.serialNumber === ap.serialNumber));
  const grayOf = (key) => { let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const v = 120 + (h % 70); return `rgb(${v},${v},${v + 10})`; };
  const specColor = (g) => (g.mine ? `rgb(${H.apColor(apIndexOf(g.ap)).join(',')})` : grayOf(g.key));

  async function openSpec(tab) {
    SP.tab = tab || SP.tab;
    if (!$('dlg-spec').open) $('dlg-spec').showModal();
    SP.paused = false; $('spec-pause').textContent = 'Pause'; SP.holdMap = {};
    await specPoll();
    clearInterval(SP.timer);
    SP.timer = setInterval(() => { if (!SP.paused) specPoll().catch(() => {}); }, 1000);
    renderSpec();
  }

  function closeSpec() { clearInterval(SP.timer); SP.timer = null; $('dlg-spec').close(); }

  async function specPoll() {
    if (S.demo) {
      const j = window.Demo.scan(50, 50);
      SP.data = { ...j, ageMs: 0, nets: j.nets.map((n) => ({ ...n, noise: n.noise || -95 })) };
    } else {
      if (S.source !== 'scan' || !SP.data) { try { await rpc(window.api.wifi.start()); } catch (err) { SP.data = { error: err.message }; renderSpec(); return; } }
      const r = await window.api.wifi.latest();
      SP.data = r && r.ok ? r.data : null;
    }
    const g = specGroups();
    for (const x of g) SP.holdMap[x.key] = Math.max(SP.holdMap[x.key] ?? -999, x.rssi);
    renderSpec();
  }

  function specGroups() {
    const nets = (SP.data && SP.data.nets) || [];
    let groups = window.Spectrum.groupRadios(nets, specMatch);
    if (SP.mine) groups = groups.filter((g) => g.mine);
    return groups;
  }

  function renderSpec() {
    const d = SP.data;
    for (const b of document.querySelectorAll('#dlg-spec .tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === SP.tab);
    for (const sec of ['spectrum', 'channels', 'aps']) $('spec-' + sec).hidden = SP.tab !== sec;
    const st = $('spec-status');
    if (!d) { st.textContent = 'Starting the Wi-Fi scanner…'; return; }
    if (d.error) { st.innerHTML = `<span class="note err">${esc(d.error)}</span>`; return; }
    if (d.auth && d.auth !== 'authorized') { st.innerHTML = '<span class="note err">macOS is hiding AP details — allow Location for “RUCKUS Heatmap WiFi Helper” (System Settings → Privacy &amp; Security → Location Services).</span>'; return; }
    const groups = specGroups();
    const nets = d.nets || [];
    const age = Math.round((d.ageMs || 0) / 1000);
    st.textContent = `${nets.length} networks from ${groups.length} radios · ${groups.filter((g) => g.mine).length} of them your RUCKUS radios${S.demo ? ' · simulated (demo)' : ''}${SP.paused ? ' · paused' : age > 6 ? ` · last scan ${age} s ago` : ' · live'}`;

    // band tabs with counts; fall back to a band that has data
    const counts = { '2.4': 0, '5': 0, '6': 0 };
    for (const g of groups) counts[g.band]++;
    if (!counts[SP.band]) { const first = ['2.4', '5', '6'].find((b) => counts[b]); if (first) SP.band = first; }
    $('spec-bands').innerHTML = ['2.4', '5', '6'].map((b) => `<button data-band="${b}" class="${SP.band === b ? 'on' : ''}" ${counts[b] ? '' : 'disabled'}>${b} GHz · ${counts[b]}</button>`).join('');
    $('spec-bands').hidden = SP.tab === 'aps';

    if (SP.tab === 'spectrum') {
      const noises = nets.filter((n) => n.band === SP.band && Number.isFinite(n.noise) && n.noise < 0).map((n) => n.noise).sort((a, b) => a - b);
      $('spec-chart').innerHTML = window.Spectrum.chartSvg(groups, SP.band, { noise: noises.length ? noises[Math.floor(noises.length / 2)] : null, hold: SP.hold ? SP.holdMap : null, colorOf: specColor });
    } else if (SP.tab === 'channels') {
      const load = window.Spectrum.channelLoad(groups, SP.band);
      const reco = window.Spectrum.recommend(load, SP.band);
      $('spec-reco').className = 'verdict good';
      $('spec-reco').innerHTML = `<b>Quietest ${SP.band} GHz channels right now</b>${reco.map((r) => `ch ${r.ch}${r.count ? ` (${r.count} network${r.count === 1 ? '' : 's'}, ${Math.round(r.loadDbm)} dBm)` : ' (nobody on it)'}`).join(' · ')}`;
      $('spec-ch-table').querySelector('tbody').innerHTML = load.map((l) => {
        const pct = l.loadDbm == null ? 0 : Math.max(2, Math.min(100, (l.loadDbm + 100) / 70 * 100));
        const col = l.loadDbm == null ? '#3ecf8e' : l.loadDbm < -75 ? '#3ecf8e' : l.loadDbm < -62 ? '#f5a623' : '#ff6b6b';
        return `<tr><td>${l.ch}</td><td>${l.freq}</td><td>${l.count || ''}</td><td>${l.mine || ''}</td><td>${l.strongest == null ? '' : l.strongest + ' dBm'}</td><td><span class="loadbar" style="width:${pct * 2.2}px;background:${col}"></span> ${l.loadDbm == null ? '' : Math.round(l.loadDbm) + ' dBm'}</td></tr>`;
      }).join('');
    } else {
      const q = $('spec-filter').value.trim().toLowerCase();
      let rows = tagNets(nets).map((n) => ({ ...n, band: H.normalizeBand(n.band) || n.band }));
      if (SP.mine) rows = rows.filter((n) => n.ap);
      if (q) rows = rows.filter((n) => [n.ssid, n.apName, n.bssid, n.channel, n.band].some((v) => String(v || '').toLowerCase().includes(q)));
      rows.sort((a, b) => b.rssi - a.rssi);
      $('spec-ap-table').querySelector('tbody').innerHTML = rows.map((n) =>
        `<tr class="${n.ap ? 'mine' : ''}"><td>${esc(n.ssid || '(hidden)')}</td><td>${n.apName ? esc(n.apName) : '<span class="mute">—</span>'}</td><td class="mute">${esc(n.bssid)}</td><td>${esc(n.band)} GHz</td><td>${esc(n.channel)}</td><td>${n.width ? esc(n.width) + ' MHz' : ''}</td><td>${n.rssi}</td></tr>`).join('');
      $('spec-count').textContent = `${rows.length} of ${nets.length} networks shown. Rows in bold are your RUCKUS APs (matched to RUCKUS One by MAC).`;
    }
  }


  // Standalone report: every band's chart + channel congestion + all networks heard. One self-contained
  // HTML file (inline SVG/CSS, light theme) that opens anywhere and prints cleanly to PDF.
  function specReportHtml() {
    const d = SP.data || { nets: [] };
    const nets = d.nets || [];
    const SPm = window.Spectrum;
    const groups = specGroups();
    const venue = (S.venues.find((v) => v.id === S.venueId) || {}).name || '';
    const when = new Date();
    const light = (g) => (g.mine ? `rgb(${H.apColor(apIndexOf(g.ap)).join(',')})` : '#8a8f98');
    let body = '';
    for (const band of ['2.4', '5', '6']) {
      const inBand = groups.filter((g) => g.band === band);
      if (!inBand.length) continue;
      const noises = nets.filter((n) => n.band === band && Number.isFinite(n.noise) && n.noise < 0).map((n) => n.noise).sort((x, y) => x - y);
      const noise = noises.length ? noises[Math.floor(noises.length / 2)] : null;
      const load = SPm.channelLoad(groups, band), reco = SPm.recommend(load, band);
      body += `<section><h2>${band} GHz <small>${inBand.length} radios · ${inBand.filter((g) => g.mine).length} yours${noise != null ? ` · noise floor ${Math.round(noise)} dBm` : ''}</small></h2>
        <div class="chart">${SPm.chartSvg(groups, band, { noise, colorOf: light })}</div>
        <p class="reco"><b>Quietest channels:</b> ${reco.map((r) => `ch ${r.ch}${r.count ? ` (${r.count} network${r.count === 1 ? '' : 's'}, ${Math.round(r.loadDbm)} dBm)` : ' (nobody)'}`).join(' · ')}</p>
        <table><thead><tr><th>Channel</th><th>MHz</th><th>Networks</th><th>Yours</th><th>Strongest</th><th>Congestion</th></tr></thead><tbody>${load.map((l) =>
          `<tr><td>${l.ch}</td><td>${l.freq}</td><td>${l.count || ''}</td><td>${l.mine || ''}</td><td>${l.strongest == null ? '' : l.strongest + ' dBm'}</td><td>${l.loadDbm == null ? '' : Math.round(l.loadDbm) + ' dBm'}</td></tr>`).join('')}</tbody></table></section>`;
    }
    const rows = tagNets(nets).filter((n) => !SP.mine || n.ap).sort((x, y) => y.rssi - x.rssi);
    const apTable = `<section><h2>Every network heard <small>${rows.length}</small></h2><table><thead><tr><th>SSID</th><th>RUCKUS AP</th><th>BSSID</th><th>Band</th><th>Ch</th><th>Width</th><th>dBm</th></tr></thead><tbody>${rows.map((n) =>
      `<tr class="${n.ap ? 'mine' : ''}"><td>${esc(n.ssid || '(hidden)')}</td><td>${esc(n.apName || '')}</td><td>${esc(n.bssid)}</td><td>${esc(H.normalizeBand(n.band) || n.band)}</td><td>${esc(n.channel)}</td><td>${n.width ? esc(n.width) + ' MHz' : ''}</td><td>${n.rssi}</td></tr>`).join('')}</tbody></table></section>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Wi-Fi analyzer report</title>
<style>body{font:14px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#1d2330;max-width:1100px;margin:24px auto;padding:0 18px}
h1{margin:0 0 4px}h2{margin:26px 0 8px;border-bottom:1px solid #d8dce3;padding-bottom:4px}h2 small{font-weight:400;color:#667085;font-size:13px;margin-left:8px}
.meta{color:#667085}.chart{color:#475467;background:#f7f8fa;border-radius:8px;padding:6px}.chart svg{width:100%;height:auto;display:block}
table{border-collapse:collapse;width:100%;font-size:12px;margin:8px 0}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #e4e7ec}th{background:#f2f4f7;color:#475467}tr.mine td{font-weight:600}
.reco{margin:8px 0}.note{color:#667085;font-size:12px}section{break-inside:avoid-page}@media print{body{margin:0}}</style></head><body>
<h1>Wi-Fi analyzer report</h1>
<div class="meta">${esc(when.toLocaleString())}${venue ? ' · ' + esc(venue) : ''}${S.plan ? ' · ' + esc(S.plan.name) : ''} · ${nets.length} networks heard · ${groups.filter((g) => g.mine).length} of your RUCKUS radios${SP.mine ? ' · showing only your RUCKUS APs' : ''}${S.demo ? ' · SIMULATED DEMO DATA' : ''}</div>
<p class="note">Measured by this computer’s Wi-Fi radio, so it shows Wi-Fi networks only — not non-Wi-Fi interference (microwaves, Bluetooth, cordless phones). Shapes show channel, width and signal; bold/colored are your RUCKUS APs matched to RUCKUS One by MAC address; the dashed line is the radio’s noise floor. A single snapshot from one location.</p>
${body || '<p>No networks were heard.</p>'}${apTable}</body></html>`;
  }

  async function exportSpecReport() {
    if (!SP.data || !(SP.data.nets || []).length) { status('Nothing to report yet — wait for a scan.', true); return; }
    try {
      const saved = await rpc(window.api.files.saveFile(`wifi-analyzer-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.html`, specReportHtml()));
      if (saved) status(`Saved ${saved} — open it in a browser; Print → Save as PDF for a PDF.`, false, 8000);
    } catch (err) { status(`Report failed: ${err.message}`, true); }
  }

  // PNG of the current band's chart, with a title strip (white background so it pastes anywhere).
  async function exportSpecPng() {
    const groups = specGroups();
    if (!groups.some((g) => g.band === SP.band)) { status('No networks on this band to draw.', true); return; }
    const noises = ((SP.data && SP.data.nets) || []).filter((n) => n.band === SP.band && Number.isFinite(n.noise) && n.noise < 0).map((n) => n.noise).sort((x, y) => x - y);
    const light = (g) => (g.mine ? `rgb(${H.apColor(apIndexOf(g.ap)).join(',')})` : '#8a8f98');
    const W = 2000, Hh = 660;
    let svg = window.Spectrum.chartSvg(groups, SP.band, { noise: noises.length ? noises[Math.floor(noises.length / 2)] : null, hold: SP.hold ? SP.holdMap : null, colorOf: light });
    svg = svg.replace('<svg viewBox=', `<svg width="${W}" height="${Hh}" style="color:#344054;background:#f7f8fa" viewBox=`);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('could not draw the chart')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
      const c = document.createElement('canvas'); c.width = W; c.height = Hh + 80;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#1d2330'; g.font = '600 30px Helvetica,Arial'; g.fillText(`Wi-Fi spectrum — ${SP.band} GHz`, 24, 40);
      g.fillStyle = '#667085'; g.font = '20px Helvetica,Arial';
      const venue = (S.venues.find((v) => v.id === S.venueId) || {}).name || '';
      g.fillText(`${new Date().toLocaleString()}${venue ? ' · ' + venue : ''} · ${groups.filter((x) => x.band === SP.band).length} radios${S.demo ? ' · simulated demo data' : ''}`, 24, 68);
      g.drawImage(img, 0, 80, W, Hh);
      const saved = await rpc(window.api.files.saveFile(`wifi-spectrum-${SP.band}GHz.png`, c.toDataURL('image/png')));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Image failed: ${err.message}`, true); }
  }

  async function exportSpecCsv() {
    const nets = tagNets((SP.data && SP.data.nets) || []).sort((a, b) => b.rssi - a.rssi);
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['ssid', 'ap', 'bssid', 'band', 'channel', 'width_mhz', 'rssi_dbm', 'noise_dbm']].concat(nets.map((n) => [n.ssid, n.apName, n.bssid, H.normalizeBand(n.band), n.channel, n.width, n.rssi, n.noise]));
    try {
      const saved = await rpc(window.api.files.saveFile('wifi-networks-heard.csv', rows.map((r) => r.map(q).join(',')).join('\n')));
      if (saved) status(`Saved ${saved}`);
    } catch (err) { status(`Export failed: ${err.message}`, true); }
  }

  /* ---------- local radio scan ---------- */

  const tagNets = (nets) => nets.map((n) => {
    const ap = H.matchAp(n.bssid, S.aps);
    return { ...n, ap: ap ? ap.serialNumber : '', apName: ap ? ap.name : '' };
  });

  function countable(tagged) {
    const m = S.countMode;
    if (m === 'ap') return tagged.filter((n) => n.ap);
    if (m.startsWith('ssid:')) return tagged.filter((n) => n.ssid === m.slice(5));
    return tagged;
  }

  function fillCountOptions(nets) {
    const sel = $('sel-count');
    const ssids = new Map();
    for (const n of nets) if (n.ssid) ssids.set(n.ssid, Math.max(ssids.get(n.ssid) ?? -999, n.rssi));
    const opts = [];
    if (S.aps.length) opts.push({ value: 'ap', label: 'RUCKUS APs from this venue (matched by MAC)' });
    [...ssids.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).forEach(([ssid]) => opts.push({ value: 'ssid:' + ssid, label: `Network “${ssid}”` }));
    opts.push({ value: 'all', label: 'Every AP I can hear' });
    const sig = opts.map((o) => o.value).join('|');
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    if (!opts.some((o) => o.value === S.countMode)) S.countMode = opts[0].value;
    fillSelect(sel, opts, S.countMode);
  }

  const bandLabel = (b) => (b ? `${b} GHz` : '');

  function renderScan(j) {
    const box = $('scan-status');
    const list = $('scan-list');
    if (S.demo) { box.innerHTML = 'Demo: scan results are <b>simulated</b> from where you click.'; list.innerHTML = ''; fillCountOptions(window.Demo.scan(50, 50).nets); return; }
    if (!j) { box.textContent = 'Starting Wi-Fi scanner…'; list.innerHTML = ''; return; }
    if (j.auth === 'notDetermined') { box.innerHTML = '<b>Waiting for permission.</b> Approve the Location prompt for “RUCKUS Heatmap WiFi Helper”. macOS needs it to reveal AP names.'; return; }
    if (j.auth !== 'authorized') { box.innerHTML = '<span class="note err">Location access is off for the Wi-Fi helper. Enable it in System Settings → Privacy &amp; Security → Location Services → RUCKUS Heatmap WiFi Helper.</span>'; return; }
    if (j.error) { box.innerHTML = `<span class="note err">${esc(j.error)}</span>`; return; }
    const tagged = tagNets(j.nets || []).sort((a, b) => b.rssi - a.rssi);
    fillCountOptions(tagged);
    const used = countable(tagged);
    const top = used[0];
    const age = Math.round((j.ageMs || 0) / 1000);
    box.innerHTML = `${tagged.length} APs heard · <b>${used.length}</b> counted${top ? ` · strongest <b>${fmtDbm(top.rssi)}</b> ${esc(top.apName || top.ssid || top.bssid)}` : ''}<br><span class="note${age > 6 ? ' err' : ''}">updated ${age} s ago${S.aps.length ? '' : ' · load a venue to name RUCKUS APs'}</span>`;
    // collapse the several SSIDs one radio broadcasts into one row per AP per band
    const inUse = new Set(used.map((n) => n.bssid));
    const groups = new Map();
    for (const n of tagged) {
      const name = n.apName || n.ssid || n.bssid, band = H.normalizeBand(n.band), k = name + '|' + band;
      const g = groups.get(k) || { name, band, rssi: -999, channel: n.channel, counted: false };
      if (n.rssi > g.rssi) { g.rssi = n.rssi; g.channel = n.channel; }
      if (inUse.has(n.bssid)) g.counted = true;
      groups.set(k, g);
    }
    list.innerHTML = [...groups.values()].sort((a, b) => b.rssi - a.rssi).slice(0, 10).map((g) =>
      `<div class="ap${g.counted ? '' : ' dim'}"><b>${g.rssi}</b><span>${esc(g.name)}</span><span>${esc(bandLabel(g.band))} ch ${esc(g.channel)}</span></div>`).join('');
  }

  async function scanTick() {
    if (S.source !== 'scan' || S.demo) { if (S.source === 'scan' && S.demo) renderScan(null); return; }
    const r = await window.api.wifi.latest();
    renderScan(r && r.ok ? r.data : null);
  }
  setInterval(() => { scanTick().catch(() => {}); }, 1500);

  async function ensureScanner() {
    if (S.source !== 'scan' || S.demo) return;
    try { await rpc(window.api.wifi.start()); } catch (err) { $('scan-status').innerHTML = `<span class="note err">${esc(err.message)}</span>`; }
  }

  // One click -> one record: average N scans, keep the best signal per band.
  async function scanRecord(x, y) {
    const n = Number($('sel-samples').value) || 3;
    status(`Scanning (${n} sample${n === 1 ? '' : 's'})…`, false, 0);
    let smp;
    if (S.demo) {
      const runs = Array.from({ length: n }, () => window.Demo.scan(x, y));
      const acc = new Map();
      runs.forEach((r) => r.nets.forEach((net) => { const a = acc.get(net.bssid) || { ...net, sum: 0, c: 0 }; a.sum += net.rssi; a.c++; acc.set(net.bssid, a); }));
      smp = { auth: 'authorized', samples: n, nets: [...acc.values()].map(({ sum, c, ...net }) => ({ ...net, rssi: Math.round(sum / c) })) };
    } else {
      smp = await rpc(window.api.wifi.sample(n));
    }
    return recordFromSmp(smp);
  }

  function recordFromSmp(smp) {
    if (smp.auth !== 'authorized') throw new Error('macOS is hiding AP names — allow Location for “RUCKUS Heatmap WiFi Helper” (System Settings → Privacy & Security → Location Services).');
    const tagged = tagNets(smp.nets).sort((a, b) => b.rssi - a.rssi);
    const used = countable(tagged);
    if (!used.length) throw new Error(`No ${S.countMode === 'ap' ? 'RUCKUS APs from this venue' : S.countMode === 'all' ? 'APs' : 'APs on that network'} heard here (${tagged.length} other AP${tagged.length === 1 ? '' : 's'} visible). Change “Count signal from”.`);
    const best = used[0];
    const slim = (nn) => ({ bssid: nn.bssid, ssid: nn.ssid, rssi: nn.rssi, ch: nn.channel, band: H.normalizeBand(nn.band), ap: nn.ap, apName: nn.apName });
    return {
      rssi: best.rssi, kind: 'rx', rx: profile(S.surveyDev).rx,
      ap: best.ap, apName: best.apName || best.ssid || best.bssid, band: H.normalizeBand(best.band), channel: best.channel,
      bands: H.bestByBand(used), scan: used.slice(0, 8).map(slim), perAp: H.perApFrom(used.map((n) => ({ apName: n.apName, ssid: n.ssid, bssid: n.bssid, band: n.band, rssi: n.rssi }))), heard: tagged.length, src: 'scan', samples: smp.samples
    };
  }

  function setSource(src) {
    const was = S.source;
    S.source = src;
    $('scan-box').hidden = src !== 'scan'; $('live-box').hidden = src !== 'live'; $('manual-box').hidden = src !== 'manual';
    if (src === 'scan') { ensureScanner(); scanTick().catch(() => {}); }
    else if (was === 'scan' && !S.demo) window.api.wifi.stop();
    if (src === 'live' && S.venueId && !S.clients.length) refreshClients(true);
  }

  function setSurveying(on) {
    if (on && S.walk) cancelWalk();
    S.surveying = on;
    hideTip();
    if (on && S.source === 'live' && S.venueId && !S.clients.length) refreshClients(true);
    updateButtons(); renderOverlay();
    if (on) pollLive();
  }

  async function startDemo() {
    const D = window.Demo;
    S.demo = true; S.venueId = D.venue.id; S.venues = [D.venue];
    fillSelect($('sel-venue'), [{ value: D.venue.id, label: D.venue.name }], D.venue.id);
    S.plans = [D.plan];
    fillSelect($('sel-plan'), [{ value: D.plan.id, label: D.plan.name }], D.plan.id);
    $('sel-plan').disabled = false;
    S.aps = D.aps; S.apsVenue = D.venue.id; S.local = false;
    await openPlan(D.plan, D.imageUrl());
    $('plan-note').textContent = 'Demo building — signal is simulated where you click, not measured.';
    S.clients = D.clients.map((c) => ({ ...c, rssi: null }));
    S.clientMac = D.clients[0].mac; S.surveyDev = 'laptop'; $('sel-survey-dev').value = 'laptop';
    fillClients(); $('sel-client').value = S.clientMac; updateReadout();
    renderAll();
  }

  function wire() {
    $('sel-venue').addEventListener('change', (e) => { if (!S.demo || e.target.value !== S.venueId) selectVenue(e.target.value); });
    $('sel-plan').addEventListener('change', (e) => { if (e.target.value && !S.demo) selectPlan(e.target.value); });
    $('btn-demo').addEventListener('click', startDemo);
    $('btn-local').addEventListener('click', async () => {
      try {
        const f = await rpc(window.api.files.pickImage());
        if (!f) return;
        S.local = true; S.demo = false;
        const plan = { id: 'local-' + f.name.replace(/[^\w.-]+/g, '_'), venueId: S.venueId, name: f.name.replace(/\.[^.]+$/, ''), scales: [], imageId: '', imageName: f.name };
        await openPlan(plan, f.dataUrl);
        $('plan-note').textContent = 'Local image: AP positions come from RUCKUS One only for downloaded plans.';
        if (!S.venueId) { const m = document.querySelector('input[name=src][value=manual]'); m.checked = true; m.dispatchEvent(new Event('change')); }
      } catch (err) { status(err.message, true, 0); }
    });
    for (const r of document.querySelectorAll('input[name=src]')) {
      r.addEventListener('change', () => {
        setSource(document.querySelector('input[name=src]:checked').value);
      });
    }
    $('sel-count').addEventListener('change', (e) => { S.countMode = e.target.value; scanTick().catch(() => {}); });
    $('client-filter').addEventListener('input', fillClients);
    $('sel-client').addEventListener('change', (e) => {
      S.clientMac = e.target.value; S.liveReading = null;
      const c = S.clients.find((x) => x.mac === S.clientMac);
      if (c) { S.surveyDev = S.demo ? 'laptop' : guessProfile(c); if (S.demo) S.surveyDev = c.eirp >= 16 ? 'laptop' : c.eirp >= 11 ? 'phone' : 'handheld'; $('sel-survey-dev').value = S.surveyDev; prefs.set('surveyDev', S.surveyDev); }
      updateReadout(); pollLive();
    });
    $('btn-clients').addEventListener('click', () => refreshClients(false));
    $('sel-survey-dev').addEventListener('change', (e) => { S.surveyDev = e.target.value; prefs.set('surveyDev', S.surveyDev); });
    $('btn-survey').addEventListener('click', () => setSurveying(!S.surveying));

    $('sel-view-dev').addEventListener('change', (e) => { S.viewDev = e.target.value; prefs.set('viewDev', S.viewDev); updateDeviceHint(); hideTip(); renderAll(); });
    $('toolbar').querySelectorAll('.bands button').forEach((b) => b.addEventListener('click', () => {
      S.band = b.dataset.band; prefs.set('band', S.band); hideTip(); renderAll();
    }));
    $('sel-layer').addEventListener('change', (e) => { S.layer = e.target.value; prefs.set('layer', S.layer); renderAll(); });
    $('sel-env').addEventListener('change', (e) => { S.env = e.target.value; prefs.set('env', S.env); persist(); renderAll(); });
    $('rng-reach').addEventListener('input', (e) => { S.reach = e.target.value / 100; prefs.set('reach', +e.target.value); updateSliderLabels(); renderAll(); });
    $('rng-opacity').addEventListener('input', (e) => { S.opacity = e.target.value / 100; prefs.set('opacity', +e.target.value); updateSliderLabels(); $('heat').style.opacity = S.opacity; });
    $('chk-banded').addEventListener('change', (e) => { S.banded = e.target.checked; prefs.set('banded', S.banded); renderAll(); });
    $('chk-aps').addEventListener('change', (e) => { S.showAps = e.target.checked; renderOverlay(); });
    $('chk-points').addEventListener('change', (e) => setDots(e.target.checked));
    $('btn-dots').addEventListener('click', () => setDots(!S.showPoints));
    $('sel-ap').addEventListener('change', (e) => { S.apFilter = e.target.value; hideTip(); renderAll(); });
    $('chk-labels').addEventListener('change', (e) => { S.showLabels = e.target.checked; renderOverlay(); });

    $('btn-walk').addEventListener('click', () => (S.walk ? cancelWalk() : beginWalk()));
    $('walk-go').addEventListener('click', () => (S.walk && S.walk.phase === 'walking' ? finishWalk() : startWalking()));
    $('walk-redo').addEventListener('click', () => { if (S.walk) { S.walk = { phase: 'pickStart', a: null, b: null, scans: [], t0: 0, errors: 0 }; renderWalk(); } });
    $('walk-cancel').addEventListener('click', cancelWalk);
    $('btn-undo').addEventListener('click', undo);
    $('btn-clear').addEventListener('click', () => {
      if (S.points.length && confirm(`Start over? This deletes all ${S.points.length} survey points on this floor plan.`)) { S.points = []; hideTip(); setSurveying(false); fitView(); persist(); renderAll(); status('Cleared — ready for a new survey.'); }
    });
    $('btn-png').addEventListener('click', exportPng);
    $('btn-csv').addEventListener('click', exportCsv);
    $('btn-geo').addEventListener('click', openGeoCheck);
    $('btn-spec').addEventListener('click', () => openSpec('spectrum'));
    $('btn-spec2').addEventListener('click', () => openSpec('channels'));
    $('btn-allaps').addEventListener('click', () => openSpec('aps'));
    $('spec-close').addEventListener('click', closeSpec);
    $('dlg-spec').addEventListener('close', () => { clearInterval(SP.timer); SP.timer = null; });
    for (const b of document.querySelectorAll('#dlg-spec .tabs [data-tab]')) b.addEventListener('click', () => { SP.tab = b.dataset.tab; renderSpec(); });
    $('spec-bands').addEventListener('click', (e) => { const b = e.target.closest('[data-band]'); if (b && !b.disabled) { SP.band = b.dataset.band; renderSpec(); } });
    $('spec-mine').addEventListener('change', (e) => { SP.mine = e.target.checked; renderSpec(); });
    $('spec-hold').addEventListener('change', (e) => { SP.hold = e.target.checked; SP.holdMap = {}; renderSpec(); });
    $('spec-pause').addEventListener('click', () => { SP.paused = !SP.paused; $('spec-pause').textContent = SP.paused ? 'Resume' : 'Pause'; renderSpec(); });
    $('spec-filter').addEventListener('input', renderSpec);
    $('spec-csv').addEventListener('click', exportSpecCsv);
    $('spec-report').addEventListener('click', exportSpecReport);
    $('spec-png').addEventListener('click', exportSpecPng);
    $('geo-close').addEventListener('click', () => $('dlg-geo').close());
    $('geo-csv').addEventListener('click', exportGeoCsv);
    $('geo-diag').addEventListener('click', saveGeoDiag);

    $('btn-scale').addEventListener('click', () => { S.scaling = { pts: [] }; hideTip(); setSurveying(false); status('Click the two end points of a known distance.', false, 0); updateButtons(); });
    $('form-scale').addEventListener('submit', () => {});
    $('dlg-scale').addEventListener('close', () => {
      const sc = S.scaling; S.scaling = null; status('');
      if ($('dlg-scale').returnValue === 'default' && sc && sc.pts.length === 2) {
        const d = Number($('scale-dist').value) * ($('scale-unit').value === 'ft' ? 0.3048 : 1);
        const px = Math.hypot(sc.pts[1].x - sc.pts[0].x, sc.pts[1].y - sc.pts[0].y);
        if (d > 0 && px > 0) { S.mppOverride = d / px; persist(); status('Scale set.'); }
      }
      $('dlg-scale').returnValue = '';
      renderAll();
    });

    $('btn-settings').addEventListener('click', () => { $('settings-msg').textContent = ''; $('dlg-settings').showModal(); });
    $('btn-save-settings').addEventListener('click', async (e) => {
      e.preventDefault();
      const f = $('form-settings'), msg = $('settings-msg');
      msg.className = 'note'; msg.textContent = 'Saving…';
      try {
        S.settings = await rpc(window.api.settings.save({ region: f.region.value, tenantId: f.tenantId.value, clientId: f.clientId.value, clientSecret: f.clientSecret.value }));
        const rg = (S.settings.regions || {})[f.region.value];
        if (rg) await rpc(window.api.settings.save({ apiBaseUrl: rg.apiBaseUrl, oauthBaseUrl: rg.oauthBaseUrl }));
        msg.textContent = 'Testing connection…';
        const n = await rpc(window.api.r1.test());
        msg.className = 'note ok'; msg.textContent = `Connected — ${n} venue(s) visible.`;
        await loadSettings();
        $('dlg-settings').close();
        loadVenues();
      } catch (err) {
        msg.className = 'note err'; msg.textContent = err.message;
      }
    });

    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if (e.key === 'Escape') { if (S.walk) { cancelWalk(); return; } if (S.scaling) { S.scaling = null; status(''); updateButtons(); renderOverlay(); } else { hideTip(); renderOverlay(); } return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && S.selected) { S.points = S.points.filter((p) => p.id !== S.selected); hideTip(); persist(); renderAll(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === ' ' && S.walk) { e.preventDefault(); if (S.walk.phase === 'walking') finishWalk(); else if (S.walk.phase === 'ready') startWalking(); return; }
      if (e.key === 'w' && S.plan) { if (S.walk) cancelWalk(); else beginWalk(); return; }
      if (e.key === 's' && S.plan) setSurveying(!S.surveying);
      if (e.key === 'f') fitView();
      if (e.key === 'd' && S.plan) setDots(!S.showPoints);
    });
  }

  function setDots(on) {
    S.showPoints = on; prefs.set('dots', on);
    $('btn-dots').classList.toggle('off', !on); $('btn-dots').setAttribute('aria-pressed', String(on)); $('chk-points').checked = on;
    renderOverlay();
  }

  function undo() {
    if (!S.points.length) return;
    const last = S.points[S.points.length - 1];
    if (last.walkId) {
      const n = S.points.filter((p) => p.walkId === last.walkId).length;
      S.points = S.points.filter((p) => p.walkId !== last.walkId);
      status(`Removed the last walk (${n} dots).`);
    } else { S.points.pop(); status('Removed last point.'); }
    hideTip(); persist(); renderAll();
  }

  async function main() {
    initStaticPickers();
    setupStage();
    wire();
    renderStats(); renderScaleReadout(); updateButtons();
    try {
      ensureScanner();
      await loadSettings();
      await loadVenues();
    } catch (err) {
      status(err.message, true, 0);
    }
  }

  window.__heatmap = { S, startDemo, addPointAt, beginWalk, walkClick, startWalking, finishWalk, selectPoint }; // handy for debugging in devtools
  main();
})();
