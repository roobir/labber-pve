// The setup-wizard steps that change Proxmox (apply.js runs them in plan
// order): roles, user, storage, grants, removal of broad grants, the new API
// token, an existing user's console password, and deleting an old token.
// Each change that can be undone pushes [label, undo] onto `undo`; apply.js
// runs those in reverse when a later step fails. Two changes can't be undone
// and are placed late in the plan for that reason (see plan.js): a console
// password (the old one is unknown) and a deleted token (its secret is gone).
const crypto = require('crypto');

const enc = encodeURIComponent;
// PUT /access/acl names the grantee by kind.
const GRANTEE = { user: 'users', group: 'groups', token: 'tokens' };

function aclChange(api, { path, roleid, ugid, kind = 'user', propagate = 1, remove = false }) {
  return api('PUT', '/access/acl', { path, roles: roleid, [GRANTEE[kind] || 'users']: ugid, ...(remove ? { delete: 1 } : { propagate }) });
}

const newPassword = () => crypto.randomBytes(24).toString('base64url');
const tokenPath = (step) => `/access/users/${enc(step.userid)}/token/${enc(step.tokenName)}`;

const STEPS = {
  async role(api, step, state, undo) {
    if (step.action === 'create') {
      await api('POST', '/access/roles', { roleid: step.roleid, privs: step.privs });
      undo.push([`delete role ${step.roleid}`, () => api('DELETE', `/access/roles/${enc(step.roleid)}`)]);
    } else if (step.action === 'update') {
      await api('PUT', `/access/roles/${enc(step.roleid)}`, { privs: step.privs });
      undo.push([`restore role ${step.roleid}`, () => api('PUT', `/access/roles/${enc(step.roleid)}`, { privs: step.previous })]);
    }
  },
  async user(api, step, state, undo) {
    if (step.action !== 'create') return;
    if (step.setPassword) state.password = newPassword();
    await api('POST', '/access/users', { userid: step.userid, password: state.password, enable: 1, comment: 'labber-pve service account (setup wizard)' });
    undo.push([`delete user ${step.userid}`, () => api('DELETE', `/access/users/${enc(step.userid)}`)]);
  },
  async 'storage-create'(api, step, state, undo) {
    await api('POST', '/storage', { storage: step.id, type: 'dir', path: step.path, content: step.content, nodes: step.node, shared: 0, 'create-base-path': 1 });
    undo.push([`remove storage ${step.id} (its folder stays on disk)`, () => api('DELETE', `/storage/${enc(step.id)}`)]);
  },
  async 'storage-content'(api, step, state, undo) {
    await api('PUT', `/storage/${enc(step.id)}`, { content: step.content });
    undo.push([`restore content types of ${step.id}`, () => api('PUT', `/storage/${enc(step.id)}`, { content: step.previous })]);
  },
  async acl(api, step, state, undo) {
    if (step.action === 'keep') return;
    const grant = { path: step.path, roleid: step.roleid, ugid: step.userid };
    await aclChange(api, grant);
    undo.push([`revoke ${step.roleid} on ${step.path}`, () => aclChange(api, { ...grant, remove: true })]);
  },
  async 'acl-remove'(api, step, state, undo) {
    const grant = { path: step.path, roleid: step.roleid, ugid: step.ugid, kind: step.kind, propagate: step.propagate };
    await aclChange(api, { ...grant, remove: true });
    undo.push([`give ${step.ugid} ${step.roleid} on ${step.path} back`, () => aclChange(api, grant)]);
  },
  async token(api, step, state, undo) {
    const created = await api('POST', tokenPath(step), { privsep: 0, comment: 'labber-pve (setup wizard)' });
    state.tokenSecret = created.value;
    undo.push([`delete token ${step.tokenId}`, () => api('DELETE', tokenPath(step))]);
  },
  // PVE 8.2+ wants the acting admin's own password to change another user's;
  // older versions ignore the extra parameter.
  async 'console-password'(api, step, state, undo, client) {
    state.password = newPassword();
    await api('PUT', '/access/password', { userid: step.userid, password: state.password, 'confirmation-password': client.confirmationPassword() });
    // Listed so a later failure reports it instead of implying all is back.
    undo.push([`console password of ${step.userid}`, async () => {
      throw new Error('it was changed and the old one is unknown: set a password in Proxmox and the same in Settings -> Connection');
    }]);
  },
  async 'token-retire'(api, step) {
    await api('DELETE', tokenPath(step));
  },
};

async function runProxmoxStep(client, step, state, undo) {
  const run = STEPS[step.type];
  if (!run) throw new Error(`Unknown wizard step ${step.type}`);
  return run((method, path, params) => client.api(method, path, params), step, state, undo, client);
}

module.exports = { runProxmoxStep, aclChange };
