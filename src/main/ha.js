'use strict';
// Home Assistant websocket client: login, all states, live state changes, and calls with an answer.
const { EventEmitter } = require('events');

const wsUrl = (ha) => ha.replace(/^http/i, 'ws').replace(/\/+$/, '') + '/api/websocket';

class HaClient extends EventEmitter {
  /** getToken: async () => access token. It throws { auth: true } when the login is no longer valid. */
  constructor({ getToken, WebSocketImpl = globalThis.WebSocket, backoff = [1, 2, 4, 8, 15, 30], pingMs = 20000, pongMs = 8000 }) {
    super();
    Object.assign(this, { getToken, WS: WebSocketImpl, backoff, pingMs, pongMs });
    this.status = 'missing'; this.tries = 0; this.gen = 0; this.timers = new Set(); this.calls = new Map(); this.states = new Map(); this.id = 0;
  }
  configure(url, ready) {
    this.stop();
    this.url = url; this.ready = ready; this.tries = 0; this.states.clear();
    if (!url || !ready) return this.setStatus('missing');
    this.connect();
  }
  setStatus(s) { this.status = s; this.emit('status', s); }
  later(ms, f) { const t = setTimeout(() => { this.timers.delete(t); f(); }, ms); this.timers.add(t); return t; }
  stop() {
    this.gen++;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const c of this.calls.values()) c.bad(new Error('disconnected'));
    this.calls.clear();
    const ws = this.ws; this.ws = null;
    if (ws) try { ws.close(); } catch { /* already gone */ }
  }
  /** After sleep, or when the user asks: do not wait for the backoff. */
  kick() { if (this.url && this.ready) { this.stop(); this.tries = 0; this.connect(); } }

  call(msg, ms = 15000) {
    return new Promise((ok, bad) => {
      if (!this.ws || this.status !== 'ok') return bad(new Error('disconnected'));
      const id = ++this.id, t = setTimeout(() => { this.calls.delete(id); bad(new Error('timeout')); }, ms);
      this.calls.set(id, { ok: (r) => { clearTimeout(t); ok(r); }, bad: (e) => { clearTimeout(t); bad(e); } });
      try { this.ws.send(JSON.stringify({ id, ...msg })); } catch (e) { this.calls.delete(id); clearTimeout(t); bad(e); }
    });
  }

  async connect() {
    const gen = ++this.gen, live = () => gen === this.gen;
    this.setStatus(this.tries ? 'retry' : 'connecting');
    const fail = (auth) => {
      if (!live()) return;
      this.stop();
      const s = auth ? 60 : this.backoff[Math.min(this.tries, this.backoff.length - 1)];
      this.tries++;
      this.setStatus(auth ? 'auth' : 'retry');
      this.later(s * 1000 * (0.9 + Math.random() * 0.2), () => this.connect());
    };
    let token, ws, waiting = null, statesId = 0, subId = 0;
    try { token = await this.getToken(); } catch (e) { return fail(!!(e && e.auth)); }
    if (!live()) return;
    try { ws = this.ws = new this.WS(wsUrl(this.url)); } catch { return fail(); }
    const send = (o) => { try { ws.send(JSON.stringify(o)); } catch { fail(); } };
    const hello = this.later(15000, () => fail());            // no full handshake: start again
    const ping = () => {
      if (!live()) return;
      send({ id: ++this.id, type: 'ping' });
      waiting = this.later(this.pongMs, () => fail());        // connected but silent = dead
      this.later(this.pingMs, ping);
    };
    ws.onerror = () => fail();
    ws.onclose = () => fail();
    ws.onmessage = (e) => {
      if (!live()) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (waiting) { clearTimeout(waiting); this.timers.delete(waiting); waiting = null; }
      if (m.type === 'auth_required') return send({ type: 'auth', access_token: token });
      if (m.type === 'auth_invalid') return fail(true);
      if (m.type === 'auth_ok') {
        subId = ++this.id; send({ id: subId, type: 'subscribe_events', event_type: 'state_changed' });
        statesId = ++this.id; send({ id: statesId, type: 'get_states' });
        return;
      }
      if (m.type === 'result' && m.id === statesId) {
        if (!m.success) return fail();
        this.states = new Map(m.result.map((s) => [s.entity_id, s]));
        clearTimeout(hello); this.timers.delete(hello);
        this.tries = 0; this.setStatus('ok'); this.emit('ready'); this.later(this.pingMs, ping);
        return;
      }
      if (m.type === 'result') {
        const c = this.calls.get(m.id);
        if (c) { this.calls.delete(m.id); m.success ? c.ok(m.result) : c.bad(new Error((m.error && m.error.message) || 'error')); }
        return;
      }
      const d = m.type === 'event' && m.id === subId && m.event && m.event.data;
      if (!d || !d.entity_id) return;
      if (d.new_state) this.states.set(d.entity_id, d.new_state); else this.states.delete(d.entity_id);
      this.emit('state', d.entity_id, d.old_state, d.new_state);
    };
  }
}

module.exports = { HaClient, wsUrl };
