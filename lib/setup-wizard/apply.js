// Carries out a reviewed wizard plan (plan.js) with the admin client, one
// step at a time, and reports each one. Proxmox changes are in
// apply-steps.js; this file runs them, checks the result and saves it.
//
// Before `save`: if a step fails, everything this run changed is undone in
// reverse order and nothing is saved, so labber keeps the connection it had.
// The one exception is an existing user's console password, which can't be
// put back (plan.js sets it only after the new token has passed its check).
// After `save` labber already uses the new token, so a failing clean-up step
// (deleting the old token) is reported and left for the person, never undone.
//
// Only after the new token has proved it can sign in and holds the expected
// permissions (and the console password works) is anything saved in labber.
const configStore = require('../config-store');
const { tokenClient, loginWithPassword } = require('./admin-client');
const { expectedTokenAccess } = require('./privileges');
const { runProxmoxStep } = require('./apply-steps');

async function verifyToken({ plan, connection, tokenSecret }) {
  const probe = tokenClient({ ...connection, tokenId: plan.tokenId, tokenSecret });
  try {
    await probe.api('GET', '/version');
    const perms = await probe.api('GET', '/access/permissions');
    const gaps = expectedTokenAccess({ node: plan.answers.node, storage: plan.storageId })
      .filter(({ path, privilege }) => !(perms[path] && perms[path][privilege]));
    if (gaps.length) throw new Error(`New token is missing ${gaps.map((g) => `${g.privilege} on ${g.path}`).join(', ')}`);
  } finally {
    probe.close();
  }
}

async function verifyConsole({ plan, connection, password }) {
  const login = await loginWithPassword({ ...connection, username: plan.userid, password });
  if (login.needTfa) throw new Error(`${plan.userid} asks for a second factor, so labber can't open consoles with it`);
  login.client.close();
}

// The fingerprint is saved only with certificate checks off: with them on,
// the CA check applies and a pin would only break a routine renewal.
function save({ plan, connection, tokenSecret, password }) {
  const a = plan.answers;
  configStore.save({
    host: connection.host,
    node: a.node,
    tokenId: plan.tokenId,
    tokenSecret,
    verifyTls: connection.verifyTls,
    tlsFingerprint: connection.verifyTls ? '' : connection.fingerprint,
    diskStorage: plan.storageId,
    templateVmidStart: a.templateVmidStart,
    templateVmidEnd: a.templateVmidEnd,
    ...(password ? { pveUsername: plan.userid, pvePassword: password } : {}),
  });
}

const CHECKS = { 'verify-token': verifyToken, 'verify-console': verifyConsole, save };

async function undoAll(undo, results) {
  for (const [label, fn] of undo.reverse()) {
    try {
      await fn();
      results.push({ summary: label, result: 'undone' });
    } catch (undoErr) {
      results.push({ summary: label, result: 'undo failed', error: `${undoErr.message} -- fix this by hand in Proxmox` });
    }
  }
}

// connection: { host, verifyTls, fingerprint } of the wizard session.
// Returns { ok, results: [{ summary, result: 'done'|'kept'|'failed'|'undone'|'undo failed', error? }] }.
async function applyPlan(client, plan, connection) {
  const state = { plan, connection };
  const undo = [];
  const results = [];
  let saved = false;
  for (const step of plan.steps) {
    try {
      if (CHECKS[step.type]) await CHECKS[step.type](state);
      else await runProxmoxStep(client, step, state, undo);
      if (step.type === 'save') saved = true;
      results.push({ summary: step.summary, result: step.action === 'keep' ? 'kept' : 'done' });
    } catch (err) {
      if (saved) {
        results.push({ summary: step.summary, result: 'failed', error: `${err.message} -- labber already uses the new token; do this by hand in Proxmox` });
        continue;
      }
      results.push({ summary: step.summary, result: 'failed', error: err.message });
      await undoAll(undo, results);
      return { ok: false, results };
    }
  }
  return { ok: true, results };
}

module.exports = { applyPlan };
