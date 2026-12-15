// The header's user menu: "name role ▾" opens api & tokens, settings, how you
// signed in, and log out (dashboard.js still owns the logout click). The
// chip's text comes from role-gate.js; this file only opens and closes it.
(function () {
  const chip = document.getElementById('user-chip');
  const list = document.getElementById('user-menu-list');
  if (!chip || !list) return;

  const close = () => { list.classList.add('hidden'); chip.setAttribute('aria-expanded', 'false'); };
  chip.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = list.classList.contains('hidden');
    list.classList.toggle('hidden', !open);
    chip.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', close);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
  document.getElementById('user-menu-settings').addEventListener('click', () => document.getElementById('settings-btn').click());

  window.Role.ready.then((me) => {
    document.getElementById('user-menu-source').textContent = me.source === 'radius' ? 'signed in through Radish' : 'signed in · local account';
  });
})();
