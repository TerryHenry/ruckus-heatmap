'use strict';

// AP location check: how trustworthy are the coordinates RUCKUS One holds for
// your APs (AFC geolocation, then the AP's own GPS field)? Pure functions so it
// runs in the renderer and in Node (scripts/geo.test.js).
//
// The key test: fit the APs' real-world coordinates to where you placed them on
// the floor plan (rotation + translation, plan scale trusted). A small residual
// means the coordinates are distinct per-AP positions and consistent with the
// plan; identical coordinates mean someone typed one address for the building.
(function (root) {
  const M_LAT = 110540, M_LON = 111320;   // meters per degree (equirectangular, fine at building scale)

  const validCoord = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6);

  const num = (v) => (v === '' || v == null ? NaN : Number(v));

  // Prefer the AFC geolocation (installer-entered, has an uncertainty); else the AP GPS field.
  function pickCoord(ap) {
    const g = ap.afcGeo;
    if (g && validCoord(num(g.latitude), num(g.longitude))) {
      return { lat: num(g.latitude), lon: num(g.longitude), kind: 'afc', source: 'AFC' + (g.source ? ` (${g.source})` : ''),
        uncertainty: Number.isFinite(num(g.lateralUncertainty)) ? num(g.lateralUncertainty) : null,
        height: Number.isFinite(num(g.height)) ? num(g.height) : null };
    }
    const rg = ap.rowGeo;   // top-level latitude/longitude/geolocationSource on the AP record
    if (rg && validCoord(num(rg.latitude), num(rg.longitude))) {
      return { lat: num(rg.latitude), lon: num(rg.longitude), kind: ap.afcHasGeo ? 'afc' : 'gps',
        source: (ap.afcHasGeo ? 'AFC' : 'AP record') + (rg.source ? ` (${rg.source})` : ''), uncertainty: null, height: null };
    }
    const d = ap.gps;
    if (d && validCoord(num(d.latitude), num(d.longitude))) {
      return { lat: num(d.latitude), lon: num(d.longitude), kind: 'gps', source: 'AP GPS field', uncertainty: null, height: null };
    }
    return null;
  }

  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  // Least-squares rotation+translation of P (plan ENU meters) onto Q (coordinate ENU meters).
  function procrustes(P, Q) {
    const n = P.length;
    const pc = [P.reduce((s, p) => s + p[0], 0) / n, P.reduce((s, p) => s + p[1], 0) / n];
    const qc = [Q.reduce((s, p) => s + p[0], 0) / n, Q.reduce((s, p) => s + p[1], 0) / n];
    let dot = 0, cross = 0;
    for (let i = 0; i < n; i++) {
      const a = [P[i][0] - pc[0], P[i][1] - pc[1]], b = [Q[i][0] - qc[0], Q[i][1] - qc[1]];
      dot += a[0] * b[0] + a[1] * b[1];
      cross += a[0] * b[1] - a[1] * b[0];
    }
    const theta = Math.atan2(cross, dot), c = Math.cos(theta), s = Math.sin(theta);
    const apply = (p) => [c * (p[0] - pc[0]) - s * (p[1] - pc[1]) + qc[0], s * (p[0] - pc[0]) + c * (p[1] - pc[1]) + qc[1]];
    return { theta, apply };
  }

  // aps: [{name, serialNumber, model, floorplanId, xPercent, yPercent, gps:{latitude,longitude}|null,
  //        afcGeo:{...}|null, afcHasGeo, afcSource, gpsError}]
  // ctx: {mpp, W, H, planId}  (mpp may be null)
  function analyze(aps, ctx = {}) {
    const rows = aps.map((ap) => {
      const c = pickCoord(ap);
      const onPlan = ctx.planId && ap.floorplanId === ctx.planId && Number.isFinite(ap.xPercent) && Number.isFinite(ap.yPercent);
      const row = { name: ap.name, serial: ap.serialNumber, model: ap.model || '', coord: c, onPlan: Boolean(onPlan), residual: null, note: '' };
      if (onPlan && ctx.mpp) row.plan = [ap.xPercent / 100 * ctx.W * ctx.mpp, -(ap.yPercent / 100 * ctx.H * ctx.mpp)]; // east, north (plan up = north)
      if (!c) {
        const raw = ap.gps && (ap.gps.latitude || ap.gps.longitude);
        const afcBits = [ap.afcSource && `source ${ap.afcSource}`, ap.afcState && `AFC ${ap.afcState}`, ap.afcPower && ap.afcPower.replace('_', ' ').toLowerCase()].filter(Boolean).join(' · ');
        row.note = ap.gpsError ? `Couldn’t read: ${ap.gpsError}`
          : raw ? 'GPS field is empty or 0,0'
          : ap.afcHasGeo ? `A location is set (${afcBits || 'AFC'}) but the API returns no per-AP coordinates (RUCKUS One’s AP page typically shows “As venue”: the venue address)`
          : 'No location stored';
      }
      return row;
    });

    const withCoord = rows.filter((r) => r.coord);
    const out = { rows, total: rows.length, withCoords: withCoord.length, afcCount: withCoord.filter((r) => r.coord.kind === 'afc').length };
    out.medianUncertainty = median(withCoord.map((r) => r.coord.uncertainty).filter((u) => u != null));

    // identical-coordinate clusters (5 decimals ≈ 1 m)
    const clusters = new Map();
    for (const r of withCoord) { const k = r.coord.lat.toFixed(5) + ',' + r.coord.lon.toFixed(5); clusters.set(k, (clusters.get(k) || 0) + 1); }
    out.distinct = clusters.size;
    out.biggestCluster = Math.max(0, ...clusters.values());

    // local ENU meters around the centroid
    if (withCoord.length) {
      const lat0 = withCoord.reduce((s, r) => s + r.coord.lat, 0) / withCoord.length;
      const lon0 = withCoord.reduce((s, r) => s + r.coord.lon, 0) / withCoord.length;
      for (const r of withCoord) r.enu = [(r.coord.lon - lon0) * Math.cos(lat0 * Math.PI / 180) * M_LON, (r.coord.lat - lat0) * M_LAT];
      let maxD = 0;
      for (const a of withCoord) for (const b of withCoord) maxD = Math.max(maxD, Math.hypot(a.enu[0] - b.enu[0], a.enu[1] - b.enu[1]));
      out.spreadM = maxD;
    } else out.spreadM = 0;

    // fit to the plan
    const fit = withCoord.filter((r) => r.plan);
    const fitDistinct = new Set(fit.map((r) => r.coord.lat.toFixed(5) + ',' + r.coord.lon.toFixed(5))).size;
    if (fit.length >= 3 && fitDistinct >= 3) {
      // Robust fit: a single bad coordinate would drag every residual up, so drop the
      // worst AP while that removes most of the error (keeping at least 3 and at most a third).
      const rmsOf = (set, pr) => Math.sqrt(set.reduce((acc, r) => { const e = pr.apply(r.plan); return acc + Math.pow(e[0] - r.enu[0], 2) + Math.pow(e[1] - r.enu[1], 2); }, 0) / set.length);
      let inliers = [...fit], pr = procrustes(inliers.map((r) => r.plan), inliers.map((r) => r.enu));
      const maxDrop = Math.floor(fit.length / 3);
      for (let k = 0; k < maxDrop && inliers.length > 3 && rmsOf(inliers, pr) > 3; k++) {   // only worth dropping while the error is real (> 3 m)
        const resid = inliers.map((r) => { const e = pr.apply(r.plan); return Math.hypot(e[0] - r.enu[0], e[1] - r.enu[1]); });
        const worstI = resid.indexOf(Math.max(...resid));
        const trial = inliers.filter((_, i) => i !== worstI);
        const trPr = procrustes(trial.map((r) => r.plan), trial.map((r) => r.enu));
        if (rmsOf(trial, trPr) < 0.6 * rmsOf(inliers, pr)) { inliers = trial; pr = trPr; } else break;
      }
      const inSet = new Set(inliers);
      let worst = null;
      for (const r of fit) {
        const e = pr.apply(r.plan); r.residual = Math.hypot(e[0] - r.enu[0], e[1] - r.enu[1]);
        r.outlier = !inSet.has(r);
        if (!worst || r.residual > worst.residual) worst = r;
      }
      out.fit = { n: fit.length, inliers: inliers.length, rms: rmsOf(inliers, pr), outliers: fit.filter((r) => r.outlier).map((r) => ({ name: r.name, residual: r.residual })),
        worst: { name: worst.name, residual: worst.residual }, planUpBearing: ((-pr.theta * 180 / Math.PI) % 360 + 360) % 360 };
    }

    // verdict
    const v = (level, text) => { out.verdict = { level, text }; };
    if (!out.withCoords) {
      const flagged = rows.filter((r) => r.note.startsWith('A location is set')).length;
      v('bad', flagged
        ? `${flagged} of ${rows.length} APs have a location set in RUCKUS One, but the API doesn’t expose per-AP coordinates, so they can’t be used here. RUCKUS One’s own AP page shows these APs as “As venue” — i.e. they just inherit the venue address — unless someone entered a GPS position on the AP.`
        : 'No usable AP coordinates were returned, so there’s nothing to georeference from.');
    }
    else if (out.withCoords >= 3 && out.biggestCluster >= Math.max(3, Math.ceil(out.withCoords * 0.6)))
      v('bad', `${out.biggestCluster} of ${out.withCoords} APs share the exact same coordinate — that looks like a venue/building address, not per-AP positions.`);
    else if (out.fit) {
      const r = out.fit.rms, bad = out.fit.outliers;
      const names = bad.map((o) => `${o.name} (${o.residual.toFixed(0)} m off)`).join(', ');
      if (bad.length && r <= 5) v('warn', `${out.fit.inliers} of ${out.fit.n} APs match your plan layout to ${r.toFixed(1)} m RMS, but ${bad.length === 1 ? 'one looks wrong' : bad.length + ' look wrong'}: ${names}.`);
      else if (bad.length) v('bad', `Even without ${names}, the rest only match the plan to ${r.toFixed(0)} m RMS.`);
      else if (r <= 5) v('good', `Coordinates are distinct and match your plan layout to within ${r.toFixed(1)} m (RMS) — good enough to georeference the plan.`);
      else if (r <= 15) v('warn', `Coordinates are distinct but only match the plan to ${r.toFixed(1)} m RMS — usable for a rough map placement, not for positioning.`);
      else v('bad', `Coordinates don’t match the plan layout (${r.toFixed(0)} m RMS) — likely approximate, copied, or the plan positions are off.`);
    } else if (!ctx.mpp) v('unknown', 'Set the floor plan scale to compare these coordinates with where the APs sit on the plan.');
    else if (fit.length < 3) v('unknown', `Only ${fit.length} AP${fit.length === 1 ? '' : 's'} with coordinates are placed on this plan; need at least 3 distinct ones to judge.`);
    else v('unknown', 'Need at least 3 distinct coordinates to judge.');
    return out;
  }

  const api = { validCoord, pickCoord, analyze, procrustes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Geo = api;
})(typeof window !== 'undefined' ? window : globalThis);
