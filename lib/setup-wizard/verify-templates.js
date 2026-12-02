// Setup-wizard verify mode: the golden templates labber is set up to use
// (Settings / the templates window: each kind's default and its named
// versions), checked against the discovered node (discover.js) and the
// token's effective permissions (verify-live.js). Only these templates count:
// other templates on a shared Proxmox are none of labber's business. Pure.

// -> [{ vmid, labels, name, exists, isTemplate, storages }]
function configuredTemplates(env, config) {
  const uses = new Map(); // vmid -> labels that point at it
  const note = (vmid, label) => {
    const id = Number(vmid);
    if (!Number.isInteger(id) || id <= 0) return;
    if (!uses.has(id)) uses.set(id, new Set());
    uses.get(id).add(label);
  };
  for (const [kind, vmid] of Object.entries(config.templates || {})) note(vmid, `${kind} default`);
  for (const [kind, versions] of Object.entries(config.templateVersions || {})) {
    for (const [label, vmid] of Object.entries(versions || {})) note(vmid, `${kind} ${label}`);
  }
  return [...uses].sort((a, b) => a[0] - b[0]).map(([vmid, labels]) => {
    const guest = env.guests.find((g) => g.vmid === vmid && g.type === 'qemu');
    const details = env.templates.find((t) => t.vmid === vmid);
    return { vmid, labels: [...labels], name: guest ? guest.name : '', exists: !!guest, isTemplate: !!(guest && guest.template), storages: details ? details.storages : [] };
  });
}

// Storage paths whose effective permissions verify-live.js should fetch.
const templateStoragePaths = (templates) => templates.flatMap((t) => t.storages.map((s) => `/storage/${s}`));

// perms: the token's effective permissions per path, or null when the token
// could not sign in (then storage access can't be judged).
function templateChecks(templates, env, perms, add) {
  if (!templates.length) return add('info', 'templates', 'No golden templates are set up yet (templates window), so there is nothing to check');
  for (const t of templates) {
    const what = `Template ${t.vmid}${t.name ? ` ${t.name}` : ''} (${t.labels.join(', ')})`;
    if (!t.exists) { add('fail', 'template', `${what} is not on node ${env.node}: labs that use it can't deploy`); continue; }
    if (!t.isTemplate) { add('fail', 'template', `${what} is a VM, not a template: linked clones of it fail`); continue; }
    if (!perms) { add('info', 'template', `${what} is a template; storage access not checked (the token can't sign in)`); continue; }
    const lacking = t.storages.filter((s) => !(perms[`/storage/${s}`] || {})['Datastore.AllocateSpace']);
    if (lacking.length) add('fail', 'template', `${what} lives on ${lacking.join(', ')}, where labber's token can't allocate space: linked clones of it fail. Pick that storage under "template storages" in the wizard.`);
    else add('ok', 'template', `${what}`);
  }
}

module.exports = { configuredTemplates, templateStoragePaths, templateChecks };
