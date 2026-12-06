'use strict';

// RUCKUS One calls needed for a post-deployment survey. Every shape below was
// read from the published OpenAPI specs (venue-0.2.10, viewmodel-1.0.45,
// wifi-21.3.5.41.1) via the docs.ruckus.cloud schema store; nothing here has
// been exercised against a live tenant yet, so each parser is deliberately
// tolerant of a few response envelopes.
const client = require('./client');

async function queryAll(path, body = {}, { pageSize = 100, maxPages = 100 } = {}) {
  const rows = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await client.post(path, { ...body, page, pageSize });
    const data = (res && res.data) || [];
    rows.push(...data);
    const total = res && typeof res.totalCount === 'number' ? res.totalCount : null;
    if (data.length < pageSize || (total !== null && rows.length >= total)) break;
  }
  return rows;
}

// Same scoping trick as the Network Map: try the server-side filter, verify,
// then fall back to an unfiltered query scoped client-side.
async function queryVenueScoped(path, venueId, venueOf, extraBody = {}) {
  const keep = (rows) => rows.filter((r) => { const v = venueOf(r); return !v || v === venueId; });
  let rows = [];
  try {
    rows = keep(await queryAll(path, { ...extraBody, filters: { venueId: [venueId] } }));
  } catch (err) {
    if (err.status && err.status >= 500) throw err;
  }
  if (rows.length) return rows;
  return (await queryAll(path, extraBody)).filter((r) => venueOf(r) === venueId);
}

async function listVenues() {
  const rows = await queryAll('/venues/query', { sortField: 'name', sortOrder: 'ASC' }, { pageSize: 200 });
  return rows.map((v) => ({ id: v.id, name: v.name, city: v.city || '', addressLine: v.addressLine || '' }));
}

// GET /venues/{venueId}/floorplans → FloorPlanView[] (or a paged envelope).
// Falls back to POST …/floorplans/query when GET isn't accepted.
async function listFloorplans(venueId) {
  const vid = encodeURIComponent(venueId);
  const unwrap = (res) => (Array.isArray(res) ? res : (res && (res.data || res.response || res.floorPlans)) || []);
  let rows;
  try {
    rows = unwrap(await client.get(`/venues/${vid}/floorplans`));
  } catch (err) {
    if (![404, 405].includes(err.status)) throw err;
    rows = unwrap(await client.post(`/venues/${vid}/floorplans/query`, { page: 1, pageSize: 200 }));
  }
  return rows.map((f) => ({
    id: f.id,
    venueId: f.venueId || venueId,
    name: f.name,
    floorNumber: f.floorNumber,
    imageId: f.imageId,
    imageName: f.imageName,
    scales: Array.isArray(f.scales) ? f.scales : []
  }));
}

// GET /venues/{venueId}/signurls/{fileId}/urls → SignedUrlResponse{signedUrl}.
// The signed URL points at object storage: fetch it WITHOUT the bearer token.
async function getFloorplanImage(venueId, imageId) {
  const res = await client.get(`/venues/${encodeURIComponent(venueId)}/signurls/${encodeURIComponent(imageId)}/urls`);
  const inner = (res && res.response) || res;
  const url = typeof inner === 'string' ? inner : inner && (inner.signedUrl || inner.url || inner.downloadUrl);
  if (!url) throw new Error('RUCKUS One returned no download URL for this floor plan image.');
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Floor plan image URL is not https.');
  const img = await fetch(u);
  if (!img.ok) throw new Error(`Floor plan image download failed (${img.status})`);
  const buf = Buffer.from(await img.arrayBuffer());
  let type = (img.headers.get('content-type') || '').split(';')[0].trim();
  if (!type || type === 'application/octet-stream') {
    const sig = buf.subarray(0, 4).toString('hex');
    type = sig.startsWith('89504e47') ? 'image/png' : sig.startsWith('ffd8') ? 'image/jpeg' : 'image/svg+xml';
  }
  return `data:${type};base64,${buf.toString('base64')}`;
}

