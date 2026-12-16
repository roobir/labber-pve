// The API pieces automation and Claude need beyond the dashboard's own routes
// (docs/API.md):
//   /api/tokens                              your personal API tokens
//   /api/labs/:name/operations               deploy / destroy / update / bootstrap
//                                            and checkpoint actions, started and
//                                            followed without a websocket
//   /api/labs/:name/nodes/:node/console      type commands, get the output back
// Roles come from lib/access/policy.js (operations: operator; console and
// tokens: every role). :name may be "edge-f5-ha" or "edge-f5-ha.lab.yml".
const express = require('express');
const labManager = require('../lib/lab-manager');
const labBridge = require('../lib/lab-bridge');
const consoleExec = require('../lib/console-exec');
const personalTokens = require('../lib/access/personal-tokens');
const audit = require('../lib/audit/log');
const { clientIp } = require('../lib/client-ip');
const { roleOf } = require('../lib/access/session-role');

const MAX_LINES_PER_READ = 500;

function labFile(name) {
  const file = String(name).endsWith('.lab.yml') ? String(name) : `${name}.lab.yml`;
  if (!labManager.listLabs().includes(file)) throw Object.assign(new Error(`no lab "${name}"`), { status: 404 });
  return file;
}

// The options each action takes (lib/checkpoints/actions.js); anything else in
// the request body is dropped rather than handed to the operation.
function operationOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = (value) => (typeof value === 'string' ? value.slice(0, 120) : undefined);
  const options = { name: text(input.name), mode: text(input.mode), storage: text(input.storage), vzMode: text(input.vzMode) };
  if (Array.isArray(input.names)) options.names = input.names.filter((n) => typeof n === 'string').slice(0, 100).map((n) => n.slice(0, 120));
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

function operationView(op, since) {
  if (!op) return { running: false, action: null };
  const from = Math.max(0, Math.min(Number(since) || 0, op.lines.length));
  return { lab: op.lab, action: op.action, user: op.user, running: op.running, result: op.result, lineCount: op.lines.length, from, lines: op.lines.slice(from, from + MAX_LINES_PER_READ) };
}

function buildApiV1Routes({ requireAuth }) {
  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try { res.json(await fn(req, res)); } catch (err) { res.status(err.status || 400).json({ error: err.message, holder: err.holder }); }
  };
  const isAdmin = (req) => roleOf(req) === 'admin';

  router.get('/api/tokens', requireAuth, handle((req) => ({ tokens: personalTokens.listFor(req.query.all && isAdmin(req) ? null : req.session.username), maxDays: personalTokens.MAX_DAYS })));
  router.post('/api/tokens', requireAuth, handle((req) => {
    if (req.session.authSource === 'token') throw Object.assign(new Error('sign in to the dashboard to create tokens; a token cannot make another'), { status: 403 });
    const source = req.session.authSource === 'radius' ? 'radius' : 'local';
    return personalTokens.create({ username: req.session.username, source, role: roleOf(req) }, req.body || {});
  }));
  router.delete('/api/tokens/:id', requireAuth, handle((req) => {
    personalTokens.revoke(req.params.id, { username: isAdmin(req) ? null : req.session.username });
    return { ok: true };
  }));

  router.get('/api/labs/:name/operations', requireAuth, handle((req) => operationView(labBridge.latestOperation(labFile(req.params.name)), req.query.since)));
  router.post('/api/labs/:name/operations', requireAuth, handle((req, res) => {
    const lab = labFile(req.params.name);
    const { action } = req.body || {};
    const options = operationOptions((req.body || {}).options);
    if (!labBridge.ACTIONS.includes(action)) throw new Error(`action must be one of ${labBridge.ACTIONS.join(', ')}`);
    const busy = labBridge.runningOperation(lab);
    // nosemgrep: javascript.express.security.express-data-exfiltration.express-data-exfiltration -- options are allow-listed and type-checked by operationOptions()
    if (busy) throw Object.assign(new Error(`"${lab}" already has a ${busy.action} running (started by ${busy.user})`), { status: 409 });
    const op = labBridge.startOperation(lab, action, req.session.username, clientIp(req), options);
    res.status(202);
    return operationView(op, 0);
  }));

  router.post('/api/labs/:name/nodes/:node/console', requireAuth, handle(async (req) => {
    const lab = labFile(req.params.name);
    const target = `${lab}/${req.params.node}`;
    try {
      const result = await consoleExec.exec({ lab, node: req.params.node, user: req.session.username, body: req.body });
      audit.record({ user: req.session.username, ip: clientIp(req), action: 'console.command', target, detail: { commands: result.results.length } });
      return result;
    } catch (err) {
      audit.record({ user: req.session.username, ip: clientIp(req), action: 'console.command', target, result: 'failed', detail: { error: err.message } });
      throw err;
    }
  }));

  return router;
}

module.exports = { buildApiV1Routes };
