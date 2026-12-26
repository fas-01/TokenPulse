import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { formatLocalDayAndHour, lookupCoveredFile } from './t3cache.js';

function walkFiles(dir, predicate, maxDepth = 5, depth = 0, out = []) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    // Skip heavy non-log subtrees inside IDE app support dirs
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === 'Cache' || e.name === 'CachedData' || e.name === 'GPUCache' || e.name === 'Code Cache' || e.name === 'Crashpad' || e.name === 'blob_storage') continue;
      walkFiles(path.join(dir, e.name), predicate, maxDepth, depth + 1, out);
    } else if (e.isFile() && predicate(e.name, path.join(dir, e.name))) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

function isDisabledPath(filePath, disabledDirs) {
  if (!Array.isArray(disabledDirs) || disabledDirs.length === 0) return false;
  const norm = path.resolve(filePath);
  return disabledDirs.some((d) => {
    if (!d) return false;
    const nd = path.resolve(d);
    return norm === nd || norm.startsWith(nd + path.sep);
  });
}

function dedupeDirs(dirs) {
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    if (!d || typeof d !== 'string') continue;
    const resolved = path.resolve(d);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
}

function dedupeExistingDirs(dirs, disabledDirs = []) {
  return dedupeDirs(dirs).filter((d) => !isDisabledPath(d, disabledDirs) && fs.existsSync(d));
}

function isUnchanged(fingerprints, filePath, stat) {
  if (!fingerprints) return false;
  const prev = fingerprints.get(filePath);
  return Boolean(prev && prev.size === stat.size && prev.mtimeMs === Math.floor(stat.mtimeMs));
}

function readTextOrZstd(file) {
  if (file.endsWith('.zst') || file.endsWith('.zstd')) {
    if (typeof zlib.zstdDecompressSync !== 'function') return null;
    return zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
  }
  return fs.readFileSync(file, 'utf8');
}

function isSessionLogFile(name, includeJson = false) {
  return (
    name.endsWith('.jsonl') ||
    name.endsWith('.jsonl.zst') ||
    name.endsWith('.jsonl.zstd') ||
    (includeJson && name.endsWith('.json'))
  );
}

/* ---------- Protobuf helpers for Antigravity .db ---------- */
function decodeProtoFields(buf) {
  const fields = [];
  let i = 0;
  const len = buf.length;
  const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
  while (i < len) {
    let tag = 0n, shift = 0n;
    let tagOk = false;
    while (i < len) {
      const b = BigInt(buf[i++]);
      tag |= (b & 0x7fn) << shift;
      if (!(b & 0x80n)) { tagOk = true; break; }
      shift += 7n;
      if (shift > 70n) return fields;
    }
    if (!tagOk) return fields;
    const fieldNumBig = tag >> 3n;
    if (fieldNumBig <= 0n || fieldNumBig > MAX_SAFE) return fields;
    const fieldNum = Number(fieldNumBig);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      let val = 0n, s = 0n;
      let valOk = false;
      while (i < len) {
        const b = BigInt(buf[i++]);
        val |= (b & 0x7fn) << s;
        if (!(b & 0x80n)) { valOk = true; break; }
        s += 7n;
        if (s > 70n) return fields;
      }
      if (!valOk) return fields;
      fields.push({ fn: fieldNum, wt: 0, val: Number(val <= MAX_SAFE ? val : 0n) });
    } else if (wireType === 2) {
      let lBig = 0n, s = 0n;
      let lenOk = false;
      while (i < len) {
        const b = BigInt(buf[i++]);
        lBig |= (b & 0x7fn) << s;
        if (!(b & 0x80n)) { lenOk = true; break; }
        s += 7n;
        if (s > 70n) return fields;
      }
      if (!lenOk || lBig < 0n || lBig > MAX_SAFE) break;
      const l = Number(lBig);
      if (i + l > len) break;
      fields.push({ fn: fieldNum, wt: 2, val: buf.subarray(i, i + l) });
      i += l;
    } else if (wireType === 1) {
      if (i + 8 > len) break;
      i += 8;
    } else if (wireType === 5) {
      if (i + 4 > len) break;
      i += 4;
    } else {
      break;
    }
  }
  return fields;
}

function parseProtoTimestampMs(buf) {
  const fsList = decodeProtoFields(buf);
  let sec = 0, nanos = 0;
  for (const f of fsList) {
    if (f.fn === 1 && f.wt === 0) sec = f.val;
    if (f.fn === 2 && f.wt === 0) nanos = f.val;
  }
  return (sec > 1_500_000_000 && sec < 2_500_000_000) ? sec * 1000 + Math.floor(nanos / 1e6) : 0;
}

function parseAntigravityUsageMsg(buf) {
  const fsList = decodeProtoFields(buf);
  let inputTokens = 0, outputTokens = 0, cacheWriteTokens = 0, cachedInputTokens = 0, reasoningTokens = 0;
  let reqId11 = '', reqId7 = '';
  for (const f of fsList) {
    if (f.wt === 0) {
      if (f.fn === 2) inputTokens = f.val;
      else if (f.fn === 3) outputTokens = f.val;
      else if (f.fn === 4) cacheWriteTokens = f.val;
      else if (f.fn === 5) cachedInputTokens = f.val;
      else if (f.fn === 9) reasoningTokens = f.val;
    } else if (f.wt === 2) {
      if (f.fn === 11) reqId11 = f.val.toString('utf8');
      else if (f.fn === 7) reqId7 = f.val.toString('utf8');
    }
  }
  return { inputTokens, outputTokens, cacheWriteTokens, cachedInputTokens, reasoningTokens, reqId11, reqId7 };
}

