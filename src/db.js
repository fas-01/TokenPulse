import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_SETTINGS = {
  lang: 'ja',
  accent: 'blue',
  chartPalette: '#f4f4f5,#9b8afb,#2dd4bf,#fb923c,#38bdf8,#f472b6,#facc15',
  currency: 'USD',
  usdToJpy: 155,
  limits: {
    dailyCostUsd: 20,
    weeklyCostUsd: 100,
    monthlyCostUsd: 300,
    window5hTokens: 50_000_000,
    window7dTokens: 400_000_000,
  },
  customScanPaths: [],
  scanIntervalSec: 300,
};

const WEEK_BUCKET_EXPR = "date(day, '-' || ((CAST(strftime('%w', day) AS INTEGER) + 6) % 7) || ' days')";

function bucketExpr(granularity) {
  if (granularity === 'hour') return 'hour';
  if (granularity === 'week') return WEEK_BUCKET_EXPR;
  if (granularity === 'month') return 'substr(day, 1, 7)';
  return 'day';
}

export class UsageDB {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    try { fs.chmodSync(dbPath, 0o600); } catch {}
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA cache_size = -512;');
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        dedupe_key TEXT PRIMARY KEY,
        ts_ms INTEGER NOT NULL,
        day TEXT NOT NULL,
        hour TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        input_cost_usd REAL NOT NULL DEFAULT 0,
        cache_cost_usd REAL NOT NULL DEFAULT 0,
        output_cost_usd REAL NOT NULL DEFAULT 0,
        is_fast INTEGER NOT NULL DEFAULT 0,
        cache_savings_usd REAL NOT NULL DEFAULT 0
      );
    `);

    // Migrate legacy schema if session_id or source columns still exist
    const cols = this.db.prepare("PRAGMA table_info('events')").all().map((c) => c.name);
    if (cols.includes('session_id') || cols.includes('source')) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(`
          DROP INDEX IF EXISTS idx_events_session;
          CREATE TABLE events_slim (
            dedupe_key TEXT PRIMARY KEY,
            ts_ms INTEGER NOT NULL,
            day TEXT NOT NULL,
            hour TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            cached_input_tokens INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            reasoning_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0,
            cache_savings_usd REAL NOT NULL DEFAULT 0
          );
          INSERT INTO events_slim (
            dedupe_key, ts_ms, day, hour, provider, model,
            input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
            total_tokens, cost_usd, cache_savings_usd
          )
          SELECT
            dedupe_key, ts_ms, day, hour, provider, model,
            input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
            total_tokens, cost_usd, cache_savings_usd
          FROM events;
          DROP TABLE events;
          ALTER TABLE events_slim RENAME TO events;
        `);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      this.db.exec('VACUUM;');
    }

    // Add category cost & speed tier columns if upgrading from earlier schema
    const curCols = this.db.prepare("PRAGMA table_info('events')").all().map((c) => c.name);
    if (!curCols.includes('input_cost_usd')) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(`
          ALTER TABLE events ADD COLUMN input_cost_usd REAL NOT NULL DEFAULT 0;
          ALTER TABLE events ADD COLUMN cache_cost_usd REAL NOT NULL DEFAULT 0;
          ALTER TABLE events ADD COLUMN output_cost_usd REAL NOT NULL DEFAULT 0;
          ALTER TABLE events ADD COLUMN is_fast INTEGER NOT NULL DEFAULT 0;
        `);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts_ms);
      CREATE INDEX IF NOT EXISTS idx_events_day ON events(day);
      CREATE INDEX IF NOT EXISTS idx_events_provider_day ON events(provider, day);
      CREATE INDEX IF NOT EXISTS idx_events_model_day ON events(model, day);

      CREATE TABLE IF NOT EXISTS scan_sources (
        source_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        location TEXT NOT NULL,
        detected INTEGER NOT NULL DEFAULT 0,
        event_count INTEGER NOT NULL DEFAULT 0,
        last_scanned_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok'
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS file_fingerprints (
        file_path TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        last_scanned_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS covered_files (
        source_cache TEXT NOT NULL,
        full_path TEXT NOT NULL,
        base_name TEXT NOT NULL,
        size INTEGER NOT NULL,
        max_ts_ms INTEGER NOT NULL,
        PRIMARY KEY (source_cache, full_path)
      );

      CREATE TABLE IF NOT EXISTS provider_quotas (
        quota_key TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        window_label TEXT NOT NULL,
        window_minutes INTEGER NOT NULL,
        used_percent REAL NOT NULL,
        resets_at_sec INTEGER NOT NULL,
        reset_credits INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        recorded_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_auth (
        provider TEXT PRIMARY KEY,
        cli_installed INTEGER NOT NULL DEFAULT 0,
        authenticated INTEGER NOT NULL DEFAULT 0,
        plan_type TEXT NOT NULL DEFAULT '',
        last_checked_ms INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS provider_connections (
        provider TEXT PRIMARY KEY,
        conn_type TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '',
        cap_5h_tokens REAL NOT NULL DEFAULT 0,
        cap_weekly_usd REAL NOT NULL DEFAULT 0,
        cap_monthly_usd REAL NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL DEFAULT 0
      );
    `);

    const pqCols = this.db.prepare("PRAGMA table_info('provider_quotas')").all().map((c) => c.name);
    if (!pqCols.includes('reset_credits')) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(`
          ALTER TABLE provider_quotas ADD COLUMN reset_credits INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE provider_quotas ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
        `);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  getCoveredFiles(sourceCache) {
    const rows = this.db.prepare(`
      SELECT full_path, base_name, size, max_ts_ms
      FROM covered_files
      WHERE source_cache = ?
    `).all(sourceCache);
    return rows.map((r) => ({
      fullPath: r.full_path,
      baseName: r.base_name,
      size: r.size,
      maxTsMs: r.max_ts_ms,
    }));
  }

  replaceCoveredFiles(sourceCache, entries) {
    const del = this.db.prepare('DELETE FROM covered_files WHERE source_cache = ?');
    const ins = this.db.prepare(`
      INSERT INTO covered_files (source_cache, full_path, base_name, size, max_ts_ms)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_cache, full_path) DO UPDATE SET
        base_name = excluded.base_name,
        size = excluded.size,
        max_ts_ms = excluded.max_ts_ms
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      del.run(sourceCache);
      for (const e of entries || []) {
        if (!e || !e.fullPath) continue;
        ins.run(
          sourceCache,
          String(e.fullPath),
          String(e.baseName || path.basename(e.fullPath)),
          Number(e.size) || 0,
          Math.floor(Number(e.maxTsMs) || 0)
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  saveMeta(key, obj) {
    this.db.prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(String(key), JSON.stringify(obj));
  }

  getMeta(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  syncScanIntervalFile(intervalSec) {
    const n = Number(intervalSec);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      throw new Error('scanIntervalSec must be a finite non-negative integer');
    }
    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, '.scan_interval');
    const tmp = `${target}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, `${n}\n`, { mode: 0o600 });
      fs.renameSync(tmp, target);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  replaceProviderQuotas(provider, quotas) {
    const del = this.db.prepare('DELETE FROM provider_quotas WHERE provider = ?');
    const ins = this.db.prepare(`
      INSERT INTO provider_quotas (
        quota_key, provider, window_label, window_minutes, used_percent, resets_at_sec, reset_credits, sort_order, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      del.run(provider);
      for (let i = 0; i < quotas.length; i++) {
        const q = quotas[i];
        ins.run(
          q.quotaKey,
          provider,
          q.windowLabel,
          q.windowMinutes || 300,
          q.usedPercent ?? 0,
          q.resetsAtSec || 0,
          q.resetCredits || 0,
          q.sortOrder ?? i,
          q.recordedAtMs || Date.now()
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  upsertProviderAuth(info) {
    this.db.prepare(`
      INSERT INTO provider_auth (provider, cli_installed, authenticated, plan_type, last_checked_ms, message)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        cli_installed = excluded.cli_installed,
        authenticated = excluded.authenticated,
        plan_type = excluded.plan_type,
        last_checked_ms = excluded.last_checked_ms,
        message = excluded.message
    `).run(
      info.provider,
      info.cliInstalled ? 1 : 0,
      info.authenticated ? 1 : 0,
      info.planType || '',
      info.lastCheckedMs || Date.now(),
      info.message || ''
    );
  }

  upsertProviderQuotas(quotas) {
    if (!quotas || !quotas.length) return;
    const stmt = this.db.prepare(`
      INSERT INTO provider_quotas (quota_key, provider, window_label, window_minutes, used_percent, resets_at_sec, recorded_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(quota_key) DO UPDATE SET
        window_label = CASE WHEN excluded.recorded_at_ms >= provider_quotas.recorded_at_ms THEN excluded.window_label ELSE provider_quotas.window_label END,
        used_percent = CASE WHEN excluded.recorded_at_ms >= provider_quotas.recorded_at_ms THEN excluded.used_percent ELSE provider_quotas.used_percent END,
        resets_at_sec = CASE WHEN excluded.recorded_at_ms >= provider_quotas.recorded_at_ms THEN excluded.resets_at_sec ELSE provider_quotas.resets_at_sec END,
        window_minutes = CASE WHEN excluded.recorded_at_ms >= provider_quotas.recorded_at_ms THEN excluded.window_minutes ELSE provider_quotas.window_minutes END,
        recorded_at_ms = MAX(provider_quotas.recorded_at_ms, excluded.recorded_at_ms)
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const q of quotas) {
        stmt.run(q.quotaKey, q.provider, q.windowLabel, q.windowMinutes, q.usedPercent, q.resetsAtSec, q.recordedAtMs);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getFileFingerprints() {
    const rows = this.db.prepare('SELECT file_path, size, mtime_ms FROM file_fingerprints').all();
    const map = new Map();
    for (const r of rows) {
      map.set(r.file_path, { size: r.size, mtimeMs: r.mtime_ms });
    }
    return map;
  }

  upsertFileFingerprints(entries) {
    if (!entries.length) return;
    const stmt = this.db.prepare(`
      INSERT INTO file_fingerprints (file_path, size, mtime_ms, last_scanned_ms)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET
        size = excluded.size,
        mtime_ms = excluded.mtime_ms,
        last_scanned_ms = excluded.last_scanned_ms
    `);
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of entries) {
        stmt.run(e.filePath, e.size, Math.floor(e.mtimeMs), now);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getSettings() {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('app_settings');
    if (!row) return structuredClone(DEFAULT_SETTINGS);
    try {
      const parsed = JSON.parse(row.value);
      const rawIv = Number(parsed.scanIntervalSec);
      const scanIntervalSec = (Number.isFinite(rawIv) && Number.isInteger(rawIv) && rawIv >= 0)
        ? rawIv
        : DEFAULT_SETTINGS.scanIntervalSec;
      const chartPalette = (typeof parsed.chartPalette === 'string' && parsed.chartPalette.trim())
        ? parsed.chartPalette
        : DEFAULT_SETTINGS.chartPalette;
      const customScanPaths = Array.isArray(parsed.customScanPaths)
        ? parsed.customScanPaths.filter((p) => typeof p === 'string' && p.trim())
        : [];
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        chartPalette,
        customScanPaths,
        scanIntervalSec,
        limits: { ...DEFAULT_SETTINGS.limits, ...(parsed.limits || {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  saveSettings(partial) {
    const current = this.getSettings();
    const safePartial = (partial && typeof partial === 'object' && !Array.isArray(partial)) ? partial : {};
    let scanIntervalSec = current.scanIntervalSec;
    if (safePartial.scanIntervalSec !== undefined) {
      const n = Number(safePartial.scanIntervalSec);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error('scanIntervalSec must be a finite non-negative number');
      }
      const rounded = Math.round(n);
      scanIntervalSec = rounded === 0 ? 0 : Math.min(86400 * 365, Math.max(30, rounded));
    }
    const lang = (safePartial.lang === 'ja' || safePartial.lang === 'en') ? safePartial.lang : current.lang;
    const currency = (safePartial.currency === 'USD' || safePartial.currency === 'JPY') ? safePartial.currency : current.currency;
    const usdToJpyRaw = safePartial.usdToJpy !== undefined ? Number(safePartial.usdToJpy) : current.usdToJpy;
    const usdToJpy = (Number.isFinite(usdToJpyRaw) && usdToJpyRaw > 0) ? usdToJpyRaw : current.usdToJpy;
    const chartPalette = (typeof safePartial.chartPalette === 'string' && safePartial.chartPalette.trim())
      ? safePartial.chartPalette
      : current.chartPalette;
    const customScanPaths = Array.isArray(safePartial.customScanPaths)
      ? safePartial.customScanPaths.filter((p) => typeof p === 'string' && p.trim())
      : current.customScanPaths;
    const nextLimits = { ...current.limits };
    const inLimits = (safePartial.limits && typeof safePartial.limits === 'object' && !Array.isArray(safePartial.limits))
      ? safePartial.limits
      : {};
    for (const key of ['dailyCostUsd', 'weeklyCostUsd', 'monthlyCostUsd', 'window5hTokens', 'window7dTokens']) {
      if (inLimits[key] !== undefined) {
        const val = Number(inLimits[key]);
        if (Number.isFinite(val) && val >= 0) nextLimits[key] = val;
      }
    }
    const merged = {
      ...current,
      ...safePartial,
      lang,
      currency,
      usdToJpy,
      chartPalette,
      customScanPaths,
      scanIntervalSec,
      limits: nextLimits,
    };
    this.db.prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('app_settings', JSON.stringify(merged));
    this.syncScanIntervalFile(merged.scanIntervalSec);
    return merged;
  }

  insertEvents(events) {
    if (!events.length) return 0;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO events (
        dedupe_key, ts_ms, day, hour, provider, model,
        input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
        total_tokens, cost_usd, input_cost_usd, cache_cost_usd, output_cost_usd, is_fast, cache_savings_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let inserted = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of events) {
        const res = stmt.run(
          e.dedupeKey,
          e.tsMs,
          e.day,
          e.hour,
          e.provider,
          e.model,
          e.inputTokens,
          e.cachedInputTokens,
          e.cacheWriteTokens,
          e.outputTokens,
          e.reasoningTokens,
          e.totalTokens,
          e.costUsd,
          e.inputCostUsd ?? 0,
          e.cacheCostUsd ?? 0,
          e.outputCostUsd ?? 0,
          e.isFast ? 1 : 0,
          e.cacheSavingsUsd
        );
        if (res.changes > 0) inserted += res.changes;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return inserted;
  }

  upsertScanSources(sources) {
    const stmt = this.db.prepare(`
      INSERT INTO scan_sources (source_id, provider, label, location, detected, event_count, last_scanned_ms, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET
        provider = excluded.provider,
        label = excluded.label,
        location = excluded.location,
        detected = excluded.detected,
        event_count = CASE WHEN excluded.status = 'unchanged' THEN scan_sources.event_count ELSE excluded.event_count END,
        last_scanned_ms = excluded.last_scanned_ms,
        status = excluded.status
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec("DELETE FROM scan_sources WHERE source_id LIKE 'detect-%';");
      for (const s of sources) {
        stmt.run(
          s.sourceId,
          s.provider,
          s.label,
          s.location,
          s.detected ? 1 : 0,
          s.eventCount || 0,
          s.lastScannedMs || Date.now(),
          s.status || 'ok'
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getDateBounds() {
    return this.db.prepare(`
      SELECT
        MIN(ts_ms) AS minTs,
        MAX(ts_ms) AS maxTs,
        MIN(day) AS minDay,
        MAX(day) AS maxDay,
        COUNT(*) AS totalEvents
      FROM events
    `).get();
  }

  _buildWhere(q = {}) {
    const clauses = [];
    const params = [];
    if (q.sinceMs != null && Number.isFinite(Number(q.sinceMs))) {
      clauses.push('ts_ms >= ?');
      params.push(Number(q.sinceMs));
    }
    if (q.untilMs != null && Number.isFinite(Number(q.untilMs))) {
      clauses.push('ts_ms <= ?');
      params.push(Number(q.untilMs));
    }
    if (q.provider && q.provider !== 'all') {
      clauses.push('provider = ?');
      params.push(String(q.provider));
    }
    if (q.model && q.model !== 'all') {
      clauses.push('model = ?');
      params.push(String(q.model));
    }
    return {
      where: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  getProvidersAndModels() {
    const providers = this.db.prepare(`
      SELECT
        provider,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COALESCE(SUM(cost_usd), 0) AS cost
      FROM events
      GROUP BY provider
      ORDER BY SUM(cost_usd) DESC
    `).all();

    const models = this.db.prepare(`
      SELECT
        model,
        provider,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COALESCE(SUM(cost_usd), 0) AS cost
      FROM events
      GROUP BY model, provider
      ORDER BY SUM(cost_usd) DESC
      LIMIT 60
    `).all();

    return { providers, models };
  }

  getOverview(q = {}) {
    const { where, params } = this._buildWhere(q);
    const bexpr = bucketExpr(q.granularity || 'day');

    const totRow = this.db.prepare(`
      SELECT
        COUNT(*) AS requests,
        COUNT(DISTINCT day) AS activeDays,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cacheWriteTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd,
        COALESCE(SUM(cache_savings_usd), 0) AS cacheSavingsUsd,
        COALESCE(SUM(input_cost_usd), 0) AS inputCostUsd,
        COALESCE(SUM(cache_cost_usd), 0) AS cacheCostUsd,
        COALESCE(SUM(output_cost_usd), 0) AS outputCostUsd,
        COALESCE(SUM(CASE WHEN is_fast = 1 THEN cost_usd ELSE 0 END), 0) AS fastCostUsd,
        COALESCE(SUM(CASE WHEN is_fast = 0 THEN cost_usd ELSE 0 END), 0) AS standardCostUsd
      FROM events${where}
    `).get(...params) || {};

    const fastCostUsd = Number(totRow.fastCostUsd) || 0;
    const totals = {
      requests: Number(totRow.requests) || 0,
      activeDays: Number(totRow.activeDays) || 0,
      inputTokens: Number(totRow.inputTokens) || 0,
      cachedInputTokens: Number(totRow.cachedInputTokens) || 0,
      cacheWriteTokens: Number(totRow.cacheWriteTokens) || 0,
      outputTokens: Number(totRow.outputTokens) || 0,
      reasoningTokens: Number(totRow.reasoningTokens) || 0,
      totalTokens: Number(totRow.totalTokens) || 0,
      costUsd: Number(totRow.costUsd) || 0,
      cacheSavingsUsd: Number(totRow.cacheSavingsUsd) || 0,
      inputCostUsd: Number(totRow.inputCostUsd) || 0,
      cacheCostUsd: Number(totRow.cacheCostUsd) || 0,
      outputCostUsd: Number(totRow.outputCostUsd) || 0,
      fastCostUsd,
      standardCostUsd: Number(totRow.standardCostUsd) || 0,
      premiumCostUsd: fastCostUsd * 0.5,
    };

    let prevTotals = null;
    if (q.sinceMs != null && Number.isFinite(Number(q.sinceMs))) {
      const sinceMs = Number(q.sinceMs);
      const endMs = (q.untilMs != null && Number.isFinite(Number(q.untilMs))) ? Number(q.untilMs) : Date.now();
      const span = Math.max(3600000, endMs - sinceMs);
      const pf = {
        ...q,
        sinceMs: sinceMs - span,
        untilMs: sinceMs - 1,
      };
      const pBuilt = this._buildWhere(pf);
      const prev = this.db.prepare(`
        SELECT
          COUNT(*) AS requests,
          COALESCE(SUM(total_tokens), 0) AS totalTokens,
          COALESCE(SUM(cost_usd), 0) AS costUsd,
          COALESCE(SUM(cache_savings_usd), 0) AS cacheSavingsUsd
        FROM events${pBuilt.where}
      `).get(...pBuilt.params);
      if (prev) {
        prevTotals = {
          requests: Number(prev.requests) || 0,
          totalTokens: Number(prev.totalTokens) || 0,
          costUsd: Number(prev.costUsd) || 0,
          cacheSavingsUsd: Number(prev.cacheSavingsUsd) || 0,
        };
      }
    }

    const series = this.db.prepare(`
      SELECT
        ${bexpr} AS bucket,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd,
        COALESCE(SUM(cache_savings_usd), 0) AS cacheSavingsUsd
      FROM events${where}
      GROUP BY bucket
      ORDER BY bucket ASC
    `).all(...params);

    const seriesByProvider = this.db.prepare(`
      SELECT
        ${bexpr} AS bucket,
        provider,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events${where}
      GROUP BY bucket, provider
      ORDER BY bucket ASC
    `).all(...params);

    const byProvider = this.db.prepare(`
      SELECT
        provider,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events${where}
      GROUP BY provider
      ORDER BY SUM(cost_usd) DESC
    `).all(...params);

    const byModel = this.db.prepare(`
      SELECT
        model,
        provider,
        COUNT(*) AS requests,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events${where}
      GROUP BY model, provider
      ORDER BY SUM(cost_usd) DESC
      LIMIT 40
    `).all(...params);

    return {
      totals,
      prevTotals,
      series,
      seriesByProvider,
      byProvider,
      byModel,
    };
  }

  getHeatmap({ provider = 'all', model = 'all' } = {}) {
    const { where, params } = this._buildWhere({ provider, model });
    return this.db.prepare(`
      SELECT
        day,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events${where}
      GROUP BY day
      ORDER BY day ASC
    `).all(...params);
  }

  getHourlyMatrix(q = {}) {
    const { where, params } = this._buildWhere(q);
    return this.db.prepare(`
      SELECT
        CAST(strftime('%w', day) AS INTEGER) AS dow,
        CAST(substr(hour, 12, 2) AS INTEGER) AS hr,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events${where}
      GROUP BY 1, 2
    `).all(...params);
  }

  _queryWindow(sinceMs = 0) {
    const row = sinceMs > 0
      ? this.db.prepare(`
          SELECT
            COUNT(*) AS requests,
            COALESCE(SUM(total_tokens), 0) AS totalTokens,
            COALESCE(SUM(cost_usd), 0) AS costUsd,
            COALESCE(MIN(ts_ms), 0) AS oldestMs
          FROM events
          WHERE ts_ms >= ?
        `).get(sinceMs)
      : this.db.prepare(`
          SELECT
            COUNT(*) AS requests,
            COALESCE(SUM(total_tokens), 0) AS totalTokens,
            COALESCE(SUM(cost_usd), 0) AS costUsd,
            COALESCE(MIN(ts_ms), 0) AS oldestMs
          FROM events
        `).get();
    return {
      requests: Number(row?.requests) || 0,
      totalTokens: Number(row?.totalTokens) || 0,
      costUsd: Number(row?.costUsd) || 0,
      oldestMs: Number(row?.oldestMs) || 0,
    };
  }

  getLimitsSummary() {
    const s = this.getSettings();
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const startToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const endToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1).getTime();
    const startMonth = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();
    const endMonth = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1).getTime();
    const win5h = nowMs - 5 * 3600 * 1000;
    const win7d = nowMs - 7 * 86400 * 1000;

    const w5 = this._queryWindow(win5h);
    const wt = this._queryWindow(startToday);
    const w7 = this._queryWindow(win7d);
    const wm = this._queryWindow(startMonth);
    const wa = this._queryWindow(0);

    const lim = s.limits || DEFAULT_SETTINGS.limits;
    const limit5hTokens = Number(lim.window5hTokens) || 0;
    const limitDailyUsd = Number(lim.dailyCostUsd) || 0;
    const limitWeeklyUsd = Number(lim.weeklyCostUsd) || 0;
    const limit7dTokens = Number(lim.window7dTokens) || 0;
    const limitMonthlyUsd = Number(lim.monthlyCostUsd) || 0;

    const minBound = Math.min(startMonth, win7d);
    const providerUsageRows = this.db.prepare(`
      SELECT
        provider,
        SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END) AS w5hTokens,
        SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END) AS w5hCost,
        MIN(CASE WHEN ts_ms >= ? THEN ts_ms ELSE NULL END) AS w5hOldest,
        SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END) AS w7dTokens,
        SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END) AS w7dCost,
        MIN(CASE WHEN ts_ms >= ? THEN ts_ms ELSE NULL END) AS w7dOldest,
        SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END) AS monthTokens,
        SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END) AS monthCost
      FROM events
      WHERE ts_ms >= ?
      GROUP BY provider
      ORDER BY SUM(cost_usd) DESC
    `).all(win5h, win5h, win5h, win7d, win7d, win7d, startMonth, startMonth, minBound);

    const providerUsage = providerUsageRows.map((r) => ({
      provider: r.provider,
      w5hTokens: Number(r.w5hTokens) || 0,
      w5hCost: Number(r.w5hCost) || 0,
      w5hResetMs: r.w5hOldest > 0 ? Number(r.w5hOldest) + 5 * 3600 * 1000 : nowMs + 5 * 3600 * 1000,
      w7dTokens: Number(r.w7dTokens) || 0,
      w7dCost: Number(r.w7dCost) || 0,
      w7dResetMs: r.w7dOldest > 0 ? Number(r.w7dOldest) + 7 * 86400 * 1000 : nowMs + 7 * 86400 * 1000,
      monthTokens: Number(r.monthTokens) || 0,
      monthCost: Number(r.monthCost) || 0,
      monthResetMs: endMonth,
    }));

    const providerQuotas = this.db.prepare(`
      SELECT quota_key, provider, window_label, window_minutes, used_percent, resets_at_sec, reset_credits, recorded_at_ms
      FROM provider_quotas
      ORDER BY provider ASC, sort_order ASC, window_minutes ASC
    `).all().map((r) => ({
      quotaKey: r.quota_key,
      provider: r.provider,
      windowLabel: r.window_label,
      windowMinutes: Number(r.window_minutes) || 0,
      usedPercent: Number(r.used_percent) || 0,
      resetsAtMs: (Number(r.resets_at_sec) || 0) * 1000,
      resetCredits: Number(r.reset_credits) || 0,
      recordedAtMs: Number(r.recorded_at_ms) || 0,
    }));

    const providerAuth = this.db.prepare(`
      SELECT provider, cli_installed, authenticated, plan_type, last_checked_ms, message
      FROM provider_auth
      ORDER BY provider ASC
    `).all().map((r) => ({
      provider: r.provider,
      cliInstalled: Boolean(r.cli_installed),
      authenticated: Boolean(r.authenticated),
      planType: r.plan_type || '',
      lastCheckedMs: Number(r.last_checked_ms) || 0,
      message: r.message || '',
    }));

    // Never return api_key; expose hasApiKey boolean only
    const providerConnections = this.db.prepare(`
      SELECT provider, conn_type, (api_key != '') AS has_api_key, cap_5h_tokens, cap_weekly_usd, cap_monthly_usd, updated_at_ms
      FROM provider_connections
      ORDER BY provider ASC
    `).all().map((r) => ({
      provider: r.provider,
      connType: r.conn_type,
      hasApiKey: Boolean(r.has_api_key),
      cap5hTokens: Number(r.cap_5h_tokens) || 0,
      capWeeklyUsd: Number(r.cap_weekly_usd) || 0,
      capMonthlyUsd: Number(r.cap_monthly_usd) || 0,
      updatedAtMs: Number(r.updated_at_ms) || 0,
    }));

    return {
      nowMs,
      lang: s.lang,
      accent: s.accent,
      currency: s.currency === 'JPY' ? 'JPY' : 'USD',
      usdToJpy: Number(s.usdToJpy) || 155,
      windows: {
        window5h: {
          requests: w5.requests,
          totalTokens: w5.totalTokens,
          costUsd: w5.costUsd,
          limitTokens: limit5hTokens,
          pct: limit5hTokens > 0 ? (w5.totalTokens / limit5hTokens) * 100 : 0,
          windowMs: 5 * 3600 * 1000,
          resetsAtMs: w5.oldestMs > 0 ? w5.oldestMs + 5 * 3600 * 1000 : nowMs + 5 * 3600 * 1000,
        },
        today: {
          requests: wt.requests,
          totalTokens: wt.totalTokens,
          costUsd: wt.costUsd,
          limitCostUsd: limitDailyUsd,
          pct: limitDailyUsd > 0 ? (wt.costUsd / limitDailyUsd) * 100 : 0,
          startMs: startToday,
          resetsAtMs: endToday,
        },
        window7d: {
          requests: w7.requests,
          totalTokens: w7.totalTokens,
          costUsd: w7.costUsd,
          limitCostUsd: limitWeeklyUsd,
          limitTokens: limit7dTokens,
          pct: limitWeeklyUsd > 0 ? (w7.costUsd / limitWeeklyUsd) * 100 : 0,
          tokenPct: limit7dTokens > 0 ? (w7.totalTokens / limit7dTokens) * 100 : 0,
          windowMs: 7 * 86400 * 1000,
          resetsAtMs: w7.oldestMs > 0 ? w7.oldestMs + 7 * 86400 * 1000 : nowMs + 7 * 86400 * 1000,
        },
        month: {
          requests: wm.requests,
          totalTokens: wm.totalTokens,
          costUsd: wm.costUsd,
          limitCostUsd: limitMonthlyUsd,
          pct: limitMonthlyUsd > 0 ? (wm.costUsd / limitMonthlyUsd) * 100 : 0,
          startMs: startMonth,
          resetsAtMs: endMonth,
        },
        allTime: {
          requests: wa.requests,
          totalTokens: wa.totalTokens,
          costUsd: wa.costUsd,
        },
      },
      providerUsage,
      providerQuotas,
      providerAuth,
      providerConnections,
    };
  }

  getInsights() {
    const s = this.getSettings();
    const nowDate = new Date();
    const curDay = nowDate.getDate();
    const elapsedDaysFloat = Math.max(0.25, (curDay - 1) + (nowDate.getHours() + nowDate.getMinutes() / 60) / 24);
    const startMonth = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1);
    const nextMonth = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1);
    const daysInMonth = Math.max(28, Math.round((nextMonth.getTime() - startMonth.getTime()) / 86400000));
    const startMonthMs = startMonth.getTime();
    const since30d = nowDate.getTime() - 30 * 86400 * 1000;

    const mRow = this.db.prepare(`
      SELECT COALESCE(SUM(cost_usd), 0) AS monthCost, COUNT(*) AS monthReqs
      FROM events
      WHERE ts_ms >= ?
    `).get(startMonthMs);

    const monthCostUsd = Number(mRow?.monthCost) || 0;
    const monthReqs = Number(mRow?.monthReqs) || 0;
    const dailyBurnUsd = monthCostUsd / elapsedDaysFloat;
    const projectedMonthUsd = dailyBurnUsd * daysInMonth;
    const monthlyBudget = (Number(s.limits?.monthlyCostUsd) || 0) > 0 ? Number(s.limits.monthlyCostUsd) : 300;
    const projectedPct = (projectedMonthUsd / monthlyBudget) * 100;

    // Streak: most recent active day must be today or yesterday (local calendar day)
    const dayRows = this.db.prepare('SELECT DISTINCT day FROM events ORDER BY day DESC LIMIT 120').all();
    const todayMidMs = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
    let streak = 0;
    let prevMidMs = null;
    for (const r of dayRows) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.day || '');
      if (!m) break;
      const curMidMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (streak === 0) {
        const gapFromToday = Math.round((todayMidMs - curMidMs) / 86400000);
        if (gapFromToday < 0) continue;
        if (gapFromToday > 1) {
          streak = 0;
          break;
        }
        streak = 1;
        prevMidMs = curMidMs;
      } else {
        const diffDays = Math.round((prevMidMs - curMidMs) / 86400000);
        if (diffDays === 1) {
          streak++;
          prevMidMs = curMidMs;
        } else {
          break;
        }
      }
    }

    const peakDay = this.db.prepare(`
      SELECT
        day,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events
      GROUP BY day
      ORDER BY SUM(cost_usd) DESC
      LIMIT 1
    `).get() || null;

    const topDays = this.db.prepare(`
      SELECT
        day,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events
      WHERE ts_ms >= ?
      GROUP BY day
      ORDER BY SUM(cost_usd) DESC
      LIMIT 8
    `).all(since30d);

    const lowCacheModels = this.db.prepare(`
      SELECT
        model,
        provider,
        COUNT(*) AS requests,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd
      FROM events
      WHERE ts_ms >= ?
      GROUP BY model, provider
      HAVING SUM(cost_usd) >= 1.0
      ORDER BY (CAST(SUM(cached_input_tokens) AS REAL) / MAX(1, SUM(input_tokens) + SUM(cached_input_tokens))) ASC
      LIMIT 6
    `).all(since30d);

    return {
      pacing: {
        monthCostUsd,
        dailyBurnUsd,
        projectedMonthUsd,
        monthlyBudget,
        projectedPct,
        elapsedDays: curDay,
        daysInMonth,
      },
      streak,
      avgCostPerReq: monthReqs > 0 ? monthCostUsd / monthReqs : 0,
      peakDay,
      topDays,
      lowCacheModels,
    };
  }

  getScanSources() {
    return this.db.prepare(`
      SELECT source_id, provider, label, location, detected, event_count, status
      FROM scan_sources
      ORDER BY detected DESC, event_count DESC, label ASC
    `).all();
  }

  getDailyExportRows() {
    return this.db.prepare(`
      SELECT
        day AS bucket,
        COUNT(*) AS requests,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cacheWriteTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(total_tokens), 0) AS totalTokens,
        COALESCE(SUM(cost_usd), 0) AS costUsd,
        COALESCE(SUM(cache_savings_usd), 0) AS cacheSavingsUsd
      FROM events
      GROUP BY day
      ORDER BY day ASC
    `).all();
  }

  close() {
    this.db.close();
  }
}
