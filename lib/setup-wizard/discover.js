// Read-only look at the Proxmox environment, with the wizard's admin client:
// version, cluster and nodes, realms, which privileges exist, what the admin
// account may do, existing labber users / roles / ACLs, storages, guests,
// templates, and unapplied network changes. plan.js turns this plus the
// person's answers into checks and steps; nothing here changes anything.
//
// The plan and apply endpoints call discover() again rather than trusting a
// copy from the browser, so checks always run against the live state.

const DISK_KEY = /^(scsi|virtio|sata|ide|efidisk|tpmstate)\d+$/;

// Storages a template's disks live on -- a linked clone must land there too,
// so labber needs space on them (see privileges.js LabberStorageUse).
function diskStorages(config) {
  const found = new Set();
  for (const [key, value] of Object.entries(config || {})) {
    if (!DISK_KEY.test(key) || typeof value !== 'string') continue;
    if (/media=cdrom/.test(value) || value.startsWith('none')) continue;
    const storage = value.split(':')[0];
    if (storage && !storage.startsWith('/')) found.add(storage);
  }
  return [...found];
}

async function optional(promise, fallback) {
  try { return await promise; } catch (e) { return fallback; }
}

function pickNode(nodes, requested) {
  if (requested) return requested;
  const online = nodes.filter((n) => n.status === 'online');
  return online.length === 1 ? online[0].node : '';
}

async function discover(client, { node: requestedNode } = {}) {
  const api = (path, params) => client.api('GET', path, params);
  const [version, nodes, clusterStatus, domains, adminRole, permissions, users, roles, acls, storageConfig] = await Promise.all([
    api('/version'),
    api('/nodes'),
    optional(api('/cluster/status'), []),
    api('/access/domains'),
    api('/access/roles/Administrator'),
    api('/access/permissions', { path: '/' }),
    api('/access/users', { full: 1 }),
    api('/access/roles'),
    api('/access/acl'),
    api('/storage'),
  ]);
  const clusterEntry = (clusterStatus || []).find((e) => e.type === 'cluster');
  const nodeList = (nodes || []).map((n) => ({ node: n.node, status: n.status })).sort((a, b) => a.node.localeCompare(b.node));
  const node = pickNode(nodeList, requestedNode);

  const env = {
    version: { version: version.version, release: version.release },
    nodes: nodeList,
    cluster: clusterEntry ? { name: clusterEntry.name, quorate: !!clusterEntry.quorate, nodes: clusterEntry.nodes } : null,
    node,
    realms: (domains || []).map((d) => d.realm),
    knownPrivileges: Object.keys(adminRole || {}),
    admin: { identity: client.identity, isToken: client.isToken, privileges: Object.keys((permissions || {})['/'] || {}) },
    users: Object.fromEntries((users || []).map((u) => [u.userid, { tokens: (u.tokens || []).map((t) => t.tokenid), enable: u.enable }])),
    roles: Object.fromEntries((roles || []).map((r) => [r.roleid, { privs: r.privs || '', special: !!r.special }])),
    acls: (acls || []).map((a) => ({ path: a.path, type: a.type, ugid: a.ugid, roleid: a.roleid, propagate: a.propagate === undefined ? 1 : Number(a.propagate) })),
    storages: [], guests: [], templates: [], pendingNetworkChanges: false,
  };
  if (!node || !nodeList.some((n) => n.node === node)) return env;

  const [nodeStorages, network, qemu, lxc] = await Promise.all([
    optional(api(`/nodes/${node}/storage`), []),
    optional(client.raw('GET', `/nodes/${node}/network`), {}),
    optional(api(`/nodes/${node}/qemu`), []),
    optional(api(`/nodes/${node}/lxc`), []),
  ]);
  const usage = Object.fromEntries((nodeStorages || []).map((s) => [s.storage, s]));
  env.storages = (storageConfig || [])
    .filter((s) => !s.nodes || s.nodes.split(',').includes(node))
    .map((s) => ({
      storage: s.storage, type: s.type, path: s.path || null, content: s.content || '',
      shared: !!s.shared, active: !!(usage[s.storage] && usage[s.storage].active),
      avail: usage[s.storage] ? usage[s.storage].avail : null, total: usage[s.storage] ? usage[s.storage].total : null,
    }));
  // PVE returns a diff of /etc/network/interfaces.new next to `data` while
  // changes are staged but not applied -- labber's bridge apply would push
  // them live too, so plan.js asks about it.
  env.pendingNetworkChanges = !!(network && network.changes);
  env.guests = [...(qemu || []).map((g) => ({ ...g, type: 'qemu' })), ...(lxc || []).map((g) => ({ ...g, type: 'lxc' }))]
    .map((g) => ({ vmid: Number(g.vmid), name: g.name || '', type: g.type, template: !!g.template }));
  const templateVms = env.guests.filter((g) => g.template && g.type === 'qemu').slice(0, 50);
  env.templates = await Promise.all(templateVms.map(async (t) => ({
    vmid: t.vmid, name: t.name, storages: diskStorages(await optional(api(`/nodes/${node}/qemu/${t.vmid}/config`), {})),
  })));
  return env;
}

module.exports = { discover, diskStorages };
