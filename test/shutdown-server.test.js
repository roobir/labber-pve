// Starts the real server and stops it, the way docker, Kubernetes or Ctrl-C do.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { freshLabsDir } = require('./helpers');

const labsDir = freshLabsDir();
const freePort = async () => {
  const s = http.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  return port;
};

async function startServer(env = {}) {
  const [port, gui] = await Promise.all([freePort(), freePort()]);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { PATH: process.env.PATH, LABS_DIR: labsDir, PORT: port, GUI_PROXY_PORT: gui, SESSION_SECRET: 'x'.repeat(40), ...env },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  for (let i = 0; !out.includes('listening on port ' + port); i += 1) {
    assert.ok(i < 100 && child.exitCode === null, out);
    await new Promise((r) => { setTimeout(r, 100); });
  }
  const end = async (signal) => {
    const start = Date.now();
    child.kill(signal);
    const [code] = await once(child, 'exit');
    return { code, ms: Date.now() - start, out };
  };
  return { port, child, end };
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`the server ends at once on ${signal}, also with a browser connected`, async () => {
    const { port, end } = await startServer();
    const agent = new http.Agent({ keepAlive: true });
    const [res] = await once(http.get({ port, path: '/healthz', agent }), 'response');
    res.resume();
    await once(res, 'end');
    const { code, ms, out } = await end(signal);
    agent.destroy();
    assert.equal(code, 0, out);
    assert.ok(ms < 2000, `${ms} ms`);
  });
}

// A request that is still sending its body, like a template upload.
async function slowRequest(port) {
  const req = http.request({ port, path: '/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } });
  req.on('error', () => {});
  req.write('{');
  await new Promise((r) => { setTimeout(r, 300); });
  return req;
}

test('the server lets a running request finish', async () => {
  const { port, end } = await startServer({ STOP_WAIT_SECONDS: '5' });
  const req = await slowRequest(port);
  const answer = once(req, 'response');
  setTimeout(() => req.end('}'), 600);
  const [{ code, ms, out }, [res]] = await Promise.all([end('SIGTERM'), answer]);
  assert.equal(code, 0, out);
  assert.ok(res.statusCode >= 400 && res.statusCode < 500, String(res.statusCode));
  assert.ok(ms >= 500 && ms < 3000, `${ms} ms`);
  assert.match(out, /waiting up to 5s for 1 request/);
});

test('it does not wait longer than the limit, and a second signal ends it now', async () => {
  const [a, b] = await Promise.all([startServer({ STOP_WAIT_SECONDS: '1' }), startServer({ STOP_WAIT_SECONDS: '60' })]);
  await Promise.all([slowRequest(a.port), slowRequest(b.port)]);
  setTimeout(() => b.child.kill('SIGTERM'), 500);
  const [first, second] = await Promise.all([a.end('SIGTERM'), b.end('SIGTERM')]);
  assert.equal(first.code, 0, first.out);
  assert.ok(first.ms >= 1000 && first.ms < 4000, `${first.ms} ms`);
  assert.equal(second.code, 1, second.out);
  assert.ok(second.ms < 2000, `${second.ms} ms`);
});
