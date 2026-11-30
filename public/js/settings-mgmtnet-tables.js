// Settings -> Lab mgmt network, the tabs under the form: every reserved node
// with how to reach it (outside ssh/https/http addresses on the gateway),
// live DHCP leases with "release", and the event feed. While the panel is
// open the visible tab refreshes every REFRESH_MS. Uses window.MgmtNet.call.
(function () {
  const tabs = document.getElementById('mgmt-tabs');
  if (!tabs || !window.MgmtNet) return;
  const { call, say } = window.MgmtNet;
  const $ = (id) => document.getElementById(id);
  const REFRESH_MS = 5000;
  let active = 'access';
  let timer = null;
  let lastEventId = 0;
  const eventRows = [];

  const cell = (text, cls) => Object.assign(document.createElement('td'), { textContent: text == null ? '' : String(text), className: cls || '' });
  const when = (iso) => (iso ? new Date(iso).toLocaleString() : '');

  function table(el, headers, rows) {
    const head = document.createElement('tr');
    head.append(...headers.map((h) => Object.assign(document.createElement('th'), { textContent: h })));
    el.replaceChildren(head, ...rows);
    if (!rows.length) {
      const empty = document.createElement('tr');
      empty.append(Object.assign(cell('nothing yet', 'dim'), { colSpan: headers.length }));
      el.append(empty);
    }
  }

  function button(label, onClick) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label, className: 'mgmt-row-btn' });
    b.addEventListener('click', onClick);
    return b;
  }

  const STATE = {
    leased: ['leased', 'backup-ok'], waiting: ['waiting for DHCP', 'dim'], stopped: ['VM stopped', 'dim'],
    parked: ['parked', 'dim'], 'wrong-ip': [null, 'backup-failed'],
  };
  const lines = (items) => {
    const td = document.createElement('td');
    td.append(...items.map(([text, cls]) => Object.assign(document.createElement('div'), { textContent: text, className: cls || '' })));
    return td;
  };
  const port = (where) => (where ? where.split(':').pop() : '');
  // One chip per service: the cell wraps between services, never inside one.
  function forwardsCell(access) {
    const td = document.createElement('td');
    td.className = 'wrap';
    const order = ['ssh', 'https', 'http'];
    td.append(...Object.entries(access).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([svc, where]) => Object.assign(document.createElement('span'), { className: 'mgmt-chip', textContent: `${svc} ${port(where)}` })));
    return td;
  }

  async function loadAccess() {
    const { reservations, gatewayIp } = await call('GET', '/api/mgmt-net/reservations');
    const anyForwards = reservations.some((r) => Object.keys(r.access).length);
    $('mgmt-access-note').textContent = anyForwards ? `forwarded ports are on the gateway, ${gatewayIp}` : '';
    table($('mgmt-access-table'), ['node', 'address / mac', 'state', 'forwards', ''], reservations.map((r) => {
      const tr = document.createElement('tr');
      const [label, cls] = STATE[r.state] || [r.state, ''];
      const twins = r.sharedWith && r.sharedWith.length ? [[`twin: ${r.sharedWith.map((k) => k.split('/').slice(0, 2).join('/')).join(', ')}`, 'dim mgmt-sub']] : [];
      const who = r.manual ? [[r.key.replace(/^manual\//, ''), 'mgmt-node'], ['manual', 'dim mgmt-sub']] : [[`${r.node} ${r.iface}`, 'mgmt-node'], [r.lab, 'dim mgmt-sub']];
      tr.append(lines([...who, ...twins]), lines([[r.ip], [r.mac, 'dim mgmt-sub']]),
        cell(r.state === 'wrong-ip' ? `holds ${r.leaseIp}` : label, `mgmt-state ${cls}`), forwardsCell(r.access));
      tr.firstChild.classList.add('wrap', 'mgmt-who');
      const actions = document.createElement('td');
      if (r.manual || !r.active) {
        actions.append(button('remove', async () => {
          await call('DELETE', `/api/mgmt-net/reservations/${encodeURIComponent(r.key)}`).catch((e) => say(e.message, true));
          loadAccess();
        }));
      }
      tr.append(actions);
      return tr;
    }));
  }

  const OWNER_STATE = { running: ['running', 'backup-ok'], stopped: ['stopped', 'dim'], parked: ['parked', 'dim'], manual: ['manual', ''], unknown: ['?', 'dim'] };

  async function loadLeases() {
    const { leases, lastError } = await call('GET', '/api/mgmt-net/leases');
    table($('mgmt-lease-table'), ['address / mac', 'hostname', 'expires', 'belongs to', ''], leases.map((l) => {
      const tr = document.createElement('tr');
      const owners = l.owners.length
        ? l.owners.map((o) => [`${o.key} -- ${(OWNER_STATE[o.vm] || [o.vm])[0]}`, (OWNER_STATE[o.vm] || [])[1]])
        : [['not reserved (dynamic)', 'mgmt-warn']];
      tr.append(lines([[l.ip], [l.mac, 'dim mgmt-sub']]), cell(l.hostname), cell(l.expiresAt ? when(l.expiresAt) : 'never'), lines(owners));
      tr.lastChild.classList.add('wrap');
      const actions = document.createElement('td');
      if (l.releasable) {
        actions.append(button('release', async () => {
          if (!window.confirm(`Forget the lease of ${l.ip} (${l.mac})? The device keeps the address until it asks DHCP again.`)) return;
          await call('POST', '/api/mgmt-net/leases/release', { mac: l.mac }).catch((e) => say(e.message, true));
          loadLeases();
        }));
      } else {
        actions.append(Object.assign(document.createElement('span'), { className: 'dim', textContent: 'reserved', title: 'a reserved device always gets this address back -- releasing it would do nothing' }));
      }
      tr.append(actions);
      return tr;
    }));
    if (lastError) say(`gateway did not answer: ${lastError}`, true);
  }

  async function loadEvents() {
    const { events } = await call('GET', `/api/mgmt-net/events?since=${lastEventId}`);
    for (const e of events) {
      lastEventId = Math.max(lastEventId, e.id);
      const tr = document.createElement('tr');
      tr.append(cell(when(e.at), 'activity-time'), cell(e.level, e.level === 'error' ? 'backup-failed' : e.level === 'warn' ? 'mgmt-warn' : 'dim'), cell(e.kind), cell(e.message));
      eventRows.unshift(tr);
    }
    eventRows.splice(300);
    table($('mgmt-event-table'), ['when', 'level', 'what', 'message'], eventRows);
  }

  const LOADERS = { access: loadAccess, leases: loadLeases, events: loadEvents, migrate: async () => {}, settings: async () => {} };

  function tick() {
    clearTimeout(timer);
    const panelOpen = !document.querySelector('#settings-overlay .settings-panel[data-panel="mgmtnet"]').classList.contains('hidden')
      && !document.getElementById('settings-overlay').classList.contains('hidden');
    if (!panelOpen) return;
    LOADERS[active]().catch((err) => say(err.message, true)).finally(() => { timer = setTimeout(tick, REFRESH_MS); });
  }

  function show(name) {
    active = name;
    for (const b of tabs.querySelectorAll('button')) b.classList.toggle('active', b.dataset.tab === name);
    for (const t of document.querySelectorAll('.mgmt-tab')) t.classList.toggle('hidden', t.dataset.tab !== name);
    tick();
  }

  tabs.addEventListener('click', (e) => { if (e.target.dataset.tab) show(e.target.dataset.tab); });
  document.querySelector('#settings-nav [data-panel="mgmtnet"]').addEventListener('click', () => show(active)); // restart the refresh
  window.MgmtNetTabs = { show };

  $('mgmt-manual-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await call('POST', '/api/mgmt-net/reservations', { name: $('mgmt-man-name').value.trim(), mac: $('mgmt-man-mac').value.trim(), ip: $('mgmt-man-ip').value.trim() });
      for (const id of ['mgmt-man-name', 'mgmt-man-mac', 'mgmt-man-ip']) $(id).value = '';
      loadAccess();
    } catch (err) {
      say(err.message, true);
    }
  });
})();