/* ---------- 1. Antigravity Direct (.db) ---------- */
function scanAntigravityDirect(pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], discoveredHomes = {}, seenPaths = new Set()) {
  const home = os.homedir();
  const agHomes = Array.isArray(discoveredHomes?.antigravity) ? discoveredHomes.antigravity : [];
  const candidateDirs = dedupeExistingDirs([
    ...agHomes,
    ...(process.env.ANTIGRAVITY_HOME ? [process.env.ANTIGRAVITY_HOME] : []),
    path.join(home, '.gemini', 'antigravity', 'conversations'),
    path.join(home, '.gemini', 'antigravity-ide', 'conversations'),
    path.join(home, '.t3', 'userdata', 'providers', 'antigravity'),
  ], disabledDirs);

  if (candidateDirs.length === 0) {
    return {
      events: [], quotas: [], skipped: 0,
      source: { sourceId: 'direct-antigravity', provider: 'antigravity', label: 'Antigravity (.db)', location: path.join(home, '.gemini', 'antigravity', 'conversations'), detected: false, eventCount: 0, status: 'not_found' },
    };
  }

  const dbFiles = [];
  for (const d of candidateDirs) walkFiles(d, (name) => name.endsWith('.db'), 5, 0, dbFiles);
  const uniqueDbs = [...new Set(dbFiles.map((f) => path.resolve(f)))];
  const events = [];
  let skipped = 0;

  for (const dbPath of uniqueDbs) {
    if (isDisabledPath(dbPath, disabledDirs)) { skipped++; continue; }
    seenPaths.add(dbPath);
    let st;
    try { st = fs.statSync(dbPath); } catch { continue; }
    const cov = lookupCoveredFile(coveredFiles, dbPath);
    // Skip only if T3 cache already covered this exact file size; if file grew while T3 is closed, parse new turns!
    if (cov && cov.size === st.size) { skipped++; continue; }
    const minNewTs = cov ? (Number(cov.maxTsMs) || 0) : 0;
    if (isUnchanged(fingerprints, dbPath, st)) { skipped++; continue; }

    let con;
    try {
      con = new DatabaseSync(dbPath, { readOnly: true });
      const fileId = path.basename(dbPath, '.db');
      const modelByReqId = new Map();
      let defaultModel = 'unknown';
      const genRows = con.prepare('SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL').all();
      const genUsageList = [];

      for (const row of genRows) {
        const top = decodeProtoFields(Buffer.from(row.data));
        for (const f of top) {
          if (f.fn === 1 && f.wt === 2) {
            const inner = decodeProtoFields(f.val);
            let model = '';
            let usage = null;
            for (const sub of inner) {
              if (sub.fn === 19 && sub.wt === 2) {
                const s = sub.val.toString('utf8').trim();
                if (s) { model = s; defaultModel = s; }
              } else if (sub.fn === 4 && sub.wt === 2) {
                usage = parseAntigravityUsageMsg(sub.val);
              }
            }
            if (usage) {
              if (usage.reqId11 && model) modelByReqId.set(usage.reqId11, model);
              if (usage.reqId7 && model) modelByReqId.set(usage.reqId7, model);
              genUsageList.push({ idx: row.idx, model: model || defaultModel, usage });
            }
          }
        }
      }

      const tsByReqId = new Map();
      const stepRows = con.prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL').all();
      for (const row of stepRows) {
        const fields = decodeProtoFields(Buffer.from(row.metadata));
        let tsMs = 0, usage = null;
        for (const f of fields) {
          if (f.wt === 2 && (f.fn === 7 || f.fn === 8 || f.fn === 1)) {
            const cTs = parseProtoTimestampMs(f.val);
            if (cTs > tsMs) tsMs = cTs;
          } else if (f.fn === 9 && f.wt === 2) usage = parseAntigravityUsageMsg(f.val);
        }
        if (usage && tsMs > 0) {
          if (usage.reqId11) tsByReqId.set(usage.reqId11, tsMs);
          if (usage.reqId7) tsByReqId.set(usage.reqId7, tsMs);
        }
      }

      for (const item of genUsageList) {
        const u = item.usage;
        const totalTokens = u.inputTokens + u.cachedInputTokens + u.cacheWriteTokens + u.outputTokens;
        if (totalTokens === 0 && u.reasoningTokens === 0) continue;

        const tsMs = tsByReqId.get(u.reqId11) || tsByReqId.get(u.reqId7) || Math.floor(st.mtimeMs);
        if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
        if (minNewTs > 0 && tsMs <= minNewTs) continue;
        const dedupeKey = u.reqId11
          ? `ag:antigravity:11:${u.reqId11}`
          : (u.reqId7 ? `ag:antigravity:7:${u.reqId7}` : `ag:direct:${fileId}:${item.idx}`);
        const model = modelByReqId.get(u.reqId11) || modelByReqId.get(u.reqId7) || item.model || defaultModel;
        const { day, hour } = formatLocalDayAndHour(tsMs);
        const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({
          model, inputTokens: u.inputTokens, cachedInputTokens: u.cachedInputTokens,
          cacheWriteTokens: u.cacheWriteTokens, outputTokens: u.outputTokens, reasoningTokens: u.reasoningTokens,
        });

        events.push({
          dedupeKey, tsMs, day, hour, provider: 'antigravity', model,
          inputTokens: u.inputTokens, cachedInputTokens: u.cachedInputTokens,
          cacheWriteTokens: u.cacheWriteTokens, outputTokens: u.outputTokens,
          reasoningTokens: u.reasoningTokens, totalTokens, costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, isFast: false, cacheSavingsUsd,
        });
      }
      updatedFingerprints.push({ filePath: dbPath, size: st.size, mtimeMs: st.mtimeMs });
    } catch {} finally { try { con?.close(); } catch {} }
  }

  return {
    events, quotas: [], skipped,
    source: { sourceId: 'direct-antigravity', provider: 'antigravity', label: `Antigravity (${uniqueDbs.length} DBs)`, location: candidateDirs[0], detected: true, eventCount: events.length, status: skipped === uniqueDbs.length ? 'unchanged' : 'ok' },
  };
}

