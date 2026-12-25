// The browser websocket bridges must survive any message a client can send:
// one {"type":"input","data":123} used to crash the whole process
// (Buffer.byteLength on a number inside an async handler), and a bare `null`
// message threw in every bridge. Each test sends the frame and checks the
// handler neither throws nor leaves an unhandled rejection (node:test fails
// the file on either).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { freshLabsDir } = require('./helpers');

freshLabsDir();

const stub = (rel, exports) => {
  const file = require.resolve(rel);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const sent = [];
const resized = [];
stub('../lib/lab-manager', {});
stub('../lib/console-session', {
  resolveVmid: async () => 101,
  openConsoleSession: async () => ({
    send(data) { sent.push(data); },
    resize(cols, rows) { resized.push([cols, rows]); },
    close() {},
  }),
});
const { guarded, parseMessage } = require('../lib/ws-message');
const consoleBridge = require('../lib/console-bridge');
const labBridge = require('../lib/lab-bridge');
const runbookBridge = require('../lib/runbook-bridge');

function fakeWs() {
  const ws = new EventEmitter();
  ws.OPEN = 1;
  ws.readyState = 1;
  ws.sent = [];
  ws.send = (m) => ws.sent.push(JSON.parse(m));
  return ws;
}
const req = { session: { username: 'nico', role: 'readonly' }, socket: { remoteAddress: '10.16.0.9' }, headers: {} };
const tick = () => new Promise((r) => setImmediate(r));

test('console input that is not a string, or too large, is dropped instead of crashing', async () => {
  const ws = fakeWs();
  consoleBridge.handleConnection(ws, req);
  ws.emit('message', JSON.stringify({ type: 'connect', lab: 'lab1.lab.yml', node: 'node1' }));
  await tick();
  for (const data of [123, null, { a: 1 }, ['x'], true, 'x'.repeat(1024 * 1024 + 1)]) {
    ws.emit('message', JSON.stringify({ type: 'input', data }));
  }
  ws.emit('message', JSON.stringify({ type: 'input', data: 'show version\r' }));
  await tick();
  assert.deepStrictEqual(sent, ['show version\r']);
});

test('console resize only passes whole, sane numbers', async () => {
  const ws = fakeWs();
  consoleBridge.handleConnection(ws, req);
  ws.emit('message', JSON.stringify({ type: 'connect', lab: 'lab1.lab.yml', node: 'node1' }));
  await tick();
  for (const [cols, rows] of [["80", 24], [80, -1], [1e9, 24], [80.5, 24], [{}, 24], [10001, 24]]) {
    ws.emit('message', JSON.stringify({ type: 'resize', cols, rows }));
  }
  ws.emit('message', JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
  assert.deepStrictEqual(resized, [[120, 40]]);
});

test('null, numbers and arrays are ignored by every bridge', async () => {
  for (const bridge of [consoleBridge, labBridge, runbookBridge]) {
    const ws = fakeWs();
    bridge.handleConnection(ws, req);
    for (const raw of ['null', '5', '[1,2]', '"text"', 'not json']) ws.emit('message', raw);
  }
  await tick();
});

test('parseMessage accepts only JSON objects', () => {
  assert.deepStrictEqual(parseMessage('{"type":"x"}'), { type: 'x' });
  for (const raw of ['null', '1', '[]', '"s"', '{', '']) assert.strictEqual(parseMessage(raw), null);
});

test('guarded reports a throwing or rejecting handler to the client instead of crashing', async () => {
  const ws = fakeWs();
  const errors = console.error;
  console.error = () => {};
  try {
    guarded(ws, 'test', () => { throw new Error('sync boom'); })('{"type":"a"}');
    guarded(ws, 'test', async () => { throw new Error('async boom'); })('{"type":"b"}');
    await tick();
  } finally {
    console.error = errors;
  }
  assert.deepStrictEqual(ws.sent.map((m) => m.type), ['error', 'error']);
  assert.ok(!JSON.stringify(ws.sent).includes('boom'), 'internal error text stays in the server log');
});

test('a frame over maxPayload closes only that socket; the process keeps running', async () => {
  const http = require('http');
  const { WebSocketServer, WebSocket } = require('ws');
  const { watchErrors } = require('../lib/ws-message');
  const server = http.createServer();
  const wss = new WebSocketServer({ server, maxPayload: 1024 });
  wss.on('connection', (ws) => watchErrors(ws, 'test'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const warn = console.warn;
  console.warn = () => {};
  try {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    await new Promise((resolve) => client.once('open', resolve));
    const closed = new Promise((resolve) => client.once('close', (code) => resolve(code)));
    client.send('x'.repeat(4096));
    assert.strictEqual(await closed, 1009, 'closed as "message too big"');
  } finally {
    console.warn = warn;
    wss.close();
    server.close();
  }
});
