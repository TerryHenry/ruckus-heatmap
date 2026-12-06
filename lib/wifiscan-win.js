'use strict';

// Windows scanner: parses `netsh wlan show networks mode=bssid` / `show interfaces`.
// Windows only gives signal quality as a percentage; dBm = pct/2 - 100 is the
// documented approximation. No noise floor or channel width is available.
const { execFile } = require('child_process');

function pctToDbm(p) { return Math.round(p / 2 - 100); }

function bandOf(bandText, channel, radioType) {
  const b = String(bandText || '');
  if (/2\.4/.test(b)) return '2.4';
  if (/\b6\b/.test(b)) return '6';
  if (/\b5\b/.test(b)) return '5';
  if (channel >= 1 && channel <= 14) return '2.4';
  if (/802\.11be|802\.11ax/.test(radioType || '') && channel > 177) return '6';
  return channel >= 32 ? '5' : '';
}

// Returns [{ssid, bssid, rssi, noise:null, channel, band, width:0}]
function parseNetworks(text) {
  const nets = [];
  let ssid = '', cur = null;
  const push = () => { if (cur && cur.bssid) { cur.band = bandOf(cur._band, cur.channel, cur._radio); delete cur._band; delete cur._radio; nets.push(cur); } cur = null; };
  for (const line of String(text).split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^SSID\s+\d+\s*:\s*(.*)$/))) { push(); ssid = m[1].trim(); continue; }
    if ((m = line.match(/^\s+BSSID\s+\d+\s*:\s*([0-9a-fA-F:]{17})/))) { push(); cur = { ssid, bssid: m[1].toLowerCase(), rssi: null, noise: null, channel: 0, band: '', width: 0, _band: '', _radio: '' }; continue; }
    if (!cur) continue;
    if ((m = line.match(/^\s+Signal\s*:\s*(\d+)\s*%/))) cur.rssi = pctToDbm(Number(m[1]));
    else if ((m = line.match(/^\s+Channel\s*:\s*(\d+)/))) cur.channel = Number(m[1]);
    else if ((m = line.match(/^\s+Band\s*:\s*(.+?)\s*$/))) cur._band = m[1];
    else if ((m = line.match(/^\s+Radio type\s*:\s*(.+?)\s*$/))) cur._radio = m[1];
  }
  push();
  return nets.filter((n) => Number.isFinite(n.rssi));
}

// The connected network, from `netsh wlan show interfaces`.
function parseCurrent(text) {
  const get = (re) => { const m = String(text).match(re); return m ? m[1].trim() : ''; };
  const bssid = get(/^\s+BSSID\s*:\s*([0-9a-fA-F:]{17})/m).toLowerCase();
  if (!bssid) return null;
  const sig = Number(get(/^\s+Signal\s*:\s*(\d+)\s*%/m));
  const channel = Number(get(/^\s+Channel\s*:\s*(\d+)/m)) || 0;
  return { ssid: get(/^\s+SSID\s*:\s*(.*)$/m), bssid, rssi: Number.isFinite(sig) ? pctToDbm(sig) : null, noise: null, channel, band: bandOf(get(/^\s+Band\s*:\s*(.+)$/m), channel, get(/^\s+Radio type\s*:\s*(.+)$/m)) };
}

const run = (args) => new Promise((resolve, reject) => {
  execFile('netsh', args, { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
});

let state = null, timer = null, busy = false;

async function scanOnce() {
  if (busy) return; busy = true;
  const startedAt = Date.now();
  const out = { auth: 'authorized', startedAt, nets: [], current: null };
  try {
    const [nets, ifc] = await Promise.all([run(['wlan', 'show', 'networks', 'mode=bssid']), run(['wlan', 'show', 'interfaces']).catch(() => '')]);
    out.nets = parseNetworks(nets);
    out.current = parseCurrent(ifc);
    if (!out.nets.length) out.error = 'Windows returned no networks — is Wi-Fi on, and Location services allowed (Settings → Privacy & security → Location)?';
  } catch (e) { out.error = `netsh failed: ${e.message}`; }
  out.ts = Date.now();
  state = out; busy = false;
}

function start() {
  if (!timer) { timer = setInterval(scanOnce, 2000); scanOnce(); }
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }
function read() { return state; }

module.exports = { parseNetworks, parseCurrent, pctToDbm, start, stop, read };
