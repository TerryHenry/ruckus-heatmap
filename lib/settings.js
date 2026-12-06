'use strict';

// Settings live in a small JSON file in userData. The client secret is
// encrypted with Electron's safeStorage (macOS Keychain / Windows DPAPI).
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const ENC_PREFIX = 'enc:v1:';

const REGIONS = {
  na: { label: 'North America', apiBaseUrl: 'https://api.ruckus.cloud', oauthBaseUrl: 'https://ruckus.cloud' },
  eu: { label: 'Europe', apiBaseUrl: 'https://api.eu.ruckus.cloud', oauthBaseUrl: 'https://eu.ruckus.cloud' },
  asia: { label: 'Asia', apiBaseUrl: 'https://api.asia.ruckus.cloud', oauthBaseUrl: 'https://asia.ruckus.cloud' }
};

const DEFAULTS = {
  tenantId: '',
  clientId: '',
  clientSecret: '',
  region: 'na',
  apiBaseUrl: REGIONS.na.apiBaseUrl,
  oauthBaseUrl: REGIONS.na.oauthBaseUrl,
  lastVenueId: '',
  lastFloorplanId: ''
};

function filePath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readRaw() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(filePath(), 'utf8')) || {}; } catch { saved = {}; }
  return { ...DEFAULTS, ...saved };
}

function writeRaw(obj) {
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(obj, null, 2), { mode: 0o600 });
}

function encryptSecret(plain) {
  if (!plain) return '';
  if (!safeStorage.isEncryptionAvailable()) return plain;
  return ENC_PREFIX + safeStorage.encryptString(plain).toString('base64');
}

function decryptSecret(stored) {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) return stored;
  if (!safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(ENC_PREFIX.length), 'base64'));
  } catch {
    return '';
  }
}

// Never let a typo or edited settings file send client credentials to a
// non-RUCKUS host on the next token exchange.
function assertRuckusHost(url, label) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`${label} must be a valid URL`); }
  if (parsed.protocol !== 'https:') throw new Error(`${label} must use https`);
  const host = parsed.hostname.toLowerCase();
  if (host !== 'ruckus.cloud' && !host.endsWith('.ruckus.cloud')) {
    throw new Error(`${label} must be a ruckus.cloud address (got "${host}")`);
  }
}

// Full config including the decrypted secret — main process only.
function getRuckusConfig() {
  const raw = readRaw();
  return { ...raw, clientSecret: decryptSecret(raw.clientSecret) };
}

// What the renderer may see: everything except the secret itself.
function getPublic() {
  const { clientSecret, ...rest } = readRaw();
  return { ...rest, hasClientSecret: Boolean(clientSecret), regions: REGIONS };
}

function save(patch) {
  const next = { ...readRaw() };
  const { tenantId, clientId, clientSecret, region, apiBaseUrl, oauthBaseUrl, lastVenueId, lastFloorplanId } = patch;
  if (tenantId !== undefined) next.tenantId = String(tenantId).trim();
  if (clientId !== undefined) next.clientId = String(clientId).trim();
  // Blank secret on save means "keep the existing one".
  if (clientSecret) next.clientSecret = encryptSecret(String(clientSecret).trim());
  if (region && REGIONS[region]) next.region = region;
  if (apiBaseUrl !== undefined) { assertRuckusHost(apiBaseUrl, 'API host'); next.apiBaseUrl = apiBaseUrl.replace(/\/$/, ''); }
  if (oauthBaseUrl !== undefined) { assertRuckusHost(oauthBaseUrl, 'OAuth host'); next.oauthBaseUrl = oauthBaseUrl.replace(/\/$/, ''); }
  if (lastVenueId !== undefined) next.lastVenueId = String(lastVenueId);
  if (lastFloorplanId !== undefined) next.lastFloorplanId = String(lastFloorplanId);
  writeRaw(next);
  return getPublic();
}

module.exports = { getRuckusConfig, getPublic, save, REGIONS };
