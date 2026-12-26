import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UsageDB } from './db.js';
import { DEFAULT_DB_PATH } from './scanner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DB_PATH = process.env.AI_USAGE_DB || DEFAULT_DB_PATH;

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

const isSafeProviderId = (p) => typeof p === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(p);

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function resolveCodexHome() {
  if (process.env.CODEX_HOME && fs.existsSync(process.env.CODEX_HOME)) {
    const envHome = process.env.CODEX_HOME.replace(/\/+$/, '');
    return path.basename(envHome) === 'sessions' ? path.dirname(envHome) : envHome;
  }
  const summaryCache = path.join(os.homedir(), '.t3', 'userdata', 'usage-summary-cache-v1.json');
  if (fs.existsSync(summaryCache)) {
    try {
      const data = JSON.parse(fs.readFileSync(summaryCache, 'utf8'));
      const entry0 = Array.isArray(data?.entries) ? data.entries[0] : null;
      const rawSources = entry0?.summary?.sources ?? data?.sources;
      const sources = Array.isArray(rawSources) ? rawSources : Object.values(rawSources || {});
      for (const src of sources) {
        if (!src || src.status !== 'ok') continue;
        const rawPath = src?.fingerprint?.resolvedHomePath;
        const provider = String(src?.fingerprint?.provider || src.provider || src.source || src.id || '').toLowerCase();
        const isCodex = provider.includes('codex') || (typeof rawPath === 'string' && rawPath.toLowerCase().includes(`${path.sep}.codex`));
        if (!isCodex) continue;
        if (typeof rawPath === 'string' && rawPath.trim()) {
          const clean = rawPath.replace(/\/+$/, '');
          const home = path.basename(clean) === 'sessions' ? path.dirname(clean) : clean;
          if (fs.existsSync(home)) return home;
        }
      }
    } catch {}
  }
  return null;
}

function findBin(name) {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', name),
    path.join(os.homedir(), '.npm-global', 'bin', name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  // Also check current nvm node bin dir
  const nodeDir = path.dirname(process.execPath);
  candidates.unshift(path.join(nodeDir, name));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function windowLabelFromMins(mins, prefix = '') {
  let base = 'Session';
  if (mins >= 28000) base = 'Monthly';
  else if (mins >= 5000) base = 'Weekly';
  else if (mins >= 1200) base = 'Daily';
  return prefix ? `${prefix} ${base.toLowerCase()}` : base;
}

function parseDurationToSec(str) {
  let sec = 0;
  const d = str.match(/(\d+)\s*d/i);
  const h = str.match(/(\d+)\s*h/i);
  const m = str.match(/(\d+)\s*m/i);
  if (d) sec += Number(d[1]) * 86400;
  if (h) sec += Number(h[1]) * 3600;
  if (m) sec += Number(m[1]) * 60;
  return sec;
}

/* Generic quota extractor for JSON & TUI text outputs (agy, claude /usage, copilot /usage, dsh /usage) */
function extractQuotasGeneric(provider, rawText) {
  const quotas = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const nowMs = Date.now();

  const walkObj = (node, groupHint = '') => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item) => walkObj(item, groupHint));
      return;
    }
    const label = String(node.label || node.name || node.title || node.window || node.modelGroup || node.group || groupHint || '').trim();
    const hasPct = (
      node.remainingFraction != null || node.remaining_fraction != null ||
      node.remainingRatio != null || node.remaining_ratio != null ||
      node.usedFraction != null || node.used_fraction != null ||
      node.remainingPercent != null || node.remaining_percent != null ||
      node.usedPercent != null || node.used_percent != null ||
      node.percentLeft != null ||
      (node.remaining != null && node.limit != null && Number(node.limit) > 0)
    );

    if (hasPct && label) {
      let usedPct = 0;
      if (node.usedPercent != null || node.used_percent != null) {
        usedPct = Number(node.usedPercent ?? node.used_percent);
      } else if (node.usedFraction != null || node.used_fraction != null) {
        usedPct = Number(node.usedFraction ?? node.used_fraction) * 100;
      } else if (
        node.remainingFraction != null || node.remaining_fraction != null ||
        node.remainingRatio != null || node.remaining_ratio != null
      ) {
        const remFrac = Number(
          node.remainingFraction ?? node.remaining_fraction ??
          node.remainingRatio ?? node.remaining_ratio
        );
        usedPct = (1 - remFrac) * 100;
      } else if (node.remainingPercent != null || node.remaining_percent != null || node.percentLeft != null) {
        const rem = Number(node.remainingPercent ?? node.remaining_percent ?? node.percentLeft);
        usedPct = (rem > 0 && rem < 1 && !Number.isInteger(rem)) ? (1 - rem) * 100 : (100 - rem);
      } else {
        const rem = Number(node.remaining);
        const lim = Number(node.limit);
        usedPct = Math.max(0, Math.min(100, ((lim - rem) / lim) * 100));
      }
      if (!Number.isFinite(usedPct)) return;

      let resetsAtSec = 0;
      const rawReset = node.resetTime ?? node.reset_time ?? node.resetsAt ?? node.resets_at ?? node.resetAt;
      if (typeof rawReset === 'number') {
        resetsAtSec = rawReset > 1e11 ? Math.floor(rawReset / 1000) : Math.floor(rawReset);
      } else if (typeof rawReset === 'string') {
        const parsedMs = Date.parse(rawReset);
        if (Number.isFinite(parsedMs) && parsedMs > 0) resetsAtSec = Math.floor(parsedMs / 1000);
        else {
          const dur = parseDurationToSec(rawReset);
          if (dur > 0) resetsAtSec = nowSec + dur;
        }
      }

      let winMins = Number(node.windowMinutes ?? node.window_minutes ?? node.windowDurationMins) || 0;
      if (!winMins) winMins = /month/i.test(label) ? 43200 : (/week/i.test(label) ? 10080 : 300);
      if (!resetsAtSec) resetsAtSec = nowSec + winMins * 60;

      quotas.push({
        quotaKey: `${provider}:${quotas.length}:${label}`,
        windowLabel: label,
        windowMinutes: winMins,
        usedPercent: Math.max(0, Math.min(100, usedPct)),
        resetsAtSec,
        resetCredits: 0,
        sortOrder: quotas.length,
        recordedAtMs: nowMs,
      });
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') {
        const nextHint = (typeof node.name === 'string' || typeof node.group === 'string' || typeof node.title === 'string')
          ? String(node.name || node.group || node.title)
          : (/^[A-Za-z]/.test(k) && !['data', 'result', 'quotas', 'windows', 'limits', 'items', 'pools', 'buckets'].includes(k) ? k : groupHint);
        walkObj(v, nextHint);
      }
    }
  };

  let textToScan = rawText;
  for (const line of rawText.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('{') || line.startsWith('[')) {
      try {
        const parsed = JSON.parse(line);
        walkObj(parsed);
        if (typeof parsed.result === 'string') textToScan += '\n' + parsed.result;
        if (typeof parsed.response === 'string') textToScan += '\n' + parsed.response;
        if (typeof parsed.content === 'string') textToScan += '\n' + parsed.content;
      } catch {}
    }
  }
  if (quotas.length > 0) return quotas;

  for (const line of textToScan.split('\n')) {
    const clean = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
    if (!clean) continue;
    const leftMatch = clean.match(/^(.+?)\s+(\d+(?:\.\d+)?)%\s*(?:left|remaining)/i);
    const usedMatch = !leftMatch && clean.match(/^(.+?)\s+(\d+(?:\.\d+)?)%\s*used/i);
    if (leftMatch || usedMatch) {
      const label = (leftMatch ? leftMatch[1] : usedMatch[1]).replace(/^[•\-*|\s█░▓▒]+|[|:\s█░▓▒]+$/g, '').trim();
      if (!label || label.length > 48) continue;
      const pct = Number(leftMatch ? leftMatch[2] : usedMatch[2]);
      if (!Number.isFinite(pct)) continue;
      const usedPct = leftMatch ? (100 - pct) : pct;
      const dur = parseDurationToSec(clean);
      const winMins = /month/i.test(label) ? 43200 : (/week/i.test(label) ? 10080 : 300);
      quotas.push({
        quotaKey: `${provider}:${quotas.length}:${label}`,
        windowLabel: label,
        windowMinutes: winMins,
        usedPercent: Math.max(0, Math.min(100, usedPct)),
        resetsAtSec: dur > 0 ? (nowSec + dur) : (nowSec + winMins * 60),
        resetCredits: 0,
        sortOrder: quotas.length,
        recordedAtMs: nowMs,
      });
    }
  }
  return quotas;
}