/* ---------- 2. OpenAI Codex CLI (.jsonl / .jsonl.zst / .jsonl.zstd) ---------- */
function parseCodexText(text, file, st, minNewTs, pricing) {
  const events = [];
  let latestPrimaryQuota = null;
  let latestSecondaryQuota = null;
  let fileKey = path.basename(file).replace(/\.jsonl(\.zst(d)?)?$/, '');
  let currentModel = 'unknown';
  let isFast = false;
  let lastTotalKey = '';
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || (!line.includes('session_meta') && !line.includes('turn_context') && !line.includes('thread_settings') && !line.includes('token_count'))) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const payload = obj.payload || {};

    if (obj.type === 'session_meta') {
      if (payload.id) fileKey = String(payload.id);
      if (payload.service_tier) isFast = payload.service_tier === 'priority' || payload.service_tier === 'fast';
    } else if (obj.type === 'turn_context') {
      if (payload.model) currentModel = String(payload.model);
      if (payload.service_tier) isFast = payload.service_tier === 'priority' || payload.service_tier === 'fast';
      if (payload.speed) isFast = payload.speed === 'fast';
    } else if (payload.type === 'thread_settings_applied' || payload.type === 'thread_settings_updated') {
      const ts = payload.thread_settings || payload;
      if (ts.model) currentModel = String(ts.model);
      if (ts.service_tier) isFast = ts.service_tier === 'priority' || ts.service_tier === 'fast';
    } else if (payload.type === 'token_count') {
      const parsedTs = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
      const hasExplicitTs = Number.isFinite(parsedTs) && parsedTs > 0;
      const tsMs = hasExplicitTs ? parsedTs : Math.floor(st.mtimeMs);
      if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

      const rl = payload.rate_limits;
      if (rl && typeof rl === 'object') {
        if (rl.primary && Number.isFinite(Number(rl.primary.used_percent)) && (!latestPrimaryQuota || tsMs >= latestPrimaryQuota.recordedAtMs)) {
          const wm = Number(rl.primary.window_minutes) || 300;
          latestPrimaryQuota = {
            quotaKey: 'codex:codex:primary',
            provider: 'codex',
            windowLabel: wm >= 28000 ? 'Monthly' : (wm >= 5000 ? 'Weekly' : 'Session'),
            windowMinutes: wm,
            usedPercent: Number(rl.primary.used_percent),
            resetsAtSec: Number(rl.primary.resets_at) || 0,
            recordedAtMs: tsMs,
          };
        }
        if (rl.secondary && Number.isFinite(Number(rl.secondary.used_percent)) && (!latestSecondaryQuota || tsMs >= latestSecondaryQuota.recordedAtMs)) {
          const wm = Number(rl.secondary.window_minutes) || 10080;
          latestSecondaryQuota = {
            quotaKey: 'codex:codex:secondary',
            provider: 'codex',
            windowLabel: wm >= 28000 ? 'Monthly' : (wm >= 5000 ? 'Weekly' : 'Session'),
            windowMinutes: wm,
            usedPercent: Number(rl.secondary.used_percent),
            resetsAtSec: Number(rl.secondary.resets_at) || 0,
            recordedAtMs: tsMs,
          };
        }
      }

      const last = payload.info?.last_token_usage;
      const tot = payload.info?.total_token_usage;
      if (!last) continue;
      const totalSig = tot ? `${tot.total_tokens}:${tot.input_tokens}:${tot.output_tokens}` : `${i}`;
      if (totalSig === lastTotalKey) continue;
      lastTotalKey = totalSig;
      if (minNewTs > 0 && tsMs <= minNewTs) continue;

      const rawInput = Math.max(0, Number(last.input_tokens) || 0);
      const cachedInputTokens = Math.max(0, Number(last.cached_input_tokens) || 0);
      const cacheWriteTokens = Math.max(0, Number(last.cache_write_input_tokens) || 0);
      const inputTokens = Math.max(0, rawInput - cachedInputTokens);
      const outputTokens = Math.max(0, Number(last.output_tokens) || 0);
      const reasoningTokens = Math.max(0, Number(last.reasoning_output_tokens) || 0);
      const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
      if (totalTokens === 0) continue;

      const { day, hour } = formatLocalDayAndHour(tsMs);
      const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({ model: currentModel, inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens, reasoningTokens, isFast });
      const dedupeKey = hasExplicitTs
        ? `codex-direct:${fileKey}:${tsMs}:${totalSig}`
        : `codex-direct:${fileKey}:no-ts:${totalSig}`;
      events.push({ dedupeKey, tsMs, day, hour, provider: 'codex', model: currentModel, inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens, costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, isFast, cacheSavingsUsd });
    }
  }

  return { events, latestPrimaryQuota, latestSecondaryQuota };
}

