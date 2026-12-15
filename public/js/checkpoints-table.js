// The list in the Checkpoints window: one section per lab, its checkpoints
// (newest first) and then any other Proxmox snapshots on its VMs, each with a
// tick box for "delete selected" and its own buttons. Pure rendering: what
// the buttons do comes in as callbacks from checkpoints.js.
//
//   CheckpointsTable.render(listEl, labs, { selection, onChange, onRollback, onRetry, onDelete })
// selection: a Set of "<lab>\n<name>" keys, kept by the caller across renders.
window.CheckpointsTable = (function () {
  const { el, button, gb, ago, when, MODES } = window.CheckpointsFormat;
  const key = (lab, name) => `${lab}\n${name}`;

  function tick(selection, lab, name, onChange, disabled) {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = selection.has(key(lab, name));
    box.disabled = disabled;
    box.setAttribute('aria-label', `select ${name}`);
    box.addEventListener('change', () => {
      if (box.checked) selection.add(key(lab, name)); else selection.delete(key(lab, name));
      onChange();
    });
    return box;
  }

  function statusBadge(cp) {
    if (cp.status === 'running') return el('span', 'cp-badge cp-badge-busy', 'in progress');
    if (cp.missing.length) return el('span', 'cp-badge cp-badge-bad', `missing on ${cp.missing.join(', ')}`);
    if (cp.status === 'partial') {
      const failed = cp.nodes.filter((n) => n.status !== 'ok').length;
      return el('span', 'cp-badge cp-badge-bad', `partial: ${failed} of ${cp.nodes.length} failed`);
    }
    return el('span', 'cp-badge cp-badge-ok', `complete · ${cp.nodes.length} nodes`);
  }

  function checkpointRow(entry, cp, opts) {
    const row = el('div', 'cp-row');
    const busy = !!entry.busy;
    const mode = MODES[cp.mode] || { label: cp.mode, hint: '' };
    const name = el('div', 'cp-name');
    name.append(el('b', '', cp.name), el('span', 'dim', ` ${mode.label}`));
    name.title = mode.hint;
    // Proxmox reports the RAM part's size, not how much disk the snapshot holds.
    const holds = cp.backup ? `backup on ${cp.backup.storage}, ${gb(cp.backup.bytes)}${cp.backup.vzMode === 'stop' ? ', shut down first' : ''}`
      : cp.mode === 'exact' && cp.ramBytes ? `disks + RAM (${gb(cp.ramBytes)} RAM)` : 'disks';
    const rolled = cp.rollbacks ? ` · rolled back ${cp.rollbacks}× (last ${ago(cp.lastRollbackAt)})` : '';
    const meta = el('div', 'cp-meta dim', `${ago(cp.createdAt)} · ${when(cp.createdAt)} · ${cp.createdBy} · ${holds}${rolled}`);
    const actions = window.Role.mark(el('div', 'cp-actions'), 'operator');
    const canRollback = cp.status === 'complete' && !cp.missing.length && entry.deployed;
    if (cp.status === 'partial') actions.append(button('retry failed', cp.backup ? 'back up only the nodes that failed' : 'snapshot only the nodes that failed', () => opts.onRetry(entry.lab, cp.name)));
    const rb = button('roll back', canRollback ? 'put every node back to this checkpoint' : 'only a complete checkpoint of a deployed lab can be rolled back to', () => opts.onRollback(entry.lab, cp.name), 'cp-danger');
    rb.disabled = busy || !canRollback;
    const what = cp.backup ? 'archives' : 'snapshots';
    actions.append(rb, button('delete', cp.status === 'partial' ? `discard: delete the ${what} that were taken` : `delete this checkpoint's ${what}`, () => opts.onDelete(entry.lab, [cp.name])));
    for (const b of actions.querySelectorAll('button')) if (busy) b.disabled = true;
    row.append(tick(opts.selection, entry.lab, cp.name, opts.onChange, busy), name, statusBadge(cp), actions, meta);
    if (cp.labChanged) row.append(el('div', 'cp-note dim', 'the lab file changed since this checkpoint: a rollback brings back the old NICs and hardware'));
    for (const n of cp.nodes.filter((x) => x.error)) row.append(el('div', 'cp-note cp-error', `${n.node}: ${n.error}`));
    return row;
  }

  function otherRow(entry, snap, opts) {
    const row = el('div', 'cp-row cp-row-other');
    const name = el('div', 'cp-name');
    name.append(el('b', '', snap.name), el('span', 'dim', snap.withRam ? ' with RAM' : ''));
    name.title = snap.description || 'not taken by labber';
    const actions = window.Role.mark(el('div', 'cp-actions'), 'operator');
    const del = button('delete', 'delete this snapshot from every node that has it', () => opts.onDelete(entry.lab, [snap.name]));
    del.disabled = !!entry.busy;
    actions.append(del);
    row.append(tick(opts.selection, entry.lab, snap.name, opts.onChange, !!entry.busy), name,
      el('span', 'cp-badge', `on ${snap.nodes.join(', ')}`), actions,
      el('div', 'cp-meta dim', snap.takenAt ? `${ago(snap.takenAt)} · ${when(snap.takenAt)} · not a labber checkpoint` : 'not a labber checkpoint'));
    return row;
  }

  function labSection(entry, opts) {
    const section = el('section', 'cp-lab');
    section.style.setProperty('--lab', window.LabColor.labColor(entry.lab));
    const head = el('h3', 'cp-lab-head');
    head.append(el('span', 'lab-swatch'), el('span', '', window.LabColor.labName(entry.lab)));
    if (!entry.deployed) head.append(el('span', 'cp-badge', 'not deployed'));
    if (entry.busy) head.append(el('span', 'cp-badge cp-badge-busy', `${entry.busy} running`));
    if (entry.checkpoints.length > opts.softLimit) head.append(el('span', 'cp-badge cp-badge-bad', `${entry.checkpoints.length} checkpoints -- consider deleting old ones`));
    section.append(head);
    const newest = [...entry.checkpoints].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const cp of newest) section.append(checkpointRow(entry, cp, opts));
    if (entry.other.length) section.append(el('div', 'cp-subhead dim', 'other snapshots on these VMs'));
    for (const snap of entry.other) section.append(otherRow(entry, snap, opts));
    if (!entry.checkpoints.length && !entry.other.length) section.append(el('div', 'cp-empty dim', 'no checkpoints yet'));
    return section;
  }

  function render(listEl, labs, opts) {
    listEl.replaceChildren(...labs.map((entry) => labSection(entry, opts)));
    if (!labs.length) listEl.append(el('div', 'cp-empty dim', 'no deployed labs and no checkpoints'));
  }

  return { render, key };
})();
