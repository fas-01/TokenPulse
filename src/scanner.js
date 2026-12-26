import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageDB } from './db.js';
import { PricingEngine } from './pricing.js';
import { scanT3Caches } from './parsers/t3cache.js';
import { scanDirectSources } from './parsers/direct.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'usage.sqlite');

function resolveCodexSessionDirs(discoveredHomes = {}) {
  const candidates = [];
  const codexHomes = Array.isArray(discoveredHomes?.codex) ? discoveredHomes.codex : [];
  for (const home of codexHomes) {
    if (!home || typeof home !== 'string') continue;
    const normalized = home.replace(/\/+$/, '');
    if (path.basename(normalized) === 'sessions') {
      candidates.push(normalized);
    } else {
      candidates.push(path.join(normalized, 'sessions'));
    }
  }
  if (process.env.CODEX_HOME) {
    const envHome = process.env.CODEX_HOME.replace(/\/+$/, '');
    candidates.push(path.basename(envHome) === 'sessions' ? envHome : path.join(envHome, 'sessions'));
  }
  candidates.push(path.join(os.homedir(), '.codex', 'sessions'));

  const seen = new Set();
  const existing = [];
  for (const d of candidates) {
    const resolved = path.resolve(d);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (fs.existsSync(resolved)) existing.push(resolved);
  }
  return existing;
}

function findLatestT3ScanCache() {
  const dir = path.join(os.homedir(), '.t3', 'userdata');
  if (!fs.existsSync(dir)) return null;
  let ents = [];
  try {
    ents = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const matches = [];
  for (const name of ents) {
    const m = name.match(/^usage-scan-cache-v(\d+)\.json$/);
    if (m) matches.push({ ver: Number(m[1]), full: path.join(dir, name) });
  }
  if (!matches.length) return null;
  matches.sort((a, b) => b.ver - a.ver);
  return matches[0].full;
}

function seedCodexQuotaIfEmpty(db, discoveredHomes = {}) {
  const cnt = db.db.prepare("SELECT COUNT(*) AS c FROM provider_quotas WHERE provider = 'codex'").get()?.c || 0;
  if (cnt > 0) return;

  const dirs = resolveCodexSessionDirs(discoveredHomes);
  const files = [];
  const walk = (d, depth = 0) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try { files.push({ full, mtime: fs.statSync(full).mtimeMs }); } catch {}
      }
    }
  };
  dirs.forEach((d) => walk(d));
  files.sort((a, b) => b.mtime - a.mtime);

  const labelForWindow = (wm) => (wm >= 28000 ? 'Monthly' : (wm >= 5000 ? 'Weekly' : 'Session'));

  for (const f of files.slice(0, 6)) {
    let lines = [];
    try { lines = fs.readFileSync(f.full, 'utf8').split('\n'); } catch { continue; }
    let q1 = null;
    let q2 = null;
    for (const line of lines) {
      if (!line.includes('rate_limits')) continue;
      try {
        const obj = JSON.parse(line);
        const rl = obj?.payload?.rate_limits;
        const tsMs = obj?.timestamp ? Date.parse(obj.timestamp) : f.mtime;
        if (rl?.primary && Number.isFinite(Number(rl.primary.used_percent))) {
          const wm = Number(rl.primary.window_minutes) || 300;
          q1 = {
            quotaKey: 'codex:codex:primary',
            provider: 'codex',
            windowLabel: labelForWindow(wm),
            windowMinutes: wm,
            usedPercent: Number(rl.primary.used_percent),
            resetsAtSec: Number(rl.primary.resets_at) || 0,
            recordedAtMs: Number.isFinite(tsMs) ? tsMs : f.mtime,
          };
        }
        if (rl?.secondary && Number.isFinite(Number(rl.secondary.used_percent))) {
          const wm = Number(rl.secondary.window_minutes) || 10080;
          q2 = {
            quotaKey: 'codex:codex:secondary',
            provider: 'codex',
            windowLabel: labelForWindow(wm),
            windowMinutes: wm,
            usedPercent: Number(rl.secondary.used_percent),
            resetsAtSec: Number(rl.secondary.resets_at) || 0,
            recordedAtMs: Number.isFinite(tsMs) ? tsMs : f.mtime,
          };
        }
      } catch {}
    }
    if (q1 || q2) {
      db.upsertProviderQuotas([q1, q2].filter(Boolean));
      break;
    }
  }
}

