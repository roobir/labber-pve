// Records the README animations: starts a fresh demo world (server.js), plays
// every scene in scenes.js in its own recorded browser window, and turns each
// video into an optimised GIF in docs/media/.
//
//   npm run record                 every scene
//   npm run record -- checkpoints  only the named scene(s)
//   HEADED=1 npm run record -- x   watch it play
//
// Needs Google Chrome (Playwright drives it; no browser download) and ffmpeg.
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { open, BASE } = require('./stage');
const { SCENES } = require('./scenes');

const OUT = path.join(__dirname, '..', 'docs', 'media');
const TMP = path.join(__dirname, 'out');
const WIDTH = Number(process.env.GIF_WIDTH || 1024);

async function startDemo() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { if (/listening on port/.test(String(d))) resolve(); });
    server.on('exit', (code) => reject(new Error(`demo server exited (${code})`)));
  });
  return server;
}

// Two-pass palette per GIF; only changed rectangles are re-encoded per frame.
function toGif(video, gif, trimStart) {
  const filter = `fps=12,scale=${WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(trimStart), '-i', video, '-vf', filter, gif]);
}

async function record(name) {
  const dir = path.join(TMP, name);
  fs.rmSync(dir, { recursive: true, force: true });
  const stage = await open({ video: dir, headless: !process.env.HEADED, signedIn: name !== 'login' });
  if (name !== 'login') await stage.page.goto(`${BASE}/`);
  await stage.page.waitForLoadState('networkidle').catch(() => {});
  await stage.pause(900);
  await SCENES[name](stage);
  await stage.pause(600);
  const video = await stage.page.video().path();
  await stage.context.close();
  await stage.browser.close();
  const gif = path.join(OUT, `${name}.gif`);
  toGif(video, gif, 0.5);
  console.log(`${name}: ${gif} (${(fs.statSync(gif).size / 1024 / 1024).toFixed(1)} MB)`);
}

async function main() {
  const wanted = process.argv.slice(2);
  for (const n of wanted) if (!SCENES[n]) throw new Error(`no scene called "${n}" (have: ${Object.keys(SCENES).join(', ')})`);
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startDemo();
  try {
    for (const name of Object.keys(SCENES)) if (!wanted.length || wanted.includes(name)) await record(name);
  } finally {
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
