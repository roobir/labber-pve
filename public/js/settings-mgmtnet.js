// Settings -> Lab mgmt network (lib/mgmt-net/, routes/mgmt-net.js): the
// form, the gateway's status line, deploy / test / sync / destroy, and the
// live log of a running gateway job (field <-> settings mapping is in
// settings-mgmtnet-form.js). The tables (access, leases, events) and
// lab migration are settings-mgmtnet-tables.js / -migrate.js; they reuse
// window.MgmtNet from here.
(function () {
  const navItem = document.querySelector('#settings-nav [data-panel="mgmtnet"]');
  const form = document.getElementById('mgmt-form');
  if (!navItem || !form) return;

  const $ = (id) => document.getElementById(id);
  const messageEl = $('mgmt-message');
  const jobEl = $('mgmt-job');
  let jobTimer = null;

  function setMessage(text, isError) {
    messageEl.textContent = text || '';
    messageEl.style.color = isError ? 'var(--danger)' : 'var(--dim)';
  }

  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
    return data;
  }

  const { fill, collect } = window.MgmtNetForm;

  function renderStatus(view) {
    const el = $('mgmt-status');
    const g = view.gateway;
    const h = view.health;
    const parts = [];
    if (!view.settings.enabled) parts.push(['switched off -- no lab uses the managed network', 'dim']);
    else if (view.problems.length) parts.push([`incomplete: ${view.problems[0]}`, 'backup-failed']);
    if (!g) parts.push(['gateway: not deployed', 'dim']);
    else parts.push([`gateway VM ${g.vmid}: ${g.phase}${g.readyAt ? ` since ${new Date(g.readyAt).toLocaleString()}` : ''}`, g.phase === 'ready' ? 'backup-ok' : 'mgmt-warn']);
    if (g && h.lastError) parts.push([`unreachable: ${h.lastError}`, 'backup-failed']);
    else if (g && h.lastOkAt) parts.push([`answered ${new Date(h.lastOkAt).toLocaleTimeString()}, ${h.leaseCount} lease(s)`, 'backup-ok']);
    if (g && g.hostKey) parts.push([`host key pinned ${g.hostKey.slice(12, 36)}...`, 'dim']);
    el.replaceChildren(...parts.map(([text, cls]) => Object.assign(document.createElement('div'), { textContent: text, className: cls })));
    const locked = !!g;
    for (const id of ['mgmt-up-bridge', 'mgmt-up-ip', 'mgmt-up-prefix', 'mgmt-up-gw', 'mgmt-lab-bridge', 'mgmt-lab-ip', 'mgmt-vmid']) {
      $(id).disabled = locked;
      $(id).title = locked ? 'baked into the deployed gateway -- destroy and redeploy to change' : '';
    }
    $('mgmt-deploy-btn').disabled = !!g;
    for (const id of ['mgmt-test-btn', 'mgmt-sync-btn', 'mgmt-diag-btn', 'mgmt-destroy-btn']) $(id).disabled = !g;
  }

  function showJob(job) {
    if (!job) return;
    jobEl.classList.remove('hidden');
    jobEl.textContent = `${job.action} -- ${job.status}${job.error ? `: ${job.error}` : ''}\n${job.log.join('\n')}`;
    jobEl.scrollTop = jobEl.scrollHeight;
  }

  let opened = false;

  async function refresh() {
    const view = await call('GET', '/api/mgmt-net');
    // First open: the settings tab until a gateway exists, then nodes & access.
    if (!opened && window.MgmtNetTabs) window.MgmtNetTabs.show(view.gateway ? 'access' : 'settings');
    opened = true;
    fill(view.settings);
    renderStatus(view);
    showJob(view.job);
    clearTimeout(jobTimer);
    if (view.job && view.job.status === 'running') jobTimer = setTimeout(() => refresh().catch((e) => setMessage(e.message, true)), 2000);
    return view;
  }

  async function act(label, fn) {
    setMessage(`${label}...`);
    try {
      const result = await fn();
      await refresh();
      setMessage(typeof result === 'string' ? result : `${label}: done`);
    } catch (err) {
      setMessage(err.message, true);
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    act('saving', async () => {
      const r = await call('PUT', '/api/mgmt-net/settings', collect());
      return r.lan ? `saved; LAN/DHCP range ${r.lan}` : 'saved';
    });
  });
  $('mgmt-deploy-btn').addEventListener('click', () => act('starting gateway deploy', async () => {
    await call('PUT', '/api/mgmt-net/settings', collect());
    await call('POST', '/api/mgmt-net/gateway/deploy');
    return 'deploy running -- follow it below (and live in the Runs window)';
  }));
  $('mgmt-test-btn').addEventListener('click', () => act('testing', async () => {
    const r = await call('POST', '/api/mgmt-net/gateway/test');
    return r.checks.map((c) => `${c.ok ? 'ok' : 'FAIL'}: ${c.name} (${c.detail})`).join(' | ');
  }));
  $('mgmt-sync-btn').addEventListener('click', () => act('syncing', async () => {
    const r = await call('POST', '/api/mgmt-net/sync');
    return r.changed ? `gateway updated: ${r.added.length} added, ${r.modified.length} changed, ${r.removed.length} removed` : 'gateway already matches labber';
  }));
  $('mgmt-diag-btn').addEventListener('click', () => act('reading the gateway', async () => {
    const { sections } = await call('GET', '/api/mgmt-net/gateway/diagnose');
    jobEl.classList.remove('hidden');
    jobEl.textContent = sections.map((s) => `== ${s.title}\n${s.output}`).join('\n\n');
    return 'diagnostics below (read-only)';
  }));
  $('mgmt-destroy-btn').addEventListener('click', () => {
    if (!window.confirm('Destroy the labber gateway VM? Reservations stay in labber and return with the next gateway.')) return;
    act('starting gateway destroy', () => call('POST', '/api/mgmt-net/gateway/destroy', {}).then(() => 'destroy running'));
  });
  navItem.addEventListener('click', () => refresh().catch((err) => setMessage(err.message, true)));

  window.MgmtNet = { call, refresh, say: setMessage };
})();
