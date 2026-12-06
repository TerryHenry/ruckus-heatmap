'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const settings = require('./lib/settings');
const r1 = require('./lib/r1');
const surveys = require('./lib/surveys');
const wifiscan = require('./lib/wifiscan');
const client = require('./lib/client');

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    title: 'RUCKUS Heatmap',
    backgroundColor: '#14171c',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Links open in the real browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

// Errors cross IPC as plain messages so the renderer can show them.
const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err), status: err.status };
    }
  });

const str = (v, name) => {
  if (typeof v !== 'string' || !v) throw new Error(`${name} is required`);
  return v;
};

handle('settings:get', () => settings.getPublic());
handle('settings:save', (patch) => settings.save(patch || {}));
handle('r1:test', async () => (await r1.listVenues()).length);
handle('r1:venues', () => r1.listVenues());
handle('r1:floorplans', (venueId) => r1.listFloorplans(str(venueId, 'venueId')));
handle('r1:image', (venueId, imageId) => r1.getFloorplanImage(str(venueId, 'venueId'), str(imageId, 'imageId')));
handle('r1:aps', (venueId) => r1.listAps(str(venueId, 'venueId')));
handle('r1:apLocations', (venueId) => r1.listApLocations(str(venueId, 'venueId')));
handle('r1:clients', (venueId) => r1.listClients(str(venueId, 'venueId')));
handle('r1:clientSignal', (venueId, mac) => r1.getClientSignal(str(venueId, 'venueId'), str(mac, 'mac')));
handle('wifi:start', () => wifiscan.start());
handle('wifi:stop', () => wifiscan.stop());
handle('wifi:latest', () => wifiscan.latest());
handle('wifi:sample', (n) => wifiscan.sample(Number(n) || 3));
handle('survey:load', (key) => surveys.load(str(key, 'key')));
handle('survey:save', (key, data) => surveys.save(str(key, 'key'), data));

// Use a local image when the plan can't be downloaded (or for off-site work).
handle('files:pickImage', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a floor plan image',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const buf = fs.readFileSync(r.filePaths[0]);
  const ext = path.extname(r.filePaths[0]).slice(1).toLowerCase();
  const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp' }[ext];
  if (!type) throw new Error('Unsupported image type');
  return { name: path.basename(r.filePaths[0]), dataUrl: `data:${type};base64,${buf.toString('base64')}` };
});

handle('files:saveFile', async (suggestedName, payload) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: String(suggestedName || 'export') });
  if (r.canceled || !r.filePath) return null;
  const m = typeof payload === 'string' && payload.match(/^data:[^;]+;base64,(.*)$/);
  fs.writeFileSync(r.filePath, m ? Buffer.from(m[1], 'base64') : String(payload));
  return r.filePath;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => wifiscan.stop());
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
void client;
