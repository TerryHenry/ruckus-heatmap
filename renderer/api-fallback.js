'use strict';

// Only used when the page is opened outside Electron (npm run dev:web) so the
// UI can be developed and tested in a plain browser. Backed by the demo
// building and localStorage.
(function () {
  if (window.api) return;
  const ok = (data) => Promise.resolve({ ok: true, data });
  const fail = (error) => Promise.resolve({ ok: false, error });
  const ls = {
    get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
  };
  window.api = {
    settings: { get: () => ok({ region: 'na', tenantId: '', clientId: '', hasClientSecret: false, regions: { na: { label: 'North America' }, eu: { label: 'Europe' }, asia: { label: 'Asia' } }, lastVenueId: '', lastFloorplanId: '' }), save: () => fail('Saving credentials needs the desktop app (npm start).') },
    r1: {
      test: () => fail('Not connected (browser preview).'),
      venues: () => fail('Not connected (browser preview).'),
      floorplans: () => fail('Not connected (browser preview).'),
      image: () => fail('Not connected (browser preview).'),
      aps: () => fail('Not connected (browser preview).'),
      apLocations: () => fail('Not connected (browser preview).'),
      clients: () => fail('Not connected (browser preview).'),
      clientSignal: () => fail('Not connected (browser preview).')
    },
    wifi: { start: () => fail('Local scanning needs the desktop app (npm start).'), stop: () => ok(true), latest: () => ok(null), sample: () => fail('Local scanning needs the desktop app (npm start).') },
    survey: { load: (k) => ok(ls.get('survey:' + k)), save: (k, d) => { ls.set('survey:' + k, d); return ok(true); } },
    files: {
      pickImage: () => ok(null),
      saveFile: (name, payload) => {
        const a = document.createElement('a');
        a.href = /^data:/.test(payload) ? payload : URL.createObjectURL(new Blob([payload]));
        a.download = name; a.click();
        return ok(name);
      }
    }
  };
})();
