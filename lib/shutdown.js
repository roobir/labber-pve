// A clean stop. As the main program of a container, Node ignores SIGTERM
// unless the app handles it: docker, podman and Kubernetes then waited for
// their whole time limit and killed labber in the middle of its work.
//
// On SIGTERM (or Ctrl-C) labber now takes no new connections, closes the
// browsers' websockets (the pages reconnect by themselves) and waits for the
// work that runs, up to STOP_WAIT_SECONDS. With nothing running it stops at
// once. Work that does not finish in time is recorded in the activity log, and
// runbooks are aborted the normal way, so their record says why they ended.
// A second signal stops labber immediately.

const DEFAULT_WAIT_SECONDS = 8; // docker and podman kill after 10
const CHECK_MS = 100;
const ABORT_MS = 1000; // time for an aborted runbook to write its record
const GOING_AWAY = 1001; // websocket close code: the server is stopping

function waitMs(value) {
  const seconds = Number(value);
  return (value && seconds >= 0 ? seconds : DEFAULT_WAIT_SECONDS) * 1000;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(done, ms) {
  const end = performance.now() + ms; // not the clock, which can be set back
  while (!done() && performance.now() < end) await sleep(CHECK_MS);
  return done();
}

// Express middleware: a request that changes something is work too, such as a
// template upload or a saved setting. Reads and proxied device pages are not.
let changes = 0;
let stopping = false;
function countChanges(req, res, next) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (stopping) return res.status(503).set('Connection', 'close').json({ error: 'labber is stopping -- try again in a minute' });
    changes += 1;
    res.once('close', () => { changes -= 1; });
  }
  return next();
}

// One step that fails must not keep the others from ending or being recorded.
function each(items, fn) {
  for (const item of items) {
    try { fn(item); } catch (err) { console.error(`stopping: ${err.message}`); }
  }
}

// servers: http servers. wss: the websocket server. work: the sources of
// running work, each { name, count() } with optionally abort(), which ends it
// the normal way, and cut(), which records what labber leaves unfinished.
// Resolves with true when everything finished by itself.
async function stop({ servers, wss, work, limitMs = waitMs(process.env.STOP_WAIT_SECONDS), abortMs = ABORT_MS }) {
  stopping = true;
  each(servers, (server) => server.close()); // also ends idle keep-alive connections
  each(wss.clients, (ws) => {
    ws.removeAllListeners('message'); // a message on its way must not start new work
    ws.close(GOING_AWAY, 'labber is stopping');
  });

  const all = [...work, { name: 'request(s)', count: () => changes }];
  const running = () => all.filter((w) => w.count() > 0);
  const idle = () => running().length === 0;
  const names = () => running().map((w) => `${w.count()} ${w.name}`).join(', ');
  if (idle()) return true;
  console.log(`stopping: waiting up to ${limitMs / 1000}s for ${names()}`);
  if (await until(idle, limitMs)) return true;

  console.warn(`stopping: did not finish in time: ${names()}`);
  each(running(), (w) => w.abort && w.abort());
  await until(idle, abortMs);
  each(running(), (w) => w.cut && w.cut());
  return false;
}

function onSignals(options, exit = process.exit) {
  let signalled = false;
  const handle = (signal) => {
    if (signalled) return exit(1);
    signalled = true;
    console.log(`${signal}: labber is stopping`);
    return stop(options)
      .catch((err) => console.error(`stopping: ${err.message}`))
      .then(() => sleep(CHECK_MS)) // the last activity entries may still be on their way to syslog
      .then(() => exit(0));
  };
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, handle);
  return handle;
}

module.exports = { stop, onSignals, countChanges, waitMs };
