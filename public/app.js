const ACCENTS = {
  blue:    { hex: '#3b82f6', rgb: '59, 130, 246',  heat: ['#172554', '#1d4ed8', '#2563eb', '#60a5fa'] },
  violet:  { hex: '#8b5cf6', rgb: '139, 92, 246',  heat: ['#2e1065', '#6d28d9', '#7c3aed', '#a78bfa'] },
  emerald: { hex: '#10b981', rgb: '16, 185, 129',  heat: ['#14532d', '#15803d', '#16a34a', '#4ade80'] },
  cyan:    { hex: '#06b6d4', rgb: '6, 182, 212',   heat: ['#164e63', '#0e7490', '#0891b2', '#22d3ee'] },
  amber:   { hex: '#f59e0b', rgb: '245, 158, 11',  heat: ['#451a03', '#b45309', '#d97706', '#fbbf24'] },
  rose:    { hex: '#f43f5e', rgb: '244, 63, 94',   heat: ['#4c0519', '#be123c', '#e11d48', '#fb7185'] },
  mono:    { hex: '#a1a1aa', rgb: '161, 161, 170', heat: ['#27272a', '#52525b', '#71717a', '#d4d4d8'] },
};

const DEFAULT_CHART_PALETTE = ['#f4f4f5', '#9b8afb', '#2dd4bf', '#fb923c', '#38bdf8', '#f472b6', '#facc15'];

const CLI_OAUTH_CATALOG = [
  { id: 'codex', label: 'Codex', bin: 'codex', hint: 'npm i -g @openai/codex' },
  { id: 'antigravity', label: 'Antigravity', bin: 'agy', hint: 'Antigravity CLI (agy)' },
  { id: 'claude-code', label: 'Claude Code', bin: 'claude', hint: 'npm i -g @anthropic-ai/claude-code' },
  { id: 'github-copilot', label: 'GitHub Copilot', bin: 'gh / copilot', hint: 'brew install gh' },
  { id: 'gemini-cli', label: 'Gemini CLI', bin: 'gemini', hint: 'npm i -g @google/gemini-cli' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness', bin: 'dsh', hint: 'DeepSeek Harness CLI (dsh)' },
  { id: 'kimi-code', label: 'Kimi Code', bin: 'kimi', hint: 'uv tool install kimi-cli' },
  { id: 'grok', label: 'Grok CLI', bin: 'grok', hint: 'xAI Grok CLI (grok)' },
];

const BALANCE_API_CATALOG = [
  { id: 'openrouter', label: 'OpenRouter', endpoint: 'openrouter.ai/api/v1/credits', placeholder: 'sk-or-v1-...', needsCapHint: false },
  { id: 'deepseek-api', label: 'DeepSeek API', endpoint: 'api.deepseek.com/user/balance', placeholder: 'sk-...', needsCapHint: true },
  { id: 'moonshot-api', label: 'Moonshot / Kimi', endpoint: 'api.moonshot.ai/v1/users/me/balance', placeholder: 'sk-...', needsCapHint: true },
  { id: 'siliconflow-api', label: 'SiliconFlow', endpoint: 'api.siliconflow.cn/v1/user/info', placeholder: 'sk-...', needsCapHint: true },
  { id: 'openai-api', label: 'OpenAI Org (Admin)', endpoint: 'api.openai.com/v1/organization/costs', placeholder: 'sk-admin-...', needsCapHint: true },
];

const PROVIDER_DISPLAY_NAMES = {
  'codex': 'Codex',
  'antigravity': 'Antigravity',
  'claude-code': 'Claude Code',
  'github-copilot': 'GitHub Copilot',
  'gemini-cli': 'Gemini CLI',
  'deepseek-harness': 'DeepSeek Harness',
  'kimi-code': 'Kimi Code',
  'grok': 'Grok',
  'pi': 'Pi',
  'hermes': 'Hermes Agent',
  'opencode': 'OpenCode',
  'cursor': 'Cursor',
  'openrouter': 'OpenRouter',
  'deepseek-api': 'DeepSeek API',
  'moonshot-api': 'Moonshot / Kimi API',
  'siliconflow-api': 'SiliconFlow API',
  'openai-api': 'OpenAI Org API',
};

function prettyProviderName(id) {
  if (!id) return '';
  if (PROVIDER_DISPLAY_NAMES[id]) return PROVIDER_DISPLAY_NAMES[id];
  return id.split(/[-_]/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : '')).join(' ');
}

function parsePaletteStr(str) {
  if (!str || typeof str !== 'string') return [...DEFAULT_CHART_PALETTE];
  const arr = str
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^#[0-9a-fA-F]{6}$/.test(s));
  return arr.length > 0 ? arr : [...DEFAULT_CHART_PALETTE];
}

function adaptColorForTheme(hex) {
  if (!document.body.classList.contains('light')) return hex;
  // In light theme, very near-white colors (like #f4f4f5) become invisible on #ffffff; invert to charcoal
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.88 ? '#18181b' : hex;
}

function pColor(providerName, fallbackIdx = 0) {
  const pal = state.chartPalette.length ? state.chartPalette : DEFAULT_CHART_PALETTE;
  const rankIdx = state.providerRankMap.has(providerName)
    ? state.providerRankMap.get(providerName)
    : fallbackIdx;
  return adaptColorForTheme(pal[rankIdx % pal.length]);
}

const I18N = {
  ja: {
    nav_token: 'Token',
    nav_cost: 'Cost',
    nav_limit: 'Limit',
    nav_analytics: 'Analytics',
    btn_setting: '設定',
    btn_scan: 'スキャン',
    btn_scanning: 'スキャン中...',
    btn_close: '閉じる',
    btn_apply: '適用',
    btn_save: '設定を保存',
    btn_export_csv: '日次CSVをダウンロード',
    btn_copy: 'コピー',
    range_custom: '期間指定',
    gran_hour: '時間',
    gran_day: '日',
    gran_week: '週',
    gran_month: '月',
    all_tools: '全ツール',
    all_models: '全モデル',
    chart_overlay: '曲線 (重ね)',
    chart_stack: '曲線 (積上)',
    chart_bars: '棒グラフ',
    sec_token_over_time: 'トークン推移',
    sec_cost_over_time: 'コスト推移',
    tokens_by_type: 'タイプ別トークン',
    cost_by_type: 'タイプ別コスト',
    cost_by_speed: '速度別コスト',
    lbl_input: 'Input',
    lbl_cache_read: 'Cache read',
    lbl_thinking: 'Thinking',
    lbl_other_output: 'Other output',
    lbl_output: 'Output',
    lbl_standard: 'Standard',
    lbl_fast: 'Fast',
    lbl_premium: 'Premium',
    sec_by_tool: 'ツール別',
    sec_top_models: 'トップモデル',
    sec_token_comp: 'トークン種別構成',
    sec_day_hour: '曜日 × 時間帯 アクティビティ',
    sec_calendar: 'アクティビティカレンダー（直近365日）',
    sec_top_days: '消費上位日 Top 8（直近30日）',
    sec_cache_check: 'キャッシュ効率チェック',
    sec_all_models: '全モデル詳細',
    th_model: 'モデル',
    th_tool: 'ツール',
    th_cost: '推定コスト',
    kpi_total_tokens: '総トークン数',
    kpi_in_out: 'Fresh In / Output',
    kpi_cache_read: 'Cache Read',
    kpi_requests: 'リクエスト数',
    kpi_est_cost: '推定APIコスト',
    kpi_daily_avg: '1日平均コスト',
    kpi_cache_save: 'キャッシュ節約額',
    kpi_month_proj: '今月の着地予測',
    kpi_streak: '連続アクティブ',
    kpi_peak_day: '過去最高消費日',
    kpi_avg_req: '平均リクエスト単価',
    active_days: '日アクティブ',
    left_label: '残り',
    official_quota: 'ライブ残量',
    custom_quota_badge: 'カスタム上限',
    api_quota_badge: 'API残高連携',
    btn_refresh_limits: '残量を更新',
    btn_refreshing: '取得中...',
    btn_add_provider_limit: '+ プロバイダー連携 / 上限追加',
    btn_close_panel: '閉じる',
    tab_conn_cli: 'CLI OAuth ログイン (8種)',
    tab_conn_api: '残高 API キー連携 (5種)',
    tab_conn_custom: 'ツール別カスタム上限 (全50種)',
    desc_conn_cli: 'サブスク系公式CLIのOAuth認証を使ってセッション・週次・月次の公式レートリミット残量を取得します（他アプリの秘密鍵は一切読み取りません）。',
    desc_conn_api: 'プリペイド残高・クレジット上限APIを持つプロバイダーのAPIキーをローカルSQLiteに保存し、残高と残り%を取得します。',
    desc_conn_custom: '公式残量APIを持たないローカルツール（Pi / Hermes / OpenCode / Cursor 等）に、5時間・週次・月次の上限バー（% left）を設定します。',
    st_connected: '連携済み',
    st_cli_ready: '未ログイン (CLI検出)',
    st_no_cli: 'CLI未インストール',
    lbl_api_provider: 'APIプロバイダー',
    lbl_api_key: 'APIキー（ローカル保存のみ・画面へ再送信されません）',
    lbl_api_ref_cap: '基準上限額 / チャージ枠 (USD, OpenRouterは自動取得のため任意)',
    btn_save_api_conn: '連携して残量を取得',
    btn_remove_conn: '解除',
    btn_set_cap: '上限を設定',
    btn_edit_cap: '上限編集',
    lbl_target_tool: '対象ツール',
    lbl_cap_5h_m: '5時間 Session 上限 (M tokens, 0=OFF)',
    lbl_cap_7d_usd: '7日間 Weekly 上限 (USD, 0=OFF)',
    lbl_cap_mon_usd: '月間 Monthly 上限 (USD, 0=OFF)',
    btn_save_custom_cap: '上限バーを保存',
    btn_login_limit: 'ログインしてLimitを取得',
    btn_relogin: '再ログイン',
    auth_agy_prompt: '開いたログイン画面で認証し、表示された認可コード（またはコールバックURL）を貼り付けてください：',
    auth_code_placeholder: '認可コードまたはURLを貼り付け...',
    btn_auth_submit: '認証する',
    btn_open_auth_url: 'ログイン画面を開く',
    auth_codex_prompt: '開いた認証画面で以下のコードを入力してログインしてください（完了すると自動更新されます）：',
    auth_success: 'ログイン完了・Limitを取得しました',
    conn_saved_msg: 'プロバイダー上限を保存しました',
    conn_removed_msg: '連携を解除しました',
    quota_no_cli: 'ローカル実消費量',
    win_session: 'Session (5h)',
    win_daily: 'Daily (本日)',
    win_weekly: 'Weekly (7d)',
    win_monthly: 'Monthly (今月)',
    set_title: '設定',
    set_sec_general: '外観・言語・通貨',
    set_lang: '言語 / Language',
    set_accent: '主カラー',
    set_chart_palette: 'グラフ優先カラー（左ほど優先・ドラッグで並び替え）',
    btn_add_color: '+ 色を追加',
    btn_reset_palette: '初期値に戻す',
    set_currency: '表示通貨',
    set_rate: '為替レート (1 USD = ? JPY)',
    set_sec_limits: 'リミット上限・自動スキャン',
    set_daily_cost: '日次コスト上限 (USD)',
    set_weekly_cost: '週次コスト上限 (USD)',
    set_monthly_cost: '月次コスト上限 (USD)',
    set_5h_tok: '5時間 Session トークン上限 (M)',
    set_7d_tok: '7日間 Weekly トークン上限 (M)',
    set_scan_sec: '自動スキャン間隔 (秒, 0=OFF)',
    set_sec_remote: 'リモート / スマホ接続 (Tailscale・LAN)',
    set_sec_sources: 'ローカルデータソース',
    no_data: 'データがありません',
    saved_msg: '設定を保存しました',
    copied_msg: 'コピーしました',
    healthy: '良好',
    consider_compact: '/compact 推奨',
    copy_failed_msg: 'コピーに失敗しました',
    auth_token_title: '認証が必要です',
    auth_token_desc: 'TokenPulse にアクセスするための AI_USAGE_TOKEN を入力してください。',
    auth_token_placeholder: 'AI_USAGE_TOKEN を入力...',
    auth_token_submit: '認証して開く',
    pace_ahead: '残量ペース良好（経過時間より余裕あり）',
    pace_behind: '消費ペースが早め（経過時間より多く消費）',
    heatmap_365d: '直近365日',
  },
  en: {
    nav_token: 'Token',
    nav_cost: 'Cost',
    nav_limit: 'Limit',
    nav_analytics: 'Analytics',
    btn_setting: 'Setting',
    btn_scan: 'Scan',
    btn_scanning: 'Scanning...',
    btn_close: 'Close',
    btn_apply: 'Apply',
    btn_save: 'Save Settings',
    btn_export_csv: 'Export Daily CSV',
    btn_copy: 'Copy',
    range_custom: 'Custom',
    gran_hour: 'Hour',
    gran_day: 'Day',
    gran_week: 'Week',
    gran_month: 'Month',
    all_tools: 'All tools',
    all_models: 'All models',
    chart_overlay: 'Overlay',
    chart_stack: 'Stacked',
    chart_bars: 'Bars',
    sec_token_over_time: 'Tokens Over Time',
    sec_cost_over_time: 'Cost Over Time',
    tokens_by_type: 'Tokens by type',
    cost_by_type: 'Cost by type',
    cost_by_speed: 'Cost by speed',
    lbl_input: 'Input',
    lbl_cache_read: 'Cache read',
    lbl_thinking: 'Thinking',
    lbl_other_output: 'Other output',
    lbl_output: 'Output',
    lbl_standard: 'Standard',
    lbl_fast: 'Fast',
    lbl_premium: 'Premium',
    sec_by_tool: 'By Tool',
    sec_top_models: 'Top Models',
    sec_token_comp: 'Token Composition',
    sec_day_hour: 'Day × Hour Activity',
    sec_calendar: 'Activity Calendar (365D)',
    sec_top_days: 'Top Burn Days (30D)',
    sec_cache_check: 'Cache Efficiency Check',
    sec_all_models: 'All Models',
    th_model: 'Model',
    th_tool: 'Tool',
    th_cost: 'Est. Cost',
    kpi_total_tokens: 'Total Tokens',
    kpi_in_out: 'Fresh In / Output',
    kpi_cache_read: 'Cache Read',
    kpi_requests: 'Requests',
    kpi_est_cost: 'Est. API Cost',
    kpi_daily_avg: 'Daily Average',
    kpi_cache_save: 'Cache Savings',
    kpi_month_proj: 'Month Projection',
    kpi_streak: 'Active Streak',
    kpi_peak_day: 'Peak Day',
    kpi_avg_req: 'Avg / Request',
    active_days: ' active days',
    left_label: 'left',
    official_quota: 'Live Quota',
    custom_quota_badge: 'Custom Cap',
    api_quota_badge: 'Balance API',
    btn_refresh_limits: 'Refresh Limits',
    btn_refreshing: 'Refreshing...',
    btn_add_provider_limit: '+ Connect Provider / Add Limit',
    btn_close_panel: 'Close',
    tab_conn_cli: 'CLI OAuth Sign-In (8)',
    tab_conn_api: 'Balance / Credit API (5)',
    tab_conn_custom: 'Custom Tool Cap (All 50)',
    desc_conn_cli: 'Fetch official session, weekly, and monthly subscription rate limits via each official CLI OAuth flow (never reads other apps\' secret stores).',
    desc_conn_api: 'Connect prepaid credit/balance APIs (stored locally in SQLite, never echoed back) to display live remaining balance bars.',
    desc_conn_custom: 'Set 5h session, weekly, or monthly rolling `% left` quota bars for any local BYOK tool (Pi, Hermes, OpenCode, Cursor, etc.).',
    st_connected: 'Connected',
    st_cli_ready: 'Not signed in (CLI ready)',
    st_no_cli: 'CLI not installed',
    lbl_api_provider: 'API Provider',
    lbl_api_key: 'API Key (stored locally only, never returned in GET)',
    lbl_api_ref_cap: 'Reference Cap / Budget (USD, optional for OpenRouter)',
    btn_save_api_conn: 'Connect & Fetch Balance',
    btn_remove_conn: 'Remove',
    btn_set_cap: 'Set Cap',
    btn_edit_cap: 'Edit Cap',
    lbl_target_tool: 'Target Tool',
    lbl_cap_5h_m: '5h Session Cap (M tokens, 0=off)',
    lbl_cap_7d_usd: '7d Weekly Cap (USD, 0=off)',
    lbl_cap_mon_usd: 'Monthly Cap (USD, 0=off)',
    btn_save_custom_cap: 'Save Quota Bar',
    btn_login_limit: 'Sign in to fetch Limits',
    btn_relogin: 'Re-login',
    auth_agy_prompt: 'Complete sign-in in the opened tab, then paste the authorization code (or callback URL) below:',
    auth_code_placeholder: 'Paste authorization code or URL...',
    btn_auth_submit: 'Verify',
    btn_open_auth_url: 'Open Sign-in Page',
    auth_codex_prompt: 'Enter this device code on the opened authentication page (auto-refreshes once completed):',
    auth_success: 'Signed in & fetched live limits',
    conn_saved_msg: 'Provider limit saved',
    conn_removed_msg: 'Connection removed',
    quota_no_cli: 'Local consumption',
    win_session: 'Session (5h)',
    win_daily: 'Daily',
    win_weekly: 'Weekly (7d)',
    win_monthly: 'Monthly',
    set_title: 'Settings',
    set_sec_general: 'Appearance, Language & Currency',
    set_lang: 'Language',
    set_accent: 'Primary Color',
    set_chart_palette: 'Chart Priority Colors (Left = Highest Priority, Drag to Reorder)',
    btn_add_color: '+ Add Color',
    btn_reset_palette: 'Reset',
    set_currency: 'Currency',
    set_rate: 'USD to JPY Rate',
    set_sec_limits: 'Limits & Auto-Scan',
    set_daily_cost: 'Daily Cost Limit (USD)',
    set_weekly_cost: 'Weekly Cost Limit (USD)',
    set_monthly_cost: 'Monthly Cost Limit (USD)',
    set_5h_tok: '5h Session Token Limit (M)',
    set_7d_tok: '7d Weekly Token Limit (M)',
    set_scan_sec: 'Auto-Scan Interval (sec, 0=off)',
    set_sec_remote: 'Remote & Mobile Access (Tailscale / LAN)',
    set_sec_sources: 'Local Data Sources',
    no_data: 'No data in range',
    saved_msg: 'Settings saved',
    copied_msg: 'Copied',
    healthy: 'Healthy',
    consider_compact: 'Consider /compact',
    copy_failed_msg: 'Copy failed',
    auth_token_title: 'Authentication Required',
    auth_token_desc: 'Enter your AI_USAGE_TOKEN to access TokenPulse.',
    auth_token_placeholder: 'Enter AI_USAGE_TOKEN...',
    auth_token_submit: 'Unlock',
    pace_ahead: 'Good pace (ahead of elapsed time)',
    pace_behind: 'Fast burn (behind elapsed time)',
    heatmap_365d: '365d',
  },
};