// POST /venues/aps/query — ApQueryData incl. floorPosition{floorplanId,xPercent,yPercent}
// and radioStatuses[{band,channel,actualTxPower,...}].
function mapAp(a) {
  return {
    serialNumber: a.serialNumber,
    name: a.name || a.serialNumber,
    model: a.model || '',
    macAddress: a.macAddress || '',
    status: a.status || '',
    floorplanId: a.floorPosition && a.floorPosition.floorplanId,
    xPercent: a.floorPosition && Number(a.floorPosition.xPercent),
    yPercent: a.floorPosition && Number(a.floorPosition.yPercent),
    radios: (a.radioStatuses || []).map((r) => ({ band: r.band, channel: r.channel, txPower: r.actualTxPower })),
    ...afcOf(a)
  };
}

async function listAps(venueId) {
  const rows = await queryVenueScoped('/venues/aps/query', venueId, (r) => r.venueId);
  return rows.map(mapAp);
}

// AFC (6 GHz standard power) location. The AP list always carries
// afcStatus{hasGeoLocation, geoLocationSource}; the coordinates themselves
// (AfcInfoDto.geoLocation: latitude, longitude, height, lateralUncertainty) are
// read from wherever the response includes them.
function afcOf(a) {
  const st = a.afcStatus || {};
  const info = (a.apStatusData && a.apStatusData.afcInfo) || a.afcInfo || null;
  const geo = (info && info.geoLocation) || a.geoLocation || null;
  return { afcHasGeo: Boolean(st.hasGeoLocation || geo), afcSource: st.geoLocationSource || (geo && geo.source) || '', afcGeo: geo || null,
    afcState: st.afcState || (info && info.afcStatus) || '', afcPower: st.powerState || (info && info.powerMode) || '', afcMaxPower: st.maxPower != null ? st.maxPower : (info && info.maxPowerDbm != null ? info.maxPowerDbm : null) };
}

// POST /venues/aps/clients/query — ApClientQueryData.
function slimClient(c) {
  const s = c.signalStatus || {};
  return {
    mac: c.macAddress,
    hostname: c.hostname || c.alias || '',
    ip: c.ipAddress || '',
    os: c.osType || '',
    deviceType: c.deviceType || '',
    model: c.modelName || '',
    username: c.username || '',
    ssid: (c.networkInformation && (c.networkInformation.ssid || c.networkInformation.name)) || '',
    apSerial: c.apInformation && c.apInformation.serialNumber,
    apName: c.apInformation && c.apInformation.name,
    band: c.band || '',
    channel: c.radioStatus && c.radioStatus.channel,
    rssi: usableRssi(s),
    snr: s.snr,
    noiseFloor: s.noiseFloor,
    updated: c.lastUpdatedTime || null
  };
}

// The spec warns the AP can report RSSI in the SNR field (and vice-versa).
// Accept rssi only if it looks like dBm; otherwise rebuild it from SNR+noise.
function usableRssi(s) {
  const ok = (v) => Number.isFinite(v) && v < 0 && v >= -110;
  if (ok(s.rssi)) return s.rssi;
  if (Number.isFinite(s.snr) && ok(s.noiseFloor)) return s.noiseFloor + s.snr;
  return null;
}

async function listClients(venueId) {
  const rows = await queryVenueScoped('/venues/aps/clients/query', venueId, (r) => r.venueInformation && r.venueInformation.id);
  return rows.filter((c) => c.macAddress).map(slimClient);
}

const norm = (m) => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '');

// Fresh reading for one client. Try a MAC-filtered query first (cheap on big
// tenants); verify the row really matches, else fall back to the venue list.
async function getClientSignal(venueId, mac) {
  const want = norm(mac);
  try {
    const rows = await queryAll('/venues/aps/clients/query', { filters: { macAddress: [mac] } }, { pageSize: 50, maxPages: 1 });
    const hit = rows.find((r) => norm(r.macAddress) === want);
    if (hit) return slimClient(hit);
  } catch (err) {
    if (err.status && err.status >= 500) throw err;
  }
  const all = await listClients(venueId);
  return all.find((c) => norm(c.mac) === want) || null;
}

