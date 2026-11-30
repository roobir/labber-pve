// The dashboard's per-lab bar under a deployed lab's title: how many of its
// nodes run, and lab-wide actions -- start all, stop all (graceful, after a
// confirm), open the lab in the editor. Power goes to POST
// /api/labs/:name/power, which answers at once and works in the background;
// the dashboard's own poll shows the nodes change. Used by dashboard-cards.js.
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

  function bar(labFile, labStatus) {
    const nodes = Object.values(labStatus.nodes || {});
    const running = nodes.filter((n) => n.status === 'running').length;
    const el = document.createElement('div');
    el.className = 'lab-actions';
    const count = Object.assign(document.createElement('span'), { className: 'dim', textContent: `${running} of ${nodes.length} running` });
    const msg = Object.assign(document.createElement('span'), { className: 'dim lab-action-msg', role: 'status' });
    const start = button('start all', 'start every stopped node of this lab', () => power(labFile, 'start', el, msg));
    const stop = button('stop all', 'gracefully shut down every running node of this lab', () => {
      if (window.confirm(`Shut down all ${running} running node(s) of ${labFile.replace(/\.lab\.yml$/, '')}?`)) power(labFile, 'stop', el, msg);
    });
    start.disabled = running === nodes.length;
    stop.disabled = running === 0;
    el.append(count, start, stop, button('open in editor', 'open this lab in the labs window', () => openInEditor(labFile)), msg);
    return el;
  }

  window.LabActions = { bar };
})();
