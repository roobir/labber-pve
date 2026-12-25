const labManager = require('./lab-manager');
const audit = require('./audit/log');
const { clientIp } = require('./client-ip');
const { canOperate } = require('./access/session-role');
const { guarded } = require('./ws-message');
const { CHECKPOINT_ACTIONS, runCheckpointAction, auditDetail } = require('./checkpoints/actions');

// Live output of lab operations (deploy / destroy / update / bootstrap) over
// a websocket. Messages to the browser: started, data, done, error, replay,
// none. From the browser: run {lab, action, options}, attach {lab}. The
// checkpoint actions (lib/checkpoints/actions.js) take `options` ({ name,
// mode } or { names }); the others ignore it.
//
// An operation belongs to its LAB, not to the connection that started it. The
// output so far is kept in memory (the latest operation per lab), so:
//   - a browser whose connection dropped (proxy idle timeout, laptop sleep,
//     a network blip) reconnects with `attach` and gets everything it missed
//     replayed, then keeps following live -- the operation itself never
//     depended on the page staying connected;
//   - a second person (or tab) running something on a lab that is already
//     busy is shown the running operation's output instead of starting a
//     clash.

const ACTIONS = ['deploy', 'destroy', 'update', 'bootstrap', ...Object.keys(CHECKPOINT_ACTIONS)];
const MAX_LINES = 5000;
const operations = new Map(); // lab -> { lab, action, options, user, lines, running, result, subscribers }

function safeSend(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(op, payload) {
  for (const ws of op.subscribers) safeSend(ws, payload);
}

function invoke(op) {
  const { lab, user } = op;
  const onProgress = (line) => {
    op.lines.push(line);
    if (op.lines.length > MAX_LINES) op.lines.shift();
    broadcast(op, { type: 'data', data: `${line}\n` });
  };
  if (CHECKPOINT_ACTIONS[op.action]) return runCheckpointAction(op.action, lab, op.options, user, onProgress);
  switch (op.action) {
    case 'deploy': return labManager.deploy(lab, onProgress, { user });
    case 'bootstrap': return labManager.runBootstrap(lab, onProgress, { user });
    case 'update': return labManager.update(lab, onProgress);
    default: return labManager.destroy(lab, onProgress);
  }
}

// Audited twice: when it starts (so an operation cut short by a restart
// still shows who began it) and when it ends, with how it ended.
function startOperation(lab, action, user, ip, options) {
  const op = { lab, action, options, user, ip, lines: [], running: true, result: null, subscribers: new Set() };
  operations.set(lab, op);
  const startedAt = Date.now();
  audit.record({ user, ip, action: `lab.${action}`, target: lab, result: 'started', detail: auditDetail(options) });
  // Wrapped so even a synchronous throw from the action ends up as a normal "done" with an error.
  Promise.resolve()
    .then(() => invoke(op))
    .then(() => ({ exitCode: 0 }))
    // err.message already reached the terminal via onProgress's own "ERROR: ..." line for
    // deploy/destroy, but is passed along too so the status line shows it.
    .catch((err) => ({ exitCode: 1, error: err.message }))
    .then((result) => {
      op.running = false;
      labManager.invalidateVmStatuses();
      op.result = result;
      audit.record({
        user, ip, action: `lab.${action}`, target: lab,
        result: result.exitCode === 0 ? 'ok' : 'failed',
        detail: { ...auditDetail(options), seconds: Math.round((Date.now() - startedAt) / 1000), error: result.error },
      });
      broadcast(op, { type: 'done', action: op.action, ...result });
    });
  return op;
}

function runningOperation(lab) {
  const op = operations.get(lab);
  return op && op.running ? op : null;
}

function handleConnection(ws, req) {
  const user = (req && req.session && req.session.username) || 'unknown';
  const ip = req ? clientIp(req) : '';
  const following = new Set();

  function follow(op, { replay }) {
    op.subscribers.add(ws);
    following.add(op);
    if (!replay) return;
    safeSend(ws, {
      type: 'replay',
      action: op.action,
      user: op.user,
      running: op.running,
      data: op.lines.map((line) => `${line}\n`).join(''),
    });
    if (!op.running && op.result) safeSend(ws, { type: 'done', action: op.action, ...op.result });
  }

  ws.on('message', guarded(ws, 'lab-bridge', (msg) => {

    if (msg.type === 'attach') {
      const op = operations.get(msg.lab);
      if (op) follow(op, { replay: true });
      else safeSend(ws, { type: 'none' });
      return;
    }
    if (msg.type !== 'run') return;
    if (!canOperate(req)) return safeSend(ws, { type: 'error', message: 'Read-only users can watch lab operations but not start them' });

    if (!ACTIONS.includes(msg.action)) {
      safeSend(ws, { type: 'error', message: `Unknown action: ${msg.action}` });
      return;
    }
    const existing = runningOperation(msg.lab);
    if (existing) {
      safeSend(ws, { type: 'error', message: `"${msg.lab}" already has a ${existing.action} running (started by ${existing.user}) -- showing its output` });
      follow(existing, { replay: true });
      return;
    }

    const op = startOperation(msg.lab, msg.action, user, ip, msg.options);
    follow(op, { replay: false });
    safeSend(ws, { type: 'started' });
  }));

  ws.on('close', () => {
    for (const op of following) op.subscribers.delete(ws);
  });
}

// For the Checkpoints window (routes/checkpoints.js): which labs are busy.
function runningAction(lab) {
  const op = runningOperation(lab);
  return op ? op.action : null;
}

const running = () => [...operations.values()].filter((op) => op.running);
const runningCount = () => running().length;

// labber stops while these still run (lib/shutdown.js). The entry says so, or
// the activity log would show only that they started.
function recordCut(why) {
  for (const op of running()) {
    audit.record({
      user: op.user, ip: op.ip, action: `lab.${op.action}`, target: op.lab, result: 'failed',
      detail: { ...auditDetail(op.options), error: why },
    });
  }
}

module.exports = { handleConnection, runningCount, recordCut, runningAction, startOperation, runningOperation, latestOperation: (lab) => operations.get(lab) || null, ACTIONS };
