import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createProxyServer } from '../server.mjs';
import { waitForTunnelUrl, waitForTunnelHealth } from '../src/tunnel.mjs';

const execFileAsync = promisify(execFile);
const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(root, '..');
const dataDir = join(repoRoot, 'data');
const infoPath = join(dataDir, 'local-preview-info.json');
const portalStatusPath = join(repoRoot, 'portal', 'status.json');
const moonlightDir = join(dataDir, 'moonlight-web', 'package');
const moonlightExe = join(moonlightDir, process.platform === 'win32' ? 'web-server.exe' : 'web-server');
const moonlightUrlFile = process.env.MOONLIGHT_WEB_URL_FILE
  ? join(repoRoot, process.env.MOONLIGHT_WEB_URL_FILE)
  : join(dataDir, 'moonlight-url.txt');

const LOCAL_HOST = process.env.HOST || '127.0.0.1';
const LOCAL_PORT = Number(process.env.PORT || 8787);
const MOONLIGHT_PORT = Number(process.env.MOONLIGHT_WEB_PORT || 8080);
const ENABLE_MOONLIGHT = process.env.ENABLE_MOONLIGHT_WEB !== '0';
const PUBLISH_TO_GITHUB = process.env.PUBLISH_TO_GITHUB !== '0';
const EXPIRY_HOURS = Math.max(1, Number(process.env.PORTAL_EXPIRY_HOURS || 720));
const SESSION_MS = Math.min(24 * 60 * 60 * 1000, Math.max(60 * 60 * 1000, Number(process.env.SESSION_MS || 24 * 60 * 60 * 1000)));
const PROTOCOL = process.env.CLOUDFLARED_PROTOCOL || 'auto';
const EDGE_IP_VER = process.env.CLOUDFLARED_EDGE_IP_VERSION || '4';

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_BIN,
    join(repoRoot, 'tools', 'cloudflared.exe'),
    'C:\\Users\\Vynex\\Desktop\\sa\\tools\\cloudflared.exe',
    'cloudflared'
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === 'cloudflared' || existsSync(c)) return c;
  }
  throw new Error('cloudflared bulunamadi. .env icinde CLOUDFLARED_BIN ayarlayin.');
}

async function killChild(proc) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      await execFileAsync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 }).catch(() => {});
    } else {
      const exited = once(proc, 'exit');
      proc.kill('SIGTERM');
      const timer = setTimeout(() => proc.kill('SIGKILL'), 3000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  } catch {}
}

