'use strict';
// New versions from the project's GitHub releases. electron-updater compares the file with the checksum of the release.
// Nothing ever restarts by itself: an update is installed when the user clicks, or when the app is closed anyway.
const { EventEmitter } = require('events');

const FIRST = 30 * 1000, EVERY = 6 * 3600 * 1000;

class Updates extends EventEmitter {
  /** feed: only for tests, the address of a local folder. */
  constructor({ version, enabled, auto, feed = '', log = () => {} }) {
    super();
    this.state = { status: enabled ? 'idle' : 'off', version, next: '', percent: 0 };
    this.auto = auto; this.log = log; this.timers = [];
    if (!enabled) return;
    const u = this.u = require('electron-updater').autoUpdater;
    u.logger = null; u.autoDownload = false; u.autoInstallOnAppQuit = true; u.allowPrerelease = false; u.allowDowngrade = false;
    if (feed) u.setFeedURL({ provider: 'generic', url: feed });
    u.on('update-available', (i) => { this.set({ status: 'available', next: i.version }); if (this.auto) this.download(); });
    u.on('update-not-available', () => this.set({ status: 'current', next: '' }));
    u.on('download-progress', (p) => { const n = Math.floor(p.percent); if (n !== this.state.percent) this.set({ status: 'loading', percent: n }); });
    u.on('update-downloaded', (i) => this.set({ status: 'ready', next: i.version }));
    u.on('error', (e) => this.fail(e));
    this.timers.push(setTimeout(() => this.tick(), FIRST), setInterval(() => this.tick(), EVERY));
  }
  set(p) { Object.assign(this.state, p); this.emit('change'); }
  fail(e) {
    if (this.state.status === 'ready') return;                // the finished download stays usable
    this.log('update', String(e && e.message).split('\n')[0].slice(0, 160));
    // no release that everybody can read (404) is not the user's problem to solve
    this.set({ status: /\b404\b|No published versions/i.test(String(e && e.message)) ? 'none' : 'error', percent: 0 });
  }
  tick() { if (this.auto) return this.check(); }
  setAuto(on) { this.auto = !!on; if (on) this.state.status === 'available' ? this.download() : this.check(); }
  async check() {
    if (!this.u || ['checking', 'loading', 'ready'].includes(this.state.status)) return;
    this.set({ status: 'checking' });
    try { await this.u.checkForUpdates(); } catch (e) { this.fail(e); }
  }
  async download() {
    if (!this.u || this.state.status !== 'available') return;
    this.set({ status: 'loading', percent: 0 });
    try { await this.u.downloadUpdate(); } catch (e) { this.fail(e); }
  }
  /** Closes the app, installs without questions and opens it again. */
  install(reopen = true) { if (this.u && this.state.status === 'ready') this.u.quitAndInstall(true, reopen); }
  stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } }
}

module.exports = { Updates };
