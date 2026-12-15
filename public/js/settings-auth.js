// Settings -> Authentication (admins only): RADIUS / Radish sign-in, role
// values and local fallback (routes/auth-settings.js). Loads when its nav
// item is clicked; the shared secret comes back masked and a masked value
// sent back means "keep the saved one".
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('auth-form');
  const message = $('auth-message');
  const result = $('auth-test-result');
  const navItem = document.querySelector('#settings-nav .settings-nav-item[data-panel="auth"]');
  if (!form || !navItem) return;

  const say = (text, isError) => {
    message.textContent = text || '';
    message.style.color = isError ? 'var(--danger)' : 'var(--dim)';
  };

  function fill({ radius, roleAttributes }) {
    $('auth-enabled').checked = radius.enabled;
    $('auth-servers').value = radius.servers;
    $('auth-secret').value = radius.secret;
    $('auth-timeout').value = radius.timeoutSeconds;
    $('auth-nas').value = radius.nasIdentifier;
    $('auth-role-attribute').replaceChildren(...roleAttributes.map((name) => new Option(name, name)));
    $('auth-role-attribute').value = radius.roleAttribute;
    for (const role of ['admin', 'operator', 'readonly']) $(`auth-role-${role}`).value = radius.roleValues[role];
    $('auth-fallback').value = radius.localFallback;
  }

  function formValues() {
    return {
      radius: {
        enabled: $('auth-enabled').checked,
        servers: $('auth-servers').value.trim(),
        secret: $('auth-secret').value,
        timeoutSeconds: Number($('auth-timeout').value),
        nasIdentifier: $('auth-nas').value.trim(),
        roleAttribute: $('auth-role-attribute').value,
        roleValues: { admin: $('auth-role-admin').value.trim(), operator: $('auth-role-operator').value.trim(), readonly: $('auth-role-readonly').value.trim() },
        localFallback: $('auth-fallback').value,
      },
    };
  }

  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `${url} failed (${res.status})`);
    return data;
  }

  async function load() {
    say('');
    try {
      fill(await call('GET', '/api/auth-settings'));
    } catch (err) {
      say(err.message, true);
    }
  }

  navItem.addEventListener('click', load);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    say('saving...');
    try {
      fill(await call('PUT', '/api/auth-settings', formValues()));
      say('saved -- applies to the next sign-in');
    } catch (err) {
      say(err.message, true);
    }
  });

  $('auth-test-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    result.classList.remove('hidden');
    result.textContent = 'asking RADIUS...';
    try {
      const body = { ...formValues(), username: $('auth-test-username').value.trim(), password: $('auth-test-password').value };
      const r = await call('POST', '/api/auth-settings/test', body);
      const lines = [r.ok ? `ACCEPTED as ${window.Role.LABELS[r.role]}` : `REFUSED: ${r.reason}`];
      if (r.server) lines.push(`answered by ${r.server}`);
      for (const a of r.attributes || []) lines.push(`  ${a.name} = ${a.value}`);
      result.textContent = lines.join('\n');
    } catch (err) {
      result.textContent = err.message;
    }
    $('auth-test-password').value = '';
  });
})();
