// The two panels that open above the Checkpoints list before anything
// changes: "new checkpoint" (name + mode, then the server's preflight: per
// node state, RAM to save, free space, blockers and warnings; a backup adds
// the storage and how, checkpoints-backup-form.js) and "roll back"
// (what the rollback will do, and an explicit confirm). The go button stays
// disabled while the preflight reports a blocker.
//
//   CheckpointsForms.showNew(panelEl, lab, onGo(options))
//   CheckpointsForms.showRollback(panelEl, lab, name, onGo())
window.CheckpointsForms = (function () {
  const { el, button, gb, MODES } = window.CheckpointsFormat;

  function close(panelEl) {
    panelEl.classList.add('hidden');
    panelEl.replaceChildren();
  }

  function issues(check) {
    const box = el('div', 'cp-issues');
    for (const b of check.blockers || []) box.append(el('div', 'cp-error', `blocked: ${b}`));
    for (const w of check.warnings || []) box.append(el('div', 'cp-warn', `warning: ${w}`));
    return box;
  }

  function nodeTable(nodes, mode) {
    const table = el('div', 'cp-nodes');
    for (const n of nodes) {
      const ram = mode === 'exact' && n.running ? `RAM ${(n.memoryMb / 1024).toFixed(1)} GB` : '';
      const skipped = n.excluded && n.excluded.length ? ` · not backed up: ${n.excluded.join(', ')}` : '';
      const line = el('div', n.problems.length ? 'cp-error' : '', `${n.node} · ${n.kind || ''} · ${n.running ? 'running' : 'stopped'}${ram ? ` · ${ram}` : ''}${skipped}`);
      table.append(line);
    }
    return table;
  }

  async function fetchJson(url) {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    return body;
  }

  // Date and local time, so a second checkpoint on the same day gets its own
  // name: cp-2026-12-05-1432.
  function defaultName() {
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    return `cp-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  }

  function showNew(panelEl, lab, onGo) {
    panelEl.classList.remove('hidden');
    const name = el('input', 'cp-input');
    Object.assign(name, { placeholder: 'e.g. pre-upgrade', maxLength: 40, value: defaultName() });
    name.setAttribute('aria-label', 'checkpoint name');
    const modes = el('div', 'cp-modes');
    for (const [id, m] of Object.entries(MODES)) {
      const label = el('label', 'cp-mode');
      const radio = Object.assign(el('input'), { type: 'radio', name: 'cp-mode', value: id, checked: id === 'exact' });
      label.append(radio, el('b', '', ` ${m.label}${id === 'exact' ? ' (recommended)' : ''}`), el('span', 'dim', ` -- ${m.hint}`));
      modes.append(label);
    }
    const result = el('div', 'cp-check dim', 'checking...');
    const modeOf = () => (modes.querySelector('input:checked') || {}).value;
    const extra = window.CheckpointsBackupForm.create(() => check());
    const options = () => ({ name: name.value.trim(), mode: modeOf(), ...(modeOf() === 'backup' ? extra.values() : {}) });
    const go = button('take checkpoint', 'snapshot (or back up) every node of the lab', () => onGo(options()), 'cp-primary');
    go.disabled = true;

    let seq = 0;
    async function check() {
      const mine = ++seq;
      go.disabled = true;
      result.replaceChildren(el('span', 'dim', 'checking...'));
      extra.show(modeOf() === 'backup');
      try {
        const q = new URLSearchParams(Object.entries(options()).filter(([, v]) => v !== undefined));
        const c = await fetchJson(`/api/checkpoints/${encodeURIComponent(lab)}/preflight?${q}`);
        if (mine !== seq) return;
        if (c.mode === 'backup') extra.update(c);
        const space = c.availBytes != null ? ` · "${c.storage}" has ${gb(c.availBytes)} free` : '';
        const size = c.mode === 'backup'
          ? (c.estimateBytes != null ? `last backup of this lab: ${gb(c.estimateBytes)}` : 'size: every used block, zstd compressed')
          : `RAM to save: ${gb(c.estimateBytes)}`;
        result.replaceChildren(nodeTable(c.nodes, c.mode), el('div', 'dim', `${size}${space}`), issues(c));
        go.disabled = c.blockers.length > 0;
      } catch (err) {
        if (mine === seq) result.replaceChildren(el('div', 'cp-error', err.message));
      }
    }
    let timer = null;
    name.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 400); });
    modes.addEventListener('change', check);

    const head = el('div', 'cp-panel-head');
    head.append(el('b', '', `new checkpoint of ${window.LabColor.labName(lab)}`), button('cancel', '', () => close(panelEl)));
    panelEl.replaceChildren(head, name, modes, extra.el, result, go);
    name.focus();
    check();
  }

  async function showRollback(panelEl, lab, cpName, onGo) {
    panelEl.classList.remove('hidden');
    const head = el('div', 'cp-panel-head');
    head.append(el('b', '', `roll ${window.LabColor.labName(lab)} back to "${cpName}"`), button('cancel', '', () => close(panelEl)));
    const body = el('div', 'cp-check dim', 'checking...');
    panelEl.replaceChildren(head, body);
    try {
      const c = await fetchJson(`/api/checkpoints/${encodeURIComponent(lab)}/${encodeURIComponent(cpName)}/rollback-preflight`);
      const WHAT = {
        exact: 'Every node is stopped and comes back running, exactly as it was when the checkpoint was taken.',
        clean: 'Every node is stopped, put back, and cold-booted (managers first) if it was running then.',
        backup: 'Every node is stopped, its backup is restored over it (disks and config, as full copies), and it is cold-booted (managers first) if it was running then. Restoring takes a while for big disks.',
      };
      const what = WHAT[c.mode] || WHAT.clean;
      const go = button(`roll back ${c.nodes.length} node(s)`, 'everything since the checkpoint is lost', () => onGo(), 'cp-danger');
      go.disabled = c.blockers.length > 0;
      body.replaceChildren(el('div', '', `${what} Everything that happened on these nodes since is lost.`), issues(c), go);
    } catch (err) {
      body.replaceChildren(el('div', 'cp-error', err.message));
    }
  }

  return { showNew, showRollback, close };
})();
