// Proxmox tags for lab VMs: every clone carries `labber` plus `lab-<name>`, so
// the Proxmox UI can colour and filter a lab's VMs (Datacenter -> Options ->
// Tag Style) instead of leaving them as a scatter of random vmids. Tags the
// VM already has (copied from its template, or added by hand) are kept; only
// a stale `lab-*` tag from another lab name is replaced. Used by node-ops.js
// at clone time and by reconcile-node.js on update, so labs deployed before
// tags existed pick them up on their next update.
const BASE_TAG = 'labber';
const LAB_PREFIX = 'lab-';

// PVE tag syntax: starts with [a-z0-9_], then [a-z0-9_+.-]; compared
// case-insensitively, so lowercase everything up front.
function toTag(raw) {
  const tag = String(raw).toLowerCase().replace(/[^a-z0-9_+.-]+/g, '-').replace(/-{2,}/g, '-')
    .replace(/^[^a-z0-9_]+|-+$/g, '');
  return tag || 'unnamed';
}

function labTag(labName) {
  return toTag(`${LAB_PREFIX}${labName}`);
}

// PVE returns tags ';'-separated, but also accepts ',' and spaces on input.
function parseTags(value) {
  return String(value || '').split(/[;,\s]+/).filter(Boolean).map((t) => t.toLowerCase());
}

function desiredTags(currentValue, labName) {
  const own = labTag(labName);
  const kept = parseTags(currentValue).filter((t) => t !== BASE_TAG && !t.startsWith(LAB_PREFIX));
  return [...new Set([BASE_TAG, own, ...kept])].sort().join(';');
}

// True when the VM already has exactly the tags it should (order ignored).
function tagsMatch(currentValue, labName) {
  const have = parseTags(currentValue).sort().join(';');
  return have === desiredTags(currentValue, labName);
}

module.exports = { desiredTags, tagsMatch, labTag, parseTags };
