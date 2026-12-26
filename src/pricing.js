import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_RATES_SNAPSHOT = path.resolve(__dirname, '..', 'data', 'model-rates.json');

// Fallback rates per 1M tokens used when ~/.t3/userdata/usage-model-rates.json
// and data/model-rates.json are absent (ordered from most specific to general).
const FALLBACK_RATES_PER_M = [
  // Anthropic Claude
  [/claude.*opus.*4[.-](5|6)/i, { in: 5.0, out: 25.0, cacheRead: 0.5, cacheWrite: 6.25 }],
  [/claude.*opus/i, { in: 15.0, out: 75.0, cacheRead: 1.5, cacheWrite: 18.75 }],
  [/claude.*sonnet/i, { in: 3.0, out: 15.0, cacheRead: 0.3, cacheWrite: 3.75 }],
  [/claude.*haiku.*4/i, { in: 1.0, out: 5.0, cacheRead: 0.1, cacheWrite: 1.25 }],
  [/claude.*haiku/i, { in: 0.8, out: 4.0, cacheRead: 0.08, cacheWrite: 1.0 }],
  // OpenAI GPT & Reasoning
  [/gpt-5(\.\d+)?-nano/i, { in: 0.05, out: 0.4, cacheRead: 0.005, cacheWrite: 0.0 }],
  [/gpt-5(\.\d+)?-mini/i, { in: 0.25, out: 2.0, cacheRead: 0.025, cacheWrite: 0.0 }],
  [/gpt-5(\.\d+)?-pro/i, { in: 15.0, out: 120.0, cacheRead: 1.5, cacheWrite: 0.0 }],
  [/gpt-5(\.\d+)?/i, { in: 1.25, out: 10.0, cacheRead: 0.125, cacheWrite: 0.0 }],
  [/gpt-4\.1-nano/i, { in: 0.1, out: 0.4, cacheRead: 0.025, cacheWrite: 0.0 }],
  [/gpt-4\.1-mini/i, { in: 0.4, out: 1.6, cacheRead: 0.1, cacheWrite: 0.0 }],
  [/gpt-4\.1/i, { in: 2.0, out: 8.0, cacheRead: 0.5, cacheWrite: 0.0 }],
  [/gpt-4o-mini/i, { in: 0.15, out: 0.6, cacheRead: 0.075, cacheWrite: 0.0 }],
  [/gpt-4o/i, { in: 2.5, out: 10.0, cacheRead: 1.25, cacheWrite: 0.0 }],
  [/\bo4-mini/i, { in: 1.1, out: 4.4, cacheRead: 0.275, cacheWrite: 0.0 }],
  [/\bo3-pro/i, { in: 20.0, out: 80.0, cacheRead: 0.0, cacheWrite: 0.0 }],
  [/\bo3-mini/i, { in: 1.1, out: 4.4, cacheRead: 0.55, cacheWrite: 0.0 }],
  [/\bo3(\b|[-_])/i, { in: 2.0, out: 8.0, cacheRead: 0.5, cacheWrite: 0.0 }],
  [/\bo1-mini/i, { in: 1.1, out: 4.4, cacheRead: 0.55, cacheWrite: 0.0 }],
  [/\bo1(\b|[-_])/i, { in: 15.0, out: 60.0, cacheRead: 7.5, cacheWrite: 0.0 }],
  [/codex-mini/i, { in: 1.5, out: 6.0, cacheRead: 0.375, cacheWrite: 0.0 }],
  // Google Gemini
  [/gemini-3(\.\d+)?-pro/i, { in: 2.0, out: 12.0, cacheRead: 0.5, cacheWrite: 0.0 }],
  [/gemini-2\.5-pro/i, { in: 1.25, out: 10.0, cacheRead: 0.3125, cacheWrite: 0.0 }],
  [/gemini-2\.5-flash-lite/i, { in: 0.1, out: 0.4, cacheRead: 0.025, cacheWrite: 0.0 }],
  [/gemini-(2\.5|3(\.\d+)?)-flash/i, { in: 0.3, out: 2.5, cacheRead: 0.075, cacheWrite: 0.0 }],
  [/gemini-2\.0-flash-lite/i, { in: 0.075, out: 0.3, cacheRead: 0.0, cacheWrite: 0.0 }],
  [/gemini-2\.0-flash/i, { in: 0.1, out: 0.4, cacheRead: 0.025, cacheWrite: 0.0 }],
  [/gemini-1\.5-pro/i, { in: 1.25, out: 5.0, cacheRead: 0.3125, cacheWrite: 0.0 }],
  [/gemini-1\.5-flash/i, { in: 0.075, out: 0.3, cacheRead: 0.01875, cacheWrite: 0.0 }],
  // DeepSeek / xAI / Mistral / Qwen
  [/deepseek-(r1|reasoner)/i, { in: 0.55, out: 2.19, cacheRead: 0.14, cacheWrite: 0.0 }],
  [/deepseek-(v3|chat|coder)/i, { in: 0.27, out: 1.1, cacheRead: 0.07, cacheWrite: 0.0 }],
  [/grok-3-mini/i, { in: 0.3, out: 0.5, cacheRead: 0.075, cacheWrite: 0.0 }],
  [/grok-(4|3)/i, { in: 3.0, out: 15.0, cacheRead: 0.75, cacheWrite: 0.0 }],
  [/mistral-large/i, { in: 2.0, out: 6.0, cacheRead: 0.0, cacheWrite: 0.0 }],
  [/codestral/i, { in: 0.3, out: 0.9, cacheRead: 0.0, cacheWrite: 0.0 }],
  [/qwen.*coder/i, { in: 0.3, out: 1.2, cacheRead: 0.0, cacheWrite: 0.0 }],
];

