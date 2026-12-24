'use strict';
// The ring card's clock: open for `showMs`, a new ring starts it again, `hold` = no limit. No Electron in here.
const { EventEmitter } = require('events');

class CardClock extends EventEmitter {
  constructor({ showMs = 120000, lookMs = 30000 } = {}) {
    super();
    this.look0 = lookMs; this.setShow(showMs);
    this.open = false; this.hold = false; this.end = 0; this.total = showMs; this.timer = null;
  }
  setShow(ms) { this.showMs = this.base = ms; this.lookMs = Math.min(this.look0, ms); }   // counts from the next ring on
  left() { return this.open && !this.hold ? Math.max(0, this.end - performance.now()) : null; }
  /** -> 'shown' | 'extended' */
  ring(ms = this.showMs) {
    const was = this.open;
    this.open = true;
    if (!was) this.hold = false;
    this.base = ms;
    if (!this.hold) this.arm(ms);
    this.emit('change');
    return was ? 'extended' : 'shown';
  }
  arm(ms) {
    clearTimeout(this.timer);
    this.total = ms;
    this.end = performance.now() + ms;
    this.timer = setTimeout(() => this.close('time is up'), ms);
  }
  /** Someone is looking (enlarge, other camera): never less than lookMs left. */
  look() {
    if (this.open && !this.hold && this.left() < this.lookMs) { this.arm(this.lookMs); this.emit('change'); }
  }
  setHold(on) {
    if (!this.open || on === this.hold) return;
    this.hold = on;
    clearTimeout(this.timer);
    if (!on) this.arm(this.base);
    this.emit('change');
  }
  close(why = '') {
    if (!this.open) return false;
    clearTimeout(this.timer);
    this.open = false; this.hold = false;
    this.emit('close', why); this.emit('change');
    return true;
  }
}

module.exports = { CardClock };
