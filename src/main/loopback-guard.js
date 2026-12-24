'use strict';
// Demo/test only: every TCP connection of the main process and every request of the windows must stay on this PC.
const net = require('net');

const LOOP = /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i;
const seen = { hosts: new Set(), blocked: [] };

function lockMainProcess() {
  const orig = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connect(...a) {
    const o = Array.isArray(a[0]) ? a[0][0] : a[0];
    const pipe = o && typeof o === 'object' && o.path;
    if (!pipe) {
      const host = (o && typeof o === 'object' ? o.host : typeof a[1] === 'string' ? a[1] : '') || 'localhost';
      seen.hosts.add(host);
      if (!LOOP.test(host)) {
        seen.blocked.push('main ' + host);
        process.nextTick(() => this.destroy(new Error('demo: only loopback')));
        return this;
      }
    }
    return orig.apply(this, a);
  };
}

/** -> true when the URL may be loaded. */
function check(url) {
  let u; try { u = new URL(url); } catch { return false; }
  if (/^(file|data|blob|devtools|chrome-extension|about):$/.test(u.protocol)) return true;
  seen.hosts.add(u.hostname);
  if (LOOP.test(u.hostname)) return true;
  seen.blocked.push('window ' + u.hostname);
  return false;
}

module.exports = { lockMainProcess, check, seen };