function scanCodexDirect(pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], discoveredHomes = {}, seenPaths = new Set()) {
  const home = os.homedir();
  const codexHome = process.env.CODEX_HOME;
  const discoveredCodex = Array.isArray(discoveredHomes?.codex) ? discoveredHomes.codex : [];
  const discoveredExpanded = [];
  for (const p of discoveredCodex) {
    if (!p || typeof p !== 'string') continue;
    const resolved = path.resolve(p);
    discoveredExpanded.push(resolved);
    discoveredExpanded.push(path.join(path.dirname(resolved), 'archived_sessions'));
  }

  const candidateDirs = dedupeExistingDirs([
    ...discoveredExpanded,
    ...(codexHome ? [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')] : []),
    path.join(home, '.codex', 'sessions'),
    path.join(home, '.codex', 'archived_sessions'),
  ], disabledDirs);

  if (candidateDirs.length === 0) {
    return {
      events: [], quotas: [], skipped: 0,
      source: { sourceId: 'direct-codex', provider: 'codex', label: 'OpenAI Codex CLI', location: path.join(home, '.codex', 'sessions'), detected: false, eventCount: 0, status: 'not_found' },
    };
  }

  const files = [];
  for (const d of candidateDirs) walkFiles(d, (name) => isSessionLogFile(name, false), 5, 0, files);
  const uniqueFiles = [...new Set(files.map((f) => path.resolve(f)))].sort((a, b) => {
    const aZ = /\.zst(d)?$/.test(a) ? 1 : 0;
    const bZ = /\.zst(d)?$/.test(b) ? 1 : 0;
    if (aZ !== bZ) return aZ - bZ;
    return a.localeCompare(b);
  });
  const events = [];
  let latestPrimaryQuota = null, latestSecondaryQuota = null, skipped = 0;

  const seenBases = new Set();
  for (const file of uniqueFiles) {
    if (isDisabledPath(file, disabledDirs)) { skipped++; continue; }
    const baseName = path.basename(file).replace(/\.zst(d)?$/, '');
    const dirBaseKey = path.join(path.dirname(file), baseName);
    if (seenBases.has(dirBaseKey)) { skipped++; continue; }
    seenBases.add(dirBaseKey);
    seenPaths.add(file);

    let st;
    try { st = fs.statSync(file); } catch { continue; }
    const cov = lookupCoveredFile(coveredFiles, file);
    if (cov && cov.size === st.size) { skipped++; continue; }
    const minNewTs = cov ? (Number(cov.maxTsMs) || 0) : 0;
    if (isUnchanged(fingerprints, file, st)) { skipped++; continue; }

    let text;
    try { text = readTextOrZstd(file); } catch { continue; }
    if (!text) continue;

    const parsed = parseCodexText(text, file, st, minNewTs, pricing);
    events.push(...parsed.events);
    if (parsed.latestPrimaryQuota && (!latestPrimaryQuota || parsed.latestPrimaryQuota.recordedAtMs >= latestPrimaryQuota.recordedAtMs)) {
      latestPrimaryQuota = parsed.latestPrimaryQuota;
    }
    if (parsed.latestSecondaryQuota && (!latestSecondaryQuota || parsed.latestSecondaryQuota.recordedAtMs >= latestSecondaryQuota.recordedAtMs)) {
      latestSecondaryQuota = parsed.latestSecondaryQuota;
    }
    updatedFingerprints.push({ filePath: file, size: st.size, mtimeMs: st.mtimeMs });
  }

  return {
    events, quotas: [latestPrimaryQuota, latestSecondaryQuota].filter(Boolean), skipped,
    source: { sourceId: 'direct-codex', provider: 'codex', label: `OpenAI Codex CLI (${uniqueFiles.length} files)`, location: candidateDirs[0], detected: true, eventCount: events.length, status: skipped === uniqueFiles.length ? 'unchanged' : 'ok' },
  };
}

/* ---------- 3. Hermes Agent (Nous Research: ~/.hermes/state.db + ~/.hermes/sessions) ---------- */
function scanHermesAgent(pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], seenPaths = new Set()) {
  const home = os.homedir();
  const hermesHome = process.env.HERMES_HOME || path.join(home, '.hermes');
  const stateDb = path.join(hermesHome, 'state.db');
  const sessionsDir = path.join(hermesHome, 'sessions');
  const exists = fs.existsSync(hermesHome) && !isDisabledPath(hermesHome, disabledDirs);

  if (!exists) {
    return {
      events: [], quotas: [], skipped: 0,
      source: { sourceId: 'direct-hermes', provider: 'hermes', label: 'Hermes Agent (~/.hermes)', location: hermesHome, detected: false, eventCount: 0, status: 'not_found' },
    };
  }

  const events = [];
  let skipped = 0;

  // 3a. Read ~/.hermes/state.db (sessions / messages tables)
  if (fs.existsSync(stateDb) && !isDisabledPath(stateDb, disabledDirs)) {
    seenPaths.add(path.resolve(stateDb));
    let st;
    try { st = fs.statSync(stateDb); } catch {}
    if (st && isUnchanged(fingerprints, stateDb, st)) {
      skipped++;
    } else if (st) {
      let con;
      try {
        con = new DatabaseSync(stateDb, { readOnly: true });
        const tables = con.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
        if (tables.includes('messages')) {
          const cols = con.prepare("PRAGMA table_info('messages')").all().map((c) => c.name);
          const rows = con.prepare('SELECT * FROM messages').all();
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            let inTok = Number(r.input_tokens ?? r.prompt_tokens ?? 0) || 0;
            let outTok = Number(r.output_tokens ?? r.completion_tokens ?? 0) || 0;
            let cacheRead = Number(r.cache_read_tokens ?? r.cached_tokens ?? 0) || 0;
            let cacheWrite = Number(r.cache_write_tokens ?? 0) || 0;
            let usedInclusivePrompt = r.prompt_tokens != null || r.cached_tokens != null;
            if (inTok === 0 && outTok === 0 && cols.includes('metadata') && typeof r.metadata === 'string') {
              try {
                const m = JSON.parse(r.metadata);
                const u = m.usage || m.tokens || m;
                inTok = Number(u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
                outTok = Number(u.output_tokens ?? u.completion_tokens ?? 0) || 0;
                cacheRead = Number(u.cache_read_input_tokens ?? u.cached_tokens ?? 0) || 0;
                cacheWrite = Number(u.cache_creation_input_tokens ?? u.cache_write_input_tokens ?? 0) || 0;
                usedInclusivePrompt = u.prompt_tokens != null || u.cached_tokens != null || (u.input_tokens != null && u.cache_read_input_tokens == null && u.cache_creation_input_tokens == null);
              } catch {}
            }
            if (usedInclusivePrompt) {
              inTok = Math.max(0, inTok - cacheRead);
            }
            const totalTokens = inTok + cacheRead + cacheWrite + outTok;
            if (totalTokens <= 0) continue;
            const hasExplicitTs = r.created_at != null || r.timestamp != null;
            const rawTs = hasExplicitTs ? (r.created_at ?? r.timestamp) : st.mtimeMs;
            const parsedTs = typeof rawTs === 'number'
              ? (rawTs < 1e11 ? rawTs * 1000 : rawTs)
              : Date.parse(String(rawTs));
            const tsValid = Number.isFinite(parsedTs) && parsedTs > 0;
            const tsMs = tsValid ? parsedTs : Math.floor(st.mtimeMs);
            if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
            const dedupeKey = (hasExplicitTs && tsValid)
              ? `hermes:db:${r.id ?? i}:${tsMs}`
              : `hermes:db:${r.id ?? i}`;
            const model = String(r.model || 'hermes-model');
            const { day, hour } = formatLocalDayAndHour(tsMs);
            const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({ model, inputTokens: inTok, cachedInputTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: outTok });
            events.push({ dedupeKey, tsMs, day, hour, provider: 'hermes', model, inputTokens: inTok, cachedInputTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: outTok, reasoningTokens: 0, totalTokens, costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, isFast: false, cacheSavingsUsd });
          }
        }
        updatedFingerprints.push({ filePath: stateDb, size: st.size, mtimeMs: st.mtimeMs });
      } catch {} finally { try { con?.close(); } catch {} }
    }
  }

  // 3b. Read ~/.hermes/sessions/*.jsonl / *.json fallback transcripts
  if (fs.existsSync(sessionsDir) && !isDisabledPath(sessionsDir, disabledDirs)) {
    const g = scanGenericUsageFiles(
      { id: 'direct-hermes-files', provider: 'hermes', label: 'Hermes', dirs: [sessionsDir] },
      pricing, fingerprints, updatedFingerprints, coveredFiles, disabledDirs, seenPaths
    );
    events.push(...g.events);
    skipped += g.skipped;
  }

  return {
    events, quotas: [], skipped,
    source: { sourceId: 'direct-hermes', provider: 'hermes', label: 'Hermes Agent (~/.hermes)', location: hermesHome, detected: true, eventCount: events.length, status: 'ok' },
  };
}

/* ---------- 4. DeepSeek Harness / DSH ($DSH_HOME/sessions, ~/.dsh/sessions: .jsonl / .jsonl.zst / .jsonl.zstd) ---------- */
function scanDeepSeekHarness(pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], seenPaths = new Set()) {
  const home = os.homedir();
  const dshHome = process.env.DSH_HOME || path.join(home, '.dsh');
  const activeDirs = dedupeExistingDirs([
    path.join(dshHome, 'sessions'),
    path.join(home, '.deepseek-harness', 'sessions'),
    path.join(home, '.deepseek', 'sessions'),
  ], disabledDirs);

  if (activeDirs.length === 0) {
    return {
      events: [], quotas: [], skipped: 0,
      source: { sourceId: 'direct-dsh', provider: 'deepseek-harness', label: 'DeepSeek Harness (~/.dsh)', location: path.join(dshHome, 'sessions'), detected: false, eventCount: 0, status: 'not_found' },
    };
  }

  const res = scanGenericUsageFiles(
    { id: 'direct-dsh', provider: 'deepseek-harness', label: 'DeepSeek Harness (~/.dsh)', dirs: activeDirs, defaultModel: 'deepseek-chat' },
    pricing, fingerprints, updatedFingerprints, coveredFiles, disabledDirs, seenPaths
  );
  return { events: res.events, quotas: [], skipped: res.skipped, source: res.source };
}

