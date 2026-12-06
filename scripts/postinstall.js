'use strict';
// macOS only: clear Gatekeeper quarantine on the local Electron.app and build the CoreWLAN helper.
// Skipped on Windows/Linux (and in CI packaging, where the helper is built explicitly).
if (process.platform !== 'darwin') process.exit(0);
const { spawnSync } = require('child_process');
const path = require('path');
for (const [cmd, args] of [['node', ['fix-electron-gatekeeper.js']], ['sh', ['build-wifi-helper.sh']]]) {
  spawnSync(cmd, args, { cwd: __dirname, stdio: 'inherit' });
}
