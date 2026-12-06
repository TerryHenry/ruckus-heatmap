'use strict';
const assert = require('assert');
const H = require('../renderer/heat.js');

// bins
assert.equal(H.binOf(-50).id, 'excellent');
assert.equal(H.binOf(-60).id, 'good');
assert.equal(H.binOf(-70).id, 'fair');
assert.equal(H.binOf(-78).id, 'weak');
assert.equal(H.binOf(-90).id, 'dead');

// device re-projection: a laptop reading of -68 looks 5 dB worse from a phone
const laptop = H.profileById('laptop'), phone = H.profileById('phone');
const pt = { rssi: -68, eirp: laptop.eirp };
assert.equal(H.adjustedRssi(pt, phone.eirp), -73);
assert.equal(H.binOf(H.adjustedRssi(pt, laptop.eirp)).id, 'fair');
assert.equal(H.binOf(H.adjustedRssi(pt, phone.eirp)).id, 'weak');

// scale: percent vs pixel endpoints
const mpp1 = H.scaleFromPlan([{ x1: 10, y1: 10, x2: 60, y2: 10, distanceInMeters: 25 }], 2000, 1000);
assert.ok(Math.abs(mpp1 - 0.025) < 1e-9, 'percent endpoints: 50% of 2000px = 1000px for 25 m');
const mpp2 = H.scaleFromPlan([{ x1: 100, y1: 100, x2: 600, y2: 100, distanceInFeet: 100 }], 2000, 1000);
assert.ok(Math.abs(mpp2 - 30.48 / 500) < 1e-9, 'pixel endpoints, feet');
assert.equal(H.scaleFromPlan([], 2000, 1000), null);

// prediction decays with distance and with a denser environment
assert.ok(H.predictRssi(5, '5', 16, 3.3) > H.predictRssi(20, '5', 16, 3.3));
assert.ok(H.predictRssi(10, '5', 16, 2.6) > H.predictRssi(10, '5', 16, 4.0));
assert.ok(H.predictRssi(10, '2.4', 16, 3.3) > H.predictRssi(10, '5', 16, 3.3), '2.4 GHz propagates farther');

// grid: value near a point ~ the point; far away has no data
const g = H.buildGrid([{ x: 25, y: 50, rssi: -60, eirp: 16, ap: 'A' }], { W: 1000, H: 500, gw: 100, reach: 0.15, viewEirp: 16 });
const near = g.value[Math.floor(g.gh / 2) * g.gw + 25];
assert.ok(Math.abs(near - -60) < 0.5 && g.alpha[Math.floor(g.gh / 2) * g.gw + 25] > 0.95);
assert.ok(Number.isNaN(g.value[Math.floor(g.gh / 2) * g.gw + 90]));

// summary
const s = H.summarize([{ rssi: -50, eirp: 16 }, { rssi: -85, eirp: 16 }], 16);
assert.equal(s.n, 2); assert.equal(s.counts.dead, 1); assert.equal(s.usablePct, 50);

// colors are valid RGB
for (const d of [-95, -75, -60, -40]) assert.equal(H.colorAt(d, false).length, 3);
// scan (rx) points shift by receive delta, not EIRP
const rxPt = { rssi: -60, kind: 'rx', rx: 0 };
assert.equal(H.adjustedRssi(rxPt, H.profileById('phone')), -63);
assert.equal(H.adjustedRssi(rxPt, H.profileById('laptop')), -60);

// BSSID -> AP matching (pattern observed on real RUCKUS radios)
const aps = [{ name: 'A', macAddress: '80:F0:CF:10:AA:80' }, { name: 'B', macAddress: '80:F0:CF:10:AB:20' }, { name: 'C', macAddress: '00:33:58:74:51:E0' }];
assert.equal(H.matchAp('80:f0:cf:90:aa:82', aps).name, 'A');   // 5 GHz radio, WLAN 2
assert.equal(H.matchAp('80:f0:cf:50:aa:81', aps).name, 'A');   // 2.4 GHz radio
assert.equal(H.matchAp('80:f0:cf:90:ab:21', aps).name, 'B');
assert.equal(H.matchAp('00:33:58:74:51:e2', aps).name, 'C');   // low-octet increment fallback
assert.equal(H.matchAp('aa:bb:cc:dd:ee:ff', aps), null);
assert.deepEqual(H.bestByBand([{ band: '5', rssi: -60 }, { band: '5', rssi: -50 }, { band: '2.4', rssi: -70 }]), { '5': -50, '2.4': -70 });

// per-AP aggregation: best per (AP, band), SSID/BSSID fallback, sorted strongest first
const pa = H.perApFrom([
  { apName: 'AP1', band: '5', rssi: -60, ssid: 'x' }, { apName: 'AP1', band: '5', rssi: -55, ssid: 'y' },   // two SSIDs on one radio -> best
  { apName: 'AP1', band: '2.4', rssi: -48 }, { apName: '', ssid: 'Neighbor', band: '2.4', rssi: -70, bssid: 'aa' }, { apName: '', ssid: '', bssid: 'cc:dd', band: '6', rssi: -80 }
]);
assert.deepEqual(pa.map((e) => [e.ap, e.band, e.rssi]), [['AP1', '2.4', -48], ['AP1', '5', -55], ['Neighbor', '2.4', -70], ['cc:dd', '6', -80]]);

console.log('heat.test.js: all assertions passed');