/* ---------- Universal JSON / JSONL / Zstd Token Extractor for 40+ AI Tools ---------- */
function extractUsageFromRecord(obj, fallbackModel) {
  if (!obj || typeof obj !== 'object') return null;
  const msg = obj.message || obj.data || obj.payload || obj;
  const u = msg.usage || obj.usage || msg.tokens || obj.tokens || msg.usageMetadata || obj.usageMetadata || msg.tokenUsage || obj.tokenUsage || msg.info?.last_token_usage;
  if (!u || typeof u !== 'object') return null;

  const cachedInputTokens = Math.max(0, Number(
    u.cache_read_input_tokens ?? u.cached_input_tokens ?? u.cached_tokens ??
    u.cacheRead ?? u.cached ?? u.cache?.read ??
    u.cachedContentTokenCount ?? u.prompt_cache_hit_tokens ?? 0
  ) || 0);
  const cacheWriteTokens = Math.max(0, Number(
    u.cache_creation_input_tokens ?? u.cache_write_input_tokens ??
    u.cacheWrite ?? u.cache?.write ?? 0
  ) || 0);

  let inputTokens;
  if (u.uncached_input_tokens != null) {
    inputTokens = Math.max(0, Number(u.uncached_input_tokens) || 0);
  } else {
    const rawInput = Math.max(0, Number(
      u.input_tokens ?? u.prompt_tokens ?? u.input ?? u.promptTokenCount ?? 0
    ) || 0);
    const hasPromptTotalField = (
      u.prompt_tokens != null ||
      u.promptTokenCount != null ||
      u.cached_input_tokens != null ||
      u.cached_tokens != null ||
      u.prompt_cache_hit_tokens != null ||
      u.cachedContentTokenCount != null
    );
    const isExclusiveInputStyle = !hasPromptTotalField && (
      (u.input_tokens != null && (u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null)) ||
      (u.input != null && (u.cacheRead != null || u.cacheWrite != null || u.cache?.read != null || u.cache?.write != null))
    );
    inputTokens = isExclusiveInputStyle ? rawInput : Math.max(0, rawInput - cachedInputTokens);
  }

  const outputTokens = Math.max(0, Number(u.output_tokens ?? u.completion_tokens ?? u.output ?? u.candidatesTokenCount ?? 0) || 0);
  const reasoningTokens = Math.max(0, Number(u.reasoning_output_tokens ?? u.reasoning_tokens ?? u.reasoning ?? u.thoughts ?? u.thoughtsTokenCount ?? 0) || 0);

  const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
  if (totalTokens === 0 && reasoningTokens === 0) return null;

  let model = String(msg.model || obj.model || msg.modelID || obj.modelID || fallbackModel || 'unknown');
  const subProv = typeof msg.provider === 'string' ? msg.provider.trim() : '';
  if (subProv === 'sakura' && !model.includes('/')) model = `sakura/${model}`;
  const rawTs = obj.timestamp ?? msg.timestamp ?? obj.created_at ?? obj.createdAt ?? obj.time?.created;
  let tsMs = 0;
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) tsMs = rawTs < 1e11 ? rawTs * 1000 : rawTs;
  else if (typeof rawTs === 'string') {
    const parsed = Date.parse(rawTs);
    tsMs = Number.isFinite(parsed) ? parsed : 0;
  }

  let costOverride = null;
  if (typeof obj.costUSD === 'number' && Number.isFinite(obj.costUSD)) costOverride = obj.costUSD;
  else if (typeof obj.cost === 'number' && Number.isFinite(obj.cost)) costOverride = obj.cost;
  else if (u.cost && u.cost.totalFromProvider && typeof u.cost.total === 'number' && Number.isFinite(u.cost.total)) costOverride = u.cost.total;

  const id = String(msg.id || obj.id || obj.uuid || obj.requestId || '');
  return { inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens, model, tsMs, costOverride, id };
}

function buildGenericEvent(provider, filePath, idx, ex, st, pricing) {
  const fileId = `${path.basename(path.dirname(filePath))}/${path.basename(filePath)}`;
  const tsMs = ex.tsMs > 0 ? ex.tsMs : Math.floor(st.mtimeMs);
  const dedupeKey = ex.tsMs > 0
    ? `${provider}:${fileId}:${ex.id || idx}:${ex.tsMs}`
    : `${provider}:${fileId}:${ex.id || idx}:${ex.inputTokens}:${ex.cachedInputTokens}:${ex.outputTokens}`;
  const { day, hour } = formatLocalDayAndHour(tsMs);
  const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({
    model: ex.model, inputTokens: ex.inputTokens, cachedInputTokens: ex.cachedInputTokens,
    cacheWriteTokens: ex.cacheWriteTokens, outputTokens: ex.outputTokens, reasoningTokens: ex.reasoningTokens,
    costOverride: ex.costOverride,
  });
  return {
    dedupeKey,
    tsMs, day, hour, provider, model: ex.model,
    inputTokens: ex.inputTokens, cachedInputTokens: ex.cachedInputTokens, cacheWriteTokens: ex.cacheWriteTokens,
    outputTokens: ex.outputTokens, reasoningTokens: ex.reasoningTokens, totalTokens: ex.totalTokens,
    costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, isFast: false, cacheSavingsUsd,
  };
}

