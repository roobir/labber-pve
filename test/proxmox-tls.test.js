// lib/proxmox-tls.js against a local HTTPS + websocket server with a
// self-signed certificate: the pinned fingerprint lets API calls and the
// console websocket through, any other certificate is refused before a single
// request (and so before any token or ticket) reaches the server. Also the
// Settings rule that drops the pin when the host changes or checks go on.
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const { request } = require('undici');
const { proxmoxDispatcher, websocketTlsOptions } = require('../lib/proxmox-tls');

let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch (e) { hasOpenssl = false; }
const opts = { skip: hasOpenssl ? false : 'openssl CLI not available for the test certificate' };

const fingerprintOf = (pem) => new crypto.X509Certificate(pem).fingerprint256;
const WRONG = 'AA:'.repeat(31) + 'AA';

async function server() {
  const { selfSignedCert } = require('./fake-pve');
  const cert = selfSignedCert();
  const seen = [];
  const srv = https.createServer(cert, (req, res) => { seen.push(req.url); res.end('{"data":{"version":"9"}}'); });
  const wss = new WebSocket.Server({ server: srv });
  wss.on('connection', (ws, req) => { seen.push(`ws ${req.url}`); ws.send('hello'); });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return {
    base: `127.0.0.1:${srv.address().port}`, fingerprint: fingerprintOf(cert.cert), seen,
    close: () => new Promise((resolve) => { wss.close(); srv.closeAllConnections(); srv.close(resolve); }),
  };
}

function openWs(url, tlsOptions) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, tlsOptions);
    ws.once('message', (m) => { ws.close(); resolve(String(m)); });
    ws.once('error', reject);
  });
}

test('API calls: only the pinned certificate is accepted', opts, async () => {
  const s = await server();
  try {
    const good = proxmoxDispatcher({ verifyTls: false, fingerprint: s.fingerprint });
    const res = await request(`https://${s.base}/api2/json/version`, { dispatcher: good });
    assert.equal(res.statusCode, 200);
    await res.body.text();
    await good.close();
    const bad = proxmoxDispatcher({ verifyTls: false, fingerprint: WRONG });
    await assert.rejects(request(`https://${s.base}/api2/json/version`, { dispatcher: bad }), /certificate changed/);
    await bad.close();
    const strict = proxmoxDispatcher({ verifyTls: true });
    await assert.rejects(request(`https://${s.base}/api2/json/version`, { dispatcher: strict }), /self.signed|certificate/i);
    await strict.close();
    assert.deepEqual(s.seen, ['/api2/json/version'], 'refused connections never sent a request');
  } finally {
    await s.close();
  }
});

test('console websocket: pinned like API calls, the ticket never reaches another server', opts, async () => {
  const s = await server();
  try {
    assert.equal(await openWs(`wss://${s.base}/vnc?vncticket=secret`, websocketTlsOptions({ verifyTls: false, fingerprint: s.fingerprint })), 'hello');
    await assert.rejects(openWs(`wss://${s.base}/vnc?vncticket=secret`, websocketTlsOptions({ verifyTls: false, fingerprint: WRONG })), /certificate changed/);
    assert.deepEqual(s.seen, ['ws /vnc?vncticket=secret']);
    assert.deepEqual(websocketTlsOptions({ verifyTls: false }), { rejectUnauthorized: false }, 'no pin: as before');
  } finally {
    await s.close();
  }
});

test('Settings keeps the pin only for the same host with checks off', () => {
  const { pinFor } = require('../routes/settings');
  const current = { host: 'https://pve:8006', tlsFingerprint: WRONG };
  assert.equal(pinFor(current, 'https://pve:8006/', false), WRONG);
  assert.equal(pinFor(current, 'https://other:8006', false), '');
  assert.equal(pinFor(current, 'https://pve:8006', true), '');
});
