'use strict';
const assert = require('assert');
const W = require('../lib/wifiscan-win');

const nets = `
Interface name : Wi-Fi
There are 3 networks currently visible.

SSID 1 : Corp
    Network type            : Infrastructure
    Authentication          : WPA2-Enterprise
    Encryption              : CCMP
    BSSID 1                 : 80:F0:CF:1A:AA:81
         Signal             : 90%
         Radio type         : 802.11ax
         Band               : 5 GHz
         Channel            : 36
         Basic rates (Mbps) : 6 12 24
    BSSID 2                 : 80:f0:cf:1b:aa:81
         Signal             : 44%
         Radio type         : 802.11n
         Band               : 2.4 GHz
         Channel            : 6

SSID 2 :
    Network type            : Infrastructure
    BSSID 1                 : aa:bb:cc:00:11:22
         Signal             : 70%
         Radio type         : 802.11ax
         Channel            : 149
`;
const r = W.parseNetworks(nets);
assert.equal(r.length, 3);
assert.deepEqual(r.map((n) => [n.ssid, n.bssid, n.rssi, n.channel, n.band]),
  [['Corp', '80:f0:cf:1a:aa:81', -55, 36, '5'], ['Corp', '80:f0:cf:1b:aa:81', -78, 6, '2.4'], ['', 'aa:bb:cc:00:11:22', -65, 149, '5']]);
assert.equal(W.pctToDbm(100), -50); assert.equal(W.pctToDbm(0), -100);

const ifc = `
    Name                   : Wi-Fi
    State                  : connected
    SSID                   : Corp
    BSSID                  : 80:f0:cf:1a:aa:81
    Radio type             : 802.11ax
    Band                   : 5 GHz
    Channel                : 36
    Signal                 : 88%
`;
const c = W.parseCurrent(ifc);
assert.deepEqual([c.ssid, c.bssid, c.rssi, c.channel, c.band], ['Corp', '80:f0:cf:1a:aa:81', -56, 36, '5']);
assert.equal(W.parseCurrent('    State : disconnected\n'), null);
console.log('wifiscan-win.test.js: all assertions passed');
