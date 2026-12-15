// Shows each signed-in user only the controls their role can use. Any element
// with data-min-role="operator" or "admin" is hidden by CSS (style.css,
// "Roles") until /api/me says the role is high enough, so nothing flashes up
// and then disappears. This is convenience only: the server enforces every
// rule itself (lib/access/policy.js), and a hidden button's route still
// answers 403.
(function () {
  const ORDER = ['readonly', 'operator', 'admin'];
  const LABELS = { readonly: 'read-only', operator: 'operator', admin: 'admin' };
  const me = { username: '', role: '', source: '', canAssign: [] };

  const atLeast = (minimum) => ORDER.indexOf(me.role) >= ORDER.indexOf(minimum) && me.role !== '';
  // For buttons built in JS: role.mark(button, 'operator').
  const mark = (element, minimum) => { element.dataset.minRole = minimum; return element; };

  const ready = fetch('/api/me')
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
    .then((data) => {
      Object.assign(me, data);
      document.body.dataset.role = me.role;
      const label = document.getElementById('whoami');
      if (label) {
        label.replaceChildren(`${me.username} `, Object.assign(document.createElement('span'), { className: 'whoami-role', textContent: LABELS[me.role] || me.role }));
        label.title = me.source === 'radius' ? 'signed in through RADIUS (Radish)' : 'signed in with a local labber account';
      }
      return me;
    })
    .catch(() => me);

  // Non-admins have no Connection panel, which is where Settings opens: land
  // on the first panel this role can see instead.
  const settingsBtn = document.getElementById('settings-btn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => setTimeout(() => {
      if (atLeast('admin')) return;
      const first = [...document.querySelectorAll('#settings-nav .settings-nav-item')].find((item) => item.offsetParent !== null);
      if (first) first.click();
    }, 0));
  }

  window.Role = { me, ready, atLeast, mark, LABELS };
})();