function scanGenericUsageFiles(spec, pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], seenPaths = new Set()) {
  const activeDirs = spec.dirs.filter((d) => fs.existsSync(d) && !isDisabledPath(d, disabledDirs));
  if (activeDirs.length === 0) {
    return {
      events: [],
      skipped: 0,
      source: {
        sourceId: spec.id,
        provider: spec.provider,
        label: spec.label,
        location: spec.dirs[0] || '(disabled in T3)',
        detected: false,
        eventCount: 0,
        status: 'not_found',
      },
    };
  }

  // If parseLogs is explicitly disabled (e.g. heavy binary IDE dir without JSONL), just report detection
  if (spec.detectOnly) {
    return {
      events: [],
      skipped: 0,
      source: {
        sourceId: spec.id,
        provider: spec.provider,
        label: spec.label,
        location: activeDirs[0],
        detected: true,
        eventCount: 0,
        status: 'detected',
      },
    };
  }

  const files = [];
  for (const d of activeDirs) {
    walkFiles(
      d,
      (name) => isSessionLogFile(name, Boolean(spec.includeJson)),
      spec.maxDepth ?? 5,
      0,
      files
    );
  }
  const uniqueFiles = [...new Set(files.map((f) => path.resolve(f)))];
  const events = [];
  let skipped = 0;

  for (const file of uniqueFiles) {
    if (isDisabledPath(file, disabledDirs)) { skipped++; continue; }
    seenPaths.add(file);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (st.size > 80 * 1024 * 1024) continue; // safety guard against unrelated huge blobs
    const fileBase = path.basename(file);
    const cov = lookupCoveredFile(coveredFiles, file);
    if (cov && cov.size === st.size) { skipped++; continue; }
    const minNewTs = cov ? (Number(cov.maxTsMs) || 0) : 0;
    if (isUnchanged(fingerprints, file, st)) { skipped++; continue; }

    let text;
    try { text = readTextOrZstd(file); } catch { continue; }
    if (!text) continue;

    if (file.endsWith('.json')) {
      try {
        const data = JSON.parse(text);
        const list = Array.isArray(data.messages) ? data.messages : (Array.isArray(data) ? data : [data]);
        for (let i = 0; i < list.length; i++) {
          const ex = extractUsageFromRecord(list[i], spec.defaultModel || data.model);
          if (!ex) continue;
          const tsMs = ex.tsMs > 0 ? ex.tsMs : Math.floor(st.mtimeMs);
          if (minNewTs > 0 && tsMs <= minNewTs) continue;
          events.push(buildGenericEvent(spec.provider, file, i, ex, st, pricing));
        }
      } catch {}
    } else {
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || (!line.includes('usage') && !line.includes('token') && !line.includes('Token'))) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        const ex = extractUsageFromRecord(obj, spec.defaultModel);
        if (!ex) continue;
        const tsMs = ex.tsMs > 0 ? ex.tsMs : Math.floor(st.mtimeMs);
        if (minNewTs > 0 && tsMs <= minNewTs) continue;
        events.push(buildGenericEvent(spec.provider, file, i, ex, st, pricing));
      }
    }
    updatedFingerprints.push({ filePath: file, size: st.size, mtimeMs: st.mtimeMs });
  }

  return {
    events,
    skipped,
    source: {
      sourceId: spec.id,
      provider: spec.provider,
      label: uniqueFiles.length > 0 ? `${spec.label} (${uniqueFiles.length} files)` : spec.label,
      location: activeDirs[0],
      detected: true,
      eventCount: events.length,
      status: uniqueFiles.length > 0 && skipped === uniqueFiles.length ? 'unchanged' : 'ok',
    },
  };
}

/* ---------- Dedicated single-pass scanner for user customScanPaths ---------- */
function inferCustomProvider(filePath, obj) {
  const lower = filePath.toLowerCase();
  if (lower.includes(`${path.sep}.claude`) || lower.includes('claude-code') || lower.includes('claude_code')) {
    return 'claude-code';
  }
  if (obj && typeof obj === 'object') {
    if (obj.sessionId && obj.message?.type === 'message' && typeof obj.message?.id === 'string' && obj.message.id.startsWith('msg_')) {
      return 'claude-code';
    }
    if (typeof obj.provider === 'string' && obj.provider.toLowerCase().includes('claude')) {
      return 'claude-code';
    }
  }
  return 'custom';
}

function scanCustomPaths(customScanPaths, pricing, fingerprints, updatedFingerprints, coveredFiles = null, disabledDirs = [], seenPaths = new Set()) {
  if (!Array.isArray(customScanPaths) || customScanPaths.length === 0) return null;

  const activePaths = [];
  const files = [];
  for (const raw of customScanPaths) {
    if (!raw || typeof raw !== 'string') continue;
    const resolved = path.resolve(raw);
    if (isDisabledPath(resolved, disabledDirs)) continue;
    let st;
    try { st = fs.statSync(resolved); } catch { continue; }
    activePaths.push(resolved);
    if (st.isFile()) {
      if (isSessionLogFile(path.basename(resolved), true)) files.push(resolved);
    } else if (st.isDirectory()) {
      walkFiles(resolved, (name) => isSessionLogFile(name, true), 5, 0, files);
    }
  }

  if (activePaths.length === 0) {
    return {
      events: [],
      quotas: [],
      skipped: 0,
      source: {
        sourceId: 'direct-custom',
        provider: 'multi',
        label: 'Custom Scan Paths',
        location: String(customScanPaths[0] || ''),
        detected: false,
        eventCount: 0,
        status: 'not_found',
      },
    };
  }

  const uniqueFiles = [...new Set(files.map((f) => path.resolve(f)))];
  const events = [];
  let latestPrimaryQuota = null;
  let latestSecondaryQuota = null;
  let skipped = 0;

  for (const file of uniqueFiles) {
    if (seenPaths.has(file) || isDisabledPath(file, disabledDirs)) { skipped++; continue; }
    seenPaths.add(file);

    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (st.size > 80 * 1024 * 1024) continue;
    const cov = lookupCoveredFile(coveredFiles, file);
    if (cov && cov.size === st.size) { skipped++; continue; }
    const minNewTs = cov ? (Number(cov.maxTsMs) || 0) : 0;
    if (isUnchanged(fingerprints, file, st)) { skipped++; continue; }

    let text;
    try { text = readTextOrZstd(file); } catch { continue; }
    if (!text) continue;

    const isCodex = !file.endsWith('.json') && (
      text.includes('"token_count"') ||
      text.includes('"session_meta"') ||
      text.includes('"turn_context"')
    );

    if (isCodex) {
      const parsed = parseCodexText(text, file, st, minNewTs, pricing);
      events.push(...parsed.events);
      if (parsed.latestPrimaryQuota && (!latestPrimaryQuota || parsed.latestPrimaryQuota.recordedAtMs >= latestPrimaryQuota.recordedAtMs)) {
        latestPrimaryQuota = parsed.latestPrimaryQuota;
      }
      if (parsed.latestSecondaryQuota && (!latestSecondaryQuota || parsed.latestSecondaryQuota.recordedAtMs >= latestSecondaryQuota.recordedAtMs)) {
        latestSecondaryQuota = parsed.latestSecondaryQuota;
      }
    } else if (file.endsWith('.json')) {
      try {
        const data = JSON.parse(text);
        const list = Array.isArray(data.messages) ? data.messages : (Array.isArray(data) ? data : [data]);
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const ex = extractUsageFromRecord(item, data.model);
          if (!ex) continue;
          const tsMs = ex.tsMs > 0 ? ex.tsMs : Math.floor(st.mtimeMs);
          if (minNewTs > 0 && tsMs <= minNewTs) continue;
          const provider = inferCustomProvider(file, item);
          events.push(buildGenericEvent(provider, file, i, ex, st, pricing));
        }
      } catch {}
    } else {
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || (!line.includes('usage') && !line.includes('token') && !line.includes('Token'))) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        const ex = extractUsageFromRecord(obj);
        if (!ex) continue;
        const tsMs = ex.tsMs > 0 ? ex.tsMs : Math.floor(st.mtimeMs);
        if (minNewTs > 0 && tsMs <= minNewTs) continue;
        const provider = inferCustomProvider(file, obj);
        events.push(buildGenericEvent(provider, file, i, ex, st, pricing));
      }
    }

    updatedFingerprints.push({ filePath: file, size: st.size, mtimeMs: st.mtimeMs });
  }

  return {
    events,
    quotas: [latestPrimaryQuota, latestSecondaryQuota].filter(Boolean),
    skipped,
    source: {
      sourceId: 'direct-custom',
      provider: 'multi',
      label: uniqueFiles.length > 0 ? `Custom Scan Paths (${uniqueFiles.length} files)` : 'Custom Scan Paths',
      location: activePaths[0],
      detected: true,
      eventCount: events.length,
      status: uniqueFiles.length > 0 && skipped === uniqueFiles.length ? 'unchanged' : 'ok',
    },
  };
}

