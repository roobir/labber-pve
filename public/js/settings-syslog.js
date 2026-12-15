// Settings > Activity > Forward to syslog / SIEM (admins): where the activity
// log goes (routes/syslog-settings.js), with sent / failed counters and a
// button that records a test entry to check the receiver.
(function () {
  const form = document.getElementById('syslog-form');
  const navItem = document.querySelector('#settings-nav .settings-nav-item[data-panel="activity"]');
  if (!form || !navItem) return;
  const $ = (id) => document.getElementById(id);
  const say = (text, isError) => { $('syslog-message').textContent = text || ''; $('syslog-message').style.color = isError ? 'var(--danger)' : 'var(--dim)'; };

  function fill(s) {
    $('syslog-enabled').checked = s.enabled;
    $('syslog-host').value = s.host;
    $('syslog-port').value = s.port;
    $('syslog-protocol').value = s.protocol;
    $('syslog-format').value = s.format;
    $('syslog-state').textContent = s.enabled ? `· on, ${s.host}:${s.port} · sent ${s.stats.sent}, failed ${s.stats.failed}${s.stats.lastError ? ` (${s.stats.lastError})` : ''}` : '· off';
  }
  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `${url} failed`);
    return data;
  }
  async function load() {
    await window.Role.ready;
    if (!window.Role.atLeast('admin')) return;
    try { fill(await call('GET', '/api/syslog-settings')); } catch (err) { say(err.message, true); }
  }

  navItem.addEventListener('click', load);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      fill(await call('PUT', '/api/syslog-settings', { enabled: $('syslog-enabled').checked, host: $('syslog-host').value.trim(), port: Number($('syslog-port').value), protocol: $('syslog-protocol').value, format: $('syslog-format').value }));
      say('saved');
    } catch (err) { say(err.message, true); }
  });
  $('syslog-test').addEventListener('click', async () => {
    try { fill(await call('POST', '/api/syslog-settings/test')); say('test entry sent -- check the receiver'); } catch (err) { say(err.message, true); }
  });
})();