const state = {
  view: 'token',
  range: '7d',
  granularity: 'day',
  provider: 'all',
  model: 'all',
  chartStyleToken: 'overlay',
  chartStyleCost: 'overlay',
  since: '',
  until: '',
  selectedAccent: 'blue',
  selectedLang: 'ja',
  selectedCurrency: 'USD',
  sourceFilter: 'all',
  connectPanelOpen: false,
  connectTab: 'cli', // 'cli' | 'api' | 'custom'
  selectedApiProv: 'openrouter',
  selectedCustomProv: 'pi',
  activeAuthFlow: null, // { provider, mode, authUrl, userCode }
  authPollTimer: null,
  settingsSnapshot: null,
  lastQuotaRefreshMs: 0,
  chartPalette: [...DEFAULT_CHART_PALETTE],
  providerRankMap: new Map(),
  settings: { lang: 'ja', accent: 'blue', chartPalette: DEFAULT_CHART_PALETTE.join(','), currency: 'USD', usdToJpy: 155, scanIntervalSec: 300, limits: {} },
  overview: null,
  limits: null,
  heatmap: [],
  hourly: [],
  insights: null,
  network: null,
  sources: null,
};

const $ = (id) => document.getElementById(id);
const t = (key) => (I18N[state.settings.lang] || I18N.ja)[key] || key;

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(u) {
  if (!u || typeof u !== 'string') return '#';
  try {
    const parsed = new URL(u);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {}
  return '#';
}

(function captureTokenFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const tok = params.get('token');
    if (tok !== null) {
      const trimmed = tok.trim();
      if (trimmed) sessionStorage.setItem('tp_api_token', trimmed);
      params.delete('token');
      const qs = params.toString();
      const nextUrl = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
      window.history.replaceState(null, '', nextUrl);
    }
  } catch {}
})();

function getAuthHeaders() {
  try {
    const tok = (sessionStorage.getItem('tp_api_token') || '').trim();
    return tok ? { Authorization: `Bearer ${tok}` } : {};
  } catch {
    return {};
  }
}

function openAuthModal() {
  const modal = $('modalAuth');
  if (!modal) return;
  const alreadyOpen = modal.classList.contains('open');
  modal.classList.add('open');
  const inp = $('inpApiToken');
  if (inp && !alreadyOpen) {
    inp.value = '';
    setTimeout(() => inp.focus(), 0);
  }
}

async function copyToClipboard(text) {
  const value = String(text ?? '');
  let ok = false;
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    let ta = null;
    try {
      ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    }
  }
  showToast(ok ? t('copied_msg') : t('copy_failed_msg'));
  return ok;
}

function clearAuthPollTimer() {
  if (state.authPollTimer != null) {
    clearInterval(state.authPollTimer);
    state.authPollTimer = null;
  }
}

function applyAccent(name) {
  const acc = ACCENTS[name] || ACCENTS.blue;
  state.selectedAccent = ACCENTS[name] ? name : 'blue';
  document.documentElement.style.setProperty('--primary', acc.hex);
  document.documentElement.style.setProperty('--primary-rgb', acc.rgb);
}

function applyI18nStatic() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.dataset.i18n;
    if (k) el.textContent = t(k);
  });
  const tokInp = $('inpApiToken');
  if (tokInp) tokInp.placeholder = t('auth_token_placeholder');
  const isLight = document.body.classList.contains('light');
  $('btnTheme').textContent = isLight ? 'Dark' : 'Light';
}

function fmtCost(usd) {
  const v = Number(usd) || 0;
  if (state.settings.currency === 'JPY') {
    return '¥' + Math.round(v * (state.settings.usdToJpy || 155)).toLocaleString('ja-JP');
  }
  if (v >= 100) return '$' + v.toFixed(1);
  if (v >= 1) return '$' + v.toFixed(2);
  return '$' + v.toFixed(3);
}

function fmtTok(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}

function fmtResetRemaining(targetMs, nowMs = Date.now()) {
  const diff = Math.max(0, targetMs - nowMs);
  const totalMins = Math.floor(diff / 60000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  return `${hours}h ${mins}m`;
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2200);
}

function showTooltip(ev, html) {
  const tt = $('tooltip');
  tt.innerHTML = html;
  tt.style.display = 'block';
  tt.style.left = Math.min(window.innerWidth - 240, ev.clientX + 14) + 'px';
  tt.style.top = Math.max(10, ev.clientY - 20) + 'px';
}
function hideTooltip() { $('tooltip').style.display = 'none'; }

