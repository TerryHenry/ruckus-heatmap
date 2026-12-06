'use strict';
// Exercises lib/r1.js against canned responses shaped like the published
// RUCKUS One specs. Run with: node scripts/r1.test.js
const assert = require('assert');
const path = require('path');

const calls = [];
let responses = {};
const clientPath = path.join(__dirname, '..', 'lib', 'client.js');
require.cache[clientPath] = {
  id: clientPath, filename: clientPath, loaded: true,
  exports: {
    get: async (p) => { calls.push(['GET', p]); const r = responses['GET ' + p]; if (r instanceof Error) throw r; return r; },
    post: async (p, body) => { calls.push(['POST', p, body]); const r = responses['POST ' + p]; if (typeof r === 'function') return r(body); if (r instanceof Error) throw r; return r; }
  }
};
const r1 = require('../lib/r1');

(async () => {
  // floor plans: bare array
  responses['GET /venues/v1/floorplans'] = [{ id: 'f1', name: 'L1', floorNumber: 1, imageId: 'img1', imageName: 'a.png', scales: [{ x1: 0, y1: 0, x2: 10, y2: 0, distanceInMeters: 5 }] }];
  let plans = await r1.listFloorplans('v1');
  assert.equal(plans[0].imageId, 'img1'); assert.equal(plans[0].scales.length, 1);
  // floor plans: paged envelope
  responses['GET /venues/v1/floorplans'] = { data: [{ id: 'f2', name: 'L2', floorNumber: 2, imageId: 'img2', imageName: 'b.png' }] };
  plans = await r1.listFloorplans('v1');
  assert.equal(plans[0].id, 'f2'); assert.deepEqual(plans[0].scales, []);
  // floor plans: GET refused → POST query fallback
  const notAllowed = new Error('no'); notAllowed.status = 405;
  responses['GET /venues/v1/floorplans'] = notAllowed;
  responses['POST /venues/v1/floorplans/query'] = { data: [{ id: 'f3', name: 'L3', floorNumber: 3, imageId: 'i3', imageName: 'c.png' }] };
  plans = await r1.listFloorplans('v1');
  assert.equal(plans[0].id, 'f3');

  // APs: floor position + radios, venue-scoped
  responses['POST /venues/aps/query'] = (b) => ({ data: [
    { serialNumber: 'S1', name: 'AP1', model: 'R650', venueId: 'v1', floorPosition: { floorplanId: 'f1', xPercent: 10.5, yPercent: 20 }, radioStatuses: [{ band: '5G', channel: 36, actualTxPower: 20 }] },
    { serialNumber: 'S2', name: 'AP2', venueId: 'other' }
  ], totalCount: 2 });
  const aps = await r1.listAps('v1');
  assert.equal(aps.length, 1); assert.equal(aps[0].floorplanId, 'f1'); assert.equal(aps[0].xPercent, 10.5); assert.equal(aps[0].radios[0].channel, 36);

  // clients: RSSI sanity per the spec's warning (AP may swap rssi/snr)
  const row = (mac, sig) => ({ macAddress: mac, hostname: 'h', venueInformation: { id: 'v1' }, apInformation: { serialNumber: 'S1', name: 'AP1' }, band: '5G', radioStatus: { channel: 36 }, signalStatus: sig, lastUpdatedTime: '2026-10-08T10:00:00Z' });
  responses['POST /venues/aps/clients/query'] = (b) => ({ data: [
    row('AA:BB:CC:DD:EE:01', { rssi: -61 }),
    row('AA:BB:CC:DD:EE:02', { rssi: 38, snr: 38, noiseFloor: -95 }),   // swapped/bogus → rebuild = -57
    row('AA:BB:CC:DD:EE:03', {})
  ], totalCount: 3 });
  const clients = await r1.listClients('v1');
  assert.equal(clients.find((c) => c.mac.endsWith('01')).rssi, -61);
  assert.equal(clients.find((c) => c.mac.endsWith('02')).rssi, -57);
  assert.equal(clients.find((c) => c.mac.endsWith('03')).rssi, null);
  const one = await r1.getClientSignal('v1', 'aa-bb-cc-dd-ee-01');
  assert.equal(one.rssi, -61); assert.equal(one.apName, 'AP1');
  assert.equal(await r1.getClientSignal('v1', '11:22:33:44:55:66'), null);

  // AP locations: coords from the AP record (fields request), AFC info, deviceGps; one detail call fails
  responses['POST /venues/aps/query'] = () => ({ data: [
    { serialNumber: 'A1', name: 'AP1', venueId: 'v1', afcStatus: { hasGeoLocation: true, geoLocationSource: 'MANUAL' }, latitude: '33.0', longitude: '-96.0', geolocationSource: 'MANUAL' },
    { serialNumber: 'A2', name: 'AP2', venueId: 'v1', apStatusData: { afcInfo: { geoLocation: { latitude: 33.1, longitude: -96.7, lateralUncertainty: 8, source: 'MOBILE' } } } },
    { serialNumber: 'A3', name: 'AP3', venueId: 'v1' }
  ], totalCount: 3 });
  let { aps: locs, diag } = await r1.listApLocations('v1');
  assert.equal(locs.length, 3);
  assert.equal(locs[0].afcHasGeo, true); assert.equal(locs[0].afcSource, 'MANUAL'); assert.equal(locs[0].rowGeo.latitude, '33.0');
  assert.equal(locs[1].afcGeo.lateralUncertainty, 8);
  assert.ok(!calls.some((c) => /\/aps\/[A-Z0-9]+$/.test(c[1])), 'never reads the per-AP detail (it returns the admin password)');
  assert.ok(diag.length >= 1 && diag[0].sample.keys.includes('latitude'));
  // the `fields` request was sent, and the deprecated query is skipped when coordinates were found
  assert.ok(calls.some((c) => c[1] === '/venues/aps/query' && c[2].fields && c[2].fields.includes('latitude')));
  assert.ok(!calls.some((c) => c[1] === '/aps/query'));
  // server rejects `fields` -> falls back to the plain list; no coords -> tries the deprecated query
  const bad = new Error('unknown field'); bad.status = 400;
  responses['POST /venues/aps/query'] = (b) => { if (b.fields) throw bad; return { data: [{ serialNumber: 'B1', name: 'B', venueId: 'v1', afcStatus: { hasGeoLocation: true, geoLocationSource: 'GEO_LOCATOR' } }], totalCount: 1 }; };
  responses['POST /aps/query'] = () => ({ data: [{ serialNumber: 'B1', latitude: '33.5', longitude: '-96.5', geolocationSource: 'GEO_LOCATOR' }], totalCount: 1 });
  ({ aps: locs, diag } = await r1.listApLocations('v1'));
  assert.equal(locs[0].rowGeo.latitude, '33.5'); assert.equal(locs[0].afcSource, 'GEO_LOCATOR');
  assert.equal(diag[0].ok, false); assert.ok(diag.some((d) => d.call.includes('deprecated') && d.ok));

  // image: signed URL must be https
  responses['GET /venues/v1/signurls/img1/urls'] = { signedUrl: 'http://insecure.example/x.png' };
  await assert.rejects(() => r1.getFloorplanImage('v1', 'img1'), /not https/);
  responses['GET /venues/v1/signurls/img1/urls'] = {};
  await assert.rejects(() => r1.getFloorplanImage('v1', 'img1'), /no download URL/);
  // image: success path (stub global fetch), token must NOT be sent to the signed URL
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  global.fetch = async (u, opts) => { assert.ok(!opts || !opts.headers, 'no auth header to object storage'); return { ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, arrayBuffer: async () => png }; };
  responses['GET /venues/v1/signurls/img1/urls'] = { response: { signedUrl: 'https://s3.example/x?sig=1' } };
  const url = await r1.getFloorplanImage('v1', 'img1');
  assert.ok(url.startsWith('data:image/png;base64,'));
  console.log('r1.test.js: all assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });
