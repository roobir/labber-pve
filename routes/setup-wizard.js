// REST endpoints behind Settings -> Connection -> "setup wizard": a first
// install signs in to Proxmox with root / an admin once, labber discovers the
// environment, shows a dry-run plan with checks and questions, and on an
// explicit confirmation creates its own least-privilege user, roles, ACLs,
// API token and disk storage, then saves the connection; "verify" reports on
// an existing setup and changes nothing. The admin login only lives in memory
// (lib/setup-wizard/session.js). Bodies are never logged (lib/audit/actions.js).
const express = require('express');
const configStore = require('../lib/config-store');
const session = require('../lib/setup-wizard/session');
const { probeCertificate, parseHost } = require('../lib/setup-wizard/tls-probe');
const { loginWithPassword, finishTfa, tokenClient } = require('../lib/setup-wizard/admin-client');
const { discover } = require('../lib/setup-wizard/discover');
const { buildPlan } = require('../lib/setup-wizard/plan');
const { applyPlan } = require('../lib/setup-wizard/apply');
const { verifySetup } = require('../lib/setup-wizard/verify');

function fail(res, err) {
  res.status(err.status && err.status < 600 ? err.status : 400).json({ error: err.message });
}

const who = (req) => req.session.username;

// What the browser may see of the environment: only labber's own users,
// roles and grants, not every account on the Proxmox.
function browserView(env) {
  const related = (id) => /labber/i.test(id);
  return {
    ...env,
    users: Object.fromEntries(Object.entries(env.users).filter(([id]) => related(id))),
    roles: Object.fromEntries(Object.entries(env.roles).filter(([id]) => /^Labber/.test(id))),
    acls: env.acls.filter((a) => related(a.ugid)),
  };
}

async function planFor(req, answers) {
  const s = session.require(who(req));
  const env = await discover(s.client, { node: answers && answers.node });
  // The token labber uses today, when it is on this same Proxmox: a re-run
  // deletes it once the new one is saved (lib/setup-wizard/plan-access.js).
  const current = configStore.get();
  const configuredTokenId = current.host && parseHost(current.host).origin === s.info.host ? current.tokenId : '';
  return { s, plan: buildPlan(env, answers, { verifyTls: s.info.verifyTls, configured: configStore.isConfigured(), configuredTokenId }) };
}

function buildSetupWizardRoutes({ requireAuth }) {
  const router = express.Router();

  router.get('/api/setup-wizard', requireAuth, (req, res) => {
    const current = configStore.get();
    res.json({ ...session.status(), configured: configStore.isConfigured(), currentHost: current.host, currentVerifyTls: current.verifyTls });
  });

  router.post('/api/setup-wizard/probe', requireAuth, async (req, res) => {
    try {
      session.assertFree(who(req));
      session.assertProbeAllowed(); // any signed-in user may probe: cap how often labber dials out
      res.json(await probeCertificate((req.body || {}).host));
    } catch (err) { fail(res, err); }
  });

  router.post('/api/setup-wizard/login', requireAuth, async (req, res) => {
    const b = req.body || {};
    try {
      session.assertFree(who(req));
      session.assertLoginAllowed();
      const host = parseHost(b.host).origin;
      const connection = { host, verifyTls: b.verifyTls === true, fingerprint: b.verifyTls === true ? undefined : b.fingerprint };
      if (!connection.verifyTls && !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(connection.fingerprint || '')) {
        throw new Error('Confirm the server fingerprint first (certificate checks are off)');
      }
      let client;
      if (b.authType === 'token') {
        if (!b.tokenId || !b.tokenSecret) throw new Error('Admin token ID and secret are both required');
        client = tokenClient({ ...connection, tokenId: b.tokenId, tokenSecret: b.tokenSecret });
        await client.api('GET', '/version').catch((err) => { client.close(); throw err; });
      } else {
        if (!b.username || !b.password) throw new Error('Admin user and password are both required');
        const username = b.username.includes('@') ? b.username : `${b.username}@pam`;
        const login = await loginWithPassword({ ...connection, username, password: b.password });
        if (login.needTfa) {
          session.setPendingTfa(who(req), { ...connection, dispatcher: login.dispatcher, username: login.needTfa.username, challenge: login.needTfa.challenge, password: b.password });
          return res.json({ needTfa: true });
        }
        client = login.client;
      }
      res.json(session.begin(who(req), client, { ...connection, identity: client.identity }));
    } catch (err) {
      if (err.status === 401) session.recordFailure();
      fail(res, err.status === 401 ? Object.assign(new Error('Proxmox refused the admin login (wrong user, password or token)'), { status: 401 }) : err);
    }
  });

  router.post('/api/setup-wizard/tfa', requireAuth, async (req, res) => {
    try {
      session.assertFree(who(req)); // never end someone else's session that started meanwhile
      session.assertLoginAllowed();
      const pending = session.takePendingTfa(who(req));
      const code = String((req.body || {}).code || '').trim();
      const client = await finishTfa({ ...pending, code }).catch((err) => { pending.dispatcher.close().catch(() => {}); throw err; });
      res.json(session.begin(who(req), client, { host: pending.host, verifyTls: pending.verifyTls, fingerprint: pending.fingerprint, identity: client.identity }));
    } catch (err) {
      if (err.status === 401 || err.status === 400) session.recordFailure();
      fail(res, err);
    }
  });

  router.get('/api/setup-wizard/discover', requireAuth, async (req, res) => {
    try {
      const s = session.require(who(req));
      res.json(browserView(await discover(s.client, { node: req.query.node })));
    } catch (err) { fail(res, err); }
  });

  router.post('/api/setup-wizard/plan', requireAuth, async (req, res) => {
    try { res.json((await planFor(req, (req.body || {}).answers)).plan); } catch (err) { fail(res, err); }
  });

  // Read only: compares this Proxmox with labber's saved setup and reports.
  router.post('/api/setup-wizard/verify', requireAuth, async (req, res) => {
    try { res.json(await verifySetup(session.require(who(req)))); } catch (err) { fail(res, err); }
  });

  // Applies only the plan the person reviewed (same digest) and only when
  // they typed the node name, so a stale tab or a misclick can't change PVE.
  router.post('/api/setup-wizard/apply', requireAuth, async (req, res) => {
    const b = req.body || {};
    try {
      const { s, plan } = await planFor(req, b.answers);
      if (!plan.ready) throw Object.assign(new Error('The plan still has blocking checks -- review it again'), { status: 409 });
      if (b.digest !== plan.digest) throw Object.assign(new Error('Proxmox or the answers changed since the plan was shown -- review the new plan'), { status: 409 });
      if (b.confirm !== plan.answers.node) throw new Error(`Type the node name (${plan.answers.node}) to confirm`);
      const outcome = await applyPlan(s.client, plan, { host: s.info.host, verifyTls: s.info.verifyTls, fingerprint: s.info.fingerprint });
      if (outcome.ok) session.end();
      res.status(outcome.ok ? 200 : 500).json({ ...outcome, userid: plan.userid, tokenId: plan.tokenId, storage: plan.storageId, node: plan.answers.node });
    } catch (err) { fail(res, err); }
  });

  router.delete('/api/setup-wizard', requireAuth, (req, res) => {
    try {
      session.assertFree(who(req));
      session.end();
      res.json(session.status());
    } catch (err) { fail(res, err); }
  });

  return router;
}

module.exports = { buildSetupWizardRoutes };