async function api(path, opts = {}) {
  const headers = { ...getAuthHeaders(), ...(opts.headers || {}) };
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    openAuthModal();
    const err = new Error('HTTP 401');
    err.status = 401;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function buildQuery() {
  const p = new URLSearchParams({
    range: state.range,
    granularity: state.granularity,
    provider: state.provider,
    model: state.model,
  });
  if (state.range === 'custom') {
    if (state.since) p.set('since', state.since);
    if (state.until) p.set('until', state.until);
  }
  return p.toString();
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('filterStrip').style.display = (view === 'limit') ? 'none' : '';
  // Re-render active chart after display:block so exact pixel width is measured
  if (state.overview) {
    if (view === 'token') renderTokenView(state.overview);
    else if (view === 'cost') renderCostView(state.overview, state.insights);
  }
  if (view === 'limit' && Date.now() - state.lastQuotaRefreshMs > 60000) {
    refreshLiveQuotas(true);
  }
}

let loadSeq = 0;

async function loadAll() {
  const mySeq = ++loadSeq;
  const q = buildQuery();
  const [overview, limits, heatmap, hourly, sources, net, insights] = await Promise.all([
    api(`/api/overview?${q}`),
    api('/api/limits'),
    api(`/api/heatmap?provider=${encodeURIComponent(state.provider)}&model=${encodeURIComponent(state.model)}`),
    api(`/api/hourly-matrix?${q}`),
    api('/api/sources'),
    api('/api/network'),
    api('/api/insights'),
  ]);

  if (mySeq !== loadSeq) return;

  state.overview = overview;
  state.limits = limits;
  state.heatmap = heatmap.days || [];
  state.hourly = hourly.cells || [];
  state.sources = sources;
  state.network = net;
  state.insights = insights;

  const settingsModalOpen = $('modalSettings').classList.contains('open');
  if (!settingsModalOpen) {
    if (overview.settings) state.settings = { ...state.settings, ...overview.settings };
    state.chartPalette = parsePaletteStr(state.settings.chartPalette);
  }

  // Assign priority colors strictly from global rank (overview.providers) first so filtering never shifts colors
  state.providerRankMap = new Map();
  (overview.providers || []).forEach((p, idx) => {
    if (!state.providerRankMap.has(p.provider)) state.providerRankMap.set(p.provider, idx);
  });
  (overview.byProvider || []).forEach((p) => {
    if (!state.providerRankMap.has(p.provider)) state.providerRankMap.set(p.provider, state.providerRankMap.size);
  });

  if (!settingsModalOpen) {
    applyAccent(state.settings.accent || 'blue');
    applyI18nStatic();
  }

  renderFilterMeta(overview);
  renderTokenView(overview);
  renderCostView(overview, insights);
  renderLimitView(limits);
  renderAnalyticsView(overview, insights, state.hourly, state.heatmap);
  renderSettingsData(sources, net);
}

function deltaHtml(cur, prev, invertGood = false) {
  if (!prev || prev <= 0) return '';
  const pct = ((cur - prev) / prev) * 100;
  const sign = pct >= 0 ? '+' : '';
  const cls = invertGood ? (pct >= 0 ? 'good' : 'up') : (pct >= 0 ? 'up' : 'down');
  return `<span class="delta ${cls}">${sign}${pct.toFixed(1)}%</span>`;
}

function renderFilterMeta(ov) {
  const b = ov.bounds || {};
  $('archiveSpanToken').textContent = b.minDay && b.maxDay ? `${b.minDay} .. ${b.maxDay}` : '';

  const selP = $('selProvider');
  const provList = ov.providers || [];
  const hasCurProv = state.provider === 'all' || provList.some((p) => p.provider === state.provider);
  selP.innerHTML = `<option value="all">${escHtml(t('all_tools'))}</option>` +
    provList.map((p) => `<option value="${escHtml(p.provider)}">${escHtml(p.provider)}</option>`).join('') +
    (hasCurProv ? '' : `<option value="${escHtml(state.provider)}">${escHtml(state.provider)}</option>`);
  selP.value = state.provider;

  const selM = $('selModel');
  const topModels = (ov.models || []).slice(0, 45);
  const hasCurModel = state.model === 'all' || topModels.some((m) => m.model === state.model);
  selM.innerHTML = `<option value="all">${escHtml(t('all_models'))}</option>` +
    topModels.map((m) => `<option value="${escHtml(m.model)}">${escHtml(m.model)}</option>`).join('') +
    (hasCurModel ? '' : `<option value="${escHtml(state.model)}">${escHtml(state.model)}</option>`);
  selM.value = state.model;
}

function buildPillBreakdownHtml({ title, extraHtml = '', items, formatter }) {
  const isLight = document.body.classList.contains('light');
  const sum = Math.max(1e-9, items.reduce((a, b) => a + Math.max(0, b.val), 0));
  const nonZero = items.filter((it) => it.val > 0);

  const trackSegs = (nonZero.length ? nonZero : [{ val: 1, col: isLight ? '#e4e4e7' : '#27272a' }])
    .map((it) => {
      const pct = (Math.max(0, it.val) / sum) * 100;
      return `<div class="pill-bar-seg" style="width:${pct.toFixed(2)}%;background:${escHtml(it.col)}"></div>`;
    })
    .join('');

  const legendItems = items
    .map((it) => `
      <span class="pill-legend-item">
        <span class="pill-swatch" style="background:${escHtml(it.col)}"></span>
        <span class="pill-lbl">${escHtml(it.label)}</span>
        <span class="pill-val">${escHtml(formatter(it.val))}</span>
      </span>`)
    .join('');

  return `
    <div class="type-breakdown-head">
      <span class="type-breakdown-title">${escHtml(title)}</span>
      ${extraHtml}
    </div>
    <div class="pill-bar-track">${trackSegs}</div>
    <div class="pill-legend">${legendItems}</div>
  `;
}

function getBreakdownPalette() {
  const isLight = document.body.classList.contains('light');
  return isLight
    ? { mid: '#71717a', dark: '#d4d4d8', think: '#a1a1aa', bright: '#18181b', fast: '#52525b' }
    : { mid: '#85858f', dark: '#38383f', think: '#55555f', bright: '#fafafa', fast: '#9ca3af' };
}
function renderTokenView(ov) {
  const tot = ov.totals || {};
  const prev = ov.prevTotals;
  const totIn = (tot.inputTokens || 0) + (tot.cachedInputTokens || 0);
  const hit = totIn > 0 ? ((tot.cachedInputTokens || 0) / totIn) * 100 : 0;
  const reqs = Math.max(1, tot.requests || 1);

  const cells = [
    {
      label: t('kpi_total_tokens'),
      delta: deltaHtml(tot.totalTokens, prev?.totalTokens),
      val: fmtTok(tot.totalTokens),
      left: `${fmtTok((tot.totalTokens || 0) / Math.max(1, tot.activeDays || 1))} / day`,
      right: `${tot.activeDays || 0}${t('active_days')}`,
    },
    {
      label: t('kpi_in_out'),
      delta: '',
      val: `${fmtTok(tot.inputTokens)} / ${fmtTok(tot.outputTokens)}`,
      left: `Fresh In ${fmtTok(tot.inputTokens)}`,
      right: `Out ${fmtTok(tot.outputTokens)}`,
    },
    {
      label: t('kpi_cache_read'),
      delta: '',
      val: fmtTok(tot.cachedInputTokens),
      left: `Hit ${hit.toFixed(1)}%`,
      right: `Write ${fmtTok(tot.cacheWriteTokens)}`,
    },
    {
      label: t('kpi_requests'),
      delta: deltaHtml(tot.requests, prev?.requests),
      val: (tot.requests || 0).toLocaleString(),
      left: `${fmtTok((tot.totalTokens || 0) / reqs)} / req`,
      right: `Reasoning ${fmtTok(tot.reasoningTokens)}`,
    },
  ];

  $('tokenKpiGrid').innerHTML = cells.map((c) => `
    <div class="metric-cell">
      <div class="metric-label"><span>${escHtml(c.label)}</span>${c.delta}</div>
      <div class="metric-value">${escHtml(c.val)}</div>
      <div class="metric-sub"><span>${escHtml(c.left)}</span><span>${escHtml(c.right)}</span></div>
    </div>`).join('');

  renderTimeChart('tokenChart', 'tokenLegend', ov, 'tokens', state.chartStyleToken);

  const bp = getBreakdownPalette();
  const thinkingTok = Math.max(0, tot.reasoningTokens || 0);
  const rawOut = Math.max(0, tot.outputTokens || 0);
  const otherOutTok = rawOut >= thinkingTok ? (rawOut - thinkingTok) : rawOut;
  const cacheTok = Math.max(0, (tot.cachedInputTokens || 0) + (tot.cacheWriteTokens || 0));

  $('tokensByTypeSection').innerHTML = buildPillBreakdownHtml({
    title: t('tokens_by_type'),
    formatter: fmtTok,
    items: [
      { label: t('lbl_input'), val: Math.max(0, tot.inputTokens || 0), col: bp.mid },
      { label: t('lbl_cache_read'), val: cacheTok, col: bp.dark },
      { label: t('lbl_thinking'), val: thinkingTok, col: bp.think },
      { label: t('lbl_other_output'), val: otherOutTok, col: bp.bright },
    ],
  });

  renderRankBars('tokenProviderList', 'tokenModelList', ov, 'tokens');
}

/* ---------- 2. COST VIEW ---------- */
function renderCostView(ov, ins) {
  const tot = ov.totals || {};
  const prev = ov.prevTotals;
  const days = Math.max(1, tot.activeDays || 1);
  const p = ins?.pacing;

  if (p) {
    $('pacingInline').textContent = `${fmtCost(p.dailyBurnUsd)}/day · ${ins.streak || 0}d`;
  }

  const cells = [
    {
      label: t('kpi_est_cost'),
      delta: deltaHtml(tot.costUsd, prev?.costUsd),
      val: fmtCost(tot.costUsd),
      left: `${fmtCost((tot.costUsd || 0) / days)} / day`,
      right: `${tot.activeDays || 0}${t('active_days')}`,
    },
    {
      label: t('kpi_daily_avg'),
      delta: '',
      val: fmtCost((tot.costUsd || 0) / days),
      left: `${fmtCost((tot.costUsd || 0) / Math.max(1, tot.requests || 1))} / req`,
      right: `${(tot.requests || 0).toLocaleString()} req`,
    },
    {
      label: t('kpi_cache_save'),
      delta: deltaHtml(tot.cacheSavingsUsd, prev?.cacheSavingsUsd, true),
      val: fmtCost(tot.cacheSavingsUsd),
      valStyle: 'color:var(--green)',
      left: 'Prompt Cache',
      right: fmtTok(tot.cachedInputTokens),
    },
    {
      label: t('kpi_month_proj'),
      delta: p ? `<span class="delta ${p.projectedPct >= 100 ? 'up' : 'good'}">${p.projectedPct.toFixed(0)}%</span>` : '',
      val: p ? fmtCost(p.projectedMonthUsd) : '—',
      left: p ? `${p.elapsedDays}/${p.daysInMonth}d` : '',
      right: p ? `cap ${fmtCost(p.monthlyBudget)}` : '',
    },
  ];

  $('costKpiGrid').innerHTML = cells.map((c) => `
    <div class="metric-cell">
      <div class="metric-label"><span>${escHtml(c.label)}</span>${c.delta}</div>
      <div class="metric-value" style="${c.valStyle || ''}">${escHtml(c.val)}</div>
      <div class="metric-sub"><span>${escHtml(c.left)}</span><span>${escHtml(c.right)}</span></div>
    </div>`).join('');

  renderTimeChart('costChart', 'costLegend', ov, 'cost', state.chartStyleCost);

  const bp = getBreakdownPalette();
  $('costByTypeCol').innerHTML = buildPillBreakdownHtml({
    title: t('cost_by_type'),
    formatter: fmtCost,
    items: [
      { label: t('lbl_input'), val: Math.max(0, tot.inputCostUsd || 0), col: bp.mid },
      { label: t('lbl_cache_read'), val: Math.max(0, tot.cacheCostUsd || 0), col: bp.dark },
      { label: t('lbl_output'), val: Math.max(0, tot.outputCostUsd || 0), col: bp.bright },
    ],
  });

  const prem = Math.max(0, tot.premiumCostUsd || 0);
  $('costBySpeedCol').innerHTML = buildPillBreakdownHtml({
    title: t('cost_by_speed'),
    extraHtml: `<span class="type-breakdown-extra">${escHtml(t('lbl_premium'))}<strong>${escHtml(fmtCost(prem))}</strong></span>`,
    formatter: fmtCost,
    items: [
      { label: t('lbl_standard'), val: Math.max(0, tot.standardCostUsd || 0), col: bp.dark },
      { label: t('lbl_fast'), val: Math.max(0, tot.fastCostUsd || 0), col: bp.fast },
    ],
  });

  renderRankBars('costProviderList', 'costModelList', ov, 'cost');
}

/**
 * Fritsch-Carlson Monotone Cubic Spline SVG Path Generator
 * Produces ultra-smooth curves with zero overshoot (never dips below Y=0 baseline).
 */
function buildMonotoneSegments(pts) {
  const n = pts.length;
  if (n === 0) return { start: null, segs: [] };
  if (n === 1) return { start: pts[0], segs: [] };
  if (n === 2) {
    const p0 = pts[0];
    const p1 = pts[1];
    return {
      start: p0,
      segs: [{
        p0,
        p1,
        c1: [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3],
        c2: [p0[0] + (p1[0] - p0[0]) * (2 / 3), p0[1] + (p1[1] - p0[1]) * (2 / 3)],
      }],
    };
  }

  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const slope = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    dy[i] = pts[i + 1][1] - pts[i][1];
    slope[i] = dx[i] > 0 ? dy[i] / dx[i] : 0;
  }

  const m = new Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (slope[i - 1] + slope[i]) * 0.5;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slope[i]) < 1e-12) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / slope[i];
      const b = m[i + 1] / slope[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const scale = 3 / h;
        m[i] = scale * a * slope[i];
        m[i + 1] = scale * b * slope[i];
      }
    }
  }

  const segs = [];
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const p0 = pts[i];
    const p1 = pts[i + 1];
    segs.push({
      p0,
      p1,
      c1: [p0[0] + h, p0[1] + m[i] * h],
      c2: [p1[0] - h, p1[1] - m[i + 1] * h],
    });
  }
  return { start: pts[0], segs };
}

function segmentsToPath(data) {
  if (!data || !data.start) return '';
  let d = `M ${data.start[0].toFixed(2)},${data.start[1].toFixed(2)}`;
  for (const seg of data.segs) {
    d += ` C ${seg.c1[0].toFixed(2)},${seg.c1[1].toFixed(2)} ${seg.c2[0].toFixed(2)},${seg.c2[1].toFixed(2)} ${seg.p1[0].toFixed(2)},${seg.p1[1].toFixed(2)}`;
  }
  return d;
}

function segmentsToReversePath(data) {
  if (!data || !data.segs || !data.segs.length) return '';
  const lastPt = data.segs[data.segs.length - 1].p1;
  let d = `L ${lastPt[0].toFixed(2)},${lastPt[1].toFixed(2)}`;
  for (let i = data.segs.length - 1; i >= 0; i--) {
    const seg = data.segs[i];
    d += ` C ${seg.c2[0].toFixed(2)},${seg.c2[1].toFixed(2)} ${seg.c1[0].toFixed(2)},${seg.c1[1].toFixed(2)} ${seg.p0[0].toFixed(2)},${seg.p0[1].toFixed(2)}`;
  }
  return d;
}

function buildMonotonePath(pts) {
  return segmentsToPath(buildMonotoneSegments(pts));
}

