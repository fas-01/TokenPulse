import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UsageDB } from './db.js';
import { PricingEngine } from './pricing.js';
import { runFullScan, DEFAULT_DB_PATH } from './scanner.js';
import { getNetworkInfo } from './network.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const REAL_PUBLIC_DIR = fs.existsSync(PUBLIC_DIR) ? fs.realpathSync(PUBLIC_DIR) : PUBLIC_DIR;
const LIVE_QUOTAS_SCRIPT = path.resolve(__dirname, 'live_quotas.js');

const PORT = Number(process.env.PORT || 4848);
const HOST = process.argv.includes('--local-only')
  ? '127.0.0.1'
  : (process.argv.includes('--lan') ? '0.0.0.0' : (process.env.HOST || '127.0.0.1'));
const AUTH_TOKEN = process.env.AI_USAGE_TOKEN || '';

const ALLOWED_OAUTH_PROVIDERS = new Set([
  'codex',
  'antigravity',
  'claude-code',
  'github-copilot',
  'gemini-cli',
  'deepseek-harness',
  'kimi-code',
  'grok',
]);

const db = new UsageDB(process.env.AI_USAGE_DB || DEFAULT_DB_PATH);
const pricing = new PricingEngine();

let lastScanResult = null;
let scanning = false;
let scanTimer = null;
let cachedNetInfo = null;
let cachedNetAtMs = 0;

function getCachedNetworkInfo() {
  const now = Date.now();
  if (!cachedNetInfo || now - cachedNetAtMs > 60_000) {
    cachedNetInfo = getNetworkInfo(PORT, HOST);
    cachedNetAtMs = now;
  }
  return cachedNetInfo;
}

function triggerScan() {
  if (scanning) return lastScanResult;
  scanning = true;
  try {
    lastScanResult = { ...runFullScan(db, pricing), atMs: Date.now() };
    return lastScanResult;
  } finally {
    scanning = false;
  }
}

function extractLastJsonObject(stdout) {
  const text = String(stdout || '');
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed);
      } catch {}
    }
  }
  const idx = text.indexOf('{');
  if (idx !== -1) {
    try {
      return JSON.parse(text.slice(idx));
    } catch {}
  }
  return null;
}

function runLiveQuotas(args, stdinPayload = null, timeoutMs = 25_000) {
  return new Promise((resolve) => {
    if (stdinPayload !== null) {
      const child = spawn(process.execPath, [LIVE_QUOTAS_SCRIPT, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        finish({ ok: false, error: 'timeout' });
      }, timeoutMs);
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      child.stdout.on('data', (c) => { stdout += c.toString(); });
      child.stderr.on('data', (c) => { stderr += c.toString(); });
      child.stdin.on('error', () => {});
      child.on('error', (err) => finish({ ok: false, error: err.message }));
      child.on('close', () => {
        const parsed = extractLastJsonObject(stdout);
        if (parsed !== null) {
          finish(parsed);
          return;
        }
        finish({ ok: false, error: stderr.trim() || 'quota helper failed' });
      });
      child.stdin.end(stdinPayload);
    } else {
      execFile(process.execPath, [LIVE_QUOTAS_SCRIPT, ...args], { timeout: timeoutMs }, (err, stdout, stderr) => {
        const parsed = extractLastJsonObject(stdout);
        if (parsed !== null) {
          resolve(parsed);
          return;
        }
        if (err) {
          resolve({ ok: false, error: String(stderr || err.message || 'quota helper failed').trim() });
          return;
        }
        resolve({ ok: false, error: 'empty response' });
      });
    }
  });
}

function scheduleNextBackgroundScan() {
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
  const intervalSec = Number(db.getSettings().scanIntervalSec ?? 300);
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) return;
  const delayMs = Math.max(30, intervalSec) * 1000;
  scanTimer = setTimeout(() => {
    try {
      const res = triggerScan();
      if (res && res.newlyInserted > 0) {
        console.log(`[AI Usage Hub] Incremental scan: +${res.newlyInserted} new events (${res.parsedChangedFiles} changed, ${res.skippedUnchangedFiles} skipped, ${res.durationMs}ms)`);
      }
    } catch (err) {
      console.error('[AI Usage Hub] Background scan error:', err.message);
    } finally {
      scheduleNextBackgroundScan();
    }
  }, delayMs);
  scanTimer.unref();
}

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidIpv4Octet(s) {
  if (!/^(0|[1-9]\d{0,2})$/.test(s)) return false;
  const n = Number(s);
  return n >= 0 && n <= 255;
}

