// Lab-wide buttons for the dashboard's lab header (lab-header.js): start all,
// stop all (graceful, after a confirm), and shortcuts that open this lab in
// the topology viewer or the editor. Power goes to POST
// /api/labs/:name/power, which answers at once and works in the background;
// the dashboard's own poll shows the nodes change.
(function () {
  function button(label, title, onClick) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title, className: 'lab-action-btn' });
    b.addEventListener('click', onClick);
    return b;
  }

  async function power(labFile, action, bar, msg) {
    for (const b of bar.querySelectorAll('button')) b.disabled = true;
    msg.textContent = action === 'start' ? 'starting...' : 'shutting down (graceful -- appliances can take a few minutes)...';
    try {
      const res = await fetch(`/api/labs/${encodeURIComponent(labFile)}/power`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
      if (!body.nodes.length) msg.textContent = `nothing to ${action}`;
      if (window.Dashboard) window.Dashboard.refresh();
    } catch (err) {
      msg.textContent = err.message;
      msg.classList.add('lab-action-error');
      for (const b of bar.querySelectorAll('button')) b.disabled = false;
    }
  }

  async function openInEditor(labFile) {
    document.getElementById('labs-btn').click();
    await window.LabsEditor.loadList();
    window.LabsEditor.selectLab(labFile);
  }

  // Lab-wide buttons; `running`/`total` decide which power buttons apply.
  function bar(labFile, { running, total }) {
    const el = document.createElement('div');
    el.className = 'lab-actions';
    const msg = Object.assign(document.createElement('span'), { className: 'dim lab-action-msg', role: 'status' });
    const start = button('start all', 'start every stopped node of this lab', () => power(labFile, 'start', el, msg));
    const stop = button('stop all', 'gracefully shut down every running node of this lab', () => {
      if (window.confirm(`Shut down all ${running} running node(s) of ${window.LabColor.labName(labFile)}?`)) power(labFile, 'stop', el, msg);
    });
    // Navigation stays quiet (borderless until hovered); only the power
    // action that applies is shown, as the one outlined button, last.
    const quiet = (b) => { b.classList.add('quiet'); return b; };
    el.append(msg,
      quiet(button('topology', 'show how this lab is wired', () => window.Topology.openLab(labFile))),
      quiet(button('checkpoints', 'snapshot this lab, roll it back, or clean up old snapshots', () => window.Checkpoints.open(labFile))),
      quiet(button('editor', 'open this lab in the labs window', () => openInEditor(labFile))));
    if (running < total) el.append(window.Role.mark(start, 'operator'));
    if (running > 0) el.append(window.Role.mark(stop, 'operator'));
    return el;
  }

  window.LabActions = { bar, button, openInEditor };
})();