const ZERO_RATE = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };

// Optional model name aliases
const MODEL_ALIASES = {};

export class PricingEngine {
  constructor() {
    this.ratesMap = new Map();
    this.rateScores = new Map();
    this.loadedFrom = null;
    this._loaded = false;
  }

  ensureLoaded() {
    if (this._loaded) return;
    this._loaded = true;
    this.loadT3Rates();
  }

  loadT3Rates() {
    const t3File = path.join(os.homedir(), '.t3', 'userdata', 'usage-model-rates.json');
    // Keep a standalone snapshot inside TokenPulse data/model-rates.json so uninstalling T3 never loses the 7,770-model catalog
    if (fs.existsSync(t3File)) {
      try {
        const t3Stat = fs.statSync(t3File);
        const snapStat = fs.existsSync(LOCAL_RATES_SNAPSHOT) ? fs.statSync(LOCAL_RATES_SNAPSHOT) : null;
        if (!snapStat || t3Stat.mtimeMs > snapStat.mtimeMs) {
          fs.mkdirSync(path.dirname(LOCAL_RATES_SNAPSHOT), { recursive: true });
          const tmp = `${LOCAL_RATES_SNAPSHOT}.${process.pid}.tmp`;
          try {
            fs.copyFileSync(t3File, tmp);
            fs.chmodSync(tmp, 0o600);
            fs.renameSync(tmp, LOCAL_RATES_SNAPSHOT);
          } catch {
            try { fs.unlinkSync(tmp); } catch {}
          }
        }
      } catch {}
    }

    const file = fs.existsSync(LOCAL_RATES_SNAPSHOT) ? LOCAL_RATES_SNAPSHOT : t3File;
    try {
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const doc = raw.document || raw;
      if (!doc || typeof doc !== 'object') return;

      const parseOptRate = (v) => {
        if (v == null) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };

      const getProviderScore = (lower) => {
        if (
          /^(vertex_ai|bedrock|azure)\//.test(lower) ||
          /^(us|eu|au|jp|apac|global|bedrock|anthropic|openai|google|amazon|ai21|cohere|meta|mistral|twelvelabs|writer)\./.test(lower) ||
          /-v\d+(:\d+)?$/.test(lower) ||
          /@\d{8}$/.test(lower)
        ) return 20;
        if (!lower.includes('/')) return 100;
        if (/^(openai|anthropic|google|gemini|deepseek|xai|mistral)\//.test(lower)) return 80;
        if (lower.startsWith('openrouter/')) return 60;
        return 40;
      };

      const registerKey = (k, rate, score) => {
        if (!k) return;
        const prev = this.rateScores.get(k);
        if (prev === undefined || score > prev) {
          this.rateScores.set(k, score);
          this.ratesMap.set(k, rate);
        }
      };

      for (const [key, val] of Object.entries(doc)) {
        if (!val || typeof val !== 'object') continue;
        if (val.input_cost_per_token == null && val.output_cost_per_token == null) continue;
        const input = Number(val.input_cost_per_token);
        const output = Number(val.output_cost_per_token);
        if (!Number.isFinite(input) && !Number.isFinite(output)) continue;

        const rate = {
          in: Number.isFinite(input) ? input : 0,
          out: Number.isFinite(output) ? output : 0,
          cacheRead: parseOptRate(val.cache_read_input_token_cost) ?? 0,
          cacheWrite: parseOptRate(val.cache_creation_input_token_cost) ?? 0,
          in200k: parseOptRate(val.input_cost_per_token_above_200k_tokens),
          out200k: parseOptRate(val.output_cost_per_token_above_200k_tokens),
          cacheRead200k: parseOptRate(val.cache_read_input_token_cost_above_200k_tokens),
          cacheWrite200k: parseOptRate(val.cache_creation_input_token_cost_above_200k_tokens),
        };

        const lower = key.toLowerCase();
        const score = getProviderScore(lower);
        registerKey(lower, rate, score);

        const slash = lower.lastIndexOf('/');
        const afterSlash = slash !== -1 ? lower.slice(slash + 1) : lower;
        if (afterSlash !== lower) {
          registerKey(afterSlash, rate, score);
        }

        // Also strip dot prefixes like "global.anthropic.claude-opus-4-5" -> "claude-opus-4-5"
        const dot = afterSlash.lastIndexOf('.');
        if (dot !== -1 && /^(global\.|us\.|eu\.|au\.|jp\.|apac\.|bedrock\.|anthropic\.|openai\.|google\.)/.test(afterSlash)) {
          const afterDot = afterSlash.slice(dot + 1).replace(/-v\d+(:\d+)?$/, '');
          registerKey(afterDot, rate, score);
        }
      }
      this.loadedFrom = file;
    } catch {
      // ignore
    }
  }

  resolveRate(modelName) {
    this.ensureLoaded();
    let raw = (modelName || 'unknown').trim().toLowerCase();
    if (MODEL_ALIASES[raw]) raw = MODEL_ALIASES[raw];

    if (this.ratesMap.has(raw)) return this.ratesMap.get(raw);

    // Custom third-party endpoints like sakura/* are unpriced in T3 unless explicitly listed under that prefix
    if (this.loadedFrom && raw.startsWith('sakura/')) return ZERO_RATE;

    const slash = raw.lastIndexOf('/');
    let base = slash !== -1 ? raw.slice(slash + 1) : raw;
    if (MODEL_ALIASES[base]) base = MODEL_ALIASES[base];
    if (this.ratesMap.has(base)) return this.ratesMap.get(base);

    // Do NOT strip "-tiered-*" models (T3 treats tiered internal models as unpriced unless explicitly in catalog)
    if (!base.includes('-tiered-')) {
      const stripped = base.replace(/-(xhigh|high|medium|low|fast|thinking|control)$/i, '');
      if (MODEL_ALIASES[stripped]) {
        const aliased = MODEL_ALIASES[stripped];
        if (this.ratesMap.has(aliased)) return this.ratesMap.get(aliased);
      }
      if (this.ratesMap.has(stripped)) return this.ratesMap.get(stripped);
    }

    // When T3's official LiteLLM catalog is loaded, match T3 behavior: unknown/unlisted models are unpriced ($0)
    if (this.loadedFrom) {
      return ZERO_RATE;
    }

    for (const [re, r] of FALLBACK_RATES_PER_M) {
      if (re.test(raw) || re.test(base)) {
        return { in: r.in / 1e6, out: r.out / 1e6, cacheRead: r.cacheRead / 1e6, cacheWrite: r.cacheWrite / 1e6 };
      }
    }
    return ZERO_RATE;
  }

  calculate({ model, inputTokens = 0, cachedInputTokens = 0, cacheWriteTokens = 0, outputTokens = 0, reasoningTokens = 0, costOverride = null, isFast = false }) {
    const rate = this.resolveRate(model);
    const mult = isFast ? 2.0 : 1.0;
    const promptTotal = Math.max(0, inputTokens) + Math.max(0, cachedInputTokens) + Math.max(0, cacheWriteTokens);
    const over200k = promptTotal > 200_000;
    const inRate = (over200k && Number.isFinite(rate.in200k)) ? rate.in200k : rate.in;
    const outRate = (over200k && Number.isFinite(rate.out200k)) ? rate.out200k : rate.out;
    const crRate = (over200k && Number.isFinite(rate.cacheRead200k)) ? rate.cacheRead200k : rate.cacheRead;
    const cwRate = (over200k && Number.isFinite(rate.cacheWrite200k)) ? rate.cacheWrite200k : rate.cacheWrite;

    const rawIn = Math.max(0, inputTokens) * inRate * mult;
    const rawCache = (Math.max(0, cachedInputTokens) * crRate + Math.max(0, cacheWriteTokens) * cwRate) * mult;
    const extraReasoning = outputTokens === 0 && reasoningTokens > 0 ? reasoningTokens : 0;
    const rawOut = (Math.max(0, outputTokens) + extraReasoning) * outRate * mult;
    const computedCost = rawIn + rawCache + rawOut;

    let costUsd = computedCost;
    let inputCostUsd = rawIn;
    let cacheCostUsd = rawCache;
    let outputCostUsd = rawOut;

    if (costOverride != null && Number.isFinite(Number(costOverride)) && Number(costOverride) >= 0) {
      costUsd = Number(costOverride);
      if (computedCost > 0) {
        const scale = costUsd / computedCost;
        inputCostUsd = rawIn * scale;
        cacheCostUsd = rawCache * scale;
        outputCostUsd = rawOut * scale;
      } else {
        inputCostUsd = costUsd;
        cacheCostUsd = 0;
        outputCostUsd = 0;
      }
    }

    const cacheSavingsUsd = Math.max(0, Math.max(0, cachedInputTokens) * (inRate - crRate) * mult);
    return { costUsd, inputCostUsd, cacheCostUsd, outputCostUsd, cacheSavingsUsd };
  }
}
