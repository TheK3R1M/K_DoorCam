'use strict';
// Sign in through Home Assistant's own login page (OAuth 2 + PKCE, loopback redirect). The app never sees the password.
// https://developers.home-assistant.io/docs/auth_api
const http = require('http');
const crypto = require('crypto');

const b64 = (b) => b.toString('base64url');
const form = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o), signal: AbortSignal.timeout(10000) });
const page = (text) => `<!doctype html><meta charset="utf-8"><title>DoorCam</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color-scheme:light dark"><p>${text}</p>`;

let pending = null;
function cancelLogin() { if (pending) pending(new Error('cancelled')); }

/** Opens the login page with `open(url)` and waits for the answer. -> { clientId, refresh, access, exp } */
function login(base, open, doneText = 'Done. You can close this tab.', ms = 300000) {
  cancelLogin();
  return new Promise((ok, bad) => {
    const verifier = b64(crypto.randomBytes(48)), state = b64(crypto.randomBytes(24));
    let clientId, timer;
    const end = (err, val) => {
      if (pending !== end) return;
      pending = null; clearTimeout(timer);
      srv.close(); setTimeout(() => srv.closeAllConnections(), 500);
      err ? bad(err) : ok(val);
    };
    const srv = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback' || u.searchParams.get('state') !== state) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(page(doneText));
      const code = u.searchParams.get('code');
      if (!code) return end(new Error('denied'));
      try {
        const r = await fetch(base + '/auth/token', form({ grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier }));
        if (!r.ok) return end(new Error('denied'));
        const j = await r.json();
        end(null, { clientId, refresh: j.refresh_token, access: j.access_token, exp: Date.now() + j.expires_in * 1000 });
      } catch (e) { end(e); }
    });
    pending = end;
    srv.on('error', end);
    srv.listen(0, '127.0.0.1', () => {
      clientId = `http://127.0.0.1:${srv.address().port}/`;
      const q = new URLSearchParams({ client_id: clientId, redirect_uri: clientId + 'callback', state, response_type: 'code',
        code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
      timer = setTimeout(() => end(new Error('timeout')), ms);
      Promise.resolve(open(`${base}/auth/authorize?${q}`)).catch(end);
    });
  });
}

/** Keeps a short-lived access token fresh. data = { clientId, refresh } or { token } (long-lived). */
class Session {
  constructor(base, data) { this.base = base; this.data = data || {}; this.access = this.data.access || ''; this.exp = this.data.exp || 0; }
  get ready() { return !!(this.data.token || this.data.refresh); }
  async token() {
    if (this.data.token) return this.data.token;
    if (!this.data.refresh) throw Object.assign(new Error('no login'), { auth: true });
    if (this.access && Date.now() < this.exp - 60000) return this.access;
    const r = await fetch(this.base + '/auth/token', form({ grant_type: 'refresh_token', refresh_token: this.data.refresh, client_id: this.data.clientId }));
    if (r.status === 400 || r.status === 403) throw Object.assign(new Error('login expired'), { auth: true });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json();
    this.access = j.access_token; this.exp = Date.now() + j.expires_in * 1000;
    return this.access;
  }
  async revoke() { if (this.data.refresh) await fetch(this.base + '/auth/revoke', form({ token: this.data.refresh })).catch(() => {}); }
}

module.exports = { login, cancelLogin, Session };
