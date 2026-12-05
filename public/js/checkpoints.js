// Checkpoints window: every lab checkpoint (and every other Proxmox snapshot
// on lab VMs) in one place, to take new ones, roll back, retry a partial one,
// and delete what is no longer needed -- singly or by ticking several. Opened
// from the header's "checkpoints" button (all labs) or a lab header's
// "checkpoints" button (that lab). Data: GET /api/checkpoints; changes run as
// lab operations (checkpoints-run.js). Rendering lives in checkpoints-table.js,
// the confirm panels in checkpoints-forms.js.
window.Checkpoints = (function () {
  const overlay = document.getElementById('checkpoints-overlay');
  const listEl = document.getElementById('checkpoints-list');
  const labsEl = document.getElementById('checkpoints-labs-list');
  const panelEl = document.getElementById('checkpoints-panel');
  const titleEl = document.getElementById('checkpoints-title');
  const spaceEl = document.getElementById('checkpoints-space');
  const messageEl = document.getElementById('checkpoints-message');
  const newBtn = document.getElementById('checkpoints-new');
  const deleteSelectedBtn = document.getElementById('checkpoints-delete-selected');
  const historyBtn = document.getElementById('checkpoints-history');
  const { el, gb } = window.CheckpointsFormat;

  const selection = new Set();
  let data = null;
  let currentLab = null; // null = all labs
  let pollTimer = null;

  function setMessage(text, isError) {
    messageEl.textContent = text || '';
    messageEl.style.color = isError ? 'var(--danger)' : 'var(--dim)';
  }

  function shownLabs() {
    return data ? data.labs.filter((l) => !currentLab || l.lab === currentLab) : [];
  }

  function renderLabList() {
    const item = (lab, label) => {
      const row = el('div', `labs-list-item${lab === currentLab ? ' active' : ''}`, label);
      if (lab) row.style.setProperty('--lab', window.LabColor.labColor(lab));
      row.addEventListener('click', () => select(lab));
      return row;
    };
    const rows = [item(null, 'all labs')];
    for (const l of (data ? data.labs : [])) rows.push(item(l.lab, `${window.LabColor.labName(l.lab)} · ${l.checkpoints.length + l.other.length}`));
    labsEl.replaceChildren(...rows);
  }

  function render() {
    renderLabList();
    titleEl.textContent = currentLab ? window.LabColor.labName(currentLab) : 'all labs';
    const space = data && data.space;
    spaceEl.textContent = space && space.availBytes != null ? `"${data.storage}": ${gb(space.availBytes)} free of ${gb(space.totalBytes)}` : '';
    const entry = currentLab && data && data.labs.find((l) => l.lab === currentLab);
    newBtn.disabled = !entry || !entry.deployed || !!entry.busy;
    newBtn.title = currentLab ? 'snapshot every node of this lab' : 'pick a lab on the left first';
    historyBtn.disabled = !currentLab;
    deleteSelectedBtn.disabled = selection.size === 0;
    deleteSelectedBtn.textContent = selection.size ? `delete selected (${selection.size})` : 'delete selected';
    window.CheckpointsTable.render(listEl, shownLabs(), {
      selection, softLimit: data ? data.softLimit : 3,
      onChange: render, onRollback: rollback, onRetry: (lab, name) => run(lab, 'checkpoint-retry', { name }), onDelete: remove,
    });
  }

  async function load() {
    try {
      const res = await fetch('/api/checkpoints');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
      data = body;
      // Drop ticks for things that no longer exist.
      const keys = new Set(data.labs.flatMap((l) => [...l.checkpoints, ...l.other].map((c) => window.CheckpointsTable.key(l.lab, c.name))));
      for (const k of [...selection]) if (!keys.has(k)) selection.delete(k);
      for (const l of data.labs) if (l.busy) window.CheckpointsRun.attach(l.lab, { onDone: finished });
      render();
    } catch (err) {
      setMessage(err.message, true);
    }
    clearTimeout(pollTimer);
    // Keep the list live while something runs and the window is open.
    if (data && data.labs.some((l) => l.busy) && !overlay.classList.contains('hidden')) pollTimer = setTimeout(load, 5000);
  }

  function finished() {
    load();
    if (window.Dashboard) window.Dashboard.refresh();
  }

  function run(lab, action, options) {
    window.CheckpointsForms.close(panelEl);
    setMessage('');
    window.CheckpointsRun.start(lab, action, options, { onDone: finished });
    setTimeout(load, 800);
  }

  function rollback(lab, name) {
    window.CheckpointsForms.showRollback(panelEl, lab, name, () => run(lab, 'checkpoint-rollback', { name }));
  }

  function remove(lab, names) {
    if (!window.confirm(`Delete ${names.length === 1 ? `"${names[0]}"` : `${names.length} snapshots`} from ${window.LabColor.labName(lab)}? This cannot be undone.`)) return;
    for (const n of names) selection.delete(window.CheckpointsTable.key(lab, n));
    run(lab, 'checkpoint-delete', { names });
  }

  // One delete operation per lab, all labs at once.
  function removeSelected() {
    const byLab = new Map();
    for (const k of selection) {
      const [lab, name] = k.split('\n');
      byLab.set(lab, [...(byLab.get(lab) || []), name]);
    }
    if (!window.confirm(`Delete ${selection.size} snapshot(s) across ${byLab.size} lab(s)? This cannot be undone.`)) return;
    selection.clear();
    for (const [lab, names] of byLab) run(lab, 'checkpoint-delete', { names });
  }

  function select(lab) {
    currentLab = lab;
    window.CheckpointsForms.close(panelEl);
    render();
  }

  function open(lab) {
    if (window.WindowManager.isMinimized('checkpoints')) window.WindowManager.restore('checkpoints');
    overlay.classList.remove('hidden');
    currentLab = lab || null;
    load();
  }

  document.getElementById('checkpoints-btn').addEventListener('click', () => open(null));
  document.getElementById('checkpoints-refresh').addEventListener('click', load);
  document.getElementById('checkpoints-close').addEventListener('click', () => { overlay.classList.add('hidden'); clearTimeout(pollTimer); });
  document.getElementById('checkpoints-minimize').addEventListener('click', () => window.WindowManager.minimize('checkpoints', overlay, 'checkpoints'));
  newBtn.addEventListener('click', () => window.CheckpointsForms.showNew(panelEl, currentLab, (options) => run(currentLab, 'checkpoint', options)));
  deleteSelectedBtn.addEventListener('click', removeSelected);
  historyBtn.addEventListener('click', () => window.CheckpointsHistory.show(panelEl, currentLab));
  window.WindowManager.makeDraggable(overlay.querySelector('.term-window'), overlay.querySelector('.term-titlebar'));

  return { open };
})();
