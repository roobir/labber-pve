// Turns the discovered environment (discover.js) and the person's answers
// into the wizard's dry run: the checks (plan-checks.js) and the exact list of
// changes apply.js would make, each marked create / update / keep. Pure, so
// what the person reviews is exactly what apply.js runs -- apply rebuilds this
// plan from a fresh discovery and refuses if it no longer matches.

const crypto = require('crypto');
const { ROLES, resolveRole, aclPlan } = require('./privileges');
const { runChecks, NEEDED_CONTENT, FILE_STORAGE_TYPES } = require('./plan-checks');
const { broadGrants, tokenPlan } = require('./plan-access');

function storagePlan(env, a) {
  const s = a.storage || {};
  if (s.mode === 'create') {
    const parent = env.storages.find((x) => x.storage === s.parent);
    if (!parent || !parent.path) return { id: s.id, steps: [] };
    const path = `${parent.path.replace(/\/+$/, '')}/${s.subfolder}`;
    return { id: s.id, steps: [{ type: 'storage-create', id: s.id, path, content: NEEDED_CONTENT.join(','), node: a.node, summary: `create directory storage ${s.id} at ${path} (node ${a.node})` }] };
  }
  const existing = env.storages.find((x) => x.storage === s.id);
  if (!existing || !a.addContentTypes) return { id: s.id, steps: [] };
  const current = existing.content.split(',').filter(Boolean);
  const wanted = NEEDED_CONTENT.filter((c) => c === 'images' || FILE_STORAGE_TYPES.has(existing.type));
  const next = [...new Set([...current, ...wanted])];
  if (next.length === current.length) return { id: s.id, steps: [] };
  return { id: s.id, steps: [{ type: 'storage-content', id: s.id, content: next.join(','), previous: existing.content, summary: `allow ${next.filter((c) => !current.includes(c)).join(', ')} on storage ${s.id}` }] };
}

function roleSteps(env, roleIds) {
  return roleIds.map((roleid) => {
    const { privs, missing } = resolveRole(roleid, env.knownPrivileges);
    const existing = env.roles[roleid];
    const same = existing && existing.privs.split(',').sort().join(',') === privs.split(',').sort().join(',');
    const action = !existing ? 'create' : same ? 'keep' : 'update';
    return {
      type: 'role', roleid, privs, action, previous: existing ? existing.privs : null, missing,
      summary: `${action} role ${roleid} (${ROLES[roleid].purpose}): ${privs.split(',').join(', ')}`,
    };
  });
}

// Answers the plan was built from, normalised -- also what apply compares
// to make sure the person confirmed this exact plan.
function normalise(answers) {
  const a = answers || {};
  return {
    node: String(a.node || ''),
    userName: String(a.userName || 'labber-pve').trim(),
    tokenName: String(a.tokenName || 'labber').trim(),
    rotateToken: !!a.rotateToken,
    consoleAccess: a.consoleAccess === 'keep' ? 'keep' : 'labber-user',
    storage: a.storage && a.storage.mode === 'create'
      ? { mode: 'create', id: String(a.storage.id || '').trim(), parent: String(a.storage.parent || ''), subfolder: String(a.storage.subfolder || '').trim() }
      : { mode: 'existing', id: String((a.storage && a.storage.id) || '') },
    addContentTypes: !!a.addContentTypes,
    templateStorages: Array.isArray(a.templateStorages) ? [...new Set(a.templateStorages.map(String))].sort() : [],
    allowStorageCreate: !!a.allowStorageCreate,
    acknowledgePendingNetwork: !!a.acknowledgePendingNetwork,
    removeBroadGrants: !!a.removeBroadGrants,
    replaceConnection: !!a.replaceConnection,
    templateVmidStart: Number(a.templateVmidStart || 100),
    templateVmidEnd: Number(a.templateVmidEnd || 299),
  };
}

