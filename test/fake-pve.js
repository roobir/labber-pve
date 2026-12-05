// A small in-memory Proxmox VE API over HTTPS for the setup wizard tests:
// ticket and token auth, users / tokens / roles / ACLs / storages, a node with
// guests, and effective permissions computed from the ACLs like PVE does
// (most specific path wins, propagating down). Only the calls the wizard makes.
// The self-signed certificate is made with the openssl CLI; callers skip the
// test when it is missing.
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ALL_PRIVS = ['VM.Allocate', 'VM.Audit', 'VM.Clone', 'VM.Console', 'VM.PowerMgmt', 'VM.Config.CDROM', 'VM.Config.CPU', 'VM.Config.Cloudinit',
  'VM.Config.Disk', 'VM.Config.HWType', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options', 'VM.GuestAgent.Audit', 'VM.Snapshot', 'VM.Snapshot.Rollback', 'VM.Backup', 'Sys.Audit', 'Sys.Modify',
  'SDN.Use', 'Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate', 'Datastore.Audit', 'Permissions.Modify', 'User.Modify', 'Realm.AllocateUser'];

function selfSignedCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-pve-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=pve.test',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };
}

function createFakePve({ failOn = null } = {}) {
  const state = {
    users: { 'root@pam': { password: 'rootpw', tokens: {}, enable: 1 } },
    roles: {},
    acls: [],
    storages: [
      { storage: 'local', type: 'dir', path: '/var/lib/vz', content: 'iso,vztmpl,backup' },
      { storage: 'Storage', type: 'dir', path: '/mnt/pve/Storage', content: 'images,backup' },
      { storage: 'local-lvm', type: 'lvmthin', content: 'images,rootdir' },
    ],
    pendingNetwork: false,
    guests: [{ vmid: 105, name: 'tpl-f5', template: 1, config: { scsi0: 'local-lvm:base-105-disk-0,size=80G', ide2: 'none,media=cdrom' } }],
    calls: [],
  };
  const tickets = new Map();
  const data = (res, value, extra) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: value, ...extra })); };
  const error = (res, status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: null, message })); };

  function who(req) {
    const tok = /^PVEAPIToken=(.+?)!(.+?)=(.+)$/.exec(req.headers.authorization || '');
    if (tok) return state.users[tok[1]] && state.users[tok[1]].tokens[tok[2]] === tok[3] ? tok[1] : null;
    const cookie = /PVEAuthCookie=([^;]+)/.exec(req.headers.cookie || '');
    return cookie ? tickets.get(cookie[1]) || null : null;
  }

  const privsOf = (roleids) => Object.fromEntries(roleids.flatMap((r) => (state.roles[r] || '').split(',').filter(Boolean)).map((p) => [p, 1]));

  // With ?path=: the effective privileges there, as PVE computes them -- the
  // most specific of the user's grants on that path or a parent wins.
  function permissions(userid, path) {
    if (userid === 'root@pam') return { [path || '/']: Object.fromEntries(ALL_PRIVS.map((p) => [p, 1])) };
    if (path) {
      const applies = state.acls.filter((a) => a.ugid === userid && (a.path === path || (a.propagate !== 0 && (a.path === '/' || path.startsWith(`${a.path}/`)))));
      const depth = Math.max(-1, ...applies.map((a) => a.path.length));
      return { [path]: privsOf(applies.filter((a) => a.path.length === depth).map((a) => a.roleid)) };
    }
    const out = {};
    for (const acl of state.acls.filter((a) => a.ugid === userid)) {
      out[acl.path] = Object.fromEntries((state.roles[acl.roleid] || '').split(',').filter(Boolean).map((p) => [p, 1]));
    }
    return out;
  }

  function handle(req, res, p, params) {
    const key = `${req.method} ${p}`;
    if (p === '/access/ticket' && req.method === 'POST') {
      const u = state.users[params.username];
      if (!u || u.password !== params.password) return error(res, 401, 'authentication failure');
      const ticket = `PVE:${params.username}:${Math.random().toString(16).slice(2)}`;
      tickets.set(ticket, params.username);
      return data(res, { ticket, CSRFPreventionToken: 'csrf', username: params.username });
    }
    const userid = who(req);
    if (!userid) return error(res, 401, 'no ticket');
    if (req.method !== 'GET' && req.headers.cookie && req.headers.csrfpreventiontoken !== 'csrf') return error(res, 401, 'csrf');
    state.calls.push(key);
    if (failOn && key.startsWith(failOn.call) && failOn.after-- === 0) return error(res, 500, 'injected failure'); // once
    let m;
    if (key === 'GET /version') return data(res, { version: '9.2.1', release: '9.2' });
    if (key === 'GET /nodes') return data(res, [{ node: 'pve1', status: 'online' }]);
    if (key === 'GET /cluster/status') return data(res, [{ type: 'node', name: 'pve1' }]);
    if (key === 'GET /access/domains') return data(res, [{ realm: 'pam' }, { realm: 'pve' }]);
    if (key === 'GET /access/roles/Administrator') return data(res, Object.fromEntries(ALL_PRIVS.map((x) => [x, 1])));
    if (key === 'GET /access/permissions') return data(res, permissions(userid, params.path));
    if (key === 'GET /access/users') return data(res, Object.entries(state.users).map(([id, u]) => ({ userid: id, enable: u.enable, tokens: Object.keys(u.tokens).map((t) => ({ tokenid: t })) })));
    if (key === 'POST /access/users') { state.users[params.userid] = { password: params.password, tokens: {}, enable: 1 }; return data(res, null); }
    if ((m = /^DELETE \/access\/users\/([^/]+)$/.exec(key))) { delete state.users[decodeURIComponent(m[1])]; state.acls = state.acls.filter((a) => a.ugid !== decodeURIComponent(m[1])); return data(res, null); }
    if (key === 'PUT /access/password') { state.users[params.userid].password = params.password; return data(res, null); }
    if ((m = /^(POST|DELETE) \/access\/users\/([^/]+)\/token\/([^/]+)$/.exec(key))) {
      const u = state.users[decodeURIComponent(m[2])];
      if (m[1] === 'DELETE') { delete u.tokens[m[3]]; return data(res, null); }
      u.tokens[m[3]] = `secret-${Math.random().toString(16).slice(2)}`;
      return data(res, { value: u.tokens[m[3]], 'full-tokenid': `${decodeURIComponent(m[2])}!${m[3]}` });
    }
    if (key === 'GET /access/roles') return data(res, Object.entries(state.roles).map(([roleid, privs]) => ({ roleid, privs })));
    if (key === 'POST /access/roles') { state.roles[params.roleid] = params.privs; return data(res, null); }
    if ((m = /^(PUT|DELETE) \/access\/roles\/(.+)$/.exec(key))) { if (m[1] === 'PUT') state.roles[m[2]] = params.privs; else delete state.roles[m[2]]; return data(res, null); }
    if (key === 'GET /access/acl') return data(res, state.acls);
    if (key === 'PUT /access/acl') {
      const ugid = params.users || params.tokens;
      state.acls = state.acls.filter((a) => !(a.path === params.path && a.ugid === ugid && a.roleid === params.roles));
      if (!params.delete) state.acls.push({ path: params.path, ugid, roleid: params.roles, type: params.tokens ? 'token' : 'user', propagate: Number(params.propagate ?? 1) });
      return data(res, null);
    }
    if (key === 'GET /storage') return data(res, state.storages);
    if (key === 'POST /storage') { state.storages.push({ storage: params.storage, type: params.type, path: params.path, content: params.content, nodes: params.nodes }); return data(res, null); }
    if ((m = /^(PUT|DELETE) \/storage\/(.+)$/.exec(key))) {
      if (m[1] === 'DELETE') state.storages = state.storages.filter((s) => s.storage !== m[2]);
      else state.storages.find((s) => s.storage === m[2]).content = params.content;
      return data(res, null);
    }
    if (key === 'GET /nodes/pve1/storage') return data(res, state.storages.map((s) => ({ storage: s.storage, active: 1, avail: 500 * 1024 ** 3, total: 900 * 1024 ** 3 })));
    if (key === 'GET /nodes/pve1/network') return data(res, [], state.pendingNetwork ? { changes: '--- a\n+++ b' } : {});
    if (key === 'GET /nodes/pve1/qemu') return data(res, state.guests.map(({ config, ...g }) => g));
    if (key === 'GET /nodes/pve1/lxc') return data(res, []);
    if ((m = /^GET \/nodes\/pve1\/qemu\/(\d+)\/config$/.exec(key))) return data(res, state.guests.find((g) => g.vmid === Number(m[1])).config);
    return error(res, 501, `fake-pve: ${key} not implemented`);
  }

  const server = https.createServer(selfSignedCert(), (req, res) => {
    const url = new URL(req.url, 'https://x');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const params = Object.fromEntries(req.method === 'GET' || req.method === 'DELETE' ? url.searchParams : new URLSearchParams(body));
      handle(req, res, url.pathname.replace(/^\/api2\/json/, ''), params);
    });
  });
  return {
    state,
    listen: (port = 0) => new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(`https://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

module.exports = { createFakePve, selfSignedCert };
