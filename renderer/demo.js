'use strict';

// Sample building for "Try demo" and for developing without a RUCKUS One
// tenant. The signal for a demo click is synthesised from the AP layout and
// wall positions below — it is NOT real data.
(function (root) {
  const W = 1600, H = 900;
  const MPP = 60 / W; // 60 m wide building

  // [x1,y1,x2,y2,lossDb]
  const WALLS = [
    [40, 40, 1560, 40, 9], [1560, 40, 1560, 860, 9], [1560, 860, 40, 860, 9], [40, 860, 40, 40, 9],
    [40, 330, 520, 330, 5], [520, 40, 520, 330, 5], [760, 40, 760, 330, 5], [1000, 40, 1000, 330, 5], [1240, 40, 1240, 330, 5],
    [40, 570, 520, 570, 5], [520, 570, 520, 860, 5],
    [1000, 570, 1560, 570, 5], [1000, 570, 1000, 860, 5],
    // concrete core (stairs / elevators / storage)
    [560, 400, 960, 400, 14], [960, 400, 960, 560, 14], [960, 560, 560, 560, 14], [560, 560, 560, 400, 14]
  ];

  const ROOMS = [
    ['Reception', 40, 40, 520, 330], ['Office A', 520, 40, 760, 330], ['Office B', 760, 40, 1000, 330],
    ['Office C', 1000, 40, 1240, 330], ['Conference', 1240, 40, 1560, 330],
    ['Open workspace', 40, 570, 520, 860], ['Core', 560, 400, 960, 560],
    ['Server / storage', 520, 570, 1000, 860], ['Break room', 1000, 570, 1560, 860]
  ];

  function svg() {
    const walls = WALLS.map(([a, b, c, d, l]) => `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" stroke="${l > 10 ? '#555' : '#333'}" stroke-width="${l > 10 ? 10 : l > 6 ? 7 : 4}" stroke-linecap="square"/>`).join('');
    const labels = ROOMS.map(([n, x1, y1, x2, y2]) => `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2}" text-anchor="middle" font-family="Helvetica,Arial" font-size="26" fill="#9aa">${n}</text>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#f4f1ea"/><rect x="40" y="330" width="1520" height="240" fill="#ebe7dc"/><text x="800" y="460" text-anchor="middle" font-family="Helvetica" font-size="22" fill="#b7b2a3" transform="translate(0,-120)">Corridor</text>${walls}${labels}</svg>`;
  }
  const imageUrl = () => 'data:image/svg+xml;base64,' + btoa(svg());

  const APS = [
    ['AP-Reception', 'R550', 280, 200], ['AP-OfficeB', 'R650', 880, 190], ['AP-Conf', 'R770', 1400, 190],
    ['AP-Open', 'R550', 280, 710], ['AP-Break', 'R650', 1280, 720]
  ].map(([name, model, x, y], i) => ({
    serialNumber: `DEMO-AP-${i + 1}`, name, model, macAddress: `AA:BB:CC:00:00:0${i + 1}`, status: 'Operational',
    floorplanId: 'demo-plan', xPercent: x / W * 100, yPercent: y / H * 100,
    radios: [{ band: '2.4G', channel: 1 + (i % 3) * 5, txPower: 17 }, { band: '5G', channel: 36 + i * 16, txPower: 20 }]
  }));

  const CLIENTS = [
    { mac: 'DE:AD:BE:EF:00:01', hostname: 'Laptop-01', os: 'macOS', deviceType: 'Laptop', eirp: 16 },
    { mac: 'DE:AD:BE:EF:00:02', hostname: 'Phone-01', os: 'iOS', deviceType: 'Smartphone', eirp: 11 },
    { mac: 'DE:AD:BE:EF:00:03', hostname: 'Scanner-07', os: 'Android', deviceType: 'Handheld', eirp: 8 }
  ];

  const ccw = (ax, ay, bx, by, cx, cy) => (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
  const crosses = (a, b, c, d) => ccw(a[0], a[1], c[0], c[1], d[0], d[1]) !== ccw(b[0], b[1], c[0], c[1], d[0], d[1]) &&
    ccw(a[0], a[1], b[0], b[1], c[0], c[1]) !== ccw(a[0], a[1], b[0], b[1], d[0], d[1]);

  // Synthetic reading at (xPct, yPct) for a demo client.
  function signal(mac, xPct, yPct) {
    const c = CLIENTS.find((k) => k.mac === mac);
    if (!c) return null;
    const px = [xPct / 100 * W, yPct / 100 * H];
    let best = null;
    APS.forEach((a, idx) => {
      const ap = [a.xPercent / 100 * W, a.yPercent / 100 * H];
      const d = Math.hypot(ap[0] - px[0], ap[1] - px[1]) * MPP;
      const loss = WALLS.reduce((s, w) => s + (crosses(ap, px, [w[0], w[1]], [w[2], w[3]]) ? w[4] : 0), 0);
      const rssi = root.Heat.predictRssi(d, '5', c.eirp, 2.7) - loss + (Math.random() - 0.5) * 3;
      if (!best || rssi > best.rssi) best = { rssi: Math.round(rssi), ap: a, idx };
    });
    const r = best.ap.radios[1];
    return {
      mac: c.mac, hostname: c.hostname, ip: '10.0.0.' + (20 + CLIENTS.indexOf(c)), os: c.os, deviceType: c.deviceType, model: '', username: '', ssid: 'Demo-WLAN',
      apSerial: best.ap.serialNumber, apName: best.ap.name, band: '5G', channel: r.channel,
      rssi: Math.max(-95, best.rssi), snr: null, noiseFloor: -95, updated: new Date().toISOString()
    };
  }

  // Simulated local radio scan at (xPct, yPct): every AP's 2.4 + 5 GHz BSSIDs
  // (radio in 4th octet, WLAN in last octet, like real RUCKUS gear) + a foreign AP.
  function scan(xPct, yPct) {
    const px = [xPct / 100 * W, yPct / 100 * H];
    const nets = [];
    APS.forEach((a) => {
      const ap = [a.xPercent / 100 * W, a.yPercent / 100 * H];
      const d = Math.hypot(ap[0] - px[0], ap[1] - px[1]) * MPP;
      const loss = WALLS.reduce((s, w) => s + (crosses(ap, px, [w[0], w[1]], [w[2], w[3]]) ? w[4] : 0), 0);
      const o = a.macAddress.toLowerCase().split(':');
      for (const [radio, band, ch, f] of [['10', '2.4', a.radios[0].channel, '2.4'], ['20', '5', a.radios[1].channel, '5']]) {
        const rssi = Math.round(root.Heat.predictRssi(d, f, 18, 2.7) - 3 - loss - (band === '2.4' ? 0 : 0) + (Math.random() - 0.5) * 3);
        if (rssi > -92) nets.push({ ssid: 'Demo-WLAN', bssid: [o[0], o[1], o[2], radio, o[4], o[5]].join(':'), rssi, noise: -95, channel: ch, band, width: 40 });
      }
    });
    const far = Math.round(-70 - Math.random() * 8 - xPct / 8);
    nets.push({ ssid: 'NeighborCafe', bssid: '3c:84:6a:11:22:33', rssi: far, noise: -95, channel: 6, band: '2.4', width: 20 });
    return { auth: 'authorized', samples: 1, nets, current: {}, ts: Date.now() };
  }

  // Simulated AP location data for the AP location check: 25° rotated building at a made-up
  // address; 3 consistent AFC APs, 1 AFC outlier (~40 m off), 1 GPS-field-only, 1 with nothing.
  function apLocations() {
    const lat0 = 33.0, lon0 = -96.7, rot = 25 * Math.PI / 180;
    const ll = (a, jit) => {
      const p = [a.xPercent / 100 * W * MPP - 30, -(a.yPercent / 100 * H * MPP) + 15];
      const e = Math.cos(rot) * p[0] - Math.sin(rot) * p[1] + jit[0], n = Math.sin(rot) * p[0] + Math.cos(rot) * p[1] + jit[1];
      return { latitude: lat0 + n / 110540, longitude: lon0 + e / (111320 * Math.cos(lat0 * Math.PI / 180)) };
    };
    return APS.map((a, i) => {
      const ap = { ...a, gps: null, afcGeo: null, afcHasGeo: false, afcSource: '' };
      if (i === 0 || i === 1) { ap.afcGeo = { ...ll(a, [i ? 1.2 : -1.5, 1]), lateralUncertainty: 5, height: 2.7, source: 'MOBILE_APP' }; ap.afcHasGeo = true; ap.afcSource = 'MOBILE_APP'; }
      if (i === 2) { ap.afcGeo = { ...ll(a, [38, 15]), lateralUncertainty: 20, height: 2.7, source: 'MOBILE_APP' }; ap.afcHasGeo = true; ap.afcSource = 'MOBILE_APP'; }
      if (i === 3) { const g = ll(a, [-2, 1.5]); ap.gps = { latitude: String(g.latitude), longitude: String(g.longitude) }; }
      return ap;
    });
  }

  root.Demo = {
    W, H, MPP, imageUrl, aps: APS, clients: CLIENTS, signal, scan, apLocations,
    venue: { id: 'demo-venue', name: 'Demo building (sample data)', city: '', addressLine: '' },
    plan: { id: 'demo-plan', venueId: 'demo-venue', name: 'Level 1', floorNumber: 1, imageId: 'demo', imageName: 'demo.svg', scales: [{ x1: 0, y1: 450, x2: W, y2: 450, distanceInMeters: 60 }] }
  };
})(window);