function backfillCategoryAndSpeedCostsIfNeeded(db, pricing) {
  const rows = db.db.prepare(`
    SELECT dedupe_key, ts_ms, model, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, cost_usd, is_fast
    FROM events
    WHERE cost_usd > 0 AND input_cost_usd = 0 AND cache_cost_usd = 0 AND output_cost_usd = 0
  `).all();
  if (!rows.length) return;

  // Build fast-record lookup from the latest T3 scan cache (tsMs:inputTokens:outputTokens & t3 dedupeKey)
  const fastKeys = new Set();
  const fastSigs = new Set();
  const t3Cache = findLatestT3ScanCache();
  if (t3Cache) {
    try {
      const data = JSON.parse(fs.readFileSync(t3Cache, 'utf8'));
      for (const entry of Object.values(data.files || {})) {
        if (!entry || !Array.isArray(entry.r)) continue;
        for (const r of entry.r) {
          if (Array.isArray(r) && Number(r[10]) === 1) {
            if (r[8]) fastKeys.add(`t3:${String(r[8])}`);
            fastSigs.add(`${r[0]}:${r[3]}:${r[6]}`);
          }
        }
      }
    } catch {}
  }

  const upd = db.db.prepare(`
    UPDATE events
    SET cost_usd = ?, input_cost_usd = ?, cache_cost_usd = ?, output_cost_usd = ?, is_fast = ?, cache_savings_usd = ?
    WHERE dedupe_key = ?
  `);

  db.db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) {
      const isFast = Boolean(r.is_fast) || fastKeys.has(r.dedupe_key) || fastSigs.has(`${r.ts_ms}:${r.input_tokens}:${r.output_tokens}`);
      const rate = pricing.resolveRate(r.model);
      const hasRate = rate.in > 0 || rate.out > 0;
      const c = pricing.calculate({
        model: r.model,
        inputTokens: r.input_tokens,
        cachedInputTokens: r.cached_input_tokens,
        cacheWriteTokens: r.cache_write_tokens,
        outputTokens: r.output_tokens,
        reasoningTokens: r.reasoning_tokens,
        costOverride: (isFast && hasRate) ? null : r.cost_usd,
        isFast,
      });
      upd.run(c.costUsd, c.inputCostUsd, c.cacheCostUsd, c.outputCostUsd, isFast ? 1 : 0, c.cacheSavingsUsd, r.dedupe_key);
    }
    db.db.exec('COMMIT');
  } catch (err) {
    db.db.exec('ROLLBACK');
    throw err;
  }
}

export function runFullScan(db, pricing = new PricingEngine(), { force = false } = {}) {
  const startedAt = Date.now();
  pricing.ensureLoaded();
  backfillCategoryAndSpeedCostsIfNeeded(db, pricing);
  const settings = db.getSettings();
  const fingerprints = force ? null : db.getFileFingerprints();

  const persistedCovered = {
    't3-scan-cache': db.getCoveredFiles('t3-scan-cache'),
    't3-antigravity-cache': db.getCoveredFiles('t3-antigravity-cache'),
  };

  const t3 = scanT3Caches(pricing, fingerprints, persistedCovered);
  const coveredToPersist = t3.updatedCoveredEntriesByCache || t3.coveredEntriesByCache;
  if (coveredToPersist && typeof coveredToPersist === 'object') {
    for (const [cacheKey, entries] of Object.entries(coveredToPersist)) {
      if (Array.isArray(entries)) {
        db.replaceCoveredFiles(cacheKey, entries);
      }
    }
  }

  const discoveredHomes = t3.discoveredHomes || {};
  const direct = scanDirectSources(
    pricing,
    settings.customScanPaths || [],
    fingerprints,
    t3.coveredFiles,
    t3.disabledDirs,
    discoveredHomes
  );

  const allEvents = [...t3.events, ...direct.events];
  const inserted = db.insertEvents(allEvents);

  // Skip overwriting quotas for providers that already have live authenticated & active quotas
  const rawQuotas = direct.quotas || [];
  if (rawQuotas.length > 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    const activeAuthRows = db.db.prepare(`
      SELECT DISTINCT pa.provider
      FROM provider_auth pa
      JOIN provider_quotas pq ON pq.provider = pa.provider
      WHERE pa.authenticated = 1 AND pq.resets_at_sec > ?
    `).all(nowSec);
    const protectedProviders = new Set(activeAuthRows.map((r) => r.provider));
    const filteredQuotas = rawQuotas.filter((q) => q && !protectedProviders.has(q.provider));
    db.upsertProviderQuotas(filteredQuotas);
  }

  seedCodexQuotaIfEmpty(db, discoveredHomes);

  const allFingerprints = [...(t3.updatedFingerprints || []), ...(direct.updatedFingerprints || [])];
  db.upsertFileFingerprints(allFingerprints);

  const now = Date.now();
  const sources = [...t3.sources, ...direct.sources].map((s) => ({
    ...s,
    lastScannedMs: now,
  }));
  db.upsertScanSources(sources);

  db.saveMeta('rates_meta', {
    loadedFrom: pricing.loadedFrom ? path.basename(pricing.loadedFrom) : 'fallback',
    count: pricing.ratesMap.size,
  });
  if (typeof db.syncScanIntervalFile === 'function') {
    db.syncScanIntervalFile(settings.scanIntervalSec);
  }

  const durationMs = Date.now() - startedAt;
  const bounds = db.getDateBounds();
  return {
    scannedEvents: allEvents.length,
    newlyInserted: inserted,
    skippedUnchangedFiles: (t3.skippedFiles || 0) + (direct.skippedFiles || 0),
    parsedChangedFiles: allFingerprints.length,
    totalArchivedEvents: bounds?.totalEvents || 0,
    minDay: bounds?.minDay || null,
    maxDay: bounds?.maxDay || null,
    durationMs,
    sourcesCount: sources.filter((s) => s.detected).length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = new UsageDB(process.env.AI_USAGE_DB || DEFAULT_DB_PATH);
  const force = process.argv.includes('--force');
  const res = runFullScan(db, new PricingEngine(), { force });
  db.close();
  console.log('Scan completed:', JSON.stringify(res));
}