/* ---------- 45+ Supported AI Coding Agents, Harnesses, CLIs & IDEs ---------- */
function buildExtendedToolSpecs(discoveredHomes = {}) {
  const home = os.homedir();
  const appSup = path.join(home, 'Library', 'Application Support');
  const vscGlobal = path.join(appSup, 'Code', 'User', 'globalStorage');
  const cursorGlobal = path.join(appSup, 'Cursor', 'User', 'globalStorage');
  const piHomes = Array.isArray(discoveredHomes?.pi) ? discoveredHomes.pi : [];
  const piEnv = process.env.PI_HOME
    ? [process.env.PI_HOME, path.join(process.env.PI_HOME, 'agent', 'sessions'), path.join(process.env.PI_HOME, 'sessions')]
    : [];

  return [
    // Dedicated CLI & Agent Harnesses
    { id: 'direct-claude-code', provider: 'claude-code', label: 'Claude Code', dirs: [path.join(home, '.claude', 'projects'), path.join(home, '.config', 'claude', 'projects')], defaultModel: 'claude-sonnet-4' },
    { id: 'direct-gemini-cli', provider: 'gemini-cli', label: 'Gemini CLI', dirs: [path.join(home, '.gemini', 'tmp')], includeJson: true, defaultModel: 'gemini-2.5-pro' },
    { id: 'direct-opencode', provider: 'opencode', label: 'OpenCode', dirs: [path.join(home, '.local', 'share', 'opencode', 'storage', 'message')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-grok', provider: 'grok', label: 'Grok CLI / Grok Build', dirs: [path.join(home, '.grok', 'sessions'), path.join(home, '.config', 'grok')], defaultModel: 'grok-3' },
    { id: 'direct-pi', provider: 'pi', label: 'Pi Agent', dirs: dedupeDirs([...piHomes, ...piEnv, path.join(home, '.pi', 'agent', 'sessions')]), defaultModel: 'deepseek-chat' },
    { id: 'direct-goose', provider: 'goose', label: 'Block Goose', dirs: [path.join(home, '.local', 'share', 'goose', 'sessions'), path.join(home, '.config', 'goose', 'sessions')], defaultModel: 'claude-sonnet-4' },
    { id: 'direct-aider', provider: 'aider', label: 'Aider', dirs: [path.join(home, '.aider'), path.join(home, '.config', 'aider')], defaultModel: 'claude-sonnet-4' },
    { id: 'direct-amp', provider: 'amp', label: 'Sourcegraph Amp', dirs: [path.join(home, '.local', 'share', 'amp'), path.join(home, '.amp'), path.join(home, '.config', 'amp')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-kiro', provider: 'kiro', label: 'AWS Kiro', dirs: [path.join(home, '.kiro'), path.join(appSup, 'Kiro', 'User', 'globalStorage')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-amazonq', provider: 'amazon-q', label: 'Amazon Q Developer CLI', dirs: [path.join(home, '.aws', 'amazonq')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-droid', provider: 'factory-droid', label: 'Factory Droid', dirs: [path.join(home, '.factory', 'sessions'), path.join(home, '.factory'), path.join(home, '.droid')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-crush', provider: 'crush', label: 'Charm Crush', dirs: [path.join(home, '.local', 'share', 'crush'), path.join(home, '.crush')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-qwen', provider: 'qwen-code', label: 'Qwen Code CLI', dirs: [path.join(home, '.qwen', 'tmp'), path.join(home, '.qwen'), path.join(home, '.config', 'qwen-code')], includeJson: true, defaultModel: 'qwen-coder' },
    { id: 'direct-kimi', provider: 'kimi-code', label: 'Kimi CLI / Kimi Code', dirs: [path.join(home, '.kimi', 'sessions'), path.join(home, '.kimi'), path.join(home, '.config', 'kimi')], includeJson: true, defaultModel: 'kimi-k2' },
    { id: 'direct-vibe', provider: 'mistral-vibe', label: 'Mistral Vibe CLI', dirs: [path.join(home, '.vibe'), path.join(home, '.mistral')], includeJson: true, defaultModel: 'codestral' },
    { id: 'direct-glm', provider: 'glm-code', label: 'Zhipu GLM Code', dirs: [path.join(home, '.glm'), path.join(home, '.zhipu')], includeJson: true, defaultModel: 'glm-5' },
    { id: 'direct-minimax', provider: 'minimax', label: 'MiniMax CLI', dirs: [path.join(home, '.minimax')], includeJson: true, defaultModel: 'minimax-m1' },
    { id: 'direct-openhands', provider: 'openhands', label: 'OpenHands / OpenDevin', dirs: [path.join(home, '.openhands'), path.join(home, '.openhands-state')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-sweagent', provider: 'swe-agent', label: 'SWE-agent', dirs: [path.join(home, '.swe-agent')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-plandex', provider: 'plandex', label: 'Plandex', dirs: [path.join(home, '.plandex-home')], includeJson: true, defaultModel: 'gpt-4.1' },
    { id: 'direct-mentat', provider: 'mentat', label: 'Mentat', dirs: [path.join(home, '.mentat')], defaultModel: 'gpt-4.1' },
    { id: 'direct-augment', provider: 'augment', label: 'Augment Code / Auggie', dirs: [path.join(home, '.augment'), path.join(vscGlobal, 'augment.vscode-augment')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-letta', provider: 'letta-code', label: 'Letta Code', dirs: [path.join(home, '.letta')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-junie', provider: 'junie', label: 'JetBrains Junie', dirs: [path.join(home, '.junie')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-copilot-cli', provider: 'github-copilot', label: 'GitHub Copilot CLI', dirs: [path.join(home, '.copilot'), path.join(home, '.config', 'github-copilot')], includeJson: true, defaultModel: 'gpt-4.1' },

    // VS Code / Editor Agent Extensions
    { id: 'direct-cline', provider: 'cline', label: 'Cline', dirs: [path.join(vscGlobal, 'saoudrizwan.claude-dev'), path.join(cursorGlobal, 'saoudrizwan.claude-dev')], includeJson: true, maxDepth: 4, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-roo', provider: 'roo-code', label: 'Roo Code', dirs: [path.join(vscGlobal, 'rooveterinaryinc.roo-cline'), path.join(cursorGlobal, 'rooveterinaryinc.roo-cline')], includeJson: true, maxDepth: 4, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-kilo', provider: 'kilo-code', label: 'Kilo Code', dirs: [path.join(vscGlobal, 'kilocode.kilo-code'), path.join(cursorGlobal, 'kilocode.kilo-code')], includeJson: true, maxDepth: 4, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-continue', provider: 'continue', label: 'Continue.dev', dirs: [path.join(home, '.continue', 'sessions')], includeJson: true, maxDepth: 3, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-copilot-chat', provider: 'github-copilot', label: 'GitHub Copilot Chat (VS Code)', dirs: [path.join(vscGlobal, 'github.copilot-chat')], includeJson: true, maxDepth: 3, defaultModel: 'gpt-4.1' },
    { id: 'direct-cody', provider: 'cody', label: 'Sourcegraph Cody', dirs: [path.join(vscGlobal, 'sourcegraph.cody-ai')], includeJson: true, maxDepth: 3, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-blackbox', provider: 'blackbox', label: 'Blackbox AI', dirs: [path.join(vscGlobal, 'blackboxapp.blackbox')], includeJson: true, maxDepth: 3, defaultModel: 'gpt-4.1' },
    { id: 'direct-supermaven', provider: 'supermaven', label: 'Supermaven', dirs: [path.join(home, '.supermaven')], detectOnly: true },
    { id: 'direct-tabnine', provider: 'tabnine', label: 'Tabnine', dirs: [path.join(home, '.tabnine')], detectOnly: true },

    // AI-Native IDEs & Terminals
    { id: 'direct-cursor', provider: 'cursor', label: 'Cursor IDE', dirs: [path.join(appSup, 'Cursor')], detectOnly: true },
    { id: 'direct-windsurf', provider: 'windsurf', label: 'Windsurf / Codeium', dirs: [path.join(appSup, 'Windsurf'), path.join(home, '.codeium')], detectOnly: true },
    { id: 'direct-zed', provider: 'zed-ai', label: 'Zed AI', dirs: [path.join(home, '.local', 'share', 'zed', 'threads'), path.join(appSup, 'Zed')], detectOnly: true },
    { id: 'direct-trae', provider: 'trae', label: 'Trae IDE', dirs: [path.join(appSup, 'Trae')], detectOnly: true },
    { id: 'direct-void', provider: 'void-editor', label: 'Void Editor', dirs: [path.join(appSup, 'Void')], detectOnly: true },
    { id: 'direct-pearai', provider: 'pearai', label: 'PearAI', dirs: [path.join(appSup, 'PearAI')], detectOnly: true },
    { id: 'direct-melty', provider: 'melty', label: 'Melty IDE', dirs: [path.join(appSup, 'Melty')], detectOnly: true },
    { id: 'direct-muse', provider: 'muse-code', label: 'Muse Code', dirs: [path.join(home, '.muse'), path.join(appSup, 'Muse')], includeJson: true, defaultModel: 'claude-sonnet-4' },
    { id: 'direct-warp', provider: 'warp-ai', label: 'Warp Terminal AI', dirs: [path.join(appSup, 'dev.warp.Warp-Stable')], detectOnly: true },
    { id: 'direct-jetbrains', provider: 'jetbrains-ai', label: 'JetBrains AI Assistant', dirs: [path.join(appSup, 'JetBrains')], detectOnly: true },
  ];
}

export function scanDirectSources(pricing, customScanPaths = [], fingerprints = null, coveredFiles = null, disabledDirs = [], discoveredHomes = {}) {
  const safeCovered = coveredFiles || null;
  const safeDisabled = Array.isArray(disabledDirs) ? disabledDirs : [];
  const safeHomes = discoveredHomes && typeof discoveredHomes === 'object' ? discoveredHomes : {};
  const seenPaths = new Set();
  const updatedFingerprints = [];

  const specialized = [
    scanAntigravityDirect(pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, safeHomes, seenPaths),
    scanCodexDirect(pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, safeHomes, seenPaths),
    scanHermesAgent(pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, seenPaths),
    scanDeepSeekHarness(pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, seenPaths),
  ];

  const genericSpecs = buildExtendedToolSpecs(safeHomes).map((spec) => ({
    ...spec,
    dirs: spec.dirs.filter((d) => !isDisabledPath(d, safeDisabled)),
  }));
  const genericResults = genericSpecs.map((spec) =>
    scanGenericUsageFiles(spec, pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, seenPaths)
  );

  const customResult = scanCustomPaths(customScanPaths, pricing, fingerprints, updatedFingerprints, safeCovered, safeDisabled, seenPaths);
  const allResults = [...specialized, ...genericResults, ...(customResult ? [customResult] : [])];
  const events = allResults.flatMap((r) => r.events);
  const quotas = [
    ...specialized.flatMap((r) => r.quotas || []),
    ...(customResult?.quotas || []),
  ];
  const skippedFiles = allResults.reduce((a, r) => a + (r.skipped || 0), 0);
  const sources = allResults.map((r) => r.source);

  return { events, quotas, sources, updatedFingerprints, skippedFiles };
}