/* ---------- 1. OpenAI Codex CLI (`codex`) ---------- */
async function fetchCodexLiveQuota(db) {
  const codexBin = findBin('codex');
  if (!codexBin) {
    db.upsertProviderAuth({ provider: 'codex', cliInstalled: false, authenticated: false, message: 'cli_not_found' });
    return { provider: 'codex', ok: false, reason: 'cli_not_found' };
  }

  const resolvedHome = resolveCodexHome();
  const env = { ...process.env };
  if (resolvedHome) env.CODEX_HOME = resolvedHome;

  const rpcRes = await new Promise((resolve) => {
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; resolve(val); } };
    const proc = spawn(codexBin, ['app-server'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    proc.stdin.on('error', () => {});
    let outBuf = '', errBuf = '';
    const timer = setTimeout(() => { try { proc.kill(); } catch {} finish({ error: 'timeout' }); }, 5000);

    proc.stderr.on('data', (c) => { errBuf += c.toString(); });
    proc.stdout.on('data', (chunk) => {
      outBuf += chunk.toString();
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n');
            proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} }) + '\n');
          } else if (msg.id === 2) {
            clearTimeout(timer);
            try { proc.kill(); } catch {}
            finish(msg);
          }
        } catch {}
      }
    });
    proc.on('error', (e) => { clearTimeout(timer); finish({ error: e.message }); });
    proc.on('close', () => { clearTimeout(timer); finish({ error: errBuf || 'closed' }); });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'tokenpulse', version: '1.1.0' } } }) + '\n');
  });

  if (rpcRes.error) {
    const errMsg = String(rpcRes.error?.message || rpcRes.error || 'login_required');
    db.upsertProviderAuth({ provider: 'codex', cliInstalled: true, authenticated: false, message: errMsg });
    return { provider: 'codex', ok: false, reason: errMsg };
  }

  const res = rpcRes.result || {};
  const byId = res.rateLimitsByLimitId || (res.rateLimits ? { codex: res.rateLimits } : {});
  const resetCredits = Number(res.rateLimitResetCredits?.availableCount) || 0;
  const quotas = [];
  let planType = '';
  const now = Date.now();
  let order = 0;

  for (const [limId, lim] of Object.entries(byId)) {
    if (!lim || typeof lim !== 'object') continue;
    if (lim.planType && !planType) planType = String(lim.planType);
    const prefix = (lim.limitName && limId !== 'codex') ? String(lim.limitName) : '';
    if (lim.primary && Number.isFinite(Number(lim.primary.usedPercent))) {
      const mins = Number(lim.primary.windowDurationMins ?? lim.primary.window_minutes) || 300;
      quotas.push({ quotaKey: `codex:${limId}:primary`, windowLabel: windowLabelFromMins(mins, prefix), windowMinutes: mins, usedPercent: Number(lim.primary.usedPercent), resetsAtSec: Number(lim.primary.resetsAt ?? lim.primary.resets_at) || 0, resetCredits, sortOrder: order++, recordedAtMs: now });
    }
    if (lim.secondary && Number.isFinite(Number(lim.secondary.usedPercent))) {
      const mins = Number(lim.secondary.windowDurationMins ?? lim.secondary.window_minutes) || 10080;
      quotas.push({ quotaKey: `codex:${limId}:secondary`, windowLabel: windowLabelFromMins(mins, prefix), windowMinutes: mins, usedPercent: Number(lim.secondary.usedPercent), resetsAtSec: Number(lim.secondary.resetsAt ?? lim.secondary.resets_at) || 0, resetCredits: 0, sortOrder: order++, recordedAtMs: now });
    }
  }

  if (quotas.length === 0) {
    db.upsertProviderAuth({ provider: 'codex', cliInstalled: true, authenticated: false, message: 'login_required' });
    return { provider: 'codex', ok: false, reason: 'login_required' };
  }

  db.replaceProviderQuotas('codex', quotas);
  db.upsertProviderAuth({ provider: 'codex', cliInstalled: true, authenticated: true, planType, message: 'ok' });
  return { provider: 'codex', ok: true, count: quotas.length };
}

