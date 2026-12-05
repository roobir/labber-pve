// The recording stage shared by every scene (record.js): a browser window of
// a fixed size, a visible mouse pointer that glides to what it clicks, typing
// at a human pace, and the demo login. Playwright records the window to video;
// record.js turns each video into a GIF.
const { chromium } = require('playwright');

const BASE = process.env.DEMO_URL || 'http://localhost:8199';
const SIZE = { width: 1280, height: 800 };

// A pointer drawn into the page: headless video has no cursor of its own.
const POINTER = `
  window.addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div');
    dot.id = 'demo-pointer';
    Object.assign(dot.style, { position: 'fixed', left: '-40px', top: '-40px', width: '18px', height: '18px', zIndex: 2147483647,
      pointerEvents: 'none', borderRadius: '50%', background: 'rgba(255,255,255,0.85)', boxShadow: '0 0 0 2px rgba(0,0,0,0.6)',
      transform: 'translate(-50%, -50%)', transition: 'width .12s, height .12s' });
    document.body.appendChild(dot);
    document.addEventListener('mousemove', (e) => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
    document.addEventListener('mousedown', () => { dot.style.width = dot.style.height = '12px'; }, true);
    document.addEventListener('mouseup', () => { dot.style.width = dot.style.height = '18px'; }, true);
  });`;

// Signs in outside the recording, so a scene's video starts on the page it
// shows rather than on the login form.
async function signedInState(browser) {
  const context = await browser.newContext({ viewport: SIZE });
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.locator('input[name=username], #username').first().fill('demo');
  await page.locator('input[type=password]').first().fill('labberdemo');
  await page.getByRole('button', { name: 'connect' }).click();
  await page.waitForURL(`${BASE}/`);
  const state = await context.storageState();
  await context.close();
  return state;
}

async function open({ video, headless = true, signedIn = false } = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless });
  const storageState = signedIn ? await signedInState(browser) : undefined;
  const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1, storageState, ...(video ? { recordVideo: { dir: video, size: SIZE } } : {}) });
  await context.addInitScript(POINTER);
  const page = await context.newPage();
  let at = { x: SIZE.width / 2, y: SIZE.height / 2 };

  const pause = (ms) => page.waitForTimeout(ms);
  async function moveTo(target, { steps = 18 } = {}) {
    const box = await target.boundingBox();
    if (!box) throw new Error(`not visible: ${target}`);
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(to.x, to.y, { steps });
    at = to;
    return to;
  }
  async function click(target, { wait = 350 } = {}) {
    await target.scrollIntoViewIfNeeded();
    await moveTo(target);
    await pause(150);
    await target.click();
    await pause(wait);
  }
  async function type(target, text, { delay = 55, clear = true } = {}) {
    await click(target, { wait: 100 });
    if (clear) await target.fill('');
    await target.pressSequentially(text, { delay });
  }
  async function login() {
    await page.goto(`${BASE}/login`);
    await page.locator('input[name=username], #username').first().fill('demo');
    await page.locator('input[type=password]').first().fill('labberdemo');
    await page.getByRole('button', { name: 'connect' }).click();
    await page.waitForURL(`${BASE}/`);
  }
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true }).filter({ visible: true }).first();

  return { browser, context, page, pause, moveTo, click, type, login, button, base: BASE, get at() { return at; } };
}

module.exports = { open, BASE, SIZE };