function isAllowedHost(host, tailscaleDns) {
  const h = String(host || '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (tailscaleDns && h === tailscaleDns.toLowerCase()) return true;
  const parts = h.split('.');
  if (parts.length === 4 && parts.every(isValidIpv4Octet)) {
    const [a, b] = parts.map(Number);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isAllowedOrigin(origin, tailscaleDns) {
  if (!origin || typeof origin !== 'string') return false;
  let u;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.origin !== origin) return false;
  if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== '/')) return false;
  return isAllowedHost(u.hostname, tailscaleDns);
}

function localDayStartMs(daysAgo) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.getTime();
}

function parseRangeParams(url) {
  const sp = url.searchParams;
  const range = sp.get('range') || '7d';
  const now = Date.now();
  let sinceMs = null;
  let untilMs = null;

  if (range === '24h') {
    sinceMs = now - 24 * 3600 * 1000;
  } else if (range === '7d') {
    sinceMs = localDayStartMs(6);
  } else if (range === '30d') {
    sinceMs = localDayStartMs(29);
  } else if (range === '90d') {
    sinceMs = localDayStartMs(89);
  } else if (range === '1y') {
    sinceMs = localDayStartMs(364);
  } else if (range === 'custom') {
    const s = sp.get('since');
    const u = sp.get('until');
    if (s) {
      const ms = Date.parse(`${s}T00:00:00`);
      if (Number.isFinite(ms)) sinceMs = ms;
    }
    if (u) {
      const ms = Date.parse(`${u}T23:59:59.999`);
      if (Number.isFinite(ms)) untilMs = ms;
    }
  }
  // range === 'all' => sinceMs = null, untilMs = null

  const granularity = sp.get('granularity') || (range === '24h' ? 'hour' : 'day');
  const provider = sp.get('provider') || 'all';
  const model = sp.get('model') || 'all';

  return { range, sinceMs, untilMs, granularity, provider, model };
}

function corsHeadersFor(origin, tailscaleDns) {
  if (origin && isAllowedOrigin(origin, tailscaleDns)) {
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
    };
  }
  return {};
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, 'Payload Too Large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Invalid JSON body');
    }
    return parsed;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Malformed JSON');
  }
}

