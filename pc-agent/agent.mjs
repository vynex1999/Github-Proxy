import http from 'node:http';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';

const PORT = Number(process.env.PC_AGENT_PORT || 10000);
const BIND_HOST = process.env.PC_AGENT_HOST || '0.0.0.0';
const PASSWORD = process.env.PC_CONTROL_PASSWORD || '';
const SUNSHINE_EXE = process.env.SUNSHINE_EXE || 'C:\\Program Files\\Sunshine\\sunshine.exe';

if (!PASSWORD || PASSWORD.length < 6) {
  console.error('PC_CONTROL_PASSWORD en az 6 karakter olmali.');
  process.exit(1);
}

const attempts = new Map();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 60_000;

function checkPassword(provided, remoteIp) {
  const now = Date.now();
  const rec = attempts.get(remoteIp) || { count: 0, until: 0 };
  if (rec.until > now) return { ok: false, locked: true };
  if (rec.until && rec.until <= now) { rec.count = 0; rec.until = 0; }

  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(PASSWORD, 'utf8');
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (match) {
    attempts.delete(remoteIp);
    return { ok: true, locked: false };
  }
  rec.count += 1;
  if (rec.count >= MAX_ATTEMPTS) rec.until = now + WINDOW_MS;
  attempts.set(remoteIp, rec);
  return { ok: false, locked: rec.until > now };
}

function isSunshineRunning() {
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq sunshine.exe" /NH', { encoding: 'utf8' });
    return out.toLowerCase().includes('sunshine.exe');
  } catch {
    return false;
  }
}

function getTailscaleIp() {
  try {
    const out = execSync('powershell -NoProfile -Command "(Get-NetIPAddress -InterfaceAlias \'*Tailscale*\' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress"', { encoding: 'utf8', windowsHide: true }).trim();
    return out || '100.66.11.80';
  } catch {
    return '100.66.11.80';
  }
}

function readJson(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') {
    res.writeHead(405).end(JSON.stringify({ error: 'Sadece POST desteklenir.' }));
    return;
  }

  const body = await readJson(req);
  const supplied = req.headers['x-pc-password'] || body.password || '';
  const auth = checkPassword(supplied, req.socket.remoteAddress || 'unknown');
  if (auth.locked) {
    res.writeHead(429).end(JSON.stringify({ error: 'Cok fazla hatali deneme. 1 dakika bekle.' }));
    return;
  }
  if (!auth.ok) {
    res.writeHead(403).end(JSON.stringify({ error: 'Bilgisayar kontrol sifresi hatali.' }));
    return;
  }

  const urlPath = (req.url || '').split('?')[0];
  if (urlPath === '/pc/status') {
    const running = isSunshineRunning();
    const tsIp = getTailscaleIp();
    res.writeHead(200).end(JSON.stringify({
      ok: true,
      online: true,
      sunshineRunning: running,
      sunshineStatus: running ? 'Running' : 'Stopped',
      tailscaleIp: tsIp,
      sunshineWebUi: `https://${tsIp}:47990`,
      hostname: process.env.COMPUTERNAME || 'vynex'
    }));
    return;
  }

  if (urlPath === '/pc/start-sunshine') {
    if (!isSunshineRunning()) {
      spawn(SUNSHINE_EXE, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
    res.writeHead(200).end(JSON.stringify({ ok: true, message: 'Sunshine baslatildi.', sunshineRunning: true, sunshineStatus: 'Running' }));
    return;
  }

  if (urlPath === '/pc/shutdown') {
    try {
      execSync('shutdown /s /t 10 /c "Uzaktan kapatma istegi"', { stdio: 'ignore' });
      res.writeHead(200).end(JSON.stringify({ ok: true, message: 'Bilgisayar 10 saniye icinde kapanacak.' }));
    } catch (err) {
      res.writeHead(500).end(JSON.stringify({ error: `Kapatma basarisiz: ${err.message}` }));
    }
    return;
  }

  if (urlPath === '/pc/cancel-shutdown') {
    try {
      execSync('shutdown /a', { stdio: 'ignore' });
      res.writeHead(200).end(JSON.stringify({ ok: true, message: 'Kapatma iptal edildi.' }));
    } catch {
      res.writeHead(200).end(JSON.stringify({ ok: true, message: 'Bekleyen kapatma yok.' }));
    }
    return;
  }

  res.writeHead(404).end(JSON.stringify({ error: 'Bilinmeyen islem.' }));
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`PC Control Agent listening on http://${BIND_HOST}:${PORT}`);
  console.log(`Tailscale IP: ${getTailscaleIp() || 'bulunamadi'}`);
});
