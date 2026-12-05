// Setup-wizard verify mode: turns the discovered environment (discover.js),
// labber's saved connection and the live sign-ins (verify-live.js) into a
// report of sections with ok / warn / fail / info lines, plus totals. Pure.
//
// The environment checks are the wizard's own (plan-checks.js), run with the
// saved settings as answers, so a setup is judged by the same rules it was
// made with. Only the checks that describe Proxmox are kept; the ones about
// applying (admin rights, replacing the connection, rotating the token) do
// not apply to a check that changes nothing.
//
// The verdict is about whether labber works, judged by the token's effective
// permissions. When they cover everything, roles and grants that differ from
// the wizard's scoped layout are shown as warnings, not failures: a working
// setup made another way is not broken.

const { parseHost } = require('./tls-probe');
const { normalise } = require('./plan');
const { runChecks } = require('./plan-checks');
const { expectedSetup, accountChecks, roleChecks, grantChecks, permissionGaps } = require('./verify-expected');
const { configuredTemplates, templateChecks } = require('./verify-templates');

const LEVEL = { block: 'fail', warn: 'warn', info: 'info', ok: 'ok' };
const ENVIRONMENT_CHECKS = new Set(['node', 'cluster', 'version', 'network', 'storage', 'storage-content', 'space', 'vmid', 'old-grant']);

function section(title) {
  const checks = [];
  return { title, checks, add: (level, id, message) => { checks.push({ level, id, message }); } };
}

function environmentSection(env, config, expected) {
  const s = section('This Proxmox');
  const answers = normalise({
    node: config.node, userName: expected.userid.replace(/@pve$/, ''), tokenName: expected.tokenName,
    storage: { mode: 'existing', id: config.diskStorage }, templateStorages: expected.templateStorages,
    templateVmidStart: config.templateVmidStart, templateVmidEnd: config.templateVmidEnd,
  });
  for (const c of runChecks(env, answers, { verifyTls: config.verifyTls, configured: false })) {
    if (!ENVIRONMENT_CHECKS.has(c.id)) continue;
    // The wizard's question wording ("Allow them on it?") becomes advice.
    // Unapplied network changes are a risk for the next bridge, not a fault.
    const level = c.id === 'network' ? 'warn' : LEVEL[c.level];
    s.add(level, c.id, c.message.replace(/ Allow them on it\?.*$/, ' The wizard can add them.'));
  }
  return s;
}

// gaps / optionalGaps: null when the token could not sign in.
function liveSection(config, expected, live, gaps, optionalGaps) {
  const s = section('Labber\'s own sign-in');
  if (!live.token.ok) s.add('fail', 'token-login', `The saved token can't sign in: ${live.token.error}`);
  else {
    s.add('ok', 'token-login', `The saved token signs in to ${config.host}`);
    if (gaps.length) s.add('fail', 'token-access', `The token's effective permissions lack ${gaps.join('; ')}`);
    else if (expected.acls.length) s.add('ok', 'token-access', 'The token holds every permission labber needs');
    if (optionalGaps.length) s.add('warn', 'token-optional', `Optional features are off: the token lacks ${optionalGaps.join('; ')} -- run the wizard to add them`);
  }
  if (live.console.skipped) s.add('info', 'console-login', 'No console account saved, nothing to sign in with');
  else if (live.console.ok) s.add('ok', 'console-login', `The console account ${config.pveUsername} signs in`);
  else s.add('fail', 'console-login', `The console account can't sign in: ${live.console.error}`);
  return s;
}

function connectionSection(config, sessionHost) {
  const s = section('Connection saved in labber');
  let savedHost;
  try { savedHost = parseHost(config.host).origin; } catch (err) {
    s.add('fail', 'host', `The saved host ${config.host} can't be verified here: ${err.message}`);
    return s;
  }
  if (savedHost !== sessionHost) {
    s.add('fail', 'host', `Labber uses ${savedHost}, but the wizard is signed in to ${sessionHost}. Sign in to ${savedHost} to verify it.`);
    return s;
  }
  s.add('ok', 'host', `Labber uses ${config.host}, node ${config.node}, disk storage ${config.diskStorage || '(none)'}`);
  if (config.verifyTls) s.add('ok', 'tls', 'Certificate checked against trusted CAs');
  else if (config.tlsFingerprint) s.add('ok', 'tls', `Certificate pinned to ${config.tlsFingerprint}`);
  else s.add('warn', 'tls', 'Certificate checks are off and no fingerprint is pinned: run the setup wizard to pin the certificate');
  return s;
}

// Labber works through other grants: what differs from the wizard's layout is
// a warning. A missing disk storage stays a failure -- labber needs one.
function soften(s) {
  const softened = s.checks.filter((c) => c.level === 'fail' && c.id !== 'storage');
  if (!softened.length) return;
  for (const c of softened) c.level = 'warn';
  s.checks.unshift({ level: 'info', id: 'works', message: 'Labber\'s token has every permission it needs through other grants, so labber works. The lines below only show where this setup differs from the scoped one the wizard creates.' });
}

function totals(sections) {
  const count = { ok: 0, warn: 0, fail: 0, info: 0 };
  for (const s of sections) for (const c of s.checks) count[c.level] += 1;
  return { ...count, status: count.fail ? 'fail' : count.warn ? 'warn' : 'ok' };
}

// env and live are null when there is nothing to compare (not configured, or
// signed in to another Proxmox than the one labber uses).
function buildReport({ env, config, live, sessionHost, configured, checkedAt = new Date().toISOString() }) {
  const sections = [];
  if (!configured) {
    const s = section('Connection saved in labber');
    s.add('fail', 'configured', 'Labber has no Proxmox connection yet, so there is nothing to verify -- answer the questions below to set it up');
    sections.push(s);
  } else {
    const connection = connectionSection(config, sessionHost);
    sections.push(connection);
    if (env && live && !connection.checks.some((c) => c.level === 'fail')) {
      const expected = expectedSetup(env, config);
      const account = section('Labber account');
      accountChecks(env, config, expected, account.add);
      const roles = section('Roles');
      roleChecks(env, expected, roles.add);
      const grants = section('Grants');
      grantChecks(env, config, expected, grants.add);
      const gaps = live.token.ok ? permissionGaps(live.token.perms, env, expected) : null;
      const optionalGaps = live.token.ok ? permissionGaps(live.token.perms, env, expected, { optional: true }) : null;
      if (gaps && !gaps.length && expected.acls.length) [roles, grants].forEach(soften);
      const templates = section('Golden templates');
      templateChecks(configuredTemplates(env, config), env, live.token.ok ? live.token.perms : null, templates.add);
      sections.push(environmentSection(env, config, expected), account, roles, grants, templates, liveSection(config, expected, live, gaps, optionalGaps));
    }
  }
  return { checkedAt, sections: sections.map(({ title, checks }) => ({ title, checks })), totals: totals(sections) };
}

module.exports = { buildReport };
