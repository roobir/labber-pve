// Dashboard login accounts (lib/user-store.js) and who the browser is signed
// in as. Which role may call which route is lib/access/policy.js: listing and
// adding need operator, changing a role or removing someone needs admin.
// What this file adds on top: an operator may only create operator and
// read-only accounts, and nobody can remove or demote themselves.
const express = require('express');
const userStore = require('../lib/user-store');
const personalTokens = require('../lib/access/personal-tokens');
const { roleOf } = require('../lib/access/session-role');
const { assignableBy, isRole, LABELS } = require('../lib/access/roles');

function buildUsersRoutes({ requireAuth }) {
  const router = express.Router();

  router.get('/api/me', requireAuth, (req, res) => {
    const role = roleOf(req);
    res.json({ username: req.session.username, role, source: req.session.authSource || 'local', fallback: Boolean(req.session.radiusFallback), canAssign: assignableBy(role) });
  });

  router.get('/api/users', requireAuth, (req, res) => {
    res.json(userStore.list());
  });

  router.post('/api/users', requireAuth, async (req, res) => {
    const { username, password, role } = req.body || {};
    const mine = roleOf(req);
    if (!isRole(role)) return res.status(400).json({ error: 'Pick a role: read-only, operator or admin' });
    if (!assignableBy(mine).includes(role)) {
      return res.status(403).json({ error: `Your role (${LABELS[mine]}) can't create ${LABELS[role]} accounts` });
    }
    try {
      const user = await userStore.addUser(username, password, role);
      res.json({ ok: true, ...user });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.put('/api/users/:username', requireAuth, (req, res) => {
    if (req.params.username === req.session.username) {
      return res.status(400).json({ error: "Can't change your own role -- ask another admin" });
    }
    try {
      res.json({ ok: true, ...userStore.setRole(req.params.username, (req.body || {}).role) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Session-aware guard on top of user-store.js's own last-admin guard.
  router.delete('/api/users/:username', requireAuth, (req, res) => {
    if (req.params.username === req.session.username) {
      return res.status(400).json({ error: "Can't remove the account you're currently logged in as" });
    }
    try {
      userStore.removeUser(req.params.username);
      personalTokens.revokeAllFor(req.params.username);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { buildUsersRoutes };
