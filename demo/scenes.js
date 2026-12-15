// The README animations, one function per GIF (docs/media/<name>.gif). Each
// gets the stage (stage.js) on the dashboard, signed in unless it is the
// login scene, and plays one feature the way a person would.
// They run in this order against one fresh demo world (record.js).
const SCENES = {
  async login(s) {
    const { page: P } = s;
    await P.goto(`${s.base}/login`);
    await s.pause(700);
    await s.type(P.locator('input[name=username], #username').first(), 'demo');
    await s.type(P.locator('input[type=password]').first(), 'labberdemo', { delay: 70 });
    await s.click(s.button('connect'), { wait: 1500 });
    await s.moveTo(P.getByText('upgrade-pipeline', { exact: true }).first());
    await s.pause(1500);
  },

  async 'new-lab'(s) {
    const { page: P } = s;
    await s.click(s.button('labs'), { wait: 600 });
    await s.click(s.button('+ new lab'), { wait: 600 });
    await s.type(P.locator('#wizard-lab-name'), 'sdwan-pair');
    const names = P.locator('.wizard-node-name');
    const kinds = P.locator('.wizard-node-kind');
    await s.type(names.nth(0), 'fgt-hub');
    await kinds.nth(0).selectOption('fortios');
    await s.click(P.locator('#wizard-add-node-btn'));
    await s.type(names.nth(1), 'fgt-branch');
    await kinds.nth(1).selectOption('fortios');
    await s.click(P.locator('#wizard-add-node-btn'));
    await s.type(names.nth(2), 'fortimanager');
    await kinds.nth(2).selectOption('fortimanager');
    await s.pause(500);
    await s.click(P.locator('#wizard-add-link-btn'));
    await s.type(P.locator('.wizard-link-name').nth(1), 'wan');
    const link = P.locator('.wizard-link-block').nth(1);
    await link.locator('.wizard-endpoint-iface').nth(0).selectOption('net1');
    await link.locator('.wizard-endpoint-node').nth(1).selectOption('fgt-branch');
    await link.locator('.wizard-endpoint-iface').nth(1).selectOption('net1');
    await s.pause(800);
    await s.click(P.locator('#wizard-create-btn'), { wait: 1200 });
    await s.click(s.button('deploy'), { wait: 7000 });
    await s.click(P.locator('#labs-close'), { wait: 800 });
    await s.moveTo(P.getByText('fgt-hub', { exact: true }).first());
    await s.pause(1800);
  },

  async topology(s) {
    const { page: P } = s;
    await s.click(s.button('topology'), { wait: 600 });
    await s.click(P.getByText('upgrade-pipeline.lab.yml', { exact: true }).last(), { wait: 2500 });
    await s.click(P.getByText('edge-f5-ha.lab.yml', { exact: true }).last(), { wait: 1800 });
  },

  async checkpoints(s) {
    const { page: P } = s;
    const header = P.locator('.lab-group, section').filter({ hasText: 'upgrade-pipeline' }).first();
    await s.click(header.getByRole('button', { name: 'checkpoints', exact: true }), { wait: 900 });
    await s.click(s.button('+ new checkpoint'), { wait: 900 });
    await s.type(P.getByLabel('checkpoint name'), 'pre-upgrade-11-2-4');
    await s.pause(1200);
    await s.click(s.button('take checkpoint'), { wait: 6500 });
    await s.click(P.locator('.cp-row').filter({ hasText: 'pre-upgrade-11-2-4' }).getByRole('button', { name: 'roll back' }), { wait: 1800 });
    await s.click(P.getByRole('button', { name: /^roll back \d+ node/ }), { wait: 6500 });
    await s.moveTo(P.locator('.cp-row').filter({ hasText: 'pre-upgrade-11-2-4' }).locator('.cp-meta'));
    await s.pause(1800);
  },

  async 'checkpoint-backup'(s) {
    const { page: P } = s;
    const header = P.locator('.lab-group, section').filter({ hasText: 'edge-f5-ha' }).first();
    await s.click(header.getByRole('button', { name: 'checkpoints', exact: true }), { wait: 900 });
    await s.click(s.button('+ new checkpoint'), { wait: 900 });
    await s.type(P.getByLabel('checkpoint name'), 'golden-17-1-2');
    await s.click(P.locator('input[name=cp-mode][value=backup]'), { wait: 1500 });
    await s.moveTo(P.getByLabel('backup storage'));
    await P.getByLabel('backup storage').selectOption('nas');
    await s.pause(1200);
    await s.click(P.locator('input[name=cp-vzmode][value=stop]'), { wait: 1500 });
    await s.click(s.button('take checkpoint'), { wait: 7000 });
    await s.moveTo(P.locator('.cp-row').filter({ hasText: 'golden-17-1-2' }).locator('.cp-meta'));
    await s.pause(2500);
  },

  async 'labber-mgmt'(s) {
    const { page: P } = s;
    await s.click(s.button('settings'), { wait: 600 });
    await s.click(P.locator('.settings-nav-item', { hasText: 'Lab mgmt network' }), { wait: 1500 });
    await s.click(s.button('test'), { wait: 2500 });
    await s.click(s.button('DHCP leases'), { wait: 1800 });
    await s.click(s.button('events'), { wait: 1800 });
    await s.click(s.button('nodes & access'), { wait: 1500 });
    await P.keyboard.press('Escape');
    await s.pause(600);
    await s.moveTo(P.getByText('198.51.100.20:20013').first());
    await s.pause(1800);
  },

  async runbooks(s) {
    const { page: P } = s;
    await s.click(s.button('runbooks'), { wait: 1000 });
    await s.type(P.getByPlaceholder('search runbooks…'), 'f5');
    await s.pause(1500);
    await P.mouse.wheel(0, 350);
    await s.pause(1200);
    await s.click(P.locator('button[data-tab=store]'), { wait: 2200 });
    await s.click(P.locator('button[data-tab=runs]'), { wait: 1800 });
  },

  async templates(s) {
    await s.click(s.button('templates'), { wait: 2500 });
    await s.page.mouse.wheel(0, 300);
    await s.pause(1500);
  },

  async activity(s) {
    const { page: P } = s;
    await s.click(s.button('settings'), { wait: 600 });
    await s.click(P.locator('.settings-nav-item[data-panel=activity]'), { wait: 2500 });
  },

  // Last: applying it replaces the demo's Proxmox connection settings.
  async 'setup-wizard'(s) {
    const { page: P } = s;
    await s.click(s.button('settings'), { wait: 600 });
    await s.click(P.locator('#setupwiz-open-btn'), { wait: 900 });
    await s.type(P.locator('#setupwiz-host'), 'https://pve.example.test:8006');
    await s.click(P.locator('#setupwiz-probe-btn'), { wait: 1500 });
    await s.click(P.getByLabel(/I compared this/), { wait: 500 });
    await s.type(P.locator('#setupwiz-password'), 'rootpw', { delay: 80 });
    await s.click(P.locator('#setupwiz-login-btn'), { wait: 2000 });
    const node = P.getByLabel('Proxmox node labber builds labs on');
    await s.moveTo(node);
    await node.selectOption({ index: 1 });
    await s.pause(800);
    await s.click(P.locator('#setupwiz-replace'), { wait: 400 });
    await s.click(P.locator('#setupwiz-plan-btn'), { wait: 2000 });
    await P.mouse.wheel(0, 500);
    await s.pause(1500);
    await P.mouse.wheel(0, 900);
    await s.pause(1000);
    await s.type(P.locator('#setupwiz-confirm-input'), 'pve1');
    await s.click(P.locator('#setupwiz-apply-btn'), { wait: 4000 });
    await P.mouse.wheel(0, 900);
    await s.pause(2000);
  },
};

const { 'setup-wizard': setupWizard, ...beforeWizard } = SCENES;
module.exports = { SCENES: { ...beforeWizard, ...require('./scenes-070').SCENES_070, 'setup-wizard': setupWizard } };