/* ---------- 2. Google Antigravity (`agy`) ---------- */
async function fetchAntigravityLiveQuota(db) {
  const agyBin = findBin('agy');
  if (!agyBin) {
    db.upsertProviderAuth({ provider: 'antigravity', cliInstalled: false, authenticated: false, message: 'cli_not_found' });
    return { provider: 'antigravity', ok: false, reason: 'cli_not_found' };
  }

  const runAgy = (args) => new Promise((resolve) => {
    const proc = spawn(agyBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { try { proc.kill(); } catch {} resolve({ out, timeout: true }); }, 6000);
    const check = (c) => {
      out += c.toString();
      if (/authentication required/i.test(out) || out.includes('accounts.google.com/o/oauth2/auth')) {
        clearTimeout(timer);
        try { proc.kill(); } catch {}
        resolve({ out, needsLogin: true });
      }
    };
    proc.stdout.on('data', check);
    proc.stderr.on('data', check);
    proc.on('close', (code) => { clearTimeout(timer); resolve({ out, code }); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ out: e.message, error: true }); });
  });

  let res = await runAgy(['usage', '--json']);
  if (!res.needsLogin && (res.out.includes('unknown') || res.out.includes('ignored') || res.out.includes('Usage of agy'))) {
    res = await runAgy(['-p', '/usage', '--output-format', 'json']);
  }

  if (res.needsLogin) {
    db.upsertProviderAuth({ provider: 'antigravity', cliInstalled: true, authenticated: false, message: 'login_required' });
    return { provider: 'antigravity', ok: false, reason: 'login_required' };
  }

  const quotas = extractQuotasGeneric('antigravity', res.out || '');
  if (quotas.length > 0) {
    db.replaceProviderQuotas('antigravity', quotas);
    db.upsertProviderAuth({ provider: 'antigravity', cliInstalled: true, authenticated: true, message: 'ok' });
    return { provider: 'antigravity', ok: true, count: quotas.length };
  }

  db.upsertProviderAuth({ provider: 'antigravity', cliInstalled: true, authenticated: false, message: 'login_required' });
  return { provider: 'antigravity', ok: false, reason: 'no_quota_parsed' };
}

