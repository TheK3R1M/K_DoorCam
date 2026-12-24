'use strict';
// User choices in userData/settings.json. The sign-in is stored only here, encrypted with Windows (safeStorage).
const fs = require('fs');
const path = require('path');

const DEFAULTS = { silent: false, corner: 'br', displayId: '', url: '', authEnc: '', autostart: false, bounds: null, hideShare: true, hd: true, motionCard: false, cardSecs: 120, motionSecs: 20, autoUpdate: true,
  home: null };                                               // home = { bell, cameras: [ids], cardCams: [ids], doors: [ids], streams: { id: name }, noSharp: [ids], doorNames: { id: text } }
const CORNERS = ['tl', 'tr', 'bl', 'br'];

class Settings {
  constructor(dir, crypt) {
    this.file = path.join(dir, 'settings.json');
    this.crypt = crypt;
    this.data = { ...DEFAULTS };
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const k of Object.keys(DEFAULTS)) if (d[k] !== undefined) this.data[k] = d[k];
    } catch { /* first start or a broken file: defaults */ }
    if (!CORNERS.includes(this.data.corner)) this.data.corner = 'br';
  }
  set(patch) {
    Object.assign(this.data, patch);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2));
      fs.renameSync(this.file + '.tmp', this.file);
      return true;
    } catch { return false; }
  }
  get auth() {
    if (!this.data.authEnc) return null;
    try { return JSON.parse(this.crypt.decryptString(Buffer.from(this.data.authEnc, 'base64'))); } catch { return null; }
  }
  /** -> false when Windows cannot encrypt: then nothing is stored (never as plain text). */
  setAuth(a) {
    if (!a) return this.set({ authEnc: '' });
    if (!this.crypt.isEncryptionAvailable()) return false;
    return this.set({ authEnc: this.crypt.encryptString(JSON.stringify(a)).toString('base64') });
  }
}

module.exports = { Settings, CORNERS };
