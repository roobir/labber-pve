// README animations for what 0.7.0 added: the table view, users with roles and
// RADIUS sign-in, and personal API tokens. Same stage helpers as scenes.js,
// which runs these before the setup wizard (that one replaces the demo's
// Proxmox settings, so it stays last).
const SCENES_070 = {
  async 'table-view'(s) {
    const { page: P } = s;
    await s.click(P.locator('#dash-view button[data-v=table]'), { wait: 1500 });
    await s.click(P.locator('th.tbl-sort', { hasText: 'type' }), { wait: 1000 });
    await s.type(P.locator('#dash-filter'), 'fw');
    await s.pause(1500);
    await P.locator('#dash-filter').fill('');
    await s.click(P.locator('#dash-group button[data-g=none]'), { wait: 1500 });
    await s.click(P.locator('#dash-group button[data-g=lab]'), { wait: 600 });
    await s.click(P.locator('#dash-view button[data-v=cards]'), { wait: 1000 });
  },

  async 'users-and-sign-in'(s) {
    const { page: P } = s;
    await s.click(s.button('settings'), { wait: 600 });
    await s.click(P.locator('.settings-nav-item[data-panel=users]'), { wait: 900 });
    await s.type(P.locator('#user-add-username'), 'rita');
    await s.type(P.locator('#user-add-password'), 'read-only-demo', { delay: 40 });
    await P.locator('#user-add-role').selectOption('readonly');
    await s.click(s.button('add user'), { wait: 1400 });
    await s.moveTo(P.locator('.users-list-row select').first());
    await s.pause(1200);
    await s.click(P.locator('.settings-nav-item[data-panel=auth]'), { wait: 900 });
    await s.click(P.locator('#auth-enabled'));
    await s.type(P.locator('#auth-servers'), 'radish.example.com:1812');
    await P.locator('#auth-fallback').selectOption('unreachable');
    await P.mouse.wheel(0, 400);
    await s.pause(2200);
  },

  async 'api-tokens'(s) {
    const { page: P } = s;
    await s.click(P.locator('#user-chip'), { wait: 900 });
    await s.click(P.locator('#apihelp-btn'), { wait: 1000 });
    await s.type(P.locator('#mytokens-label'), 'claude on my laptop');
    await s.click(s.button('create token'), { wait: 2500 });
    await s.moveTo(P.locator('#mytokens-list'));
    await s.pause(1500);
  },
};

module.exports = { SCENES_070 };
