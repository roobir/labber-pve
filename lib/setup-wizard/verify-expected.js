// Setup-wizard verify mode, the comparison half: from labber's saved
// connection (config-store) it works out the user, token, roles and grants the
// wizard sets up, and checks each one against the discovered environment
// (discover.js) and against the token's effective permissions. Pure, so it is
// unit tested without a Proxmox; verify-report.js puts the report together.
//
// The roles and grants come from the same catalogue the wizard applies
// (privileges.js), so "verify" and "apply" can never disagree about what a
// correct setup looks like.

const { resolveRole, aclPlan, OPTIONAL_PRIVILEGES } = require('./privileges');
const { broadGrants } = require('./plan-access');

// What labber's saved settings say the setup should be. Optional parts the
// wizard asks about (template storages, storage admin) are read back from the
// grants that exist, since labber does not store those answers.
function expectedSetup(env, config) {
  const [userid = '', tokenName = ''] = String(config.tokenId || '').split('!');
  const own = (acl) => acl.ugid === userid && acl.type !== 'token';
  const templateStorages = env.acls.filter((a) => own(a) && a.roleid === 'LabberStorageUse').map((a) => a.path.replace(/^\/storage\//, ''));
  const allowStorageCreate = env.acls.some((a) => own(a) && a.path === '/storage' && a.roleid === 'LabberStorageAdmin');
  const acls = config.diskStorage
    ? aclPlan({ node: config.node, storage: config.diskStorage, templateStorages, allowStorageCreate, knownPrivileges: env.knownPrivileges })
    : [];
  return { userid, tokenName, templateStorages, acls };
}

function accountChecks(env, config, expected, add) {
  const { userid, tokenName } = expected;
  if (!userid || !tokenName) return add('fail', 'token', 'Labber has no API token saved -- run the setup wizard');
  const user = env.users[userid];
  if (!user) return add('fail', 'user', `${userid}, the account labber's token belongs to, is not in this Proxmox`);
  if (user.enable === 0) add('fail', 'user', `${userid} is disabled in Proxmox, so its token is refused`);
  else add('ok', 'user', `${userid} exists and is enabled`);
  if (user.tokens.includes(tokenName)) add('ok', 'token', `API token ${config.tokenId} exists`);
  else add('fail', 'token', `API token ${config.tokenId} no longer exists in Proxmox -- run the setup wizard to get a new one`);
  const others = user.tokens.filter((t) => t !== tokenName);
  if (others.length) add('info', 'token', `${userid} also has ${others.map((t) => `${userid}!${t}`).join(', ')}; labber does not use them -- delete them if nothing else does`);
  const broad = broadGrants(env, userid);
  if (broad.length) {
    add('warn', 'broad-grant', `${broad.map((g) => `${g.roleid} for ${g.ugid}`).join(', ')} on /: the token inherits it, so labber is not limited to its roles. The wizard can remove it (tick "remove").`);
  }
  if (!config.pveUsername) add('info', 'console', 'No console account is saved, so consoles and runbook console steps cannot sign in');
  else if (config.pveUsername !== userid) add('info', 'console', `Consoles sign in as ${config.pveUsername}, not as ${userid}`);
}

function roleChecks(env, expected, add) {
  for (const roleid of [...new Set(expected.acls.map((a) => a.role))]) {
    const wanted = resolveRole(roleid, env.knownPrivileges).privs.split(',').filter(Boolean);
    const existing = env.roles[roleid];
    if (!existing) { add('fail', 'role', `Role ${roleid} is missing`); continue; }
    const has = existing.privs.split(',').filter(Boolean);
    const lacking = wanted.filter((p) => !has.includes(p));
    const extra = has.filter((p) => !wanted.includes(p));
    const required = lacking.filter((p) => !OPTIONAL_PRIVILEGES[p]);
    const optional = lacking.filter((p) => OPTIONAL_PRIVILEGES[p]);
    if (required.length) add('fail', 'role', `Role ${roleid} lacks ${required.join(', ')}`);
    if (optional.length) add('warn', 'role', `Role ${roleid} lacks ${optional.join(', ')}, which ${featuresOf(optional)} need${optional.length > 1 ? '' : 's'} -- the wizard can add ${optional.length > 1 ? 'them' : 'it'}`);
    if (extra.length) add('warn', 'role', `Role ${roleid} has more than labber needs: ${extra.join(', ')}`);
    if (!lacking.length && !extra.length) add('ok', 'role', `Role ${roleid} matches`);
  }
}

function grantChecks(env, config, expected, add) {
  if (!config.diskStorage) return add('fail', 'storage', 'No disk storage is saved in labber, so its storage grants cannot be checked -- run the setup wizard');
  for (const { path, role } of expected.acls) {
    const found = env.acls.some((a) => a.path === path && a.roleid === role && a.ugid === expected.userid && a.type !== 'token');
    if (found) add('ok', 'grant', `${role} on ${path}`);
    else add('fail', 'grant', `${role} on ${path} is not granted to ${expected.userid}`);
  }
}

function featuresOf(privileges) {
  return [...new Set(privileges.map((p) => OPTIONAL_PRIVILEGES[p]))].join(' and ');
}

// perms: the token's effective permissions per path ({ path: { priv: 1 } },
// one `?path=` answer each, verify-live.js), so inherited grants count.
// optional: false -> what labber needs to work; true -> what only an
// optional feature (OPTIONAL_PRIVILEGES) needs.
function permissionGaps(perms, env, expected, { optional = false } = {}) {
  const gaps = [];
  for (const { path, role } of expected.acls) {
    const privs = resolveRole(role, env.knownPrivileges).privs.split(',').filter(Boolean)
      .filter((p) => !!OPTIONAL_PRIVILEGES[p] === optional);
    const lacking = privs.filter((p) => !(perms[path] && perms[path][p]));
    if (lacking.length) gaps.push(`${lacking.join(', ')} on ${path}${optional ? ` (${featuresOf(lacking)})` : ''}`);
  }
  return gaps;
}

module.exports = { expectedSetup, accountChecks, roleChecks, grantChecks, permissionGaps };
