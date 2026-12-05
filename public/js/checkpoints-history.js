// History panel of the Checkpoints window: the past checkpoint operations of
// one lab (take, retry, roll back, delete) as kept on disk by the server
// (GET /api/checkpoints/:lab/history, lib/checkpoints/history.js), newest
// first. Clicking one shows its full output in the window's log pane, so a
// run's log survives closing the page, the next operation, or a restart.
//
//   CheckpointsHistory.show(panelEl, lab)
window.CheckpointsHistory = (function () {
  const { el, button, ago, when } = window.CheckpointsFormat;
  const VERBS = {
    checkpoint: 'took', 'checkpoint-retry': 'retried', 'checkpoint-rollback': 'rolled back to', 'checkpoint-delete': 'deleted',
  };

  function entryRow(lab, entry) {
    const row = el('button', `cp-history-row${entry.result === 'ok' ? '' : ' cp-error'}`);
    row.type = 'button';
    row.title = 'show the output of this run';
    const verb = VERBS[entry.action] || entry.action;
    row.append(
      el('span', '', `${verb} ${entry.name ? `"${entry.name}"` : ''}`),
      el('span', 'dim', ` · ${entry.user || 'unknown'} · ${ago(entry.startedAt)} (${when(entry.startedAt)})`),
      el('span', entry.result === 'ok' ? 'cp-history-ok' : '', ` · ${entry.result}`)
    );
    row.addEventListener('click', () => {
      window.CheckpointsRun.show(`${verb} ${entry.name || ''} -- ${when(entry.startedAt)}, ${entry.result}`, lab, entry.lines);
    });
    return row;
  }

  async function show(panelEl, lab) {
    panelEl.classList.remove('hidden');
    const head = el('div', 'cp-panel-head');
    head.append(el('b', '', `history of ${window.LabColor.labName(lab)}`), button('close', '', () => window.CheckpointsForms.close(panelEl)));
    const body = el('div', 'cp-history dim', 'loading...');
    panelEl.replaceChildren(head, body);
    try {
      const res = await fetch(`/api/checkpoints/${encodeURIComponent(lab)}/history`);
      const entries = await res.json();
      if (!res.ok) throw new Error(entries.error || `request failed (${res.status})`);
      body.replaceChildren(...entries.map((e) => entryRow(lab, e)));
      if (!entries.length) body.textContent = 'no checkpoint operations yet';
    } catch (err) {
      body.replaceChildren(el('div', 'cp-error', err.message));
    }
  }

  return { show };
})();
