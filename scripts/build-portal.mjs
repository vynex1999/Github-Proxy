import { mkdir, cp, copyFile, readFile, writeFile } from 'node:fs/promises';
const directory = new URL('../portal-dist/', import.meta.url);
await mkdir(directory, { recursive: true });
await cp(new URL('../portal/', import.meta.url), directory, { recursive: true });
await copyFile(new URL('../public/style.css', import.meta.url), new URL('style.css', directory));
let status = { active: false };
const infoSource = process.env.PREVIEW_INFO || new URL('../portal/status.json', import.meta.url);
try {
  const raw = await readFile(infoSource, 'utf8');
  const info = JSON.parse(raw);
  if (process.env.PREVIEW_INFO || info?.active === true) {
    const url = new URL(info.url);
    if (url.protocol !== 'https:' || !(url.hostname.endsWith('.trycloudflare.com') || url.hostname.endsWith('.ts.net'))) throw new Error('Invalid preview URL');
    if (!Number.isFinite(Date.parse(info.expiresAt))) throw new Error('Invalid preview expiry');
    status = { active: true, url: url.origin, expiresAt: info.expiresAt };
    if (info.runUrl) status.runUrl = info.runUrl;
    if (info.mode) status.mode = info.mode;
    if (info.updatedAt) status.updatedAt = info.updatedAt;
  }
} catch (err) {
  if (process.env.PREVIEW_INFO) throw err;
}
await writeFile(new URL('status.json', directory), JSON.stringify(status) + '\n');
await writeFile(new URL('.nojekyll', directory), '');
console.log('GitHub Pages portal prepared.');
