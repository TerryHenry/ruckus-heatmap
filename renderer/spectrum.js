'use strict';

// Wi-Fi channel analyzer math + chart. Input is the list of networks the Mac's
// radio hears (bssid, ssid, rssi, noise, channel, band, width) — so this shows
// Wi-Fi only; it cannot see non-Wi-Fi interference (microwaves, Bluetooth...).
// Pure functions so they run in the renderer and in Node (scripts/spectrum.test.js).
(function (root) {
  const BAND_INFO = {
    '2.4': { label: '2.4 GHz', segs: [[2400, 2490]], channels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], orthogonal: [1, 6, 11] },
    '5': { label: '5 GHz', segs: [[5170, 5330], [5490, 5730], [5735, 5895]],
      channels: [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165] },
    '6': { label: '6 GHz', segs: [[5925, 7125]], channels: Array.from({ length: 59 }, (_, i) => 1 + 4 * i) }
  };

  function freqOf(band, ch) {
    if (band === '2.4') return ch === 14 ? 2484 : 2407 + 5 * ch;
    if (band === '5') return 5000 + 5 * ch;
    return 5950 + 5 * ch;   // 6 GHz
  }

  // The reported channel is the primary 20 MHz; a wider network is centred on its channel block.
  function centerChannel(band, primary, width) {
    const n = Math.max(1, Math.round((width || 20) / 20));
    if (n === 1 || band === '2.4') return primary;
    let base;
    if (band === '6') base = 1;
    else if (primary >= 149) base = 149;
    else if (primary >= 100) base = 100;
    else base = 36;
    const start = base + 4 * n * Math.floor((primary - base) / (4 * n));
    return start + 2 * (n - 1);
  }

  const widthOf = (n) => (n.width > 0 ? n.width : 20);

  // One entry per radio: a radio broadcasting several SSIDs appears as several BSSIDs in a scan.
  // `matchAp(bssid)` returns the RUCKUS One AP for a BSSID (or null).
  function groupRadios(nets, matchAp) {
    const groups = new Map();
    for (const n of nets) {
      if (!n.band || !BAND_INFO[n.band] || !n.channel) continue;
      const ap = matchAp ? matchAp(n.bssid) : null;
      const prefix = String(n.bssid || '').toLowerCase().split(':').slice(0, 5).join(':');
      const key = ap ? `${ap.serialNumber || ap.name}|${n.band}|${n.channel}` : `${prefix}|${n.band}|${n.channel}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, band: n.band, channel: n.channel, width: widthOf(n), rssi: n.rssi, noise: n.noise, ap: ap || null, ssids: new Set(), bssids: [] };
        groups.set(key, g);
      }
      g.rssi = Math.max(g.rssi, n.rssi);
      g.width = Math.max(g.width, widthOf(n));
      if (n.ssid) g.ssids.add(n.ssid);
      g.bssids.push(n.bssid);
    }
    return [...groups.values()].map((g) => ({
      ...g,
      name: g.ap ? g.ap.name : ([...g.ssids][0] || g.bssids[0] || '(hidden)'),
      center: centerChannel(g.band, g.channel, g.width),
      mine: Boolean(g.ap)
    })).sort((a, b) => b.rssi - a.rssi);
  }

  // How busy each 20 MHz channel is: every network adds its power to the channels its footprint overlaps.
  function channelLoad(groups, band) {
    const info = BAND_INFO[band];
    const half = (band === '2.4' ? 11 : 10);
    const out = info.channels.map((ch) => {
      const f = freqOf(band, ch);
      let mw = 0, count = 0, strongest = -Infinity, mine = 0;
      for (const g of groups) {
        if (g.band !== band) continue;
        const gf = freqOf(band, g.center), gh = (band === '2.4' ? 11 : g.width / 2);
        if (Math.abs(gf - f) < gh + half) {
          mw += Math.pow(10, g.rssi / 10); count++; strongest = Math.max(strongest, g.rssi); if (g.mine) mine++;
        }
      }
      return { ch, freq: f, count, mine, strongest: count ? strongest : null, loadDbm: count ? 10 * Math.log10(mw) : null };
    });
    return out;
  }

  // Quietest channels (2.4 GHz: only 1/6/11, the non-overlapping set).
  function recommend(load, band, n = 3) {
    const pool = band === '2.4' ? load.filter((l) => BAND_INFO['2.4'].orthogonal.includes(l.ch)) : load;
    return [...pool].sort((a, b) => (a.loadDbm ?? -200) - (b.loadDbm ?? -200) || a.count - b.count).slice(0, n);
  }

  // Frequency → 0..1 across the band's segments (5 GHz skips the gaps between U-NII blocks).
  function xMapper(band) {
    const segs = BAND_INFO[band].segs, GAP = 14;
    const total = segs.reduce((s, [a, b]) => s + (b - a), 0) + GAP * (segs.length - 1);
    return (f) => {
      let off = 0;
      for (const [a, b] of segs) {
        if (f <= b + 0.001) return (off + Math.max(0, Math.min(b - a, f - a))) / total;
        off += (b - a) + GAP;
      }
      return 1;
    };
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MIN_DBM = -100, MAX_DBM = -30;

  // The chart as an SVG string. groups: from groupRadios; colorOf(g) → css color.
  function chartSvg(groups, band, { width = 1000, height = 330, noise = null, hold = null, colorOf, selected = null } = {}) {
    const L = 46, R = 12, T = 12, B = 30, w = width - L - R, h = height - T - B;
    const info = BAND_INFO[band], X = xMapper(band);
    const x = (f) => L + X(f) * w;
    const y = (d) => T + (1 - (Math.max(MIN_DBM, Math.min(MAX_DBM, d)) - MIN_DBM) / (MAX_DBM - MIN_DBM)) * h;
    let s = `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" font-family="-apple-system, Helvetica, Arial, sans-serif" role="img" aria-label="${info.label} spectrum">`;
    for (let d = MIN_DBM; d <= MAX_DBM; d += 10) s += `<line x1="${L}" x2="${width - R}" y1="${y(d)}" y2="${y(d)}" stroke="currentColor" opacity=".12"/><text x="${L - 6}" y="${y(d) + 4}" text-anchor="end" font-size="11" fill="currentColor" opacity=".6">${d}</text>`;
    const labelEvery = band === '6' ? 4 : 1;
    info.channels.forEach((ch, i) => {
      if (i % labelEvery) return;
      s += `<line x1="${x(freqOf(band, ch))}" x2="${x(freqOf(band, ch))}" y1="${T + h}" y2="${T + h + 4}" stroke="currentColor" opacity=".5"/><text x="${x(freqOf(band, ch))}" y="${T + h + 17}" text-anchor="middle" font-size="${band === '6' ? 9 : 11}" fill="currentColor" opacity=".7">${ch}</text>`;
    });
    if (noise != null) s += `<line x1="${L}" x2="${width - R}" y1="${y(noise)}" y2="${y(noise)}" stroke="#f5a623" stroke-dasharray="5 4" opacity=".8"/><text x="${width - R - 4}" y="${y(noise) - 4}" text-anchor="end" font-size="11" fill="#f5a623">noise ${Math.round(noise)} dBm</text>`;
    const shape = (g, rssi) => {
      const fc = freqOf(band, g.center), hw = (band === '2.4' ? 11 : g.width / 2);
      const base = y(MIN_DBM), top = y(rssi), sl = band === '2.4' ? 6 : 3;
      return `M${x(fc - hw - sl)},${base} L${x(fc - hw + 1)},${top} L${x(fc + hw - 1)},${top} L${x(fc + hw + sl)},${base} Z`;
    };
    const visible = groups.filter((g) => g.band === band);
    if (hold) for (const g of visible) if (hold[g.key] != null && hold[g.key] > g.rssi + 0.5) s += `<path d="${shape(g, hold[g.key])}" fill="none" stroke="${colorOf(g)}" stroke-dasharray="3 3" opacity=".6"/>`;
    for (const g of [...visible].sort((a, b) => a.rssi - b.rssi)) {
      const col = colorOf(g), sel = selected === g.key;
      s += `<path d="${shape(g, g.rssi)}" fill="${col}" fill-opacity="${g.mine ? 0.32 : 0.16}" stroke="${col}" stroke-width="${sel ? 3 : g.mine ? 2 : 1.2}"><title>${esc(g.name)} — ch ${g.channel}, ${g.width} MHz, ${g.rssi} dBm</title></path>`;
    }
    // labels for the strongest networks, nudged apart so they stay readable
    const placed = [];
    for (const g of visible.slice(0, 10)) {
      const lx = x(freqOf(band, g.center)); let ly = y(g.rssi) - 5;
      while (placed.some((p) => Math.abs(p.x - lx) < 70 && Math.abs(p.y - ly) < 13) && ly > T + 10) ly -= 13;
      placed.push({ x: lx, y: ly });
      s += `<text x="${lx}" y="${ly}" text-anchor="middle" font-size="11" font-weight="${g.mine ? 700 : 400}" fill="currentColor">${esc(g.name.length > 16 ? g.name.slice(0, 15) + '…' : g.name)} ${g.rssi}</text>`;
    }
    return s + '</svg>';
  }

  const api = { BAND_INFO, freqOf, centerChannel, groupRadios, channelLoad, recommend, xMapper, chartSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Spectrum = api;
})(typeof window !== 'undefined' ? window : globalThis);
