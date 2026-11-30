// Reads backups back out of the Git repository for restore (lib/backup/
// restore.js), with the same client the backup pushes with (git-api.js):
//   listBackups -> the commits on the backup branch that touched the folder
//   readBackup  -> every file of the folder at one commit, { path: content }
// GitHub / GitHub Enterprise and Forgejo / Gitea share the commits and blob
// calls; listing the folder's tree differs (Forgejo pages its trees).
const { folderFiles } = require('./push-forgejo');

const MAX_COMMITS = 30;
const FETCH_CONCURRENCY = 6;
const refPath = (branch) => branch.split('/').map(encodeURIComponent).join('/');

async function listBackups(client, { branch, folder }) {
  const query = `sha=${refPath(branch)}&path=${encodeURIComponent(folder)}&per_page=${MAX_COMMITS}&limit=${MAX_COMMITS}`;
  const commits = await client.call('GET', `/{repo}/commits?${query}`);
  return (commits || []).map((c) => ({
    sha: c.sha,
    date: (c.commit && c.commit.author && c.commit.author.date) || c.created || null,
    message: String((c.commit && c.commit.message) || '').split('\n')[0],
  }));
}

// -> Map(relative path -> blob sha) of the folder at that commit.
async function folderBlobs(client, sha, folder) {
  if (client.kind === 'forgejo') return folderFiles(client, sha, folder);
  const commit = await client.call('GET', `/{repo}/git/commits/${sha}`);
  const tree = await client.call('GET', `/{repo}/git/trees/${commit.tree.sha}?recursive=true`);
  if (tree.truncated) throw new Error('the repository tree is too large to list in one go -- use a separate repository (or folder) per labber');
  const out = new Map();
  for (const e of tree.tree || []) if (e.type === 'blob' && e.path.startsWith(`${folder}/`)) out.set(e.path.slice(folder.length + 1), e.sha);
  return out;
}

async function blobText(client, sha) {
  const blob = await client.call('GET', `/{repo}/git/blobs/${sha}`);
  return blob.encoding === 'base64' ? Buffer.from(blob.content, 'base64').toString('utf-8') : String(blob.content || '');
}

async function readBackup(client, { sha, folder }) {
  const blobs = [...(await folderBlobs(client, sha, folder)).entries()];
  if (!blobs.length) throw new Error(`commit ${sha.slice(0, 8)} has no "${folder}" folder -- pick another backup`);
  const files = {};
  for (let i = 0; i < blobs.length; i += FETCH_CONCURRENCY) {
    const batch = blobs.slice(i, i + FETCH_CONCURRENCY);
    const texts = await Promise.all(batch.map(([, blobSha]) => blobText(client, blobSha)));
    batch.forEach(([p], n) => { files[p] = texts[n]; });
  }
  return files;
}

module.exports = { listBackups, readBackup };