// The account half of the plan, in the order that keeps a failed run from
// breaking what labber uses today: the new token is created and verified
// before an existing user's console password changes, and the old token is
// deleted only after the new settings are saved (apply.js never undoes a
// step after `save`).
function accountSteps(env, a, ctx, { userid, storage, acls }) {
  const user = env.users[userid];
  const setPassword = a.consoleAccess === 'labber-user';
  const hasAcl = (path, roleid) => env.acls.some((x) => x.path === path && x.ugid === userid && x.type === 'user' && x.roleid === roleid);
  const token = tokenPlan(env, a, ctx, userid);
  const removals = a.removeBroadGrants ? broadGrants(env, userid) : [];
  return [
    { type: 'user', userid, action: user ? 'keep' : 'create', setPassword: setPassword && !user, summary: `${user ? 'reuse' : 'create'} user ${userid}${setPassword && !user ? ' with a random password (console access)' : ''}` },
    ...storage.steps,
    ...acls.map((x) => ({ type: 'acl', path: x.path, roleid: x.role, userid, action: hasAcl(x.path, x.role) ? 'keep' : 'create', summary: `grant ${x.role} on ${x.path} to ${userid}` })),
    ...removals.map((g) => ({ type: 'acl-remove', path: g.path, roleid: g.roleid, ugid: g.ugid, kind: g.type, propagate: g.propagate, summary: `remove ${g.roleid} on / from ${g.ugid}` })),
    { type: 'token', userid, tokenName: token.name, tokenId: token.tokenId, action: 'create', summary: `create API token ${token.tokenId} (inherits the user's permissions)` },
    { type: 'verify-token', summary: 'sign in with the new token and check its effective permissions' },
    ...(setPassword && user ? [{ type: 'console-password', userid, summary: `set a new random password on ${userid} (console access)` }] : []),
    ...(setPassword ? [{ type: 'verify-console', summary: 'sign in with the console password' }] : []),
    { type: 'save', summary: `save host, node ${a.node}, token, ${setPassword ? 'console account, ' : ''}disk storage ${storage.id}, template VMIDs ${a.templateVmidStart}-${a.templateVmidEnd}${ctx.verifyTls ? '' : ' and the certificate fingerprint'} in labber` },
    ...token.retire.map((name) => ({ type: 'token-retire', userid, tokenName: name, tokenId: `${userid}!${name}`, summary: `delete the old token ${userid}!${name} (labber no longer uses it)` })),
  ];
}

function buildPlan(env, rawAnswers, ctx) {
  const a = normalise(rawAnswers);
  const checks = runChecks(env, a, ctx);
  for (const id of a.templateStorages) {
    if (!env.storages.some((s) => s.storage === id)) checks.push({ level: 'block', id: 'template-storage', message: `Template storage "${id}" is not on ${a.node}`, question: 'templateStorages' });
  }
  const blocked = checks.some((c) => c.level === 'block');
  const userid = `${a.userName}@pve`;
  const storage = storagePlan(env, a);
  const acls = aclPlan({ node: a.node, storage: storage.id, templateStorages: a.templateStorages, allowStorageCreate: a.allowStorageCreate, knownPrivileges: env.knownPrivileges });
  const roles = roleSteps(env, [...new Set(acls.map((x) => x.role))]);
  for (const r of roles) if (r.missing.length) checks.push({ level: 'info', id: 'privileges', message: `${r.roleid}: this Proxmox has no ${r.missing.join(', ')} (not needed here)` });

  const steps = [
    ...roles,
    ...accountSteps(env, a, ctx, { userid, storage, acls }),
  ];
  // Fingerprint of what the person reviewed; apply must see the same one.
  const digest = crypto.createHash('sha256').update(JSON.stringify({ a, steps: steps.map((s) => s.summary + (s.action || '')) })).digest('hex').slice(0, 16);
  const { tokenId } = steps.find((x) => x.type === 'token');
  return { answers: a, checks, steps, ready: !blocked, userid, tokenId, storageId: storage.id, digest };
}

module.exports = { buildPlan, normalise };
