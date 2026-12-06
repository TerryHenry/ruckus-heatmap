'use strict';

// One JSON file per venue+floor plan in userData/surveys. Points are stored in
// floor-plan percent coordinates so they survive an image re-upload.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const dir = () => path.join(app.getPath('userData'), 'surveys');
const safe = (s) => String(s).replace(/[^A-Za-z0-9_.-]/g, '_');
const file = (key) => path.join(dir(), `${safe(key)}.json`);

function load(key) {
  try { return JSON.parse(fs.readFileSync(file(key), 'utf8')); } catch { return null; }
}

function save(key, data) {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = file(key) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file(key));
  return true;
}

module.exports = { load, save };
