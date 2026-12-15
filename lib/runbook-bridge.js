const runs = require('./runbooks/runs');
const audit = require('./audit/log');
const { clientIp } = require('./client-ip');
const { canOperate } = require('./access/session-role');

// Websocket for watching a run live. Browser -> server: attach {runId},
// abort {runId}, detach. Server -> browser: every run event (log, step,
// console, done), replayed from the start on attach so a late or restored
// window sees the whole run.

function safeSend(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function handleConnection(ws, req) {
  const user = (req && req.session && req.session.username) || 'unknown';
  let unsubscribe = null;

  const detach = () => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }

    if (msg.type === 'attach') {
      detach();
      unsubscribe = runs.subscribe(msg.runId, (event) => safeSend(ws, event));
      if (!unsubscribe) safeSend(ws, { type: 'error', message: 'unknown run (the server may have restarted)' });
    } else if (msg.type === 'abort') {
      if (!canOperate(req)) return safeSend(ws, { type: 'error', message: 'Read-only users can watch runs but not abort them' });
      try {
        runs.abort(msg.runId, `aborted by ${user}`);
        audit.record({ user, ip: clientIp(req), action: 'run.abort', target: String(msg.runId) });
      } catch (err) {
        safeSend(ws, { type: 'error', message: err.message });
      }
    } else if (msg.type === 'detach') {
      detach();
    }
  });

  ws.on('close', detach);
}

module.exports = { handleConnection };
