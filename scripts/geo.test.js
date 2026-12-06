'use strict';
const assert = require('assert');
const Geo = require('../renderer/geo.js');

// Synthetic building: 60 x 30 m plan (mpp 0.0375 on 1600x800), rotated 25° from north, at a real-ish lat/lon.
const W = 1600, H = 800, mpp = 0.0375, lat0 = 33.0, lon0 = -96.7, rot = 25 * Math.PI / 180;
const place = [[10, 20], [50, 25], [85, 20], [20, 75], [55, 80], [90, 70]];
const toLL = (xp, yp, jitter = 0) => {
  const p = [xp / 100 * W * mpp - 30, -(yp / 100 * H * mpp) + 15];   // east, north around the centre
  const e = Math.cos(rot) * p[0] - Math.sin(rot) * p[1] + jitter, n = Math.sin(rot) * p[0] + Math.cos(rot) * p[1] - jitter / 2;
  return { latitude: lat0 + n / 110540, longitude: lon0 + e / (111320 * Math.cos(lat0 * Math.PI / 180)) };
};
const mk = (i, c, extra = {}) => ({ name: 'AP' + i, serialNumber: 'S' + i, floorplanId: 'f1', xPercent: place[i][0], yPercent: place[i][1], gps: null, afcGeo: null, ...extra, ...c });
const ctx = { mpp, W, H, planId: 'f1' };

// 1) accurate AFC coordinates (±1.5 m jitter) -> good, rotation recovered
let aps = place.map((p, i) => mk(i, { afcGeo: { ...toLL(p[0], p[1], (i % 2 ? 1.5 : -1.5)), lateralUncertainty: 5, source: 'MOBILE_APP' } }));
let r = Geo.analyze(aps, ctx);
assert.equal(r.verdict.level, 'good', r.verdict.text);
assert.ok(r.fit.rms < 3, 'rms ' + r.fit.rms);
assert.ok(Math.abs(r.fit.planUpBearing - ((360 - 25) % 360)) < 3, 'bearing ' + r.fit.planUpBearing);
assert.equal(r.afcCount, 6); assert.equal(r.medianUncertainty, 5);

// 2) every AP has the building address -> bad (shared coordinate)
aps = place.map((p, i) => mk(i, { gps: { latitude: '33.000000', longitude: '-96.700000' } }));
r = Geo.analyze(aps, ctx);
assert.equal(r.verdict.level, 'bad'); assert.match(r.verdict.text, /share the exact same coordinate/); assert.equal(r.distinct, 1);

// 3) AFC mostly fine, one AP is 80 m off -> rms rises, worst AP identified
aps = place.map((p, i) => mk(i, { afcGeo: toLL(p[0], p[1]) }));
aps[3].afcGeo = toLL(place[3][0] + 0, place[3][1], 80);
r = Geo.analyze(aps, ctx);
assert.equal(r.fit.worst.name, 'AP3'); assert.equal(r.verdict.level, 'warn');
assert.equal(r.fit.outliers.length, 1); assert.equal(r.fit.outliers[0].name, 'AP3'); assert.ok(r.fit.rms < 3, 'inlier rms ' + r.fit.rms);
assert.ok(r.rows.filter((x) => x.residual != null && x.name !== 'AP3').every((x) => x.residual < 3), 'good APs are not blamed for the outlier');
assert.match(r.verdict.text, /AP3/);

// 4) zero/empty/missing handled with useful notes
aps = [mk(0, { gps: { latitude: '0', longitude: '0' } }), mk(1, {}), mk(2, { afcHasGeo: true, afcSource: 'MANUAL' }), mk(3, { gpsError: 'timeout' })];
r = Geo.analyze(aps, ctx);
assert.equal(r.withCoords, 0); assert.equal(r.verdict.level, 'bad');
const real = Geo.analyze([mk(0, { afcHasGeo: true, afcSource: 'GEO_LOCATOR', afcState: 'WAIT_FOR_RESPONSE', afcPower: 'LOW_POWER' })], ctx);
assert.match(real.rows[0].note, /source GEO_LOCATOR · AFC WAIT_FOR_RESPONSE · low power/);
assert.match(r.rows[0].note, /empty or 0,0/); assert.match(r.rows[1].note, /No location stored/);
assert.match(r.rows[2].note, /A location is set/); assert.match(r.verdict.text, /doesn’t expose per-AP coordinates/); assert.match(r.rows[3].note, /timeout/);

// 5) no scale -> unknown, with spread still reported; strings as returned by deviceGps parse
aps = place.slice(0, 4).map((p, i) => mk(i, { gps: { latitude: String(toLL(p[0], p[1]).latitude), longitude: String(toLL(p[0], p[1]).longitude) } }));
r = Geo.analyze(aps, { mpp: null, W, H, planId: 'f1' });
assert.equal(r.verdict.level, 'unknown'); assert.ok(r.spreadM > 20 && r.spreadM < 80, 'spread ' + r.spreadM);

// 5b) top-level latitude/longitude on the AP record + AFC flag -> labelled AFC with its source
const rg = Geo.pickCoord({ afcHasGeo: true, rowGeo: { latitude: '33.5', longitude: '-96.5', source: 'MOBILE_APP' } });
assert.equal(rg.kind, 'afc'); assert.equal(rg.source, 'AFC (MOBILE_APP)'); assert.equal(rg.lat, 33.5);

// 6) AFC wins over the GPS field when both exist
const c = Geo.pickCoord({ afcGeo: { latitude: 1, longitude: 2, source: 'X' }, gps: { latitude: 3, longitude: 4 } });
assert.equal(c.kind, 'afc'); assert.equal(c.lat, 1);
console.log('geo.test.js: all assertions passed');
