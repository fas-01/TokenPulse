import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function formatLocalDayAndHour(tsMs) {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  return {
    day: `${y}-${m}-${day}`,
    hour: `${y}-${m}-${day} ${h}:00`,
  };
}

export function normalizeProvider(p) {
  const s = (p || 'unknown').toLowerCase();
  if (s.includes('claude')) return 'claude-code';
  if (s.includes('codex')) return 'codex';
  if (s.includes('antigravity')) return 'antigravity';
  if (s.includes('hermes')) return 'hermes';
  if (s.includes('deepseek') || s === 'dsh') return 'deepseek-harness';
  if (s.includes('gemini')) return 'gemini-cli';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('copilot')) return 'github-copilot';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('grok')) return 'grok';
  if (s === 'pi' || s.includes('pi-agent')) return 'pi';
  if (s.includes('cline')) return 'cline';
  if (s.includes('roo')) return 'roo-code';
  if (s.includes('kilo')) return 'kilo-code';
  if (s.includes('windsurf') || s.includes('codeium')) return 'windsurf';
  if (s.includes('amp')) return 'amp';
  if (s.includes('kiro')) return 'kiro';
  if (s.includes('goose')) return 'goose';
  if (s.includes('aider')) return 'aider';
  if (s.includes('continue')) return 'continue';
  if (s.includes('qwen')) return 'qwen-code';
  if (s.includes('kimi')) return 'kimi-code';
  if (s.includes('crush')) return 'crush';
  if (s.includes('droid') || s.includes('factory')) return 'factory-droid';
  return s;
}

/**
 * Build collision-safe covered file index from entries:
 *   [{ fullPath, baseName, size, maxTsMs }]
 * Returns { byFullPath: Map, byUniqueBase: Map, ambiguousBases: Set }.
 */
export function buildCoveredIndex(entries = []) {
  const byFullPath = new Map();
  const byUniqueBase = new Map();
  const ambiguousBases = new Set();

  const registerBase = (key, entry) => {
    if (!key || ambiguousBases.has(key)) return;
    const prev = byUniqueBase.get(key);
    if (prev && prev.fullPath !== entry.fullPath) {
      byUniqueBase.delete(key);
      ambiguousBases.add(key);
    } else if (!prev) {
      byUniqueBase.set(key, entry);
    }
  };

  if (Array.isArray(entries)) {
    for (const raw of entries) {
      if (!raw || typeof raw.fullPath !== 'string' || !raw.fullPath) continue;
      const fullPath = path.resolve(raw.fullPath);
      const baseName = raw.baseName || path.basename(fullPath);
      const entry = {
        fullPath,
        baseName,
        size: Number(raw.size) || 0,
        maxTsMs: Number(raw.maxTsMs) || 0,
      };
      byFullPath.set(fullPath, entry);
      registerBase(baseName, entry);
      const stripped = baseName.replace(/\.zst(d)?$/, '');
      if (stripped !== baseName) {
        registerBase(stripped, entry);
      }
    }
  }

  return { byFullPath, byUniqueBase, ambiguousBases };
}

/**
 * Look up a file in a covered index (or legacy Map fallback).
 * Checks resolved full path first; only falls back to unique basename if unambiguous.
 */
export function lookupCoveredFile(index, filePath) {
  if (!index || !filePath) return null;

  if (index instanceof Map) {
    const base = path.basename(filePath);
    const stripped = base.replace(/\.zst(d)?$/, '');
    return index.get(filePath) || index.get(path.resolve(filePath)) || index.get(base) || index.get(stripped) || null;
  }

  const resolved = path.resolve(filePath);
  if (index.byFullPath instanceof Map && index.byFullPath.has(resolved)) {
    return index.byFullPath.get(resolved);
  }

  if (index.byUniqueBase instanceof Map) {
    const ambiguous = index.ambiguousBases instanceof Set ? index.ambiguousBases : null;
    const base = path.basename(filePath);
    if ((!ambiguous || !ambiguous.has(base)) && index.byUniqueBase.has(base)) {
      return index.byUniqueBase.get(base);
    }
    const stripped = base.replace(/\.zst(d)?$/, '');
    if (stripped !== base && (!ambiguous || !ambiguous.has(stripped)) && index.byUniqueBase.has(stripped)) {
      return index.byUniqueBase.get(stripped);
    }
  }

  return null;
}