function extractOAuthCode(rawCode) {
  let code = String(rawCode || '').trim();
  const m = /(?:^|[?&])code=([^&#]+)/.exec(code);
  if (m) {
    const part = m[1];
    try {
      code = decodeURIComponent(part.replace(/\+/g, ' '));
    } catch {
      code = part;
    }
  }
  return code;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer(async (req, res) => {
  const netInfo = getCachedNetworkInfo();
  const tailscaleDns = netInfo?.tailscale?.dnsName || '';
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const corsHeaders = corsHeadersFor(origin, tailscaleDns);

  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      if (origin && !isAllowedOrigin(origin, tailscaleDns)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      res.writeHead(204, {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    // CSRF protection: reject POST /api/* from disallowed non-empty Origin
    if (req.method === 'POST' && pathname.startsWith('/api/') && origin && !isAllowedOrigin(origin, tailscaleDns)) {
      sendJson(res, 403, { error: 'Forbidden' }, corsHeaders);
      return;
    }

    // Optional bearer / query token auth (constant-time)
    if (AUTH_TOKEN && pathname.startsWith('/api/')) {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const qTok = url.searchParams.get('token') || '';
      if (!safeEqualString(auth, `Bearer ${AUTH_TOKEN}`) && !safeEqualString(qTok, AUTH_TOKEN)) {
        sendJson(res, 401, { error: 'Unauthorized' }, corsHeaders);
        return;
      }
    }

    const isGet = req.method === 'GET' || req.method === 'HEAD';
    const isPost = req.method === 'POST';

    if (pathname === '/api/health') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      sendJson(res, 200, { ok: true, scanning, lastScan: lastScanResult }, corsHeaders);
      return;
    }

    if (pathname === '/api/overview') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const q = parseRangeParams(url);
      const overview = db.getOverview(q);
      const bounds = db.getDateBounds();
      const meta = db.getProvidersAndModels();
      const settings = db.getSettings();
      sendJson(res, 200, {
        query: q,
        bounds,
        settings,
        lastScan: lastScanResult,
        ...meta,
        ...overview,
      }, corsHeaders);
      return;
    }

    if (pathname === '/api/heatmap') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const provider = url.searchParams.get('provider') || 'all';
      const model = url.searchParams.get('model') || 'all';
      const days = db.getHeatmap({ provider, model });
      sendJson(res, 200, { days }, corsHeaders);
      return;
    }

    if (pathname === '/api/limits') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const summary = db.getLimitsSummary();
      const net = getCachedNetworkInfo();
      sendJson(res, 200, {
        ...summary,
        mobileUrl: net.mobileUrl,
        urls: net.urls,
        lastScan: lastScanResult,
      }, corsHeaders);
      return;
    }

    if (pathname === '/api/hourly-matrix') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const q = parseRangeParams(url);
      sendJson(res, 200, { cells: db.getHourlyMatrix(q) }, corsHeaders);
      return;
    }

    if (pathname === '/api/insights') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      sendJson(res, 200, db.getInsights(), corsHeaders);
      return;
    }

    if (pathname === '/api/sources') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const ratesMeta = db.getMeta('rates_meta');
      const loadedFrom = pricing.loadedFrom
        ? path.basename(pricing.loadedFrom)
        : (ratesMeta?.loadedFrom || 'fallback');
      const ratesCount = pricing.ratesMap.size > 0
        ? pricing.ratesMap.size
        : (Number(ratesMeta?.count) || 0);
      sendJson(res, 200, {
        sources: db.getScanSources(),
        bounds: db.getDateBounds(),
        ratesLoadedFrom: loadedFrom,
        ratesCount,
        lastScan: lastScanResult,
      }, corsHeaders);
      return;
    }

    if (pathname === '/api/network') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      if (url.searchParams.get('refresh') === '1') {
        cachedNetInfo = getNetworkInfo(PORT, HOST);
        cachedNetAtMs = Date.now();
        sendJson(res, 200, cachedNetInfo, corsHeaders);
        return;
      }
      sendJson(res, 200, getCachedNetworkInfo(), corsHeaders);
      return;
    }

    if (pathname === '/api/settings') {
      if (isGet) {
        sendJson(res, 200, db.getSettings(), corsHeaders);
        return;
      }
      if (isPost) {
        const body = await readJsonBody(req);
        let saved;
        try {
          saved = db.saveSettings(body);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
        scheduleNextBackgroundScan();
        sendJson(res, 200, saved, corsHeaders);
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, POST, OPTIONS' });
      return;
    }

    if (pathname === '/api/scan') {
      if (!isPost) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'POST, OPTIONS' }); return; }
      const result = triggerScan() || { ok: true, scanning: true, newlyInserted: 0, durationMs: 0 };
      await runLiveQuotas(['fetch']);
      sendJson(res, 200, result, corsHeaders);
      return;
    }

    if (pathname === '/api/quotas/refresh') {
      if (!isPost) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'POST, OPTIONS' }); return; }
      const result = await runLiveQuotas(['fetch']);
      sendJson(res, 200, result, corsHeaders);
      return;
    }

    if (pathname === '/api/quotas/connect') {
      if (!isPost) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'POST, OPTIONS' }); return; }
      const body = await readJsonBody(req);
      const result = await runLiveQuotas(['connect', '-'], JSON.stringify(body));
      const isBadReq = result?.ok === false && (
        result?.error === 'invalid provider' ||
        result?.error === 'invalid json' ||
        result?.error === 'invalid connType'
      );
      sendJson(res, isBadReq ? 400 : 200, result, corsHeaders);
      return;
    }

    if (pathname === '/api/auth/start') {
      if (!isPost) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'POST, OPTIONS' }); return; }
      const body = await readJsonBody(req);
      const provider = String(url.searchParams.get('provider') || body.provider || '').trim();
      if (!ALLOWED_OAUTH_PROVIDERS.has(provider)) {
        sendJson(res, 400, { ok: false, error: 'invalid provider' }, corsHeaders);
        return;
      }
      const result = await runLiveQuotas(['auth-start', provider]);
      sendJson(res, 200, result, corsHeaders);
      return;
    }

    if (pathname === '/api/auth/submit') {
      if (!isPost) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'POST, OPTIONS' }); return; }
      const body = await readJsonBody(req);
      const provider = String(url.searchParams.get('provider') || body.provider || '').trim();
      if (!ALLOWED_OAUTH_PROVIDERS.has(provider)) {
        sendJson(res, 400, { ok: false, error: 'invalid provider' }, corsHeaders);
        return;
      }
      const code = extractOAuthCode(body.code);
      const result = await runLiveQuotas(['auth-submit', provider, code]);
      sendJson(res, 200, result, corsHeaders);
      return;
    }

    if (pathname === '/api/export') {
      if (!isGet) { sendJson(res, 405, { error: 'Method Not Allowed' }, { ...corsHeaders, Allow: 'GET, HEAD, OPTIONS' }); return; }
      const format = url.searchParams.get('format') || 'csv';
      const rows = db.getDailyExportRows();
      if (format === 'json') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ai-usage-daily.json"',
          'Cache-Control': 'no-store',
          ...corsHeaders,
        });
        res.end(JSON.stringify(rows, null, 2));
        return;
      }
      const header = 'day,requests,input_tokens,cached_input_tokens,cache_write_tokens,output_tokens,reasoning_tokens,total_tokens,cost_usd,cache_savings_usd\n';
      const csv = header + rows.map((r) => [
        r.bucket, r.requests, r.inputTokens, r.cachedInputTokens, r.cacheWriteTokens,
        r.outputTokens, r.reasoningTokens, r.totalTokens,
        Number(r.costUsd).toFixed(6), Number(r.cacheSavingsUsd).toFixed(6),
      ].join(',')).join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="ai-usage-daily.csv"',
        'Cache-Control': 'no-store',
        ...corsHeaders,
      });
      res.end(csv);
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not Found' }, corsHeaders);
      return;
    }

    // Static files with strict realpath traversal protection
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (/[\x00-\x1f\x7f]/.test(decodedPath)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
    const candidate = path.resolve(REAL_PUBLIC_DIR, rel);
    let realTarget;
    try {
      realTarget = fs.realpathSync(candidate);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    if (!realTarget.startsWith(REAL_PUBLIC_DIR + path.sep)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    let st;
    try {
      st = fs.statSync(realTarget);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    if (!st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(realTarget);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    const stream = fs.createReadStream(realTarget);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message }, corsHeaders);
      return;
    }
    console.error('[server error]', err);
    sendJson(res, 500, { error: 'Internal Server Error' }, corsHeaders);
  }
});

// Initial scan on startup
const initRes = triggerScan();
console.log(`[AI Usage Hub] Initial scan: ${initRes.totalArchivedEvents} archived events (${initRes.newlyInserted} new) in ${initRes.durationMs}ms`);
if (initRes.minDay && initRes.maxDay) {
  console.log(`[AI Usage Hub] Archive span: ${initRes.minDay} -> ${initRes.maxDay}`);
}

// Background incremental scan (dynamically follows scanIntervalSec)
scheduleNextBackgroundScan();

server.listen(PORT, HOST, () => {
  const net = getNetworkInfo(PORT, HOST);
  console.log(`[TokenPulse] Server listening on http://${HOST}:${PORT}`);
  console.log(`  Local:     ${net.urls.local}`);
  if (HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1') {
    console.log('  Network:   localhost only (set HOST=0.0.0.0 or pass --lan to expose on LAN/Tailscale)');
  } else {
    if (net.urls.tailscaleIp) console.log(`  Tailscale: ${net.urls.tailscaleIp}`);
    if (net.urls.tailscaleDns) console.log(`  MagicDNS:  ${net.urls.tailscaleDns}`);
    if (net.urls.lan) console.log(`  LAN:       ${net.urls.lan}`);
  }
});