/* ---------- 3. Anthropic Claude Code (`claude`) ---------- */
async function fetchClaudeLiveQuota(db) {
  const claudeBin = findBin('claude');
  if (!claudeBin) {
    db.upsertProviderAuth({ provider: 'claude-code', cliInstalled: false, authenticated: false, message: 'cli_not_found' });
    return { provider: 'claude-code', ok: false, reason: 'cli_not_found' };
  }

  const statusRes = await new Promise((resolve) => {
    const proc = spawn(claudeBin, ['auth', 'status'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const t = setTimeout(() => { try { proc.kill(); } catch {} resolve({ code: 1, out }); }, 4000);
    proc.stdout.on('data', (c) => { out += c.toString(); });
    proc.stderr.on('data', (c) => { out += c.toString(); });
    proc.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
    proc.on('error', () => { clearTimeout(t); resolve({ code: 1, out: '' }); });
  });

  if (statusRes.code !== 0) {
    db.upsertProviderAuth({ provider: 'claude-code', cliInstalled: true, authenticated: false, message: 'login_required' });
    return { provider: 'claude-code', ok: false, reason: 'login_required' };
  }

  let planType = '';
  try {
    const stObj = JSON.parse(statusRes.out);
    planType = stObj.subscriptionType || stObj.plan || '';
  } catch {}

  // Query interactive `/usage` via short PTY session
  const ptyOut = await new Promise((resolve) => {
    const py = `
import os, pty, sys, time, select, subprocess, signal
master, slave = pty.openpty()
p = subprocess.Popen([sys.argv[1]], stdin=slave, stdout=slave, stderr=slave, close_fds=True, start_new_session=True)
os.close(slave)
buf = ""
sent = False
t0 = time.time()
try:
    while time.time() - t0 < 5.0:
        r, _, _ = select.select([master], [], [], 0.15)
        if r:
            try:
                c = os.read(master, 4096).decode("utf-8", errors="ignore")
                buf += c
                if not sent and (">" in buf or "Claude" in buf):
                    sent = True
                    os.write(master, b"/usage\\r")
                elif sent and ("%" in buf and ("left" in buf.lower() or "used" in buf.lower())):
                    break
            except OSError:
                break
finally:
    try:
        os.killpg(os.getpgid(p.pid), signal.SIGTERM)
    except Exception:
        pass
    try:
        p.wait(timeout=1)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGKILL)
        except Exception:
            pass
        try:
            p.wait(timeout=1)
        except Exception:
            pass
    try:
        os.close(master)
    except OSError:
        pass
print(buf)
`;
    const proc = spawn('python3', ['-c', py, claudeBin], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
    proc.stdout.on('data', (c) => { out += c.toString(); });
    proc.on('error', () => finish(''));
    proc.on('close', () => finish(out));
  });

  const quotas = extractQuotasGeneric('claude-code', ptyOut);
  if (quotas.length > 0) db.replaceProviderQuotas('claude-code', quotas);
  db.upsertProviderAuth({ provider: 'claude-code', cliInstalled: true, authenticated: true, planType, message: 'ok' });
  return { provider: 'claude-code', ok: true, count: quotas.length, planType };
}

/* ---------- 4. Other Official CLIs (GitHub Copilot `gh`/`copilot`, DeepSeek Harness `dsh`, Gemini `gemini`, Kimi `kimi`, Grok `grok`) ---------- */
async function checkOtherCliProviders(db) {
  const cliDefs = [
    { provider: 'github-copilot', bins: ['copilot', 'gh'] },
    { provider: 'gemini-cli', bins: ['gemini'] },
    { provider: 'deepseek-harness', bins: ['dsh'] },
    { provider: 'kimi-code', bins: ['kimi'] },
    { provider: 'grok', bins: ['grok'] },
  ];
  const out = [];
  for (const def of cliDefs) {
    const found = def.bins.map(findBin).find(Boolean);
    if (!found) {
      db.upsertProviderAuth({ provider: def.provider, cliInstalled: false, authenticated: false, message: 'cli_not_found' });
      out.push({ provider: def.provider, cliInstalled: false });
      continue;
    }
    const base = path.basename(found);
    if (base === 'gh') {
      const ok = await new Promise((res) => {
        const p = spawn(found, ['auth', 'status'], { stdio: 'ignore' });
        p.on('close', (c) => res(c === 0));
        p.on('error', () => res(false));
      });
      if (ok) {
        // Check GitHub rate_limit or copilot billing if accessible
        const rlOut = await new Promise((res) => {
          let b = '';
          const p = spawn(found, ['api', 'rate_limit'], { stdio: ['ignore', 'pipe', 'ignore'] });
          const t = setTimeout(() => { try { p.kill(); } catch {} res(''); }, 3500);
          p.stdout.on('data', (c) => { b += c.toString(); });
          p.on('close', () => { clearTimeout(t); res(b); });
          p.on('error', () => { clearTimeout(t); res(''); });
        });
        try {
          const parsed = JSON.parse(rlOut);
          const core = parsed?.resources?.core;
          if (core && Number(core.limit) > 0) {
            const usedPct = Math.min(100, Math.max(0, (Number(core.used || 0) / Number(core.limit)) * 100));
            db.replaceProviderQuotas('github-copilot', [{
              quotaKey: 'github-copilot:gh-api',
              windowLabel: `GitHub API (${core.remaining}/${core.limit})`,
              windowMinutes: 60,
              usedPercent: usedPct,
              resetsAtSec: Number(core.reset) || (Math.floor(Date.now() / 1000) + 3600),
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: Date.now(),
            }]);
          }
        } catch {}
      }
      db.upsertProviderAuth({ provider: def.provider, cliInstalled: true, authenticated: ok, planType: ok ? 'gh-oauth' : '', message: ok ? 'ok' : 'login_required' });
      out.push({ provider: def.provider, cliInstalled: true, authenticated: ok });
    } else {
      // Try non-interactive usage query (`usage --json` or `-p /usage`)
      const probe = await new Promise((res) => {
        let b = '';
        const p = spawn(found, ['usage', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
        const t = setTimeout(() => { try { p.kill(); } catch {} res(b); }, 3500);
        p.stdout.on('data', (c) => { b += c.toString(); });
        p.stderr.on('data', (c) => { b += c.toString(); });
        p.on('close', () => { clearTimeout(t); res(b); });
        p.on('error', () => { clearTimeout(t); res(''); });
      });
      const quotas = extractQuotasGeneric(def.provider, probe);
      if (quotas.length > 0) {
        db.replaceProviderQuotas(def.provider, quotas);
        db.upsertProviderAuth({ provider: def.provider, cliInstalled: true, authenticated: true, message: 'ok' });
        out.push({ provider: def.provider, cliInstalled: true, authenticated: true, count: quotas.length });
      } else {
        db.upsertProviderAuth({ provider: def.provider, cliInstalled: true, authenticated: false, message: 'login_required' });
        out.push({ provider: def.provider, cliInstalled: true, authenticated: false });
      }
    }
  }
  return out;
}

/* ---------- 5. Official Balance / Credit Cap APIs (OpenRouter, DeepSeek API, Moonshot/Kimi API) ---------- */
async function fetchApiConnections(db) {
  const rows = db.db.prepare('SELECT * FROM provider_connections').all();
  const now = Date.now();
  const endOfMonthSec = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).getTime() / 1000);

  for (const conn of rows) {
    const prov = conn.provider;
    if (conn.conn_type === 'api_key' && conn.api_key) {
      try {
        if (prov === 'openrouter') {
          // Try /api/v1/credits first (account-wide), fallback to /api/v1/key (key limit)
          let usedPct = null, label = 'Credits';
          const crRes = await fetch('https://openrouter.ai/api/v1/credits', {
            headers: { Authorization: `Bearer ${conn.api_key}` },
            signal: AbortSignal.timeout(8000),
          });
          if (crRes.ok) {
            const cr = (await crRes.json())?.data;
            if (cr && Number(cr.total_credits) > 0) {
              usedPct = Math.min(100, Math.max(0, (Number(cr.total_usage || 0) / Number(cr.total_credits)) * 100));
              const rem = Math.max(0, Number(cr.total_credits) - Number(cr.total_usage || 0));
              label = `Credits ($${rem.toFixed(2)} / $${Number(cr.total_credits).toFixed(2)})`;
            }
          }
          if (usedPct == null) {
            const kRes = await fetch('https://openrouter.ai/api/v1/key', {
              headers: { Authorization: `Bearer ${conn.api_key}` },
              signal: AbortSignal.timeout(8000),
            });
            if (kRes.ok) {
              const kd = (await kRes.json())?.data;
              if (kd && Number(kd.limit) > 0) {
                const rem = Number(kd.limit_remaining ?? 0);
                usedPct = Math.min(100, Math.max(0, ((Number(kd.limit) - rem) / Number(kd.limit)) * 100));
                label = `Key Limit ($${rem.toFixed(2)} / $${Number(kd.limit).toFixed(2)})`;
              }
            }
          }
          if (usedPct != null) {
            db.replaceProviderQuotas('openrouter', [{
              quotaKey: 'openrouter:credits',
              windowLabel: label,
              windowMinutes: 43200,
              usedPercent: usedPct,
              resetsAtSec: endOfMonthSec,
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: now,
            }]);
            db.upsertProviderAuth({ provider: 'openrouter', cliInstalled: true, authenticated: true, planType: 'credits', message: 'ok' });
          } else {
            db.upsertProviderAuth({ provider: 'openrouter', cliInstalled: true, authenticated: false, message: 'invalid_key_or_no_cap' });
          }
        } else if (prov === 'deepseek-api') {
          const res = await fetch('https://api.deepseek.com/user/balance', {
            headers: { Authorization: `Bearer ${conn.api_key}` },
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const data = await res.json();
            const info = (data.balance_infos || [])[0] || {};
            const bal = Number(info.total_balance || 0);
            const cur = info.currency || 'USD';
            const refCap = conn.cap_monthly_usd > 0 ? conn.cap_monthly_usd : Math.max(bal, 10);
            const usedPct = Math.min(100, Math.max(0, ((refCap - bal) / refCap) * 100));
            db.replaceProviderQuotas('deepseek-api', [{
              quotaKey: 'deepseek-api:balance',
              windowLabel: `Balance (${cur} ${bal.toFixed(2)})`,
              windowMinutes: 43200,
              usedPercent: usedPct,
              resetsAtSec: endOfMonthSec,
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: now,
            }]);
            db.upsertProviderAuth({ provider: 'deepseek-api', cliInstalled: true, authenticated: true, planType: cur, message: 'ok' });
          } else {
            db.upsertProviderAuth({ provider: 'deepseek-api', cliInstalled: true, authenticated: false, message: `http_${res.status}` });
          }
        } else if (prov === 'moonshot-api') {
          const res = await fetch('https://api.moonshot.ai/v1/users/me/balance', {
            headers: { Authorization: `Bearer ${conn.api_key}` },
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const bal = Number((await res.json())?.data?.available_balance || 0);
            const refCap = conn.cap_monthly_usd > 0 ? conn.cap_monthly_usd : Math.max(bal, 10);
            const usedPct = Math.min(100, Math.max(0, ((refCap - bal) / refCap) * 100));
            db.replaceProviderQuotas('moonshot-api', [{
              quotaKey: 'moonshot-api:balance',
              windowLabel: `Balance ($${bal.toFixed(2)})`,
              windowMinutes: 43200,
              usedPercent: usedPct,
              resetsAtSec: endOfMonthSec,
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: now,
            }]);
            db.upsertProviderAuth({ provider: 'moonshot-api', cliInstalled: true, authenticated: true, planType: 'balance', message: 'ok' });
          } else {
            db.upsertProviderAuth({ provider: 'moonshot-api', cliInstalled: true, authenticated: false, message: `http_${res.status}` });
          }
        } else if (prov === 'siliconflow-api') {
          const res = await fetch('https://api.siliconflow.cn/v1/user/info', {
            headers: { Authorization: `Bearer ${conn.api_key}` },
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const info = (await res.json())?.data || {};
            const bal = Number(info.totalBalance ?? info.balance ?? 0);
            const refCap = conn.cap_monthly_usd > 0 ? conn.cap_monthly_usd : Math.max(bal, 10);
            const usedPct = Math.min(100, Math.max(0, ((refCap - bal) / refCap) * 100));
            db.replaceProviderQuotas('siliconflow-api', [{
              quotaKey: 'siliconflow-api:balance',
              windowLabel: `Balance (${bal.toFixed(2)})`,
              windowMinutes: 43200,
              usedPercent: usedPct,
              resetsAtSec: endOfMonthSec,
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: now,
            }]);
            db.upsertProviderAuth({ provider: 'siliconflow-api', cliInstalled: true, authenticated: true, planType: 'balance', message: 'ok' });
          } else {
            db.upsertProviderAuth({ provider: 'siliconflow-api', cliInstalled: true, authenticated: false, message: `http_${res.status}` });
          }
        } else if (prov === 'openai-api') {
          const startMonthSec = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime() / 1000);
          const res = await fetch(`https://api.openai.com/v1/organization/costs?start_time=${startMonthSec}&limit=31`, {
            headers: { Authorization: `Bearer ${conn.api_key}` },
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const data = await res.json();
            let spent = 0;
            for (const bucket of (data.data || [])) {
              for (const r of (bucket.results || [])) spent += Number(r?.amount?.value || 0);
            }
            const refCap = conn.cap_monthly_usd > 0 ? conn.cap_monthly_usd : Math.max(spent * 2, 50);
            const usedPct = Math.min(100, Math.max(0, (spent / refCap) * 100));
            db.replaceProviderQuotas('openai-api', [{
              quotaKey: 'openai-api:org-cost',
              windowLabel: `Monthly Org Spend ($${spent.toFixed(2)} / $${refCap.toFixed(0)})`,
              windowMinutes: 43200,
              usedPercent: usedPct,
              resetsAtSec: endOfMonthSec,
              resetCredits: 0,
              sortOrder: 0,
              recordedAtMs: now,
            }]);
            db.upsertProviderAuth({ provider: 'openai-api', cliInstalled: true, authenticated: true, planType: 'org-admin', message: 'ok' });
          } else {
            db.upsertProviderAuth({ provider: 'openai-api', cliInstalled: true, authenticated: false, message: `http_${res.status}` });
          }
        }
      } catch (e) {
        db.upsertProviderAuth({ provider: prov, cliInstalled: true, authenticated: false, message: e.message });
      }
    } else if (conn.conn_type === 'custom_cap') {
      // Custom per-provider rolling caps (works for ANY of the 50 tools: Pi, Hermes, OpenCode, Cursor, Antigravity, etc.)
      const win5h = now - 5 * 3600 * 1000;
      const win7d = now - 7 * 86400 * 1000;
      const startMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();

      const q5 = db.db.prepare('SELECT COALESCE(SUM(total_tokens),0) AS t, MIN(ts_ms) AS o FROM events WHERE provider = ? AND ts_ms >= ?').get(prov, win5h);
      const q7 = db.db.prepare('SELECT COALESCE(SUM(cost_usd),0) AS c, MIN(ts_ms) AS o FROM events WHERE provider = ? AND ts_ms >= ?').get(prov, win7d);
      const qm = db.db.prepare('SELECT COALESCE(SUM(cost_usd),0) AS c FROM events WHERE provider = ? AND ts_ms >= ?').get(prov, startMonth);

      const quotas = [];
      let ord = 100;
      if (conn.cap_5h_tokens > 0) {
        const rst = q5.o ? Math.floor((q5.o + 5 * 3600 * 1000) / 1000) : Math.floor((now + 5 * 3600 * 1000) / 1000);
        quotas.push({
          quotaKey: `${prov}:custom:5h`,
          provider: prov,
          windowLabel: `Session (5h · ${(q5.t / 1e6).toFixed(1)}M / ${(conn.cap_5h_tokens / 1e6).toFixed(0)}M)`,
          windowMinutes: 300,
          usedPercent: Math.min(100, (q5.t / conn.cap_5h_tokens) * 100),
          resetsAtSec: rst,
          resetCredits: 0,
          sortOrder: ord++,
          recordedAtMs: now,
        });
      }
      if (conn.cap_weekly_usd > 0) {
        const rst = q7.o ? Math.floor((q7.o + 7 * 86400 * 1000) / 1000) : Math.floor((now + 7 * 86400 * 1000) / 1000);
        quotas.push({
          quotaKey: `${prov}:custom:7d`,
          provider: prov,
          windowLabel: `Weekly ($${q7.c.toFixed(2)} / $${conn.cap_weekly_usd})`,
          windowMinutes: 10080,
          usedPercent: Math.min(100, (q7.c / conn.cap_weekly_usd) * 100),
          resetsAtSec: rst,
          resetCredits: 0,
          sortOrder: ord++,
          recordedAtMs: now,
        });
      }
      if (conn.cap_monthly_usd > 0) {
        quotas.push({
          quotaKey: `${prov}:custom:month`,
          provider: prov,
          windowLabel: `Monthly ($${qm.c.toFixed(2)} / $${conn.cap_monthly_usd})`,
          windowMinutes: 43200,
          usedPercent: Math.min(100, (qm.c / conn.cap_monthly_usd) * 100),
          resetsAtSec: endOfMonthSec,
          resetCredits: 0,
          sortOrder: ord++,
          recordedAtMs: now,
        });
      }
      // Replace only custom_cap rows for this provider so official CLI quotas can coexist if both exist
      const delCustom = db.db.prepare('DELETE FROM provider_quotas WHERE provider = ? AND quota_key LIKE ?');
      const ins = db.db.prepare(`
        INSERT INTO provider_quotas (
          quota_key, provider, window_label, window_minutes, used_percent, resets_at_sec, reset_credits, sort_order, recorded_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.db.exec('BEGIN IMMEDIATE');
      try {
        delCustom.run(prov, `${prov}:custom:%`);
        for (const q of quotas) {
          ins.run(q.quotaKey, prov, q.windowLabel, q.windowMinutes, q.usedPercent, q.resetsAtSec, 0, q.sortOrder, q.recordedAtMs);
        }
        db.db.exec('COMMIT');
      } catch (err) {
        db.db.exec('ROLLBACK');
        throw err;
      }
    }
  }
}

/* ---------- 6. Interactive OAuth Daemons (Antigravity, Codex, Claude Code, GitHub Copilot) ---------- */
async function startPtyOAuthDaemon(provider, binPath, args, urlRegex) {
  const stateFile = path.join(DATA_DIR, `.${provider}_auth_state.json`);
  const codeFile = path.join(DATA_DIR, `.${provider}_auth_code.txt`);
  try { fs.unlinkSync(codeFile); } catch {}

  const pyScript = `
import os, pty, sys, time, select, subprocess, re, json, signal

stop_flag = False
def _handle_sigterm(signum, frame):
    global stop_flag
    stop_flag = True
signal.signal(signal.SIGTERM, _handle_sigterm)

bin_p, state_file, code_file, url_pat, daemon_pid = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
args = sys.argv[6:]
master, slave = pty.openpty()
proc = subprocess.Popen([bin_p] + args, stdin=slave, stdout=slave, stderr=slave, close_fds=True, start_new_session=True)
os.close(slave)

def write_state(payload):
    tmp = state_file + ".tmp"
    with open(tmp, "w") as f:
        json.dump(payload, f)
    os.replace(tmp, state_file)

buf = ""
url_captured = False
code_sent = False
deadline = time.time() + 150

try:
    while not stop_flag and time.time() < deadline:
        if proc.poll() is not None:
            break
        r, _, _ = select.select([master], [], [], 0.15)
        if r:
            try:
                chunk = os.read(master, 4096).decode("utf-8", errors="ignore")
                if chunk:
                    buf += chunk
                    clean = re.sub(r"\\x1b\\[[0-9;?]*[A-Za-z]", "", buf)
                    if not url_captured:
                        m = re.search(url_pat, clean)
                        cm = re.search(r"\\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\\b", clean)
                        if m:
                            url_captured = True
                            write_state({"status": "waiting", "authUrl": m.group(0), "userCode": cm.group(1) if cm else "", "pid": os.getpid(), "daemonPid": int(daemon_pid)})
            except OSError:
                break
        if not code_sent and os.path.exists(code_file):
            try:
                code = open(code_file).read().strip()
            except OSError:
                code = ""
            try:
                os.unlink(code_file)
            except OSError:
                pass
            if code:
                code_sent = True
                try:
                    os.write(master, (code + "\\n").encode("utf-8"))
                except OSError:
                    break
finally:
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except Exception:
        pass
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            pass
        try:
            proc.wait(timeout=1)
        except Exception:
            pass
    try:
        os.close(master)
    except OSError:
        pass
`;

  const proc = spawn('python3', ['-c', pyScript, binPath, stateFile, codeFile, urlRegex, String(process.pid), ...args], { stdio: 'ignore' });
  let finished = false;
  const finalize = async (spawnErr = null) => {
    if (finished) return;
    finished = true;
    let db = null;
    try {
      if (!spawnErr) {
        db = new UsageDB(DB_PATH);
        if (provider === 'antigravity') await fetchAntigravityLiveQuota(db);
        else if (provider === 'codex') await fetchCodexLiveQuota(db);
        else if (provider === 'claude-code') await fetchClaudeLiveQuota(db);
        else await checkOtherCliProviders(db);
      }
    } catch {
      // ignore errors in daemon finalization
    } finally {
      try { db?.close(); } catch {}
      try {
        writeJsonAtomic(stateFile, {
          status: 'done',
          finishedAt: Date.now(),
          ...(spawnErr ? { error: spawnErr.message } : {}),
        });
      } catch {}
      process.exit(0);
    }
  };
  proc.on('error', (err) => { finalize(err); });
  proc.on('close', () => { finalize(null); });
}

async function main() {
  const cmd = process.argv[2] || 'fetch';
  const arg1 = process.argv[3] || '';
  const arg2 = process.argv[4] || '';

  if (cmd === '_oauth-daemon') {
    if (!ALLOWED_OAUTH_PROVIDERS.has(arg1)) {
      console.log(JSON.stringify({ ok: false, error: 'invalid provider' }));
      process.exitCode = 1;
      return;
    }
    if (arg1 === 'antigravity') {
      const b = findBin('agy');
      if (b) await startPtyOAuthDaemon('antigravity', b, ['-p', '/usage', '--output-format', 'json'], 'https://accounts\\.google\\.com/o/oauth2/auth\\S+');
    } else if (arg1 === 'codex') {
      const b = findBin('codex');
      if (b) await startPtyOAuthDaemon('codex', b, ['login', '--device-auth'], 'https://auth\\.openai\\.com\\S+|https://chatgpt\\.com\\S+');
    } else if (arg1 === 'claude-code') {
      const b = findBin('claude');
      if (b) await startPtyOAuthDaemon('claude-code', b, ['auth', 'login'], 'https://claude\\.ai\\S+|https://console\\.anthropic\\.com\\S+');
    } else if (arg1 === 'github-copilot') {
      const b = findBin('gh') || findBin('copilot');
      if (b) {
        const args = path.basename(b) === 'gh' ? ['auth', 'login', '--web', '-h', 'github.com'] : ['login'];
        await startPtyOAuthDaemon('github-copilot', b, args, 'https://github\\.com/login/device\\S*|https://\\S+');
      }
    } else if (arg1 === 'gemini-cli') {
      const b = findBin('gemini');
      if (b) await startPtyOAuthDaemon('gemini-cli', b, [], 'https://accounts\\.google\\.com\\S+|https://\\S+');
    } else if (arg1 === 'deepseek-harness') {
      const b = findBin('dsh');
      if (b) await startPtyOAuthDaemon('deepseek-harness', b, ['login'], 'https://\\S+');
    } else if (arg1 === 'kimi-code') {
      const b = findBin('kimi');
      if (b) await startPtyOAuthDaemon('kimi-code', b, ['login'], 'https://\\S+');
    } else if (arg1 === 'grok') {
      const b = findBin('grok');
      if (b) await startPtyOAuthDaemon('grok', b, ['login'], 'https://\\S+');
    }
    return;
  }

  if (cmd === 'fetch') {
    const db = new UsageDB(DB_PATH);
    try {
      const [codex, antigravity, claude] = await Promise.all([
        fetchCodexLiveQuota(db),
        fetchAntigravityLiveQuota(db),
        fetchClaudeLiveQuota(db),
      ]);
      await checkOtherCliProviders(db);
      await fetchApiConnections(db);
      console.log(JSON.stringify({ ok: true, codex, antigravity, claude }));
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'connect') {
    let rawInput = '';
    if (arg1 === '-') {
      rawInput = fs.readFileSync(0, 'utf8');
    } else {
      const resolved = path.resolve(arg1);
      if (!arg1 || !resolved.startsWith(DATA_DIR + path.sep)) {
        console.log(JSON.stringify({ ok: false, error: 'invalid payload path' }));
        process.exitCode = 1;
        return;
      }
      rawInput = fs.readFileSync(resolved, 'utf8');
    }
    let payload;
    try {
      payload = JSON.parse(rawInput);
    } catch {
      console.log(JSON.stringify({ ok: false, error: 'invalid json' }));
      process.exitCode = 1;
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !isSafeProviderId(payload.provider)) {
      console.log(JSON.stringify({ ok: false, error: 'invalid provider' }));
      process.exitCode = 1;
      return;
    }
    const connType = payload.connType || 'custom_cap';
    if (payload.action !== 'delete' && connType !== 'api_key' && connType !== 'custom_cap') {
      console.log(JSON.stringify({ ok: false, error: 'invalid connType' }));
      process.exitCode = 1;
      return;
    }
    const db = new UsageDB(DB_PATH);
    try {
      if (payload.action === 'delete') {
        const existing = db.db.prepare('SELECT conn_type FROM provider_connections WHERE provider = ?').get(payload.provider);
        db.db.prepare('DELETE FROM provider_connections WHERE provider = ?').run(payload.provider);
        if (existing?.conn_type === 'custom_cap') {
          db.db.prepare('DELETE FROM provider_quotas WHERE provider = ? AND quota_key LIKE ?').run(payload.provider, `${payload.provider}:custom:%`);
        } else {
          db.db.prepare('DELETE FROM provider_quotas WHERE provider = ?').run(payload.provider);
          db.db.prepare('DELETE FROM provider_auth WHERE provider = ?').run(payload.provider);
        }
      } else {
        db.db.prepare(`
          INSERT INTO provider_connections (provider, conn_type, api_key, cap_5h_tokens, cap_weekly_usd, cap_monthly_usd, updated_at_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(provider) DO UPDATE SET
            conn_type = excluded.conn_type,
            api_key = CASE WHEN excluded.api_key != '' THEN excluded.api_key ELSE provider_connections.api_key END,
            cap_5h_tokens = excluded.cap_5h_tokens,
            cap_weekly_usd = excluded.cap_weekly_usd,
            cap_monthly_usd = excluded.cap_monthly_usd,
            updated_at_ms = excluded.updated_at_ms
        `).run(
          payload.provider,
          connType,
          typeof payload.apiKey === 'string' ? payload.apiKey : '',
          Math.max(0, Number(payload.cap5hTokens) || 0),
          Math.max(0, Number(payload.capWeeklyUsd) || 0),
          Math.max(0, Number(payload.capMonthlyUsd) || 0),
          Date.now()
        );
        await fetchApiConnections(db);
      }
      const authRow = db.db.prepare('SELECT authenticated, message FROM provider_auth WHERE provider = ?').get(payload.provider);
      console.log(JSON.stringify({ ok: true, auth: authRow || null }));
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === 'auth-start') {
    const prov = arg1;
    if (!ALLOWED_OAUTH_PROVIDERS.has(prov)) {
      console.log(JSON.stringify({ ok: false, error: 'invalid provider' }));
      process.exitCode = 1;
      return;
    }
    const binCandidates = {
      'antigravity': ['agy'],
      'codex': ['codex'],
      'claude-code': ['claude'],
      'github-copilot': ['gh', 'copilot'],
      'gemini-cli': ['gemini'],
      'deepseek-harness': ['dsh'],
      'kimi-code': ['kimi'],
      'grok': ['grok'],
    };
    const bins = binCandidates[prov];
    const foundBin = bins ? bins.map(findBin).find(Boolean) : null;
    if (!foundBin) {
      console.log(JSON.stringify({ ok: false, error: `CLI (${(bins || [prov]).join(' / ')}) is not installed on this machine.` }));
      return;
    }

    const stateFile = path.join(DATA_DIR, `.${prov}_auth_state.json`);
    try {
      const old = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (Number.isInteger(old?.daemonPid) && old.daemonPid > 1) {
        try { process.kill(-old.daemonPid, 'SIGTERM'); } catch {}
      } else if (Number.isInteger(old?.pid) && old.pid > 1) {
        try { process.kill(old.pid, 'SIGTERM'); } catch {}
      }
    } catch {}
    try { fs.unlinkSync(stateFile); } catch {}

    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_oauth-daemon', prov], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    for (let i = 0; i < 35; i++) {
      await new Promise((r) => setTimeout(r, 150));
      if (fs.existsSync(stateFile)) {
        let st = null;
        try {
          st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        } catch {
          continue;
        }
        if (st?.authUrl) {
          const mode = st.userCode ? 'device_code' : 'paste_code';
          console.log(JSON.stringify({ ok: true, provider: prov, mode, authUrl: st.authUrl, userCode: st.userCode || '' }));
          return;
        }
      }
    }
    console.log(JSON.stringify({ ok: false, error: 'Timed out waiting for login URL from CLI.' }));
    return;
  }

  if (cmd === 'auth-submit') {
    const prov = arg1;
    if (!ALLOWED_OAUTH_PROVIDERS.has(prov)) {
      console.log(JSON.stringify({ ok: false, error: 'invalid provider' }));
      process.exitCode = 1;
      return;
    }
    const code = arg2.trim();
    const codeFile = path.join(DATA_DIR, `.${prov}_auth_code.txt`);
    const stateFile = path.join(DATA_DIR, `.${prov}_auth_state.json`);
    if (!code) {
      console.log(JSON.stringify({ ok: false, error: 'Empty code' }));
      return;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpCode = `${codeFile}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpCode, code, { mode: 0o600 });
      fs.renameSync(tmpCode, codeFile);
    } catch (err) {
      try { fs.unlinkSync(tmpCode); } catch {}
      throw err;
    }
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 200));
      if (fs.existsSync(stateFile)) {
        try {
          const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
          if (st?.status === 'done') break;
        } catch {
          continue;
        }
      }
    }
    const db = new UsageDB(DB_PATH);
    try {
      let r = { ok: false };
      if (prov === 'antigravity') r = await fetchAntigravityLiveQuota(db);
      else if (prov === 'claude-code') r = await fetchClaudeLiveQuota(db);
      else if (prov === 'codex') r = await fetchCodexLiveQuota(db);
      else {
        const others = await checkOtherCliProviders(db);
        const hit = others.find((o) => o.provider === prov);
        r = { ok: Boolean(hit?.authenticated), result: hit };
      }
      console.log(JSON.stringify({ ok: Boolean(r.ok), result: r }));
    } finally {
      db.close();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.log(JSON.stringify({ ok: false, error: e.message }));
    process.exit(1);
  });
}
