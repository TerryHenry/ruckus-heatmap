'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  settings: { get: call('settings:get'), save: call('settings:save') },
  r1: {
    test: call('r1:test'),
    venues: call('r1:venues'),
    floorplans: call('r1:floorplans'),
    image: call('r1:image'),
    aps: call('r1:aps'),
    apLocations: call('r1:apLocations'),
    clients: call('r1:clients'),
    clientSignal: call('r1:clientSignal')
  },
  wifi: { start: call('wifi:start'), stop: call('wifi:stop'), latest: call('wifi:latest'), sample: call('wifi:sample') },
  survey: { load: call('survey:load'), save: call('survey:save') },
  files: { pickImage: call('files:pickImage'), saveFile: call('files:saveFile') }
});