async function publishToGitHub(proxyUrl, expiresAt, updatedAt) {
  const statusObj = {
    active: true,
    url: proxyUrl,
    expiresAt,
    mode: 'local-pc',
    updatedAt
  };
  await writeFile(`${infoPath}.tmp`, JSON.stringify(statusObj, null, 2) + '\n', 'utf8');
  await rename(`${infoPath}.tmp`, infoPath);
  await writeFile(`${portalStatusPath}.tmp`, JSON.stringify(statusObj, null, 2) + '\n', 'utf8');
  await rename(`${portalStatusPath}.tmp`, portalStatusPath);

  await execFileAsync(process.execPath, [join(repoRoot, 'scripts', 'update-readme.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, PREVIEW_INFO: infoPath },
    windowsHide: true,
    timeout: 15_000
  });

  if (!PUBLISH_TO_GITHUB) {
    console.log('[GitHub] PUBLISH_TO_GITHUB=0; yerel dosyalar guncellendi, push atlandi.');
    return true;
  }

  try {
    const { stdout: diffOut } = await execFileAsync(
      'git', ['status', '--porcelain', '--', 'portal/status.json', 'README.md'],
      { cwd: repoRoot, windowsHide: true, timeout: 10_000 }
    );
    if (!diffOut.trim()) {
      console.log('[GitHub] Link zaten guncel.');
      return true;
    }
    await execFileAsync('git', ['add', '--', 'portal/status.json', 'README.md'], { cwd: repoRoot, windowsHide: true, timeout: 10_000 });
    await execFileAsync('git', ['commit', '-m', 'chore: update live local PC tunnel URL'], { cwd: repoRoot, windowsHide: true, timeout: 15_000 });
    await execFileAsync('git', ['pull', '--rebase', '--autostash', 'origin', 'main'], { cwd: repoRoot, windowsHide: true, timeout: 30_000 });
    await execFileAsync('git', ['push', 'origin', 'main'], { cwd: repoRoot, windowsHide: true, timeout: 30_000 });
    console.log('[GitHub] Cloudflare linki GitHub ve GitHub Pages (status.json) uzerine yuklendi.');
    return true;
  } catch (err) {
    console.error('[GitHub] Push hatasi (5 dk sonra tekrar denenecek):', err.stderr || err.message);
    return false;
  }
}

async function startMoonlightWeb(cloudflaredBin, registerChild) {
  if (!ENABLE_MOONLIGHT) return null;
  if (!existsSync(moonlightExe)) {
    console.log(`[Moonlight Web] ${moonlightExe} bulunamadi; atlandi.`);
    return null;
  }
  await mkdir(join(moonlightDir, 'server'), { recursive: true });

  const launchServer = () => {
    const mlProc = spawn(moonlightExe, ['--bind-address', `127.0.0.1:${MOONLIGHT_PORT}`], {
      cwd: moonlightDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    registerChild(mlProc);
    mlProc.stdout?.on('data', () => {});
    mlProc.stderr?.on('data', () => {});
    mlProc.on('exit', code => {
      if (stopping) return;
      console.error(`[Moonlight Web] web-server kapandi (kod=${code}). 5 sn icinde yeniden baslatiliyor...`);
      setTimeout(() => { if (!stopping) launchServer(); }, 5000);
    });
    return mlProc;
  };

  const launchTunnel = async () => {
    if (stopping) return;
    const cfProc = spawn(
      cloudflaredBin,
      ['tunnel', '--no-autoupdate', '--protocol', PROTOCOL, '--edge-ip-version', EDGE_IP_VER, '--url', `http://127.0.0.1:${MOONLIGHT_PORT}`],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    registerChild(cfProc);

    const ac = new AbortController();
    const timeout = setTimeout(() => ac.abort(new Error('Moonlight Web tunnel timeout')), 45_000);
    try {
      const mlUrl = await waitForTunnelUrl(cfProc, { signal: ac.signal });
      await writeFile(moonlightUrlFile, mlUrl + '\n', 'utf8');
      console.log(`[Moonlight Web] Aktif (kalici veri: data/moonlight-web/package/server/data.json)`);
      console.log(`[Moonlight Web] URL: ${mlUrl}`);
    } catch (err) {
      console.error(`[Moonlight Web] Tunel acilamadi: ${err.message}. 10 sn sonra tekrar denenecek...`);
      await killChild(cfProc);
      setTimeout(() => { if (!stopping) void launchTunnel(); }, 10_000);
      return;
    } finally {
      clearTimeout(timeout);
    }

    cfProc.on('exit', code => {
      if (stopping) return;
      console.error(`[Moonlight Web] Tunel kapandi (kod=${code}). 5 sn icinde yeniden baslatiliyor...`);
      setTimeout(() => { if (!stopping) void launchTunnel(); }, 5000);
    });
  };

  launchServer();
  await new Promise(r => setTimeout(r, 1200));
  await launchTunnel();
}

let stopping = false;
let proxyServer = null;
const children = new Set();

function registerChild(proc) {
  children.add(proc);
  proc.on('exit', () => children.delete(proc));
}

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log('\nYerel proxy kapatiliyor...');
  const kills = [...children].map(killChild);
  if (proxyServer?.listening) kills.push(proxyServer.shutdown().catch(() => {}));
  await Promise.allSettled(kills);
  await rm(moonlightUrlFile, { force: true }).catch(() => {});
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

let activeProxyUrl = null;
let publishPending = false;
async function safePublish(url) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXPIRY_HOURS * 3600_000).toISOString();
  const updatedAt = now.toISOString();
  try {
    const ok = await publishToGitHub(url, expiresAt, updatedAt);
    publishPending = !ok;
  } catch {
    publishPending = true;
  }
}

async function runProxyTunnel(cloudflaredBin) {
  while (!stopping) {
    const ac = new AbortController();
    const cfProc = spawn(
      cloudflaredBin,
      ['tunnel', '--no-autoupdate', '--protocol', PROTOCOL, '--edge-ip-version', EDGE_IP_VER, '--url', `http://${LOCAL_HOST}:${LOCAL_PORT}`],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    registerChild(cfProc);
    cfProc.on('error', err => ac.abort(err));

    try {
      const url = await waitForTunnelUrl(cfProc, { signal: ac.signal });
      if (proxyServer?.listening) {
        await proxyServer.shutdown().catch(() => {});
      }
      proxyServer = createProxyServer({ publicOrigin: url, sessionMs: SESSION_MS });
      proxyServer.on('error', err => {
        console.error(`Sunucu hatasi (${LOCAL_HOST}:${LOCAL_PORT}): ${err.message}`);
      });
      proxyServer.listen(LOCAL_PORT, LOCAL_HOST);
      await once(proxyServer, 'listening');

      await waitForTunnelHealth(url, { signal: ac.signal });
      activeProxyUrl = url;

      console.log('==================================================================');
      console.log(' EV PC GITHUB PROXY AKTIF (Cloudflare + Tailscale)');
      console.log(` Cloudflare URL : ${url}`);
      console.log(` Portal URL     : https://vynex1999.github.io/Github-Proxy/`);
      console.log(` Yerel Sunucu   : http://${LOCAL_HOST}:${LOCAL_PORT}`);
      console.log(` PC Kontrol     : ${process.env.PC_AGENT_URL || 'http://127.0.0.1:10000'}`);
      console.log(` Tailscale IP   : ${process.env.HOME_PC_TS_IP || '100.66.11.80'}`);
      console.log('==================================================================');

      await safePublish(url);

      // Tunel kapanana kadar bekle, sonra otomatik yeniden baglan
      await new Promise(resolve => {
        cfProc.once('exit', code => {
          if (!stopping) {
            console.error(`[Cloudflare] Proxy tuneli kapandi (kod=${code}). 5 saniye icinde yeniden baslatiliyor...`);
          }
          resolve();
        });
      });
    } catch (err) {
      if (!stopping) {
        console.error(`[Cloudflare] Baslatma/saglik hatasi: ${err.message}. 5 saniye sonra tekrar denenecek...`);
      }
      await killChild(cfProc);
    }

    if (!stopping) {
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

setInterval(() => {
  if (!stopping && publishPending && activeProxyUrl) {
    void safePublish(activeProxyUrl);
  }
}, 5 * 60_000).unref?.();

try {
  await mkdir(dataDir, { recursive: true });
  const cloudflaredBin = findCloudflared();
  console.log(`Cloudflared: ${cloudflaredBin}`);
  if (!process.env.PROXY_PASSWORD) {
    console.log('Uyari: .env icinde PROXY_PASSWORD tanimli degil; varsayilan sifre kullaniliyor.');
  }
  await startMoonlightWeb(cloudflaredBin, registerChild);
  await runProxyTunnel(cloudflaredBin);
} catch (err) {
  console.error('Baslatma hatasi:', err.message);
  await shutdown(1);
}
