'use strict';

// Bridge to native/WifiScan.app (CoreWLAN, macOS) or lib/wifiscan-win.js (netsh, Windows). The helper scans in a
// loop and atomically rewrites a JSON file; this module starts/stops it and
// turns "what's on the air right now" into one averaged sample per click.
const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const win = process.platform === 'win32' ? require('./wifiscan-win') : null;

const outFile = () => path.join(app.getPath('userData'), 'wifiscan.json');
const stopFile = () => outFile() + '.stop';

function helperPath() {
  const dev = path.join(__dirname, '..', 'native', 'WifiScan.app');
  const packed = path.join(process.resourcesPath || '', 'WifiScan.app');
  return [dev, packed].find((p) => fs.existsSync(path.join(p, 'Contents', 'MacOS', 'wifiscan')));
}

function readLatest() {
  if (win) return win.read();
  try { return JSON.parse(fs.readFileSync(outFile(), 'utf8')); } catch { return null; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = (j, ms = 6000) => j && Date.now() - j.ts < ms;

async function start() {
  if (win) {
    win.start();
    for (let i = 0; i < 40; i++) { if (fresh(win.read())) return { running: true }; await sleep(250); }
    throw new Error((win.read() && win.read().error) || 'netsh produced no scan results.');
  }
  if (process.platform !== 'darwin') throw new Error('Local Wi-Fi scanning is only built for macOS and Windows so far.');
  if (fresh(readLatest())) return { running: true };
  const app_ = helperPath();
  if (!app_) throw new Error('Wi-Fi helper is not built. Run: npm run build:helper (needs Xcode command line tools).');
  try { fs.unlinkSync(stopFile()); } catch { /* none */ }
  try { fs.unlinkSync(outFile()); } catch { /* none */ }
  // `open` makes the helper its own responsible app, so macOS asks for (and
  // remembers) Location permission for it rather than for Electron/Terminal.
  spawn('open', ['-n', '-g', '-a', app_, '--args', outFile(), String(process.pid)], { stdio: 'ignore', detached: true }).unref();
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (fresh(readLatest())) return { running: true };
  }
  throw new Error('The Wi-Fi helper did not start producing scans.');
}

function stop() {
  if (win) { win.stop(); return true; }
  try { fs.writeFileSync(stopFile(), '1'); } catch { /* ignore */ }
  return true;
}

function latest() {
  const j = readLatest();
  if (!j) return null;
  return { ...j, ageMs: Date.now() - j.ts };
}

// Average `n` distinct scans that began after now, per BSSID (mean of dBm).
async function sample(n = 3) {
  n = Math.max(1, Math.min(8, Math.round(n) || 1));
  await start();
  const t0 = Date.now();
  const scans = [];
  let lastTs = 0, auth = 'unknown', err = '';
  const deadline = t0 + 4000 + n * 2500;
  while (scans.length < n && Date.now() < deadline) {
    const j = readLatest();
    if (j) {
      auth = j.auth; err = j.error || err;
      if (j.startedAt >= t0 && j.ts !== lastTs && Array.isArray(j.nets)) { scans.push(j); lastTs = j.ts; }
    }
    await sleep(120);
  }
  if (!scans.length) throw new Error(err || 'No Wi-Fi scan completed — is Wi-Fi turned on?');
  const acc = new Map();
  for (const sc of scans) {
    for (const net of sc.nets) {
      if (!net.bssid) continue;
      const k = net.bssid.toLowerCase();
      const a = acc.get(k) || { ...net, bssid: k, sum: 0, count: 0 };
      a.sum += net.rssi; a.count++;
      acc.set(k, a);
    }
  }
  const nets = [...acc.values()].map(({ sum, count, ...net }) => ({ ...net, rssi: Math.round(sum / count), seen: count, of: scans.length }));
  return { auth, samples: scans.length, nets, current: scans[scans.length - 1].current, ts: scans[scans.length - 1].ts, hidden: auth !== 'authorized' || (scans[0].nets.length > 0 && !nets.length) };
}

module.exports = { start, stop, latest, sample };