function renderTimeChart(svgId, legendId, ov, metric, style) {
  const svg = $(svgId);
  const legendEl = $(legendId);
  const series = ov.series || [];
  const sbp = ov.seriesByProvider || [];
  const isTok = metric === 'tokens';

  // Use true pixel dimensions so stroke widths and spline curvature never distort
  const rect = svg.getBoundingClientRect();
  const W = Math.max(340, Math.round(rect.width || 1040));
  const H = Math.max(220, Math.round(rect.height || 310));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  if (!series.length) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#71717a" font-size="13">${escHtml(t('no_data'))}</text>`;
    legendEl.innerHTML = '';
    return;
  }

  // Order providers by total spend/tokens descending so largest draws in back, smaller layers stay crisp on top
  const provTotals = new Map();
  for (const r of sbp) {
    const v = isTok ? r.totalTokens : r.costUsd;
    provTotals.set(r.provider, (provTotals.get(r.provider) || 0) + v);
  }
  const providers = [...provTotals.keys()].sort((a, b) => (provTotals.get(b) || 0) - (provTotals.get(a) || 0));

  const byBucket = new Map();
  for (const r of sbp) {
    if (!byBucket.has(r.bucket)) byBucket.set(r.bucket, {});
    byBucket.get(r.bucket)[r.provider] = r;
  }

  const pad = { top: 16, right: 14, bottom: 30, left: 60 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const baseY = pad.top + plotH;
  const n = series.length;

  // In 'overlay' mode, scale Y-axis to the peak individual provider value so overlapping curves use full height
  let maxVal = 1e-9;
  if (style === 'overlay' && providers.length > 0) {
    for (const s of series) {
      const pMap = byBucket.get(s.bucket) || {};
      for (const p of providers) {
        const rec = pMap[p];
        const v = rec ? (isTok ? rec.totalTokens : rec.costUsd) : 0;
        if (v > maxVal) maxVal = v;
      }
    }
  } else {
    maxVal = Math.max(1e-9, ...series.map((s) => (isTok ? s.totalTokens : s.costUsd)));
  }
  // Add 4% headroom so top peak arc isn't clipped
  maxVal *= 1.04;

  const isOverlayOrStack = style === 'overlay' || style === 'stack';
  const step = plotW / n;
  const xAt = (idx) => (isOverlayOrStack && n > 1)
    ? pad.left + (idx / (n - 1)) * plotW
    : pad.left + step * idx + step / 2;

  let defs = '<defs>';
  providers.forEach((p, pIdx) => {
    const col = pColor(p, pIdx);
    const gid = `${svgId}_grad_${pIdx}`;
    defs += `
      <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${col}" stop-opacity="0.20" />
        <stop offset="100%" stop-color="${col}" stop-opacity="0.02" />
      </linearGradient>`;
  });
  defs += '</defs>';

  let html = defs;

  // Clean, subtle horizontal grid lines
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (plotH * i) / 4;
    const val = maxVal * (1 - i / 4);
    const label = isTok ? fmtTok(val) : fmtCost(val);
    html += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1" />`;
    html += `<text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#71717a" font-size="11" font-family="ui-monospace,monospace">${escHtml(label)}</text>`;
  }

  if (style === 'overlay') {
    // Draw each provider independently from Y=0 baseline (overlapping smooth curves + translucent fills)
    providers.forEach((p, pIdx) => {
      const col = pColor(p, pIdx);
      const gid = `${svgId}_grad_${pIdx}`;
      const pts = series.map((s, idx) => {
        const rec = (byBucket.get(s.bucket) || {})[p];
        const v = rec ? (isTok ? rec.totalTokens : rec.costUsd) : 0;
        const y = baseY - (v / maxVal) * plotH;
        return [xAt(idx), y];
      });
      const lineD = buildMonotonePath(pts);
      if (!lineD) return;
      const areaD = `${lineD} L ${pts[pts.length - 1][0].toFixed(2)},${baseY.toFixed(2)} L ${pts[0][0].toFixed(2)},${baseY.toFixed(2)} Z`;
      html += `<path d="${areaD}" fill="url(#${gid})" />`;
      html += `<path d="${lineD}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />`;
    });
  } else if (style === 'stack') {
    // Smooth stacked spline curves (close each band along the reversed lower curve to avoid alpha over-blending)
    const cumByIdx = new Array(n).fill(0);
    const layers = providers.map((p, pIdx) => {
      const lowPts = [];
      const topPts = [];
      series.forEach((s, idx) => {
        const rec = (byBucket.get(s.bucket) || {})[p];
        const v = rec ? (isTok ? rec.totalTokens : rec.costUsd) : 0;
        const x = xAt(idx);
        const y0 = baseY - (cumByIdx[idx] / maxVal) * plotH;
        cumByIdx[idx] += v;
        const y1 = baseY - (cumByIdx[idx] / maxVal) * plotH;
        lowPts.push([x, y0]);
        topPts.push([x, y1]);
      });
      return { p, pIdx, lowPts, topPts, topSegData: buildMonotoneSegments(topPts) };
    });
    for (let l = layers.length - 1; l >= 0; l--) {
      const { pIdx, topPts, topSegData } = layers[l];
      const col = pColor(layers[l].p, pIdx);
      const gid = `${svgId}_grad_${pIdx}`;
      const topD = segmentsToPath(topSegData);
      if (!topD) continue;
      let areaD;
      if (l === 0) {
        areaD = `${topD} L ${topPts[topPts.length - 1][0].toFixed(2)},${baseY.toFixed(2)} L ${topPts[0][0].toFixed(2)},${baseY.toFixed(2)} Z`;
      } else {
        const revLowD = segmentsToReversePath(layers[l - 1].topSegData);
        areaD = revLowD ? `${topD} ${revLowD} Z` : `${topD} L ${topPts[topPts.length - 1][0].toFixed(2)},${baseY.toFixed(2)} L ${topPts[0][0].toFixed(2)},${baseY.toFixed(2)} Z`;
      }
      html += `<path d="${areaD}" fill="url(#${gid})" />`;
      html += `<path d="${topD}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />`;
    }
  } else {
    // Stacked bars
    const barW = Math.max(3, Math.min(28, step * 0.68));
    series.forEach((s, idx) => {
      const xc = xAt(idx);
      const x = xc - barW / 2;
      let yCur = baseY;
      const pMap = byBucket.get(s.bucket) || {};
      providers.forEach((p, pIdx) => {
        const rec = pMap[p];
        if (!rec) return;
        const v = isTok ? rec.totalTokens : rec.costUsd;
        const h = (v / maxVal) * plotH;
        if (h <= 0.3) return;
        yCur -= h;
        html += `<rect x="${x.toFixed(1)}" y="${yCur.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${pColor(p, pIdx)}" />`;
      });
    });
  }

  // X-axis labels
  const every = Math.max(1, Math.ceil(n / 11));
  series.forEach((s, idx) => {
    if (idx % every === 0 || idx === n - 1) {
      const lbl = s.bucket.length >= 10 ? s.bucket.slice(5) : s.bucket;
      const anchor = (isOverlayOrStack && idx === 0) ? 'start' : ((isOverlayOrStack && idx === n - 1) ? 'end' : 'middle');
      html += `<text x="${xAt(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="#71717a" font-size="11" font-family="ui-monospace,monospace">${escHtml(lbl)}</text>`;
    }
  });

  // Hover crosshair line & dots group
  html += `<line id="${svgId}_xhair" x1="0" y1="${pad.top}" x2="0" y2="${baseY}" stroke="var(--line-strong)" stroke-width="1" style="display:none;pointer-events:none;" />`;
  html += `<g id="${svgId}_dots" style="pointer-events:none;"></g>`;

  // Hit columns
  series.forEach((s, idx) => {
    const x0 = isOverlayOrStack && n > 1
      ? (idx === 0 ? pad.left : (xAt(idx - 1) + xAt(idx)) / 2)
      : pad.left + step * idx;
    const x1 = isOverlayOrStack && n > 1
      ? (idx === n - 1 ? pad.left + plotW : (xAt(idx) + xAt(idx + 1)) / 2)
      : pad.left + step * (idx + 1);
    html += `<rect class="chart-hit" data-idx="${idx}" x="${x0.toFixed(1)}" y="${pad.top}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${plotH}" fill="transparent" />`;
  });

  svg.innerHTML = html;

  legendEl.innerHTML = providers.map((p, i) => `
    <span class="legend-item"><span class="swatch" style="background:${pColor(p, i)}"></span>${escHtml(p)}</span>
  `).join('');

  const xhair = $(`${svgId}_xhair`);
  const dotsG = $(`${svgId}_dots`);

  svg.querySelectorAll('.chart-hit').forEach((el) => {
    const idx = Number(el.dataset.idx);
    const s = series[idx];
    el.addEventListener('mousemove', (ev) => {
      const cx = xAt(idx);
      const pMap = byBucket.get(s.bucket) || {};

      if (xhair) {
        xhair.setAttribute('x1', cx.toFixed(1));
        xhair.setAttribute('x2', cx.toFixed(1));
        xhair.style.display = '';
      }
      if (dotsG && (style === 'overlay' || style === 'stack')) {
        if (style === 'overlay') {
          dotsG.innerHTML = providers.map((p, pIdx) => {
            const rec = pMap[p];
            const v = rec ? (isTok ? rec.totalTokens : rec.costUsd) : 0;
            const cy = baseY - (v / maxVal) * plotH;
            return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="${pColor(p, pIdx)}" stroke="var(--bg)" stroke-width="1.5" />`;
          }).join('');
        } else {
          let cum = 0;
          dotsG.innerHTML = providers.map((p, pIdx) => {
            const rec = pMap[p];
            const v = rec ? (isTok ? rec.totalTokens : rec.costUsd) : 0;
            cum += v;
            const cy = baseY - (cum / maxVal) * plotH;
            return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="${pColor(p, pIdx)}" stroke="var(--bg)" stroke-width="1.5" />`;
          }).join('');
        }
      }

      const rows = providers
        .filter((p) => pMap[p])
        .map((p, pIdx) => {
          const r = pMap[p];
          return `<div class="tt-row"><span style="display:inline-flex;align-items:center;gap:5px;"><span class="swatch" style="background:${pColor(p, pIdx)}"></span>${escHtml(p)}</span><span>${escHtml(isTok ? fmtTok(r.totalTokens) : fmtCost(r.costUsd))}</span></div>`;
        })
        .join('');
      showTooltip(ev, `
        <div class="tt-title">${escHtml(s.bucket)}</div>
        <div class="tt-row"><span>Total Cost</span><strong>${escHtml(fmtCost(s.costUsd))}</strong></div>
        <div class="tt-row"><span>Total Tokens</span><strong>${escHtml(fmtTok(s.totalTokens))}</strong></div>
        <div class="tt-row"><span>Requests</span><span>${s.requests.toLocaleString()}</span></div>
        ${rows ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid #272730;">${rows}</div>` : ''}
      `);
    });
    el.addEventListener('mouseleave', () => {
      if (xhair) xhair.style.display = 'none';
      if (dotsG) dotsG.innerHTML = '';
      hideTooltip();
    });
  });
}

function renderRankBars(provListId, modListId, ov, metric) {
  const isTok = metric === 'tokens';
  const acc = ACCENTS[state.selectedAccent] || ACCENTS.blue;
  const providers = [...(ov.byProvider || [])].sort((a, b) => (isTok ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd));
  const totSum = Math.max(1e-9, providers.reduce((a, b) => a + (isTok ? b.totalTokens : b.costUsd), 0));

  $(provListId).innerHTML = providers.map((p, i) => {
    const val = isTok ? p.totalTokens : p.costUsd;
    const pct = (val / totSum) * 100;
    const col = pColor(p.provider, i);
    return `
      <div class="bar-row-item">
        <div class="bar-row-top">
          <span class="bar-row-name"><span class="swatch" style="background:${col}"></span>${escHtml(p.provider)}</span>
          <span class="bar-row-val">${escHtml(isTok ? fmtTok(p.totalTokens) : fmtCost(p.costUsd))}</span>
        </div>
        <div class="thin-track"><div class="thin-fill" style="width:${pct.toFixed(1)}%;background:${col}"></div></div>
        <div class="bar-row-sub"><span>${pct.toFixed(1)}% · ${escHtml(isTok ? fmtCost(p.costUsd) : fmtTok(p.totalTokens))}</span><span>${p.requests.toLocaleString()} req</span></div>
      </div>`;
  }).join('') || `<div class="section-meta">${escHtml(t('no_data'))}</div>`;

  const models = [...(ov.byModel || [])]
    .sort((a, b) => (isTok ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd))
    .slice(0, 8);
  const maxM = Math.max(1e-9, ...models.map((m) => (isTok ? m.totalTokens : m.costUsd)));

  $(modListId).innerHTML = models.map((m, idx) => {
    const val = isTok ? m.totalTokens : m.costUsd;
    const pct = (val / maxM) * 100;
    // Match priority palette: when filtered to 1 provider, color models 1st/2nd/3rd by priority palette; otherwise match their tool's priority color
    const col = providers.length <= 1
      ? adaptColorForTheme((state.chartPalette.length ? state.chartPalette : DEFAULT_CHART_PALETTE)[idx % (state.chartPalette.length || DEFAULT_CHART_PALETTE.length)])
      : pColor(m.provider, idx);
    return `
      <div class="bar-row-item">
        <div class="bar-row-top">
          <span class="bar-row-name" title="${escHtml(m.model)}"><span class="swatch" style="background:${col}"></span>${escHtml(m.model)}</span>
          <span class="bar-row-val">${escHtml(isTok ? fmtTok(m.totalTokens) : fmtCost(m.costUsd))}</span>
        </div>
        <div class="thin-track"><div class="thin-fill" style="width:${pct.toFixed(1)}%;background:${col}"></div></div>
        <div class="bar-row-sub"><span>${escHtml(m.provider)} · ${escHtml(isTok ? fmtCost(m.costUsd) : fmtTok(m.totalTokens))}</span><span>${m.requests.toLocaleString()} req</span></div>
      </div>`;
  }).join('') || `<div class="section-meta">${escHtml(t('no_data'))}</div>`;
}

/* ---------- 3. LIMIT VIEW (T3-Style `% left` + Hatching + White Pace Line + Reset Pill) ---------- */
function buildQuotaRowHtml({ label, usedPct, resetsAtMs, windowDurationMs, resetCredits = 0, detailText, nowMs }) {
  const clampedUsed = Math.min(100, Math.max(0, usedPct || 0));
  const leftPct = Math.max(0, 100 - clampedUsed);
  const remainMs = Math.max(0, resetsAtMs - nowMs);
  const timeLeftPct = windowDurationMs > 0 ? Math.min(100, Math.max(0, (remainMs / windowDurationMs) * 100)) : 100;

  const stateCls = leftPct <= 10 ? 'low' : (leftPct <= 25 ? 'mid' : '');
  const aheadOfTime = leftPct >= timeLeftPct;
  const paceTitle = aheadOfTime ? t('pace_ahead') : t('pace_behind');
  const paceSvg = aheadOfTime
    ? `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="color:var(--text-3);vertical-align:-2px;"><path d="M2 5l4 4 3-3 5 5M10 11h4V7"/></svg>`
    : `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="color:var(--text-3);vertical-align:-2px;"><path d="M3 12a6 6 0 1 1 10 0"/><path d="M8 8l3-3"/></svg>`;
  const paceIcon = `<span title="${escHtml(paceTitle)}" style="display:inline-flex;align-items:center;cursor:help;">${paceSvg}</span>`;

  const lang = state.settings.lang;
  const pctDisplay = lang === 'ja'
    ? `<span class="quota-pct-num">${Math.round(leftPct)}%</span><span class="quota-pct-lbl">${escHtml(t('left_label'))} ${paceIcon}</span>`
    : `<span class="quota-pct-num">${Math.round(leftPct)}%</span><span class="quota-pct-lbl">left ${paceIcon}</span>`;

  const ticketSvg = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="vertical-align:-1.5px;"><rect x="1.5" y="4" width="13" height="8" rx="1.5"/><line x1="6" y1="4" x2="6" y2="12" stroke-dasharray="1.5,1.5"/></svg>`;
  const creditPart = resetCredits > 0 ? `<span>· ${ticketSvg} ${Number(resetCredits)}</span>` : '';

  return `
    <div class="quota-row">
      <div class="quota-left">
        <div class="quota-window">${escHtml(label)}</div>
        <div class="quota-pct-line">${pctDisplay}</div>
        ${detailText ? `<div class="quota-detail">${escHtml(detailText)}</div>` : ''}
      </div>
      <div class="quota-bar-outer">
        <div class="quota-bar-remain ${stateCls}" style="width:${leftPct.toFixed(1)}%"></div>
        ${timeLeftPct > 1 && timeLeftPct < 99 ? `<div class="quota-pace-marker" style="left:${timeLeftPct.toFixed(1)}%" title="Time remaining: ${timeLeftPct.toFixed(0)}%"></div>` : ''}
        <div class="quota-reset-pill"><span>↻ ${escHtml(fmtResetRemaining(resetsAtMs, nowMs))}</span>${creditPart}</div>
      </div>
    </div>
  `;
}

async function refreshLiveQuotas(silent = false) {
  state.lastQuotaRefreshMs = Date.now();
  const btn = $('btnRefreshLimits');
  if (btn && !silent) { btn.disabled = true; btn.textContent = t('btn_refreshing'); }
  try {
    await api('/api/quotas/refresh', { method: 'POST' });
    const lim = await api('/api/limits');
    state.limits = lim;
    renderLimitView(lim);
  } catch (err) {
    if (!silent && err.status !== 401) showToast('Error: ' + err.message);
  } finally {
    const b2 = $('btnRefreshLimits');
    if (b2) { b2.disabled = false; b2.textContent = t('btn_refresh_limits'); }
  }
}

async function startProviderLogin(provider) {
  try {
    clearAuthPollTimer();
    const res = await api(`/api/auth/start?provider=${encodeURIComponent(provider)}`, { method: 'POST' });
    const safeUrl = safeHttpUrl(res.authUrl);
    if (res.authUrl && safeUrl !== '#') {
      state.activeAuthFlow = { provider, mode: res.mode, authUrl: safeUrl, userCode: res.userCode || '' };
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      renderLimitView(state.limits);

      if (res.mode === 'device_code') {
        // Poll limits until Codex device login completes
        let tries = 0;
        clearAuthPollTimer();
        state.authPollTimer = setInterval(async () => {
          tries++;
          if (tries > 40 || !state.activeAuthFlow) {
            clearAuthPollTimer();
            return;
          }
          try {
            const lim = await api('/api/limits');
            const auth = (lim.providerAuth || []).find((a) => a.provider === provider);
            if (auth && auth.authenticated) {
              clearAuthPollTimer();
              state.activeAuthFlow = null;
              state.limits = lim;
              renderLimitView(lim);
              showToast(t('auth_success'));
            }
          } catch (err) {
            clearAuthPollTimer();
          }
        }, 3000);
      }
    } else {
      showToast(res.error || 'Failed to start login');
    }
  } catch (err) {
    if (err.status !== 401) showToast('Login error: ' + err.message);
  }
}

async function submitProviderCode(provider) {
  const inp = $('agyAuthCodeInput');
  const code = inp ? inp.value.trim() : '';
  if (!code) return;
  const btn = $('btnSubmitAuthCode');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    const res = await api(`/api/auth/submit?provider=${encodeURIComponent(provider)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (res.ok) {
      clearAuthPollTimer();
      state.activeAuthFlow = null;
      const lim = await api('/api/limits');
      state.limits = lim;
      renderLimitView(lim);
      showToast(t('auth_success'));
    } else {
      showToast('認証に失敗しました。コードを確認して再度お試しください');
      if (btn) { btn.disabled = false; btn.textContent = t('btn_auth_submit'); }
    }
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = t('btn_auth_submit'); }
  }
}

function buildAuthFlowBoxHtml(flow) {
  if (!flow) return '';
  const href = escHtml(safeHttpUrl(flow.authUrl));
  if (flow.mode === 'paste_code') {
    return `
      <div class="auth-inline-box">
        <div style="font-size:12.5px;color:var(--text-2);">${escHtml(t('auth_agy_prompt'))}</div>
        <div class="auth-inline-row">
          <a href="${href}" target="_blank" rel="noopener noreferrer" style="font-size:12px;color:var(--primary);text-decoration:none;">↗ ${escHtml(t('btn_open_auth_url'))}</a>
          <input type="text" id="agyAuthCodeInput" placeholder="${escHtml(t('auth_code_placeholder'))}" />
          <button type="button" class="solid" id="btnSubmitAuthCode" data-action="submit-code" data-provider="${escHtml(flow.provider)}">${escHtml(t('btn_auth_submit'))}</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="auth-inline-box">
      <div style="font-size:12.5px;color:var(--text-2);">${escHtml(t('auth_codex_prompt'))}</div>
      <div class="auth-inline-row">
        <code style="font-size:16px;font-weight:700;padding:4px 10px;background:var(--bg);border:1px solid var(--line-strong);border-radius:5px;">${escHtml(flow.userCode || '...')}</code>
        ${flow.userCode ? `<button type="button" data-action="copy" data-copy="${escHtml(flow.userCode)}">${escHtml(t('btn_copy'))}</button>` : ''}
        <a href="${href}" target="_blank" rel="noopener noreferrer" style="font-size:12px;color:var(--primary);text-decoration:none;margin-left:6px;">↗ ${escHtml(t('btn_open_auth_url'))}</a>
      </div>
    </div>
  `;
}

function toggleConnectPanel(tab = null, presetProv = null) {
  if (tab) {
    state.connectPanelOpen = true;
    state.connectTab = tab;
  } else {
    state.connectPanelOpen = !state.connectPanelOpen;
  }
  if (presetProv) {
    if (tab === 'api') state.selectedApiProv = presetProv;
    if (tab === 'custom') state.selectedCustomProv = presetProv;
  }
  renderLimitView(state.limits);
}

function switchConnectTab(tab) {
  state.connectTab = tab;
  renderLimitView(state.limits);
}

function selectApiProvBtn(prov) {
  state.selectedApiProv = prov;
  renderLimitView(state.limits);
}

function onCustomToolSelectChange(prov) {
  state.selectedCustomProv = prov;
  renderLimitView(state.limits);
}

async function saveApiConnection() {
  const prov = state.selectedApiProv;
  const apiKey = ($('inpConnApiKey')?.value || '').trim();
  const capMonthlyUsd = Number($('inpConnApiCap')?.value) || 0;
  const existing = (state.limits?.providerConnections || []).find((c) => c.provider === prov);
  if (!apiKey && !existing?.hasApiKey) {
    showToast('API Key required');
    return;
  }
  const btn = $('btnSaveApiConn');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    const res = await api('/api/quotas/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: prov, connType: 'api_key', apiKey, capMonthlyUsd }),
    });
    const lim = await api('/api/limits');
    state.limits = lim;
    renderLimitView(lim);
    if (res.auth && !res.auth.authenticated) {
      showToast(`API Error: ${res.auth.message || 'check API key'}`);
    } else {
      showToast(t('conn_saved_msg'));
    }
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  } finally {
    const b2 = $('btnSaveApiConn');
    if (b2) { b2.disabled = false; b2.textContent = t('btn_save_api_conn'); }
  }
}

async function saveCustomCapConnection() {
  const prov = $('selCustomCapTool')?.value || state.selectedCustomProv;
  const cap5hM = Number($('inpCap5hM')?.value) || 0;
  const capWeeklyUsd = Number($('inpCap7dUsd')?.value) || 0;
  const capMonthlyUsd = Number($('inpCapMonUsd')?.value) || 0;
  if (cap5hM <= 0 && capWeeklyUsd <= 0 && capMonthlyUsd <= 0) {
    await removeProviderConnection(prov);
    return;
  }
  const btn = $('btnSaveCustomCap');
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    await api('/api/quotas/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: prov,
        connType: 'custom_cap',
        cap5hTokens: cap5hM * 1e6,
        capWeeklyUsd,
        capMonthlyUsd,
      }),
    });
    const lim = await api('/api/limits');
    state.limits = lim;
    renderLimitView(lim);
    showToast(t('conn_saved_msg'));
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  } finally {
    const b2 = $('btnSaveCustomCap');
    if (b2) { b2.disabled = false; b2.textContent = t('btn_save_custom_cap'); }
  }
}

async function removeProviderConnection(prov) {
  try {
    await api('/api/quotas/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', provider: prov }),
    });
    const lim = await api('/api/limits');
    state.limits = lim;
    renderLimitView(lim);
    showToast(t('conn_removed_msg'));
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  }
}

function buildConnectPanelHtml(lim, authByProv, connByProv, provUsageMap) {
  if (!state.connectPanelOpen) return '';

  let bodyHtml = '';
  if (state.connectTab === 'cli') {
    const rows = CLI_OAUTH_CATALOG.map((item) => {
      const a = authByProv.get(item.id);
      const installed = Boolean(a?.cliInstalled);
      const authed = Boolean(a?.authenticated);
      const statusHtml = authed
        ? `<span class="status-text ok">${escHtml(t('st_connected'))}${a?.planType ? ` (${escHtml(a.planType)})` : ''}</span>`
        : (installed
          ? `<span class="status-text warn">${escHtml(t('st_cli_ready'))}</span>`
          : `<span class="section-meta">${escHtml(t('st_no_cli'))}</span>`);
      const actionHtml = installed
        ? `<button type="button" class="${authed ? '' : 'solid'}" style="padding:4px 10px;font-size:12px;" data-action="start-login" data-provider="${escHtml(item.id)}">${escHtml(authed ? t('btn_relogin') : t('btn_login_limit'))}</button>`
        : `<span style="display:inline-flex;align-items:center;gap:6px;"><code style="font-family:var(--mono);font-size:11.5px;color:var(--text-3);">${escHtml(item.hint)}</code>${item.hint.startsWith('npm ') || item.hint.startsWith('brew ') || item.hint.startsWith('uv ') ? `<button type="button" style="padding:2px 7px;font-size:11px;" data-action="copy" data-copy="${escHtml(item.hint)}">${escHtml(t('btn_copy'))}</button>` : ''}</span>`;
      const flow = (state.activeAuthFlow && state.activeAuthFlow.provider === item.id) ? state.activeAuthFlow : null;

      return `
        <tr>
          <td><span class="tag"><span class="swatch" style="background:${pColor(item.id)}"></span><strong style="color:var(--text)">${escHtml(item.label)}</strong></span></td>
          <td style="font-family:var(--mono);font-size:12px;color:var(--text-2);">${escHtml(item.bin)}</td>
          <td>${statusHtml}</td>
          <td style="text-align:right;">${actionHtml}</td>
        </tr>
        ${flow ? `<tr><td colspan="4" style="padding-top:0;">${buildAuthFlowBoxHtml(flow)}</td></tr>` : ''}
      `;
    }).join('');

    bodyHtml = `
      <div style="font-size:12.5px;color:var(--text-2);margin-bottom:12px;">${escHtml(t('desc_conn_cli'))}</div>
      <div class="scroll-x">
        <table>
          <thead><tr><th>Provider</th><th>CLI</th><th>Status</th><th style="text-align:right;">Action</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } else if (state.connectTab === 'api') {
    const curSpec = BALANCE_API_CATALOG.find((x) => x.id === state.selectedApiProv) || BALANCE_API_CATALOG[0];
    const existing = connByProv.get(curSpec.id);
    const auth = authByProv.get(curSpec.id);
    const segBtns = BALANCE_API_CATALOG.map((item) => {
      const has = connByProv.has(item.id);
      return `<button type="button" class="${item.id === curSpec.id ? 'active' : ''}" data-action="select-api-prov" data-provider="${escHtml(item.id)}">${escHtml(item.label)}${has ? ' •' : ''}</button>`;
    }).join('');

    bodyHtml = `
      <div style="font-size:12.5px;color:var(--text-2);margin-bottom:12px;">${escHtml(t('desc_conn_api'))}</div>
      <div class="field" style="margin-bottom:12px;">
        <label>${escHtml(t('lbl_api_provider'))} <span class="section-meta" style="margin-left:8px;">GET https://${escHtml(curSpec.endpoint)}</span></label>
        <div class="seg" style="flex-wrap:wrap;">${segBtns}</div>
      </div>
      <div class="set-grid">
        <div class="field">
          <label>${escHtml(t('lbl_api_key'))} ${existing?.hasApiKey ? `<span class="status-text ok" style="margin-left:6px;">(Saved${auth?.authenticated ? ' · OK' : ''})</span>` : ''}</label>
          <input type="password" id="inpConnApiKey" placeholder="${escHtml(existing?.hasApiKey ? '•••••••••••••••• (変更する場合のみ入力)' : curSpec.placeholder)}" autocomplete="off" />
        </div>
        <div class="field">
          <label>${escHtml(t('lbl_api_ref_cap'))}</label>
          <input type="number" id="inpConnApiCap" step="5" value="${escHtml(existing?.capMonthlyUsd > 0 ? existing.capMonthlyUsd : (curSpec.needsCapHint ? 50 : ''))}" placeholder="50" />
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
        ${existing ? `<button type="button" data-action="remove-conn" data-provider="${escHtml(curSpec.id)}">${escHtml(t('btn_remove_conn'))}</button>` : ''}
        <button type="button" class="solid" id="btnSaveApiConn" data-action="save-api-conn">${escHtml(t('btn_save_api_conn'))}</button>
      </div>
    `;
  } else {
    // Collect all active tools first, then all 50 known sources
    const allToolIds = [...new Set([
      ...provUsageMap.keys(),
      ...(state.overview?.providers || []).map((p) => p.provider),
      ...(state.sources?.sources || []).map((s) => s.provider),
      'pi', 'hermes', 'deepseek-harness', 'opencode', 'cursor', 'claude-code', 'antigravity', 'codex',
    ])].filter(Boolean);

    if (!allToolIds.includes(state.selectedCustomProv) && allToolIds.length) {
      state.selectedCustomProv = allToolIds[0];
    }
    const curTool = state.selectedCustomProv;
    const existing = connByProv.get(curTool);
    const cur5hM = existing?.connType === 'custom_cap' && existing.cap5hTokens > 0 ? Math.round(existing.cap5hTokens / 1e6) : 0;
    const cur7d = existing?.connType === 'custom_cap' ? (existing.capWeeklyUsd || 0) : 0;
    const curMon = existing?.connType === 'custom_cap' ? (existing.capMonthlyUsd || 0) : 0;

    const opts = allToolIds.map((id) => {
      const hasUsage = provUsageMap.has(id);
      const hasCap = connByProv.get(id)?.connType === 'custom_cap';
      return `<option value="${escHtml(id)}" ${id === curTool ? 'selected' : ''}>${escHtml(prettyProviderName(id))} (${escHtml(id)})${hasUsage ? ' — active' : ''}${hasCap ? ' [cap]' : ''}</option>`;
    }).join('');

    bodyHtml = `
      <div style="font-size:12.5px;color:var(--text-2);margin-bottom:12px;">${escHtml(t('desc_conn_custom'))}</div>
      <div class="set-grid set-grid-4">
        <div class="field">
          <label>${escHtml(t('lbl_target_tool'))}</label>
          <select id="selCustomCapTool">${opts}</select>
        </div>
        <div class="field">
          <label>${escHtml(t('lbl_cap_5h_m'))}</label>
          <input type="number" id="inpCap5hM" step="5" min="0" value="${escHtml(cur5hM)}" />
        </div>
        <div class="field">
          <label>${escHtml(t('lbl_cap_7d_usd'))}</label>
          <input type="number" id="inpCap7dUsd" step="5" min="0" value="${escHtml(cur7d)}" />
        </div>
        <div class="field">
          <label>${escHtml(t('lbl_cap_mon_usd'))}</label>
          <input type="number" id="inpCapMonUsd" step="10" min="0" value="${escHtml(curMon)}" />
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
        ${existing?.connType === 'custom_cap' ? `<button type="button" data-action="remove-conn" data-provider="${escHtml(curTool)}">${escHtml(t('btn_remove_conn'))}</button>` : ''}
        <button type="button" class="solid" id="btnSaveCustomCap" data-action="save-custom-cap">${escHtml(t('btn_save_custom_cap'))}</button>
      </div>
    `;
  }

  return `
    <div class="connect-panel">
      <div class="connect-panel-head">
        <div class="seg">
          <button type="button" class="${state.connectTab === 'cli' ? 'active' : ''}" data-action="switch-connect-tab" data-tab="cli">${escHtml(t('tab_conn_cli'))}</button>
          <button type="button" class="${state.connectTab === 'api' ? 'active' : ''}" data-action="switch-connect-tab" data-tab="api">${escHtml(t('tab_conn_api'))}</button>
          <button type="button" class="${state.connectTab === 'custom' ? 'active' : ''}" data-action="switch-connect-tab" data-tab="custom">${escHtml(t('tab_conn_custom'))}</button>
        </div>
        <button type="button" data-action="toggle-connect">${escHtml(t('btn_close_panel'))}</button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function renderLimitView(lim) {
  if (!lim) return;
  const nowMs = lim.nowMs || Date.now();
  const groups = [];

  const officialByProv = new Map();
  for (const q of (lim.providerQuotas || [])) {
    if (!officialByProv.has(q.provider)) officialByProv.set(q.provider, []);
    officialByProv.get(q.provider).push(q);
  }

  const authByProv = new Map((lim.providerAuth || []).map((a) => [a.provider, a]));
  const connByProv = new Map((lim.providerConnections || []).map((c) => [c.provider, c]));
  const provUsageMap = new Map((lim.providerUsage || []).map((p) => [p.provider, p]));
  const cliCatalogIds = new Set(CLI_OAUTH_CATALOG.map((c) => c.id));

  const topToolbar = `
    <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;padding:12px 0 0;flex-wrap:wrap;">
      <button type="button" class="${state.connectPanelOpen ? 'solid' : ''}" data-action="toggle-connect">${escHtml(t('btn_add_provider_limit'))}</button>
      <button type="button" id="btnRefreshLimits" data-action="refresh-limits">${escHtml(t('btn_refresh_limits'))}</button>
    </div>
    ${buildConnectPanelHtml(lim, authByProv, connByProv, provUsageMap)}
  `;

  // Show all installed CLIs, all connected APIs/custom caps, all providers with active quotas, and all locally active tools
  const installedCliIds = [...authByProv.values()].filter((a) => a.cliInstalled).map((a) => a.provider);
  const activeFlowProv = state.activeAuthFlow?.provider ? [state.activeAuthFlow.provider] : [];
  const orderedProvs = [...new Set([
    ...installedCliIds,
    ...officialByProv.keys(),
    ...connByProv.keys(),
    ...provUsageMap.keys(),
    ...activeFlowProv,
  ])];

  for (const prov of orderedProvs) {
    const col = pColor(prov);
    const official = officialByProv.get(prov) || [];
    const auth = authByProv.get(prov);
    const conn = connByProv.get(prov);
    const pu = provUsageMap.get(prov);
    const isCliProvider = cliCatalogIds.has(prov);
    const canLogin = isCliProvider && Boolean(auth?.cliInstalled);
    const titleName = prettyProviderName(prov);

    const activeOfficial = official.filter((q) => q.resetsAtMs > nowMs);
    const flow = (state.activeAuthFlow && state.activeAuthFlow.provider === prov && !state.connectPanelOpen) ? state.activeAuthFlow : null;
    const authBoxHtml = buildAuthFlowBoxHtml(flow);

    const hasCustomCap = conn?.connType === 'custom_cap';
    const isApiConn = conn?.connType === 'api_key';

    if (activeOfficial.length > 0) {
      const badgeLabel = isApiConn
        ? t('api_quota_badge')
        : (hasCustomCap && activeOfficial.every((q) => q.quotaKey.includes(':custom:')) ? t('custom_quota_badge') : t('official_quota'));
      const planBadge = auth?.planType && auth.planType !== 'custom' ? ` · ${auth.planType}` : '';
      const rowsHtml = activeOfficial.map((q) => buildQuotaRowHtml({
        label: q.windowLabel,
        usedPct: q.usedPercent,
        resetsAtMs: q.resetsAtMs,
        windowDurationMs: (q.windowMinutes || 300) * 60000,
        resetCredits: q.resetCredits || 0,
        detailText: '',
        nowMs,
      })).join('');

      groups.push(`
        <div class="limit-provider-group">
          <div class="limit-provider-head">
            <div class="limit-provider-title"><span class="provider-dot" style="background:${col}"></span>${escHtml(titleName)}<span class="section-meta" style="font-weight:400;">${escHtml(planBadge)}</span></div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="section-meta">${escHtml(badgeLabel)}</span>
              ${canLogin ? `<button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="start-login" data-provider="${escHtml(prov)}">${escHtml(t('btn_relogin'))}</button>` : ''}
              ${isApiConn ? `<button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="toggle-connect" data-tab="api" data-provider="${escHtml(prov)}">API</button><button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="remove-conn" data-provider="${escHtml(prov)}">${escHtml(t('btn_remove_conn'))}</button>` : ''}
              ${!isApiConn ? `<button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="toggle-connect" data-tab="custom" data-provider="${escHtml(prov)}">${escHtml(hasCustomCap ? t('btn_edit_cap') : t('btn_set_cap'))}</button>` : ''}
            </div>
          </div>
          ${authBoxHtml}
          ${rowsHtml}
        </div>
      `);
    } else if (canLogin || pu || conn) {
      groups.push(`
        <div class="limit-provider-group">
          <div class="limit-provider-head">
            <div class="limit-provider-title"><span class="provider-dot" style="background:${col}"></span>${escHtml(titleName)}</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${!canLogin ? `<span class="section-meta">${escHtml(t('quota_no_cli'))}</span>` : ''}
              ${canLogin ? `<button type="button" class="solid" data-action="start-login" data-provider="${escHtml(prov)}">${escHtml(t('btn_login_limit'))}</button>` : ''}
              ${isApiConn ? `<button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="toggle-connect" data-tab="api" data-provider="${escHtml(prov)}">API</button><button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="remove-conn" data-provider="${escHtml(prov)}">${escHtml(t('btn_remove_conn'))}</button>` : `<button type="button" style="padding:3px 9px;font-size:11.5px;" data-action="toggle-connect" data-tab="custom" data-provider="${escHtml(prov)}">${escHtml(t('btn_set_cap'))}</button>`}
            </div>
          </div>
          ${authBoxHtml}
          ${pu ? `
            <div class="metrics-strip metrics-strip-3" style="border-top:1px solid var(--line);">
              <div class="metric-cell">
                <div class="metric-label"><span>Session (5h)</span></div>
                <div class="metric-value" style="font-size:22px;">${escHtml(fmtCost(pu.w5hCost))}</div>
                <div class="metric-sub"><span>${escHtml(fmtTok(pu.w5hTokens))} tok</span></div>
              </div>
              <div class="metric-cell">
                <div class="metric-label"><span>Weekly (7d)</span></div>
                <div class="metric-value" style="font-size:22px;">${escHtml(fmtCost(pu.w7dCost))}</div>
                <div class="metric-sub"><span>${escHtml(fmtTok(pu.w7dTokens))} tok</span></div>
              </div>
              <div class="metric-cell">
                <div class="metric-label"><span>Monthly</span></div>
                <div class="metric-value" style="font-size:22px;">${escHtml(fmtCost(pu.monthCost))}</div>
                <div class="metric-sub"><span>${escHtml(fmtTok(pu.monthTokens))} tok</span></div>
              </div>
            </div>` : ''}
        </div>
      `);
    }
  }

  $('limitGroupsContainer').innerHTML = topToolbar + groups.join('');
}

/* ---------- 4. ANALYTICS VIEW (Merged with Insights) ---------- */
function renderAnalyticsView(ov, ins, hourly, heatmap) {
  const acc = ACCENTS[state.selectedAccent] || ACCENTS.blue;

  // Merged Insights KPI Strip
  if (ins) {
    const p = ins.pacing;
    $('insightsKpiGrid').innerHTML = `
      <div class="metric-cell">
        <div class="metric-label"><span>${escHtml(t('kpi_month_proj'))}</span><span class="status-text ${p.projectedPct >= 100 ? 'bad' : 'ok'}">${p.projectedPct.toFixed(0)}%</span></div>
        <div class="metric-value">${escHtml(fmtCost(p.projectedMonthUsd))}</div>
        <div class="metric-sub"><span>cap ${escHtml(fmtCost(p.monthlyBudget))}</span><span>${escHtml(fmtCost(p.dailyBurnUsd))}/day</span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label"><span>${escHtml(t('kpi_streak'))}</span></div>
        <div class="metric-value">${ins.streak || 0}d</div>
        <div class="metric-sub"><span>${p.elapsedDays}/${p.daysInMonth}d</span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label"><span>${escHtml(t('kpi_peak_day'))}</span></div>
        <div class="metric-value">${escHtml(ins.peakDay ? fmtCost(ins.peakDay.costUsd) : '—')}</div>
        <div class="metric-sub"><span>${escHtml(ins.peakDay?.day || '—')}</span><span>${escHtml(ins.peakDay ? fmtTok(ins.peakDay.totalTokens) : '')}</span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label"><span>${escHtml(t('kpi_avg_req'))}</span></div>
        <div class="metric-value">${escHtml(fmtCost(ins.avgCostPerReq))}</div>
        <div class="metric-sub"><span>This month</span></div>
      </div>
    `;

    // Top Burn Days (replaces heaviest sessions)
    const topDays = ins.topDays || [];
    const maxD = Math.max(1e-9, ...topDays.map((d) => d.costUsd));
    $('topDaysList').innerHTML = topDays.map((d) => `
      <div class="bar-row-item">
        <div class="bar-row-top">
          <span class="bar-row-name" style="font-family:var(--mono);">${escHtml(d.day)}</span>
          <span class="bar-row-val">${escHtml(fmtCost(d.costUsd))}</span>
        </div>
        <div class="thin-track"><div class="thin-fill" style="width:${((d.costUsd / maxD) * 100).toFixed(1)}%;background:${acc.hex}"></div></div>
        <div class="bar-row-sub"><span>${escHtml(fmtTok(d.totalTokens))} tok</span><span>${d.requests.toLocaleString()} req</span></div>
      </div>
    `).join('') || `<div class="section-meta">${escHtml(t('no_data'))}</div>`;

    // Low Cache Models
    const lows = ins.lowCacheModels || [];
    $('lowCacheList').innerHTML = lows.map((m) => {
      const tot = (m.inputTokens || 0) + (m.cachedInputTokens || 0);
      const hit = tot > 0 ? ((m.cachedInputTokens || 0) / tot) * 100 : 0;
      const cls = hit >= 70 ? 'ok' : hit >= 35 ? 'warn' : 'bad';
      return `
        <div class="bar-row-item">
          <div class="bar-row-top">
            <span class="bar-row-name">${escHtml(m.model)}</span>
            <span class="status-text ${cls}">${hit.toFixed(1)}% cache</span>
          </div>
          <div class="thin-track"><div class="thin-fill" style="width:${hit.toFixed(1)}%;background:${hit >= 70 ? 'var(--green)' : hit >= 35 ? 'var(--amber)' : 'var(--red)'}"></div></div>
          <div class="bar-row-sub"><span>${escHtml(m.provider)} · ${escHtml(fmtCost(m.costUsd))} (30d)</span><span>${escHtml(hit < 50 ? t('consider_compact') : t('healthy'))}</span></div>
        </div>
      `;
    }).join('') || `<div class="section-meta">${escHtml(t('healthy'))}</div>`;
  }

  // Token Composition (exclude reasoning from output so Output and Reasoning are never double-counted)
  const tot = ov.totals || {};
  const thinking = Math.max(0, tot.reasoningTokens || 0);
  const rawOut = Math.max(0, tot.outputTokens || 0);
  const otherOut = rawOut >= thinking ? (rawOut - thinking) : rawOut;
  const parts = [
    { name: 'Cache Read', val: Math.max(0, tot.cachedInputTokens || 0), col: acc.hex },
    { name: 'Fresh Input', val: Math.max(0, tot.inputTokens || 0), col: '#6366f1' },
    { name: 'Cache Write', val: Math.max(0, tot.cacheWriteTokens || 0), col: '#eab308' },
    { name: 'Other Output', val: otherOut, col: '#ec4899' },
    { name: 'Reasoning', val: thinking, col: '#06b6d4' },
  ];
  const sum = Math.max(1, parts.reduce((a, b) => a + b.val, 0));
  $('compSummary').textContent = `${fmtTok(sum)} total · saved ${fmtCost(tot.cacheSavingsUsd)}`;
  $('compBar').innerHTML = parts.map((p) => {
    const pct = (p.val / sum) * 100;
    return pct > 0.1 ? `<div class="comp-seg" style="width:${pct.toFixed(2)}%;background:${p.col}"></div>` : '';
  }).join('');
  $('compLegend').innerHTML = parts.map((p) => `
    <span class="legend-item"><span class="swatch" style="background:${p.col}"></span>${escHtml(p.name)} ${escHtml(fmtTok(p.val))} (${((p.val / sum) * 100).toFixed(1)}%)</span>
  `).join('');

  // Hourly Matrix (uses selected primary accent!)
  renderHourlyMatrix(hourly, acc);
  // Full-Archive Calendar Heatmap (uses selected primary accent!)
  renderHeatmap(heatmap, acc);

  // All Models Table
  $('modelTableBody').innerHTML = (ov.byModel || []).map((m) => {
    const totIn = (m.inputTokens || 0) + (m.cachedInputTokens || 0);
    const hit = totIn > 0 ? ((m.cachedInputTokens || 0) / totIn) * 100 : 0;
    const cls = hit >= 70 ? 'ok' : hit >= 30 ? 'warn' : 'bad';
    return `
      <tr>
        <td><strong>${escHtml(m.model)}</strong></td>
        <td><span class="tag"><span class="swatch" style="background:${pColor(m.provider)}"></span>${escHtml(m.provider)}</span></td>
        <td class="num">${m.requests.toLocaleString()}</td>
        <td class="num">${escHtml(fmtTok(m.inputTokens))}</td>
        <td class="num">${escHtml(fmtTok(m.cachedInputTokens))}</td>
        <td class="num">${escHtml(fmtTok(m.outputTokens))}</td>
        <td class="num"><span class="status-text ${cls}">${hit.toFixed(0)}%</span></td>
        <td class="num"><strong>${escHtml(fmtCost(m.costUsd))}</strong></td>
      </tr>`;
  }).join('');
}

function renderHourlyMatrix(cells, acc) {
  const svg = $('hourlyMatrixSvg');
  const map = new Map(cells.map((c) => [`${c.dow}-${c.hr}`, c]));
  const maxCost = Math.max(0.01, ...cells.map((c) => c.costUsd));
  const dows = state.settings.lang === 'ja' ? ['日', '月', '火', '水', '木', '金', '土'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const cw = 32, ch = 20, gap = 3;
  svg.setAttribute('width', 42 + 24 * (cw + gap));
  svg.setAttribute('height', 24 + 7 * (ch + gap));

  let html = '';
  for (let h = 0; h < 24; h += 2) {
    html += `<text x="${42 + h * (cw + gap) + cw / 2}" y="13" text-anchor="middle" fill="#71717a" font-size="10" font-family="ui-monospace,monospace">${h}h</text>`;
  }
  for (let d = 0; d < 7; d++) {
    const y = 22 + d * (ch + gap);
    html += `<text x="0" y="${y + 14}" fill="#71717a" font-size="11" font-family="ui-monospace,monospace">${dows[d]}</text>`;
    for (let h = 0; h < 24; h++) {
      const rec = map.get(`${d}-${h}`);
      const r = rec ? rec.costUsd / maxCost : 0;
      const fill = rec && rec.costUsd > 0
        ? `rgba(${acc.rgb}, ${Math.max(0.18, Math.pow(r, 0.55)).toFixed(2)})`
        : 'var(--hover)';
      html += `<rect class="mx-cell" data-d="${d}" data-h="${h}" x="${42 + h * (cw + gap)}" y="${y}" width="${cw}" height="${ch}" rx="2" fill="${fill}" />`;
    }
  }
  svg.innerHTML = html;

  svg.querySelectorAll('.mx-cell').forEach((el) => {
    el.addEventListener('mousemove', (ev) => {
      const d = Number(el.dataset.d), h = Number(el.dataset.h);
      const rec = map.get(`${d}-${h}`);
      showTooltip(ev, rec
        ? `<div class="tt-title">${escHtml(dows[d])} ${escHtml(String(h).padStart(2, '0'))}:00</div>
           <div class="tt-row"><span>Cost</span><strong>${escHtml(fmtCost(rec.costUsd))}</strong></div>
           <div class="tt-row"><span>Tokens</span><span>${escHtml(fmtTok(rec.totalTokens))}</span></div>
           <div class="tt-row"><span>Req</span><span>${escHtml(rec.requests)}</span></div>`
        : `<div class="tt-title">${escHtml(dows[d])} ${escHtml(String(h).padStart(2, '0'))}:00</div><div style="color:#71717a">—</div>`);
    });
    el.addEventListener('mouseleave', hideTooltip);
  });
}

function renderHeatmap(days, acc) {
  const svg = $('heatmapSvg');
  if (!days.length) {
    svg.setAttribute('width', 680);
    svg.setAttribute('height', 110);
    svg.innerHTML = '';
    $('heatmapSummary').textContent = '';
    return;
  }

  const end = new Date();
  const cutoff = new Date(end);
  cutoff.setDate(cutoff.getDate() - 364);
  const start = new Date(cutoff);
  start.setDate(start.getDate() - start.getDay());
  const fmtDayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const startKey = fmtDayKey(start);
  const endKey = fmtDayKey(end);

  const visibleDays = days.filter((d) => d.day >= startKey && d.day <= endKey);
  const map = new Map(visibleDays.map((d) => [d.day, d]));
  const maxCost = Math.max(0.01, ...visibleDays.map((d) => d.costUsd));
  const totalCost = visibleDays.reduce((a, b) => a + b.costUsd, 0);
  $('heatmapSummary').textContent = `${t('heatmap_365d')} · ${visibleDays.length}d · ${fmtCost(totalCost)}`;

  const cell = 13, gap = 3, step = cell + gap;
  const cols = Math.ceil(((end - start) / 86400000 + 1) / 7);
  const leftPad = state.settings.lang === 'ja' ? 24 : 32;
  svg.setAttribute('width', cols * step + leftPad + 16);
  svg.setAttribute('height', 7 * step + 26);

  const isJa = state.settings.lang === 'ja';
  const wdays = isJa ? ['日', '', '火', '', '木', '', '土'] : ['Sun', '', 'Tue', '', 'Thu', '', 'Sat'];
  const months = isJa
    ? ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']
    : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const colors = ['var(--hover)', ...acc.heat];
  let html = '';
  wdays.forEach((lbl, i) => {
    if (lbl) html += `<text x="2" y="${22 + i * step + 10}" fill="#71717a" font-size="10" font-family="ui-monospace,monospace">${escHtml(lbl)}</text>`;
  });

  let cur = new Date(start), col = 0, lastM = -1;
  while (cur <= end) {
    const dow = cur.getDay();
    const key = fmtDayKey(cur);
    const rec = map.get(key);
    const x = leftPad + col * step, cy = 20 + dow * step;
    if (dow === 0 && cur.getMonth() !== lastM) {
      lastM = cur.getMonth();
      html += `<text x="${x}" y="11" fill="#71717a" font-size="10" font-family="ui-monospace,monospace">${escHtml(months[lastM])}</text>`;
    }
    let lv = 0;
    if (rec && rec.costUsd > 0) {
      const r = rec.costUsd / maxCost;
      lv = r > 0.72 ? 4 : r > 0.42 ? 3 : r > 0.14 ? 2 : 1;
    }
    html += `<rect class="hm-cell" data-day="${key}" x="${x}" y="${cy}" width="${cell}" height="${cell}" rx="2" fill="${colors[lv]}" />`;
    cur.setDate(cur.getDate() + 1);
    if (cur.getDay() === 0) col++;
  }
  svg.innerHTML = html;

  svg.querySelectorAll('.hm-cell').forEach((el) => {
    el.addEventListener('mousemove', (ev) => {
      const key = el.dataset.day, rec = map.get(key);
      showTooltip(ev, rec
        ? `<div class="tt-title">${escHtml(key)}</div>
           <div class="tt-row"><span>Cost</span><strong>${escHtml(fmtCost(rec.costUsd))}</strong></div>
           <div class="tt-row"><span>Tokens</span><span>${escHtml(fmtTok(rec.totalTokens))}</span></div>
           <div class="tt-row"><span>Req</span><span>${rec.requests}</span></div>`
        : `<div class="tt-title">${escHtml(key)}</div><div style="color:#71717a">—</div>`);
    });
    el.addEventListener('mouseleave', hideTooltip);
  });
}

/* ---------- UNIFIED SETTINGS RENDER ---------- */
function rerenderAllChartsPreview() {
  if (!state.overview) return;
  renderTokenView(state.overview);
  renderCostView(state.overview, state.insights);
  renderLimitView(state.limits);
  renderAnalyticsView(state.overview, state.insights, state.hourly, state.heatmap);
}

function renderPaletteEditor() {
  const wrap = $('paletteEditor');
  const pal = state.chartPalette;
  wrap.innerHTML = pal.map((hex, idx) => {
    const safeHex = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#3b82f6';
    return `
    <div class="pal-chip" draggable="true" data-idx="${idx}">
      <span class="pal-rank">${idx + 1}</span>
      <span class="pal-swatch-wrap" style="background:${safeHex}" title="${escHtml(safeHex)}">
        <input type="color" class="pal-color-input" data-idx="${idx}" value="${safeHex}" />
      </span>
      ${idx > 0 ? `<button type="button" class="pal-mini-btn pal-left" data-idx="${idx}" title="Move left">‹</button>` : ''}
      ${idx < pal.length - 1 ? `<button type="button" class="pal-mini-btn pal-right" data-idx="${idx}" title="Move right">›</button>` : ''}
      ${pal.length > 1 ? `<button type="button" class="pal-mini-btn pal-del" data-idx="${idx}" title="Remove">×</button>` : ''}
    </div>
  `;
  }).join('');

  // Direct color edit on any chip
  wrap.querySelectorAll('.pal-color-input').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      const i = Number(inp.dataset.idx);
      const val = e.target.value;
      state.chartPalette[i] = val;
      inp.parentElement.style.background = val;
      inp.parentElement.title = val;
      rerenderAllChartsPreview();
    });
  });

  // Left / Right move buttons (touch & keyboard friendly)
  wrap.querySelectorAll('.pal-left').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      if (i > 0) {
        [state.chartPalette[i - 1], state.chartPalette[i]] = [state.chartPalette[i], state.chartPalette[i - 1]];
        renderPaletteEditor();
        rerenderAllChartsPreview();
      }
    });
  });
  wrap.querySelectorAll('.pal-right').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      if (i < state.chartPalette.length - 1) {
        [state.chartPalette[i + 1], state.chartPalette[i]] = [state.chartPalette[i], state.chartPalette[i + 1]];
        renderPaletteEditor();
        rerenderAllChartsPreview();
      }
    });
  });

  // Delete color
  wrap.querySelectorAll('.pal-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.chartPalette.length <= 1) return;
      state.chartPalette.splice(Number(btn.dataset.idx), 1);
      renderPaletteEditor();
      rerenderAllChartsPreview();
    });
  });

  // Drag & Drop reordering
  let dragFrom = null;
  wrap.querySelectorAll('.pal-chip').forEach((chip) => {
    chip.addEventListener('dragstart', (e) => {
      dragFrom = Number(chip.dataset.idx);
      chip.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    chip.addEventListener('dragend', () => chip.classList.remove('dragging'));
    chip.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    chip.addEventListener('drop', (e) => {
      e.preventDefault();
      const to = Number(chip.dataset.idx);
      if (dragFrom == null || dragFrom === to) return;
      const [moved] = state.chartPalette.splice(dragFrom, 1);
      state.chartPalette.splice(to, 0, moved);
      dragFrom = null;
      renderPaletteEditor();
      rerenderAllChartsPreview();
    });
  });
}

function renderAccentSwatches() {
  $('accentSwatches').innerHTML = Object.entries(ACCENTS).map(([name, info]) => `
    <button type="button" class="color-btn ${state.selectedAccent === name ? 'active' : ''}"
      data-accent="${name}" style="background:${info.hex}" title="${name}"></button>
  `).join('');

  $('accentSwatches').querySelectorAll('.color-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyAccent(btn.dataset.accent);
      renderAccentSwatches();
      rerenderAllChartsPreview();
    });
  });
}

function renderSettingsData(data, net) {
  const rows = [
    ['Tailscale MagicDNS', net?.urls?.tailscaleDns],
    ['Tailscale IP', net?.urls?.tailscaleIp],
    ['Local LAN', net?.urls?.lan],
    ['Localhost', net?.urls?.local],
  ].filter(([, u]) => u);

  $('settingsMobileUrls').innerHTML = rows.map(([lbl, u]) => `
    <div class="url-row">
      <span class="url-label">${escHtml(lbl)}</span>
      <span class="url-val">${escHtml(u)}</span>
      <button type="button" data-copy="${escHtml(u)}">${escHtml(t('btn_copy'))}</button>
    </div>
  `).join('');

  const allSrcs = data.sources || [];
  const activeCnt = allSrcs.filter((s) => s.detected).length;
  const ratesLabel = (data.ratesLoadedFrom && data.ratesLoadedFrom !== 'fallback' && data.ratesCount > 0)
    ? `${data.ratesCount.toLocaleString()} rates`
    : 'Built-in rates';
  $('ratesMeta').textContent = `${activeCnt} / ${allSrcs.length} active · ${ratesLabel}`;

  const shown = state.sourceFilter === 'active' ? allSrcs.filter((s) => s.detected) : allSrcs;
  $('sourcesBody').innerHTML = shown.map((s) => `
    <tr>
      <td><span class="status-text ${s.detected ? 'ok' : ''}" style="${s.detected ? '' : 'color:var(--text-3)'}">${s.detected ? 'ACTIVE' : 'NONE'}</span></td>
      <td><strong>${escHtml(s.label)}</strong></td>
      <td class="num">${(s.event_count || 0).toLocaleString()}</td>
      <td style="color:var(--text-3);font-family:var(--mono);font-size:11.5px;">${escHtml(s.location)}</td>
    </tr>
  `).join('');
}

/* ---------- EVENT BINDINGS ---------- */
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

function safeLoadAll() {
  loadAll().catch((err) => {
    if (err.status !== 401) showToast('Error: ' + err.message);
  });
}

document.querySelectorAll('#rangeSeg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#rangeSeg button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.range = btn.dataset.range;
    $('customDates').classList.toggle('show', state.range === 'custom');
    if (state.range === '24h') { state.granularity = 'hour'; syncGran(); }
    else if (state.granularity === 'hour') { state.granularity = 'day'; syncGran(); }
    if (state.range !== 'custom') safeLoadAll();
  });
});

function syncGran() {
  document.querySelectorAll('#granSeg button').forEach((b) => b.classList.toggle('active', b.dataset.gran === state.granularity));
}
document.querySelectorAll('#granSeg button').forEach((btn) => btn.addEventListener('click', () => { state.granularity = btn.dataset.gran; syncGran(); safeLoadAll(); }));

document.querySelectorAll('[data-chart-style="token"] button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-chart-style="token"] button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.chartStyleToken = btn.dataset.style;
    if (state.overview) renderTokenView(state.overview);
  });
});

document.querySelectorAll('[data-chart-style="cost"] button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-chart-style="cost"] button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.chartStyleCost = btn.dataset.style;
    if (state.overview) renderCostView(state.overview, state.insights);
  });
});

$('btnApplyDates').addEventListener('click', () => { state.since = $('dateSince').value; state.until = $('dateUntil').value; safeLoadAll(); });
$('selProvider').addEventListener('change', (e) => { state.provider = e.target.value; safeLoadAll(); });
$('selModel').addEventListener('change', (e) => { state.model = e.target.value; safeLoadAll(); });

$('btnTheme').addEventListener('click', () => {
  const isLight = document.body.classList.toggle('light');
  localStorage.setItem('tp_theme', isLight ? 'light' : 'dark');
  $('btnTheme').textContent = isLight ? 'Dark' : 'Light';
  rerenderAllChartsPreview();
});
if (localStorage.getItem('tp_theme') === 'light') {
  document.body.classList.add('light');
  $('btnTheme').textContent = 'Dark';
}

// Delegated listeners for Limit View & Settings URL copy (bound once at init)
$('limitGroupsContainer').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const provider = btn.dataset.provider || '';
  const tab = btn.dataset.tab || null;
  if (action === 'toggle-connect') toggleConnectPanel(tab, provider || null);
  else if (action === 'refresh-limits') refreshLiveQuotas(false);
  else if (action === 'switch-connect-tab' && tab) switchConnectTab(tab);
  else if (action === 'select-api-prov' && provider) selectApiProvBtn(provider);
  else if (action === 'start-login' && provider) startProviderLogin(provider);
  else if (action === 'submit-code' && provider) submitProviderCode(provider);
  else if (action === 'save-api-conn') saveApiConnection();
  else if (action === 'save-custom-cap') saveCustomCapConnection();
  else if (action === 'remove-conn' && provider) removeProviderConnection(provider);
  else if (action === 'copy') copyToClipboard(btn.dataset.copy || '');
});

$('limitGroupsContainer').addEventListener('change', (e) => {
  if (e.target && e.target.id === 'selCustomCapTool') {
    onCustomToolSelectChange(e.target.value);
  }
});

$('settingsMobileUrls').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-copy]');
  if (!btn) return;
  copyToClipboard(btn.dataset.copy || '');
});

$('btnScan').addEventListener('click', async () => {
  const btn = $('btnScan');
  btn.disabled = true; btn.textContent = t('btn_scanning');
  try {
    const res = await api('/api/scan', { method: 'POST' });
    await loadAll();
    showToast(`+${res.newlyInserted || 0} (${res.durationMs || 0}ms)`);
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = t('btn_scan');
  }
});

$('btnExportCsv').addEventListener('click', async () => {
  try {
    const res = await fetch('/api/export?format=csv', { headers: getAuthHeaders() });
    if (res.status === 401) {
      openAuthModal();
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai-usage-daily.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  }
});

function closeModals(revert = true) {
  const settingsOpen = $('modalSettings').classList.contains('open');
  if (settingsOpen && revert && state.settingsSnapshot) {
    const snap = state.settingsSnapshot;
    state.settings.lang = snap.lang;
    state.selectedLang = snap.lang;
    state.settings.currency = snap.currency;
    state.selectedCurrency = snap.currency;
    state.selectedAccent = snap.accent;
    state.chartPalette = [...snap.chartPalette];
    syncSettingSegs();
    applyAccent(snap.accent);
    applyI18nStatic();
    rerenderAllChartsPreview();
  }
  if (settingsOpen) state.settingsSnapshot = null;
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.remove('open'));
}

$('btnCloseSettings').addEventListener('click', () => closeModals(true));
document.querySelectorAll('.modal-backdrop').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m) closeModals(true);
}));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModals(true);
});

function submitApiToken() {
  const tok = ($('inpApiToken')?.value || '').trim();
  if (!tok) return;
  try {
    sessionStorage.setItem('tp_api_token', tok);
  } catch {}
  $('modalAuth').classList.remove('open');
  loadAll().catch((err) => {
    if (err.status !== 401) showToast('Error: ' + err.message);
  });
}
$('btnSubmitApiToken').addEventListener('click', submitApiToken);
$('inpApiToken').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitApiToken();
  }
});
$('btnCancelAuth').addEventListener('click', () => {
  $('modalAuth').classList.remove('open');
});

$('btnAddPaletteColor').addEventListener('click', () => {
  $('hiddenNewColorPicker').click();
});
$('hiddenNewColorPicker').addEventListener('change', (e) => {
  if (state.chartPalette.length >= 16) return;
  state.chartPalette.push(e.target.value);
  renderPaletteEditor();
  rerenderAllChartsPreview();
});
$('btnResetPalette').addEventListener('click', () => {
  state.chartPalette = [...DEFAULT_CHART_PALETTE];
  renderPaletteEditor();
  rerenderAllChartsPreview();
});

function syncSettingSegs() {
  document.querySelectorAll('#segLang button').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.selectedLang));
  document.querySelectorAll('#segCurrency button').forEach((b) => b.classList.toggle('active', b.dataset.cur === state.selectedCurrency));
}

document.querySelectorAll('#segLang button').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedLang = btn.dataset.lang;
    state.settings.lang = state.selectedLang;
    syncSettingSegs();
    applyI18nStatic();
    rerenderAllChartsPreview();
  });
});

document.querySelectorAll('#segCurrency button').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedCurrency = btn.dataset.cur;
    state.settings.currency = state.selectedCurrency;
    syncSettingSegs();
    rerenderAllChartsPreview();
  });
});

document.querySelectorAll('#segSourceFilter button').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.sourceFilter = btn.dataset.sf;
    document.querySelectorAll('#segSourceFilter button').forEach((b) => b.classList.toggle('active', b.dataset.sf === state.sourceFilter));
    if (state.sources) renderSettingsData(state.sources, state.network);
  });
});

$('btnSettings').addEventListener('click', () => {
  const s = state.settings, l = s.limits || {};
  state.settingsSnapshot = {
    lang: s.lang || 'ja',
    accent: s.accent || 'blue',
    currency: s.currency || 'USD',
    chartPalette: parsePaletteStr(s.chartPalette),
  };
  state.selectedLang = state.settingsSnapshot.lang;
  state.selectedCurrency = state.settingsSnapshot.currency;
  syncSettingSegs();
  applyAccent(state.settingsSnapshot.accent);
  state.chartPalette = [...state.settingsSnapshot.chartPalette];
  renderAccentSwatches();
  renderPaletteEditor();
  $('setRate').value = s.usdToJpy || 155;
  $('setDailyCost').value = l.dailyCostUsd ?? 20;
  $('setWeeklyCost').value = l.weeklyCostUsd ?? 100;
  $('setMonthlyCost').value = l.monthlyCostUsd ?? 300;
  $('setWin5hM').value = Math.round((l.window5hTokens ?? 50_000_000) / 1e6);
  $('setWin7dM').value = Math.round((l.window7dTokens ?? 400_000_000) / 1e6);
  $('setScanSec').value = s.scanIntervalSec ?? 300;
  $('modalSettings').classList.add('open');
});

$('btnSaveSettings').addEventListener('click', async () => {
  const btn = $('btnSaveSettings');
  btn.disabled = true;
  const parseNonNeg = (id, def) => {
    const raw = ($(id)?.value || '').trim();
    if (raw === '') return def;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : def;
  };
  const parsePos = (id, def) => {
    const raw = ($(id)?.value || '').trim();
    if (raw === '') return def;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : def;
  };
  try {
    await api('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lang: state.selectedLang,
        accent: state.selectedAccent,
        chartPalette: state.chartPalette.join(','),
        currency: state.selectedCurrency,
        usdToJpy: parsePos('setRate', 155),
        scanIntervalSec: Math.round(parseNonNeg('setScanSec', 300)),
        limits: {
          dailyCostUsd: parseNonNeg('setDailyCost', 20),
          weeklyCostUsd: parseNonNeg('setWeeklyCost', 100),
          monthlyCostUsd: parseNonNeg('setMonthlyCost', 300),
          window5hTokens: parseNonNeg('setWin5hM', 50) * 1e6,
          window7dTokens: parseNonNeg('setWin7dM', 400) * 1e6,
        },
      }),
    });
    closeModals(false);
    await loadAll();
    showToast(t('saved_msg'));
  } catch (err) {
    if (err.status !== 401) showToast('Error: ' + err.message);
  } finally {
    btn.disabled = false;
  }
});

let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (!state.overview) return;
    if (state.view === 'token') renderTokenView(state.overview);
    else if (state.view === 'cost') renderCostView(state.overview, state.insights);
  }, 120);
});

loadAll().catch((err) => {
  if (err.status !== 401) showToast('Error: ' + err.message);
});
setInterval(() => loadAll().catch(() => {}), 300000);
