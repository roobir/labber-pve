// Settings -> Backup -> Restore from the repository (routes/backup-restore.js):
// list the backups in the repository folder, dry-run one (what would be
// added / kept / replaced / needs a person), then restore it and follow the
// job's log. "restore" stays disabled until a dry run of the chosen backup
// and overwrite setting has been shown.
(function () {
  const listBtn = document.getElementById('restore-list-btn');
  if (!listBtn) return;
  const $ = (id) => document.getElementById(id);
  const commitSelect = $('restore-commit');
  const overwriteBox = $('restore-overwrite');
  const runBtn = $('restore-run-btn');
  const planEl = $('restore-plan');
  const logEl = $('restore-log');
  const LABELS = { new: 'added', same: 'already here', differs: 'kept (differs)', replace: 'replaced', keep: 'kept', check: 'checked against Proxmox', apply: 'applied', merge: 'merged', manual: 'needs you', skip: 'skipped' };
  let planned = null;
  let timer = null;

  function say(text, isError) {
    $('restore-message').textContent = text || '';
    $('restore-message').style.color = isError ? 'var(--danger)' : 'var(--dim)';
  }

  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
    return data;
  }

  const invalidate = () => { planned = null; runBtn.disabled = true; planEl.replaceChildren(); };
  const cell = (text, cls) => Object.assign(document.createElement('td'), { textContent: text, className: cls || '' });

  function renderPlan(plan) {
    const summary = Object.entries(plan.summary).map(([k, v]) => `${v} ${LABELS[k] || k}`).join(' · ');
    const head = Object.assign(document.createElement('div'), { textContent: `${plan.manifest ? `backup of ${plan.manifest.host}, labber ${plan.manifest.version}: ` : ''}${summary}` });
    const table = Object.assign(document.createElement('table'), { className: 'activity-table' });
    const tr = document.createElement('tr');
    tr.append(...['file', 'what happens', 'why'].map((h) => Object.assign(document.createElement('th'), { textContent: h })));
    table.append(tr);
    for (const item of plan.items.filter((i) => i.status !== 'same')) {
      const row = document.createElement('tr');
      const cls = item.status === 'manual' || item.status === 'differs' ? 'mgmt-warn' : item.status === 'replace' ? 'backup-failed' : '';
      row.append(cell(item.path), cell(LABELS[item.status] || item.status, cls), cell(item.reason || ''));
      table.append(row);
    }
    planEl.replaceChildren(head, table);
  }

  async function follow() {
    clearTimeout(timer);
    const { job } = await call('GET', '/api/backup/restore/job');
    if (!job) return;
    logEl.classList.remove('hidden');
    logEl.textContent = `restore ${job.commit.slice(0, 8)} -- ${job.status}\n${job.log.join('\n')}`;
    logEl.scrollTop = logEl.scrollHeight;
    if (job.status === 'running') timer = setTimeout(() => follow().catch((e) => say(e.message, true)), 1500);
    else say(job.status === 'ok' ? 'restore finished -- see the log for anything that needs you' : `restore failed: ${job.error || 'see the log'}`, job.status !== 'ok');
  }

  listBtn.addEventListener('click', async () => {
    invalidate();
    say('reading the repository...');
    try {
      const { backups, branch, folder } = await call('GET', '/api/backup/restore/commits');
      commitSelect.replaceChildren(...backups.map((b) => Object.assign(document.createElement('option'), {
        value: b.sha, textContent: `${b.date ? new Date(b.date).toLocaleString() : '?'} -- ${b.message} (${b.sha.slice(0, 8)})`,
      })));
      say(backups.length ? `${backups.length} backup(s) in ${branch}/${folder}` : `no backups in ${branch}/${folder} yet`, !backups.length);
    } catch (err) {
      say(err.message, true);
    }
  });

  $('restore-plan-btn').addEventListener('click', async () => {
    invalidate();
    if (!commitSelect.value) return say('list the backups and pick one first', true);
    say('reading the backup...');
    try {
      planned = { commit: commitSelect.value, overwrite: overwriteBox.checked, plan: await call('POST', '/api/backup/restore/plan', { commit: commitSelect.value, overwrite: overwriteBox.checked }) };
      renderPlan(planned.plan);
      runBtn.disabled = false;
      say('dry run done -- nothing was changed');
    } catch (err) {
      say(err.message, true);
    }
  });

  runBtn.addEventListener('click', async () => {
    if (!planned) return;
    if (planned.overwrite && !window.confirm('Overwrite is on: files that differ here will be replaced (their current copies are saved first). Restore?')) return;
    runBtn.disabled = true;
    try {
      await call('POST', '/api/backup/restore', { commit: planned.commit, overwrite: planned.overwrite });
      await follow();
    } catch (err) {
      say(err.message, true);
    }
  });

  commitSelect.addEventListener('change', invalidate);
  overwriteBox.addEventListener('change', invalidate);
  document.querySelector('#settings-nav [data-panel="backup"]').addEventListener('click', () => follow().catch((e) => say(e.message, true)));
})();
