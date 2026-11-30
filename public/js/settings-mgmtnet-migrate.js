// Settings -> Lab mgmt network -> "move a lab onto it": pick a direction
// (onto the managed network, or back to an external bridge), a deployed lab
// and one of its links, live or restart, run the dry run (always first), read
// the per-node plan -- MAC, model, bridge before/after, the new address and
// forwarded ports -- then migrate and follow the job's log. Backed by
// routes/mgmt-net-data.js -> lib/mgmt-net/migrate.js / migrate-out.js.
(function () {
  const labSelect = document.getElementById('mgmt-mig-lab');
  if (!labSelect || !window.MgmtNet) return;
  const { call, say } = window.MgmtNet;
  const $ = (id) => document.getElementById(id);
  const linkSelect = $('mgmt-mig-link');
  const dirSelect = $('mgmt-mig-dir');
  const bridgeSelect = $('mgmt-mig-bridge');
  const back = () => dirSelect.value === 'off';
  const applyBtn = $('mgmt-mig-apply');
  const out = $('mgmt-mig-out');
  const logEl = $('mgmt-mig-log');
  let planned = null;
  let timer = null;

  const option = (value, label) => Object.assign(document.createElement('option'), { value, textContent: label || value });
  const invalidate = () => { planned = null; applyBtn.disabled = true; out.replaceChildren(); };

  async function loadLabs() {
    const labs = await call('GET', '/api/labs');
    const current = labSelect.value;
    labSelect.replaceChildren(...labs.map((l) => option(l)));
    if (labs.includes(current)) labSelect.value = current;
    await loadLinks();
  }

  async function loadLinks() {
    invalidate();
    if (!labSelect.value) return linkSelect.replaceChildren();
    const topo = await call('GET', `/api/labs/${encodeURIComponent(labSelect.value)}/topology`);
    const links = (topo.links || []).filter((l) => (back() ? l.managed : !l.managed));
    linkSelect.replaceChildren(...links.map((l) => option(l.name, `${l.name}${l.external ? ` (${l.bridge})` : ''} -- ${l.endpoints.length} endpoint(s)`)));
  }

  async function loadBridges() {
    $('mgmt-mig-bridge-wrap').classList.toggle('hidden', !back());
    if (!back()) return;
    const list = await call('GET', '/api/bridges');
    bridgeSelect.replaceChildren(...(Array.isArray(list) ? list : []).map((b) => option(b.iface, b.comments ? `${b.iface} -- ${b.comments}` : b.iface)));
  }

  function renderPlan(plan) {
    const table = Object.assign(document.createElement('table'), { className: 'activity-table' });
    const head = document.createElement('tr');
    head.append(...['node', 'NIC', 'MAC (kept)', 'bridge', 'address', 'forwards', 'pins'].map((h) => Object.assign(document.createElement('th'), { textContent: h })));
    table.append(head);
    for (const ep of plan.endpoints) {
      const tr = document.createElement('tr');
      const forwards = Object.entries(ep.forwards || {}).map(([p, o]) => `${p}->:${o}`).join(' ') || '-';
      const pins = `${ep.macPinned ? 'MAC pinned' : 'pins MAC'}, ${ep.uuidPinned ? 'UUID pinned' : 'pins UUID'}`;
      for (const text of [ep.node, `${ep.iface} (${ep.model})`, ep.mac, `${ep.fromBridge} -> ${ep.toBridge}`, `${ep.oldIp || 'none'} -> ${ep.newIp || `(from ${plan.bridge})`}`, forwards, pins]) {
        tr.append(Object.assign(document.createElement('td'), { textContent: text }));
      }
      table.append(tr);
    }
    const notes = Object.assign(document.createElement('ul'), { className: 'dim' });
    notes.append(...plan.notes.map((n) => Object.assign(document.createElement('li'), { textContent: n })));
    out.replaceChildren(table, notes);
  }

  async function followJob() {
    clearTimeout(timer);
    const { job } = await call('GET', '/api/mgmt-net/migrate');
    if (!job) return;
    logEl.classList.remove('hidden');
    logEl.textContent = `${job.action} -- ${job.status}${job.error ? `: ${job.error}` : ''}\n${job.log.join('\n')}`;
    logEl.scrollTop = logEl.scrollHeight;
    if (job.status === 'running') timer = setTimeout(() => followJob().catch((e) => say(e.message, true)), 2000);
    else say(job.status === 'ok' ? 'migration finished and verified' : `migration failed: ${job.error}`, job.status !== 'ok');
  }

  $('mgmt-mig-plan').addEventListener('click', async () => {
    invalidate();
    try {
      const { plan } = await call('POST', `/api/labs/${encodeURIComponent(labSelect.value)}/mgmt-migrate`, {
        link: linkSelect.value, mode: $('mgmt-mig-mode').value, dryRun: true, direction: dirSelect.value, bridge: back() ? bridgeSelect.value : undefined,
      });
      planned = plan;
      renderPlan(plan);
      applyBtn.disabled = false;
    } catch (err) {
      say(err.message, true);
    }
  });

  applyBtn.addEventListener('click', async () => {
    if (!planned) return;
    applyBtn.disabled = true;
    try {
      await call('POST', `/api/labs/${encodeURIComponent(planned.lab)}/mgmt-migrate`, { link: planned.link, mode: planned.mode, dryRun: false, direction: planned.direction, bridge: planned.bridge });
      await followJob();
    } catch (err) {
      say(err.message, true);
    }
  });

  labSelect.addEventListener('change', () => loadLinks().catch((e) => say(e.message, true)));
  linkSelect.addEventListener('change', invalidate);
  bridgeSelect.addEventListener('change', invalidate);
  dirSelect.addEventListener('change', () => Promise.all([loadLinks(), loadBridges()]).catch((e) => say(e.message, true)));
  $('mgmt-mig-mode').addEventListener('change', invalidate);
  document.querySelector('#mgmt-tabs [data-tab="migrate"]').addEventListener('click', () => {
    loadLabs().catch((e) => say(e.message, true));
    followJob().catch(() => {});
  });
})();
