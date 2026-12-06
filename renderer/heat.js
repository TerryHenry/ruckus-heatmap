'use strict';

// Heat map math: device profiles, signal bins/colors, interpolation of survey
// points and an idealised AP prediction. Pure functions, no DOM, so it runs in
// both the renderer and Node (scripts/heat.test.js).
//
// Metric: every value is the RSSI an AP measures from the client (uplink), in
// dBm. That is what RUCKUS One reports per client, and it is the limiting link
// for small devices — a phone transmits ~5 dB weaker than a laptop, so the same
// spot looks worse from a phone. A reading taken with one device is re-projected
// to another by the difference in their effective transmit power (EIRP).
(function (root) {
  const PROFILES = [
    { id: 'laptop', label: 'Laptop', hint: '2x2 Wi-Fi 6/6E, ~16 dBm EIRP', eirp: 16, rx: 0 },
    { id: 'tablet', label: 'Tablet', hint: '2x2, ~13 dBm EIRP', eirp: 13, rx: -1 },
    { id: 'phone', label: 'Smartphone', hint: '2x2, ~11 dBm EIRP', eirp: 11, rx: -3 },
    { id: 'handheld', label: 'Scanner / VoIP handset', hint: '1x1, ~8 dBm EIRP', eirp: 8, rx: -5 },
    { id: 'iot', label: 'IoT / sensor', hint: '1x1, ~5 dBm EIRP', eirp: 5, rx: -6 }
  ];

  const profileById = (id) => PROFILES.find((p) => p.id === id) || PROFILES[0];

  // dB to add to a reading taken with `from` to estimate what `to` would see.
  const deviceOffset = (fromEirp, toEirp) => toEirp - fromEirp;

  // Signal bins, strongest first. `min` is the lower bound in dBm.
  const BINS = [
    { id: 'excellent', label: 'Excellent', min: -55, color: '#1a9850' },
    { id: 'good', label: 'Good', min: -65, color: '#a6d96a' },
    { id: 'fair', label: 'Fair', min: -72, color: '#fee08b' },
    { id: 'weak', label: 'Weak', min: -80, color: '#f46d43' },
    { id: 'dead', label: 'Dead spot', min: -Infinity, color: '#a50026' }
  ];

  const binOf = (dbm) => BINS.find((b) => dbm >= b.min) || BINS[BINS.length - 1];

  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  // Continuous gradient through the bin colors (anchored mid-bin).
  const STOPS = [
    [-90, '#a50026'], [-80, '#d73027'], [-76, '#f46d43'], [-70, '#fdae61'],
    [-65, '#fee08b'], [-60, '#d9ef8b'], [-55, '#a6d96a'], [-45, '#1a9850']
  ];

  function colorAt(dbm, banded) {
    if (banded) return hex(binOf(dbm).color);
    if (dbm <= STOPS[0][0]) return hex(STOPS[0][1]);
    const last = STOPS[STOPS.length - 1];
    if (dbm >= last[0]) return hex(last[1]);
    for (let i = 1; i < STOPS.length; i++) {
      if (dbm <= STOPS[i][0]) {
        const [a, ca] = STOPS[i - 1];
        const [b, cb] = STOPS[i];
        const t = (dbm - a) / (b - a);
        const A = hex(ca), B = hex(cb);
        return A.map((v, k) => Math.round(v + (B[k] - v) * t));
      }
    }
    return hex(last[1]);
  }

  // Stable distinct hue per AP for the "serving AP" view.
  function apColor(index) {
    const h = (index * 137.508) % 360;
    return hslToRgb(h / 360, 0.65, 0.55);
  }
  function hslToRgb(h, s, l) {
    const f = (n) => {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  }

  const BAND_MHZ = { '2.4': 2437, '5': 5500, '6': 6000 };
  const ENVIRONMENTS = [
    { id: 'open', label: 'Open space (n=2.6)', n: 2.6 },
    { id: 'office', label: 'Office, light walls (n=3.3)', n: 3.3 },
    { id: 'dense', label: 'Dense walls / concrete (n=4.0)', n: 4.0 }
  ];

  function normalizeBand(b) {
    const s = String(b || '').toLowerCase();
    if (s.includes('2.4') || s.includes('2g') || s === '24') return '2.4';
    if (s.includes('6')) return '6';
    if (s.includes('5')) return '5';
    return '';
  }

  // Point value as seen by the device being viewed. `view` is a profile
  // ({eirp, rx}); a bare number is treated as an EIRP (legacy callers).
  // Points measured by an AP (R1 client RSSI, uplink) shift by the EIRP delta;
  // points measured by a radio scan (downlink, kind 'rx') shift by the delta in
  // receive antenna/sensitivity.
  function adjustedRssi(pt, view) {
    const v = typeof view === 'number' ? { eirp: view, rx: 0 } : view;
    if (pt.kind === 'rx') return pt.rssi + (v.rx - (pt.rx || 0));
    return pt.rssi + deviceOffset(pt.eirp, v.eirp);
  }

  // Idealised uplink RSSI at an AP: log-distance path loss, 3 dBi AP receive gain.
  function predictRssi(distM, band, viewEirp, n) {
    const f = BAND_MHZ[band] || BAND_MHZ['5'];
    const d = Math.max(distM, 1);
    const fspl1m = 20 * Math.log10(f) - 27.55;
    return viewEirp + 3 - fspl1m - 10 * n * Math.log10(d);
  }

  // Metres per plan-pixel from the floor plan's own scale entry (if usable).
  // The spec doesn't say whether scale endpoints are pixels or percent, so
  // accept either: values all within 0..100 on an image wider than 100 px are
  // treated as percent.
  function scaleFromPlan(scales, W, H) {
    for (const s of scales || []) {
      const m = Number.isFinite(s.distanceInMeters) && s.distanceInMeters > 0
        ? s.distanceInMeters
        : Number.isFinite(s.distanceInFeet) && s.distanceInFeet > 0 ? s.distanceInFeet * 0.3048 : 0;
      const c = [s.x1, s.y1, s.x2, s.y2];
      if (!m || c.some((v) => !Number.isFinite(v))) continue;
      const pct = c.every((v) => v >= 0 && v <= 100) && W > 100;
      const dx = (pct ? (s.x2 - s.x1) * W / 100 : s.x2 - s.x1);
      const dy = (pct ? (s.y2 - s.y1) * H / 100 : s.y2 - s.y1);
      const px = Math.hypot(dx, dy);
      if (px > 0) return m / px;
    }
    return null;
  }


  // Map a scanned BSSID back to an AP from RUCKUS One. Radios/WLANs derive their
  // BSSIDs from the AP's base MAC: observed pattern 80:f0:cf:{radio}:aa:8{wlan}
  // for one base MAC, i.e. same vendor prefix, same 5th octet, same high nibble
  // of the last octet, different 4th octet (radio) and low nibble (WLAN).
  // Fallback: nearest base MAC at or below the BSSID within 0x1ff.
  const macInt = (m) => { const h = String(m || '').toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 ? parseInt(h, 16) : NaN; };
  const oct = (n, i) => Math.floor(n / Math.pow(2, 8 * (5 - i))) % 256;
  function matchAp(bssid, aps) {
    const b = macInt(bssid);
    if (Number.isNaN(b)) return null;
    let best = null, bestScore = Infinity;
    for (const ap of aps || []) {
      const a = macInt(ap.macAddress);
      if (Number.isNaN(a) || oct(a, 0) !== oct(b, 0) || oct(a, 1) !== oct(b, 1) || oct(a, 2) !== oct(b, 2)) continue;
      let score = Infinity;
      if (oct(a, 4) === oct(b, 4) && (oct(a, 5) >> 4) === (oct(b, 5) >> 4)) score = Math.abs(oct(a, 5) - oct(b, 5));
      else if (b >= a && b - a <= 0x1ff) score = 1000 + (b - a);
      if (score < bestScore) { bestScore = score; best = ap; }
    }
    return best;
  }

  // Strongest value per band from scan candidates: {'2.4': dBm, '5': dBm, '6': dBm}
  function bestByBand(cands) {
    const out = {};
    for (const c of cands) { const b = normalizeBand(c.band); if (b && (out[b] === undefined || c.rssi > out[b])) out[b] = c.rssi; }
    return out;
  }


  // Inverse-distance weighting of `px` ([{x,y,v}], same units as cx/cy/R) inside
  // radius R, fading to nothing at the edge so unsurveyed areas read as "no data".
  function idw(px, cx, cy, R) {
    let wSum = 0, vSum = 0, nearest = Infinity, nearIdx = -1;
    for (let q = 0; q < px.length; q++) {
      const d = Math.hypot(px[q].x - cx, px[q].y - cy);
      if (d < nearest) { nearest = d; nearIdx = q; }
      if (d > R) continue;
      const w = 1 / (d * d + (R * 0.02) * (R * 0.02));
      wSum += w; vSum += w * px[q].v;
    }
    if (wSum <= 0) return null;
    const t = Math.min(1, nearest / R);
    return { value: vSum / wSum, alpha: 1 - t * t * (3 - 2 * t), nearest, idx: nearIdx };
  }



  // Best signal per (AP, band) from scan candidates [{apName, ssid, bssid, band, rssi}].
  // Falls back to ssid/bssid when the AP isn't matched to R1.
  function perApFrom(cands) {
    const best = new Map();
    for (const c of cands || []) {
      const ap = c.apName || c.ssid || c.bssid;
      if (!ap || !Number.isFinite(c.rssi)) continue;
      const band = normalizeBand(c.band);
      const k = ap + '|' + band;
      if (!best.has(k) || c.rssi > best.get(k).rssi) best.set(k, { ap, band, rssi: c.rssi });
    }
    return [...best.values()].sort((a, b) => b.rssi - a.rssi);
  }

  // Build the heat grid. Coordinates are percent (0..100) of the plan.
  //   points: [{x, y, rssi, eirp, band, ap}] already filtered by band
  //   opts:   {W, H, gw, reach (fraction of width), viewEirp, mode, aps, mpp, env, band}
  // Returns {gw, gh, value: Float32Array dBm, alpha: Float32Array 0..1, ap: Int16Array}
  function buildGrid(points, opts) {
    const { W, H, gw, reach, aps = [], mpp, env, band } = opts;
    const view = opts.view || { eirp: opts.viewEirp, rx: 0 };
    const viewEirp = view.eirp;
    const gh = Math.max(2, Math.round(gw * H / W));
    const value = new Float32Array(gw * gh).fill(NaN);
    const alpha = new Float32Array(gw * gh);
    const apIdx = new Int16Array(gw * gh).fill(-1);
    const R = reach * W; // reach in plan pixels
    const px = points.map((p) => ({ x: p.x / 100 * W, y: p.y / 100 * H, v: adjustedRssi(p, view), ap: p.ap }));
    const apList = [...new Set(points.map((p) => p.ap).filter(Boolean))];
    const predAps = (opts.predicted && mpp)
      ? aps.filter((a) => Number.isFinite(a.xPercent) && Number.isFinite(a.yPercent)).map((a) => ({ x: a.xPercent / 100 * W, y: a.yPercent / 100 * H }))
      : [];

    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const cx = (i + 0.5) / gw * W;
        const cy = (j + 0.5) / gh * H;
        const k = j * gw + i;
        const r = idw(px, cx, cy, R);
        if (r) {
          value[k] = r.value;
          alpha[k] = r.alpha;
          apIdx[k] = r.idx >= 0 ? apList.indexOf(px[r.idx].ap) : -1;
        } else if (predAps.length) {
          let best = -Infinity;
          for (const a of predAps) {
            const dm = Math.hypot(a.x - cx, a.y - cy) * mpp;
            best = Math.max(best, predictRssi(dm, band || '5', viewEirp, env));
          }
          value[k] = best;
          alpha[k] = opts.predAlpha == null ? 0.55 : opts.predAlpha;
        }
      }
    }
    return { gw, gh, value, alpha, apIdx, apList };
  }

  // Coverage summary from the surveyed points (as seen by the viewed device).
  function summarize(points, view) {
    const counts = Object.fromEntries(BINS.map((b) => [b.id, 0]));
    const vals = points.map((p) => adjustedRssi(p, view));
    vals.forEach((v) => { counts[binOf(v).id]++; });
    const n = vals.length;
    const usable = vals.filter((v) => v >= BINS[2].min).length; // Fair or better
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      n, counts,
      usablePct: n ? Math.round(usable / n * 100) : 0,
      min: n ? sorted[0] : null,
      max: n ? sorted[n - 1] : null,
      median: n ? sorted[Math.floor(n / 2)] : null
    };
  }

  const api = { PROFILES, profileById, deviceOffset, BINS, binOf, colorAt, apColor, ENVIRONMENTS, normalizeBand, adjustedRssi, predictRssi, scaleFromPlan, idw, perApFrom, buildGrid, summarize, matchAp, bestByBand, macInt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Heat = api;
})(typeof window !== 'undefined' ? window : globalThis);
