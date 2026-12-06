'use strict';
const assert = require('assert');
const S = require('../renderer/spectrum.js');

// frequencies
assert.equal(S.freqOf('2.4', 1), 2412); assert.equal(S.freqOf('2.4', 11), 2462); assert.equal(S.freqOf('2.4', 14), 2484);
assert.equal(S.freqOf('5', 36), 5180); assert.equal(S.freqOf('5', 149), 5745); assert.equal(S.freqOf('6', 1), 5955); assert.equal(S.freqOf('6', 93), 6415);

// wide channels are centred on their block, not on the primary 20 MHz channel
assert.equal(S.centerChannel('5', 36, 20), 36);
assert.equal(S.centerChannel('5', 36, 40), 38); assert.equal(S.centerChannel('5', 40, 40), 38);
assert.equal(S.centerChannel('5', 44, 80), 42); assert.equal(S.centerChannel('5', 36, 160), 50);
assert.equal(S.centerChannel('5', 100, 160), 114); assert.equal(S.centerChannel('5', 132, 80), 138);
assert.equal(S.centerChannel('5', 149, 80), 155); assert.equal(S.centerChannel('5', 157, 40), 159);
assert.equal(S.centerChannel('6', 1, 160), 15); assert.equal(S.centerChannel('6', 33, 160), 47); assert.equal(S.centerChannel('6', 9, 40), 11);
assert.equal(S.centerChannel('2.4', 6, 40), 6);

// grouping: one radio, two SSIDs (two BSSIDs) -> one entry; same AP's two radios stay separate; neighbours stay distinct
const ap = { serialNumber: 'S1', name: 'Upper-R670', macAddress: '00:33:58:74:51:e0' };
const match = (b) => (b.startsWith('00:33:58:74:51') ? ap : null);
const nets = [
  { ssid: 'stayout5', bssid: '00:33:58:74:51:e2', rssi: -49, noise: -91, channel: 6, band: '2.4', width: 20 },
  { ssid: 'stayout-24net', bssid: '00:33:58:74:51:e0', rssi: -50, noise: -91, channel: 6, band: '2.4', width: 20 },
  { ssid: 'stayout5', bssid: '00:33:58:74:51:f3', rssi: -61, noise: -95, channel: 44, band: '5', width: 40 },
  { ssid: 'Neighbor', bssid: '3c:84:6a:11:22:33', rssi: -70, noise: -91, channel: 6, band: '2.4', width: 20 },
  { ssid: 'Neighbor-5G', bssid: '3c:84:6a:11:22:34', rssi: -75, noise: -95, channel: 149, band: '5', width: 80 },
  { ssid: '', bssid: '', rssi: -80, channel: 0, band: '', width: 0 }   // junk row is ignored
];
const groups = S.groupRadios(nets, match);
assert.equal(groups.length, 4);
const mine24 = groups.find((g) => g.mine && g.band === '2.4');
assert.equal(mine24.rssi, -49); assert.equal(mine24.bssids.length, 2); assert.equal(mine24.name, 'Upper-R670');
assert.equal(groups.filter((g) => g.mine).length, 2, 'both radios of the AP');
assert.equal(groups.find((g) => g.band === '5' && !g.mine).center, 155);

// channel load: ch 6 busy (two networks overlap), 1 and 11 overlap ch 6 only at the edges; recommend avoids 6
const load = S.channelLoad(groups, '2.4');
const ch = (n) => load.find((l) => l.ch === n);
assert.equal(ch(6).count, 2); assert.equal(ch(6).strongest, -49); assert.ok(ch(6).loadDbm > -49);
assert.equal(ch(1).count, 0); assert.equal(ch(11).count, 0);
assert.ok(!S.recommend(load, '2.4').some((r) => r.ch === 6) || S.recommend(load, '2.4')[2].ch === 6);
assert.deepEqual(S.recommend(load, '2.4').map((r) => r.ch).sort((a, b) => a - b), [1, 6, 11]);
// 5 GHz: an 80 MHz network on 149 loads 149..161 but not 36
const l5 = S.channelLoad(groups, '5');
assert.ok(l5.find((l) => l.ch === 157).count >= 1 && l5.find((l) => l.ch === 36).count === 0);
assert.ok(S.recommend(l5, '5')[0].count === 0);

// chart renders: one path per radio in the band, a label per network, noise line, escaping
const svg = S.chartSvg(groups, '2.4', { noise: -92, colorOf: () => '#4da3ff' });
assert.equal((svg.match(/<path /g) || []).length, 2);
assert.ok(svg.includes('noise -92') && svg.includes('Upper-R670'));
const evil = S.groupRadios([{ ssid: '<img src=x onerror=alert(1)>', bssid: 'aa:bb:cc:dd:ee:ff', rssi: -60, channel: 1, band: '2.4', width: 20 }], null);
assert.ok(!S.chartSvg(evil, '2.4', { colorOf: () => '#fff' }).includes('<img'), 'SSIDs are escaped');
assert.ok(S.xMapper('5')(5170) === 0 && S.xMapper('5')(5895) === 1 && S.xMapper('5')(5400) > S.xMapper('5')(5330), '5 GHz gaps are compressed');
console.log('spectrum.test.js: all assertions passed');