function isUnchanged(fingerprints, filePath, stat) {
  if (!fingerprints) return false;
  const prev = fingerprints.get(filePath);
  return Boolean(prev && prev.size === stat.size && prev.mtimeMs === Math.floor(stat.mtimeMs));
}

function isPathDisabled(filePath, disabledDirs) {
  if (!disabledDirs.length) return false;
  const norm = path.resolve(filePath);
  return disabledDirs.some((d) => norm === d || norm.startsWith(d + path.sep));
}

/**
 * Parse T3 Code's usage-scan-cache-v*.json and usage-antigravity-cache-v*.json
 * Skips unchanged files instantly via mtime/size fingerprint and reuses persistedCovered when available.
 */
export function scanT3Caches(pricing, fingerprints = null, persistedCovered = null) {
  const t3Dir = path.join(os.homedir(), '.t3', 'userdata');
  const events = [];
  const sources = [];
  const updatedFingerprints = [];
  const coveredEntriesByCache = {};
  const updatedCoveredEntriesByCache = {};
  const discoveredHomes = { codex: [], pi: [], antigravity: [] };
  let disabledDirs = [];
  let skippedFiles = 0;

  if (!fs.existsSync(t3Dir)) {
    return {
      events,
      sources,
      updatedFingerprints,
      skippedFiles,
      coveredFiles: buildCoveredIndex([]),
      coveredEntriesByCache,
      updatedCoveredEntriesByCache,
      discoveredHomes,
      disabledDirs,
    };
  }

  // Dynamically discover active provider homes & disabled default dirs from T3 summary cache
  try {
    const sumFile = path.join(t3Dir, 'usage-summary-cache-v1.json');
    if (fs.existsSync(sumFile)) {
      const sumData = JSON.parse(fs.readFileSync(sumFile, 'utf8'));
      const entry0 = Array.isArray(sumData?.entries) ? sumData.entries[0] : null;
      const summarySources = Array.isArray(entry0?.summary?.sources) ? entry0.summary.sources : [];

      for (const s of summarySources) {
        if (s?.status !== 'ok' || !s?.fingerprint?.resolvedHomePath) continue;
        const resolved = path.resolve(String(s.fingerprint.resolvedHomePath));
        const prov = String(s.fingerprint.provider || s.provider || s.id || '').toLowerCase();
        const lowerPath = resolved.toLowerCase();

        if (prov === 'codex' || prov.includes('codex') || lowerPath.includes(`${path.sep}.codex`)) {
          discoveredHomes.codex.push(resolved);
        }
        if (prov === 'pi' || prov.includes('pi-agent') || lowerPath.includes(`${path.sep}.pi${path.sep}`) || lowerPath.endsWith(`${path.sep}.pi`)) {
          discoveredHomes.pi.push(resolved);
        }
        if (prov.includes('antigravity') || lowerPath.includes('antigravity')) {
          discoveredHomes.antigravity.push(resolved);
        }
      }

      discoveredHomes.codex = [...new Set(discoveredHomes.codex)];
      discoveredHomes.pi = [...new Set(discoveredHomes.pi)];
      discoveredHomes.antigravity = [...new Set(discoveredHomes.antigravity)];

      const defaultCodexDir = path.resolve(path.join(os.homedir(), '.codex'));
      const defaultCodexSessions = path.resolve(path.join(defaultCodexDir, 'sessions'));
      const hasExternalCodex = discoveredHomes.codex.some((p) => p !== defaultCodexDir && !p.startsWith(defaultCodexDir + path.sep));
      if (hasExternalCodex && !discoveredHomes.codex.includes(defaultCodexSessions)) {
        disabledDirs.push(defaultCodexDir);
      }

      const defaultPiDir = path.resolve(path.join(os.homedir(), '.pi'));
      const defaultPiSessions = path.resolve(path.join(defaultPiDir, 'agent', 'sessions'));
      const hasExternalPi = discoveredHomes.pi.some((p) => p !== defaultPiDir && !p.startsWith(defaultPiDir + path.sep));
      if (hasExternalPi && !discoveredHomes.pi.includes(defaultPiSessions)) {
        disabledDirs.push(defaultPiDir);
      }

      if (typeof entry0?.key === 'string' && entry0.key.includes('["muse","muse",false,"denied"')) {
        disabledDirs.push(path.resolve(path.join(os.homedir(), '.muse')));
        disabledDirs.push(path.resolve(path.join(os.homedir(), 'Library', 'Application Support', 'Muse')));
      }

      disabledDirs = [...new Set(disabledDirs)];
    }
  } catch {}

  let dirEntries = [];
  try {
    dirEntries = fs.readdirSync(t3Dir);
  } catch {
    return {
      events,
      sources,
      updatedFingerprints,
      skippedFiles,
      coveredFiles: buildCoveredIndex([]),
      coveredEntriesByCache,
      updatedCoveredEntriesByCache,
      discoveredHomes,
      disabledDirs,
    };
  }

  // 1. usage-scan-cache-v*.json
  const scanCaches = dirEntries
    .filter((f) => /^usage-scan-cache-v\d+\.json$/.test(f))
    .sort((a, b) => Number(b.match(/v(\d+)/)?.[1] || 0) - Number(a.match(/v(\d+)/)?.[1] || 0));

  if (scanCaches.length > 0) {
    const sourceId = 't3-scan-cache';
    const cacheFile = path.join(t3Dir, scanCaches[0]);
    let st = null;
    try { st = fs.statSync(cacheFile); } catch {}

    if (st) {
      const unchanged = isUnchanged(fingerprints, cacheFile, st);
      const cachedEntries = persistedCovered?.[sourceId];

      if (unchanged && Array.isArray(cachedEntries) && cachedEntries.length > 0) {
        coveredEntriesByCache[sourceId] = cachedEntries;
        skippedFiles++;
        sources.push({
          sourceId,
          provider: 'multi',
          label: 'T3 Code Scan Cache',
          location: cacheFile,
          detected: true,
          eventCount: 0,
          status: 'unchanged',
        });
      } else {
        let count = 0;
        const providerCounts = new Map();
        const cacheEntries = [];
        try {
          const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
          const files = data?.files && typeof data.files === 'object' ? data.files : {};

          for (const [fp, entry] of Object.entries(files)) {
            const sz = Number(entry?.s) || 0;
            let maxTs = Number.isFinite(Number(entry?.t)) ? Number(entry.t) : 0;
            if (!maxTs && Array.isArray(entry?.r)) {
              for (const r of entry.r) {
                if (Array.isArray(r) && Number(r[0]) > maxTs) maxTs = Number(r[0]);
              }
            }
            const fullPath = path.resolve(fp);
            cacheEntries.push({
              fullPath,
              baseName: path.basename(fullPath),
              size: sz,
              maxTsMs: maxTs,
            });
          }
          coveredEntriesByCache[sourceId] = cacheEntries;
          updatedCoveredEntriesByCache[sourceId] = cacheEntries;

          if (unchanged) {
            skippedFiles++;
            sources.push({
              sourceId,
              provider: 'multi',
              label: 'T3 Code Scan Cache',
              location: cacheFile,
              detected: true,
              eventCount: 0,
              status: 'unchanged',
            });
          } else {
            const models = Array.isArray(data?.models) ? data.models : [];
            const sessions = Array.isArray(data?.sessions) ? data.sessions : [];

            for (const [filePath, entry] of Object.entries(files)) {
              if (!entry || !Array.isArray(entry.r)) continue;
              if (isPathDisabled(filePath, disabledDirs)) continue;
              const provider = normalizeProvider(entry.p || 'unknown');
              for (let i = 0; i < entry.r.length; i++) {
                const rec = entry.r[i];
                if (!Array.isArray(rec) || rec.length < 8) continue;
                const tsMs = Number(rec[0]);
                if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

                const model = (typeof rec[1] === 'number' ? models[rec[1]] : rec[1]) || 'unknown';
                const inputTokens = Math.max(0, Number(rec[3]) || 0);
                const cachedInputTokens = Math.max(0, Number(rec[4]) || 0);
                const cacheWriteTokens = Math.max(0, Number(rec[5]) || 0);
                const outputTokens = Math.max(0, Number(rec[6]) || 0);
                const reasoningTokens = Math.max(0, Number(rec[7]) || 0);
                const rawKey = rec[8];
                const costOverride = (typeof rec[9] === 'number' && Number.isFinite(rec[9])) ? rec[9] : null;
                const isFast = Number(rec[10]) === 1;

                const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
                if (totalTokens === 0 && reasoningTokens === 0 && !costOverride) continue;

                const fileId = (typeof rec[2] === 'number' ? sessions[rec[2]] : rec[2]) || path.basename(filePath);
                const dedupeKey = rawKey ? `t3:${String(rawKey)}` : `t3:${provider}:${fileId}:${tsMs}:${i}`;
                const { day, hour } = formatLocalDayAndHour(tsMs);
                const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({
                  model,
                  inputTokens,
                  cachedInputTokens,
                  cacheWriteTokens,
                  outputTokens,
                  reasoningTokens,
                  costOverride,
                  isFast,
                });

                events.push({
                  dedupeKey,
                  tsMs,
                  day,
                  hour,
                  provider,
                  model,
                  inputTokens,
                  cachedInputTokens,
                  cacheWriteTokens,
                  outputTokens,
                  reasoningTokens,
                  totalTokens,
                  costUsd,
                  inputCostUsd,
                  cacheCostUsd,
                  outputCostUsd,
                  isFast,
                  cacheSavingsUsd,
                });
                count++;
                providerCounts.set(provider, (providerCounts.get(provider) || 0) + 1);
              }
            }
            updatedFingerprints.push({ filePath: cacheFile, size: st.size, mtimeMs: st.mtimeMs });
            sources.push({
              sourceId,
              provider: 'multi',
              label: `T3 Code Scan Cache (${[...providerCounts.keys()].join(', ') || 'empty'})`,
              location: cacheFile,
              detected: true,
              eventCount: count,
              status: 'ok',
            });
          }
        } catch (err) {
          sources.push({
            sourceId,
            provider: 'multi',
            label: 'T3 Code Scan Cache',
            location: cacheFile,
            detected: true,
            eventCount: 0,
            status: `error: ${err.message}`,
          });
        }
      }
    }
  }

  // 2. usage-antigravity-cache-v*.json
  const agCaches = dirEntries
    .filter((f) => /^usage-antigravity-cache-v\d+\.json$/.test(f))
    .sort((a, b) => Number(b.match(/v(\d+)/)?.[1] || 0) - Number(a.match(/v(\d+)/)?.[1] || 0));

  if (agCaches.length > 0) {
    const sourceId = 't3-antigravity-cache';
    const agFile = path.join(t3Dir, agCaches[0]);
    let st = null;
    try { st = fs.statSync(agFile); } catch {}

    if (st) {
      const unchanged = isUnchanged(fingerprints, agFile, st);
      const cachedEntries = persistedCovered?.[sourceId];

      if (unchanged && Array.isArray(cachedEntries) && cachedEntries.length > 0) {
        coveredEntriesByCache[sourceId] = cachedEntries;
        skippedFiles++;
        sources.push({
          sourceId,
          provider: 'antigravity',
          label: 'Antigravity (via T3 Cache)',
          location: agFile,
          detected: true,
          eventCount: 0,
          status: 'unchanged',
        });
      } else {
        let count = 0;
        const agEntries = [];
        try {
          const data = JSON.parse(fs.readFileSync(agFile, 'utf8'));
          const databases = data?.databases && typeof data.databases === 'object' ? data.databases : {};

          for (const [dbp, entry] of Object.entries(databases)) {
            const fStr = typeof entry?.f === 'string' ? entry.f : '';
            const sz = Number(fStr.split(':')[0]) || 0;
            let maxTs = 0;
            if (Array.isArray(entry?.c)) {
              for (const r of entry.c) {
                if (Array.isArray(r) && Number(r[0]) > maxTs) maxTs = Number(r[0]);
              }
            }
            const fullPath = path.resolve(dbp);
            agEntries.push({
              fullPath,
              baseName: path.basename(fullPath),
              size: sz,
              maxTsMs: maxTs,
            });
          }
          coveredEntriesByCache[sourceId] = agEntries;
          updatedCoveredEntriesByCache[sourceId] = agEntries;

          if (unchanged) {
            skippedFiles++;
            sources.push({
              sourceId,
              provider: 'antigravity',
              label: 'Antigravity (via T3 Cache)',
              location: agFile,
              detected: true,
              eventCount: 0,
              status: 'unchanged',
            });
          } else {
            const strings = Array.isArray(data?.strings) ? data.strings : [];

            for (const [dbPath, entry] of Object.entries(databases)) {
              if (!entry || !Array.isArray(entry.c)) continue;
              if (isPathDisabled(dbPath, disabledDirs)) continue;
              const enumToModel = new Map();
              let fallbackModel = 'unknown';
              if (Array.isArray(entry.m)) {
                for (const pair of entry.m) {
                  if (Array.isArray(pair) && typeof pair[1] === 'number' && strings[pair[1]]) {
                    enumToModel.set(pair[0], strings[pair[1]]);
                    fallbackModel = strings[pair[1]];
                  }
                }
              }

              for (let i = 0; i < entry.c.length; i++) {
                const rec = entry.c[i];
                if (!Array.isArray(rec) || rec.length < 8) continue;
                const tsMs = Number(rec[0]);
                if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

                const modelStr = typeof rec[1] === 'number' ? strings[rec[1]] : rec[1];
                const modelFromEnum = rec[9] != null ? enumToModel.get(rec[9]) : null;
                const model = (modelStr && modelStr.trim()) ? modelStr.trim() : (modelFromEnum || fallbackModel);
                const fileId = path.basename(dbPath, '.db');

                const inputTokens = Math.max(0, Number(rec[3]) || 0);
                const cachedInputTokens = Math.max(0, Number(rec[4]) || 0);
                const cacheWriteTokens = Math.max(0, Number(rec[5]) || 0);
                const outputTokens = Math.max(0, Number(rec[6]) || 0);
                const reasoningTokens = Math.max(0, Number(rec[7]) || 0);
                const rawKey = rec[8];

                const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
                if (totalTokens === 0 && reasoningTokens === 0) continue;

                const dedupeKey = rawKey ? `ag:${String(rawKey)}` : `ag:${fileId}:${tsMs}:${i}`;
                const { day, hour } = formatLocalDayAndHour(tsMs);
                const { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd } = pricing.calculate({
                  model,
                  inputTokens,
                  cachedInputTokens,
                  cacheWriteTokens,
                  outputTokens,
                  reasoningTokens,
                });

                events.push({
                  dedupeKey,
                  tsMs,
                  day,
                  hour,
                  provider: 'antigravity',
                  model,
                  inputTokens,
                  cachedInputTokens,
                  cacheWriteTokens,
                  outputTokens,
                  reasoningTokens,
                  totalTokens,
                  costUsd,
                  inputCostUsd,
                  cacheCostUsd,
                  outputCostUsd,
                  isFast: false,
                  cacheSavingsUsd,
                });
                count++;
              }
            }
            updatedFingerprints.push({ filePath: agFile, size: st.size, mtimeMs: st.mtimeMs });
            sources.push({
              sourceId,
              provider: 'antigravity',
              label: 'Antigravity (via T3 Cache)',
              location: agFile,
              detected: true,
              eventCount: count,
              status: 'ok',
            });
          }
        } catch (err) {
          sources.push({
            sourceId,
            provider: 'antigravity',
            label: 'Antigravity (via T3 Cache)',
            location: agFile,
            detected: true,
            eventCount: 0,
            status: `error: ${err.message}`,
          });
        }
      }
    }
  }

  const allCoveredEntries = Object.values(coveredEntriesByCache).flat();
  const coveredFiles = buildCoveredIndex(allCoveredEntries);

  return {
    events,
    sources,
    updatedFingerprints,
    skippedFiles,
    coveredFiles,
    coveredEntriesByCache,
    updatedCoveredEntriesByCache,
    discoveredHomes,
    disabledDirs,
  };
}