// Where the coordinates actually live. The default AP list (ApQueryData) only carries the AFC *flags*;
// the AP "device" record (DeviceDto) has top-level latitude/longitude/geolocationSource and
// apStatusData.afcInfo.geoLocation{latitude,longitude,height,lateralUncertainty,source}. The viewmodel
// query accepts `fields`, so ask for those; if that's refused fall back to the plain list, then the older
// POST /aps/query. (The per-AP detail GET is deliberately NOT used: on a real tenant it has no deviceGps and
// it returns the AP's admin loginPassword, which this app has no business reading.) Everything is merged by serial number, and a
// `diag` trail records what each call returned so a tenant that behaves differently can be diagnosed.
const GEO_FIELDS = ['serialNumber', 'name', 'model', 'macAddress', 'venueId', 'floorplanId', 'xPercent', 'yPercent',
  'latitude', 'longitude', 'geolocationSource', 'afcStatus', 'apStatusData'];

const hasNum = (v) => v !== '' && v != null && Number.isFinite(Number(v));

function applyRowGeo(ap, a) {
  const g = afcOf(a);
  if (g.afcGeo && !ap.afcGeo) ap.afcGeo = g.afcGeo;
  if (g.afcHasGeo) ap.afcHasGeo = true;
  if (g.afcSource && !ap.afcSource) ap.afcSource = g.afcSource;
  if (!ap.rowGeo && hasNum(a.latitude) && hasNum(a.longitude)) {
    ap.rowGeo = { latitude: a.latitude, longitude: a.longitude, source: a.geolocationSource || '' };
  }
}

const hasAnyCoord = (aps) => aps.some((a) => a.rowGeo || (a.afcGeo && hasNum(a.afcGeo.latitude)));

function sampleOf(rows) {
  const r = rows && rows[0];
  if (!r) return null;
  const info = (r.apStatusData && r.apStatusData.afcInfo) || r.afcInfo || null;
  return { keys: Object.keys(r).sort(), latitude: r.latitude, longitude: r.longitude, geolocationSource: r.geolocationSource, afcStatus: r.afcStatus, afcInfo: info };
}

async function listApLocations(venueId, { max = 400 } = {}) {
  const diag = [];
  const bySerial = new Map();
  const note = (name, rows, err) => diag.push({ call: name, ok: !err, error: err ? err.message : undefined, rows: rows ? rows.length : 0, sample: sampleOf(rows) });

  // 1) AP list asking for the geo fields (falls back to the plain list)
  let rows = null;
  try {
    rows = await queryVenueScoped('/venues/aps/query', venueId, (r) => r.venueId, { fields: GEO_FIELDS });
    note('POST /venues/aps/query (fields: geo)', rows);
  } catch (err) {
    note('POST /venues/aps/query (fields: geo)', null, err);
    rows = await queryVenueScoped('/venues/aps/query', venueId, (r) => r.venueId);
    note('POST /venues/aps/query (plain)', rows);
  }
  for (const a of rows.slice(0, max)) {
    const ap = mapAp(a);
    bySerial.set(ap.serialNumber, ap);
    applyRowGeo(ap, a);
  }
  let aps = [...bySerial.values()];

  // 2) still no coordinates → the older device query (deprecated, may be gone)
  if (!hasAnyCoord(aps)) {
    try {
      const old = await queryAll('/aps/query', { filters: { venueId: [venueId] }, fields: GEO_FIELDS });
      note('POST /aps/query (deprecated)', old);
      for (const a of old) { const ap = bySerial.get(a.serialNumber); if (ap) applyRowGeo(ap, a); }
    } catch (err) { note('POST /aps/query (deprecated)', null, err); }
  }

  return { aps, diag };
}

module.exports = { listApLocations, listVenues, listFloorplans, getFloorplanImage, listAps, listClients, getClientSignal };
