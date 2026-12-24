'use strict';
module.exports = () => {
  const blocked = () => { throw Object.assign(new Error('DEMO_EXTERNAL_NETWORK_DISABLED'), { code: 'DEMO_EXTERNAL_NETWORK_DISABLED' }); };
  globalThis.fetch = async () => blocked();
  for (const name of ['node:http','node:https']) { const http = require(name); http.request = blocked; http.get = blocked; }
};
