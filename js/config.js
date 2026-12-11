/**
 * Binance USDⓈ-M 5m Chart - Configuration & State
 */

var CONFIG = {
  restBase: 'https://fapi.binance.com',
  wsBase: 'wss://fstream.binance.com/market/ws',
  wsStreamBase: 'wss://fstream.binance.com/market/stream',
  wsPrivateBase: 'wss://fstream.binance.com/private/ws',
  wsTestnetBase: 'wss://stream.binancefuture.com/market/ws',
  wsTestnetStreamBase: 'wss://stream.binancefuture.com/market/stream',
  wsTestnetPrivateBase: 'wss://stream.binancefuture.com/private/ws',
  defaultSymbol: 'BTCUSDT',
  defaultInterval: '5m',
  intervals: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'],
  candleLimit: 500,
  defaultWatchlist: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', '1000PEPEUSDT', 'SUIUSDT', 'AVAXUSDT', 'LINKUSDT', 'NEARUSDT', 'ADAUSDT'
  ],
};

var state = {
  symbol: CONFIG.defaultSymbol,
  interval: (function () {
    try {
      const i = localStorage.getItem('cc_interval');
      if (CONFIG.intervals.includes(i)) return i;
    } catch (_) {}
    return CONFIG.defaultInterval;
  })(),
  interval2: (function () {
    try {
      const i2 = localStorage.getItem('cc_interval_2');
      if (CONFIG.intervals.includes(i2)) return i2;
      const i1 = localStorage.getItem('cc_interval') || CONFIG.defaultInterval;
      return i1 === '15m' ? '5m' : '15m';
    } catch (_) {}
    return '15m';
  })(),
  activePane: 0,
  tfTargetPane: 0,
  mobilePaneMode: (function () {
    try {
      const m = localStorage.getItem('cc_mobile_pane_mode');
      if (['auto', 'dual', 'single'].includes(m)) return m;
    } catch (_) {}
    return 'auto';
  })(),
  activeCategory: (function () {
    try {
      const s = localStorage.getItem('cc_active_category');
      if (['usdt', 'watchlist'].includes(s)) return s;
    } catch (_) {}
    return 'usdt';
  })(),
  chartStyle: (function () {
    try {
      const s = localStorage.getItem('cc_chart_style');
      if (['candles', 'line'].includes(s)) return s;
    } catch (_) {}
    return 'candles';
  })(),
  // Default visible candles saved by the user (0 = fit all loaded candles)
  visibleCandles: (function () {
    try {
      const v = parseInt(localStorage.getItem('cc_visible_candles'), 10);
      if (Number.isFinite(v) && v >= 0) return v;
    } catch (_) {}
    return 0;
  })(),
  watchlist: (function () {
    try {
      const w = JSON.parse(localStorage.getItem('cc_watchlist'));
      if (Array.isArray(w)) {
        // Drop stale entries from other quote assets (e.g. legacy USDC pairs)
        const usdtOnly = w.filter(s => typeof s === 'string' && s.endsWith('USDT'));
        if (usdtOnly.length > 0) return usdtOnly;
      }
    } catch (_) {}
    return [...CONFIG.defaultWatchlist];
  })(),
  distDisplayMode: (function () {
    try {
      const m = localStorage.getItem('cc_dist_mode');
      if (['both', 'percent', 'price'].includes(m)) return m;
    } catch (_) {}
    return 'both';
  })(),
  high24h: 0,
  low24h: 0,
  rawCandles: [],
  rawCandles2: [],
  symbolsMeta: {},
  allTickers: [],
  // Last closed 1h candle percent move per symbol: { BTCUSDT: 1.23, ... }
  h1Change: {},
  h1Bucket: 0,
  h1FetchedAt: 0,
  currentPrice: 0,
  currentCandleCloseTime: 0,
  currentCandleCloseTime2: 0,
  ws: null,
  wsReconnectTimer: null,
  wsWatchdogTimer: null,
  candleTimerInterval: null,
  statRefreshInterval: null,
  binanceApi: {
    key: (function () { try { return localStorage.getItem('cc_binance_key') || ''; } catch (_) { return ''; } })(),
    secret: (function () { try { return localStorage.getItem('cc_binance_secret') || ''; } catch (_) { return ''; } })(),
    env: (function () { try { return localStorage.getItem('cc_binance_env') || 'live'; } catch (_) { return 'live'; } })(),
    proxy: (function () { try { return localStorage.getItem('cc_binance_proxy') || ''; } catch (_) { return ''; } })(),
    serverOffset: 0,
    availBalance: null,
    totalBalance: null,
  },
  orderForm: {
    type: 'MARKET',
    leverage: 10,
    riskPct: 5,
  },
  aiAgent: {
    gatewayUrl: (function () {
      try {
        return localStorage.getItem('cc_huggingface_base') || 'https://router.huggingface.co/v1';
      } catch (_) {
        return 'https://router.huggingface.co/v1';
      }
    })(),
    apiKey: (function () {
      try {
        return localStorage.getItem('cc_huggingface_key') || '';
      } catch (_) {
        return '';
      }
    })(),
    model: (function () {
      try {
        return localStorage.getItem('cc_huggingface_model') || 'openai/gpt-oss-120b';
      } catch (_) {
        return 'openai/gpt-oss-120b';
      }
    })(),
    customPrompt: (function () {
      try {
        return localStorage.getItem('cc_huggingface_prompt') || '';
      } catch (_) {
        return '';
      }
    })(),
    lastResult: null,
    isAnalyzing: false,
    lastAction: 'auto',
    lastQuery: '',
    abortController: null,
  },
};

// DOM Cache
var dom = {
  chartPane0: document.getElementById('chart-pane-0'),
  chartPane1: document.getElementById('chart-pane-1'),
  chartContainer: document.getElementById('chart-container'),
  chartContainer2: document.getElementById('chart-container-2'),
  paneTfBtn0: document.getElementById('pane-tf-btn-0'),
  paneTfBtn1: document.getElementById('pane-tf-btn-1'),
  headSymbol: document.getElementById('head-symbol'),
  headCatTag: document.getElementById('head-cat-tag'),
  openMarketBtn: document.getElementById('open-market-btn'),
  prevChartBtn: document.getElementById('prev-chart-btn'),
  nextChartBtn: document.getElementById('next-chart-btn'),
  chartStyleBtn: document.getElementById('chart-style-btn'),
  statsRibbon: document.querySelector('.stats-ribbon'),
  appHeader: document.querySelector('.app-header'),
  chartViewport: document.querySelector('.chart-viewport'),
  bottomDock: document.querySelector('.bottom-dock'),
  btnMobileTools: document.getElementById('btn-mobile-tools'),
  btnToggleMobileStats: document.getElementById('btn-toggle-mobile-stats'),
  mobileToolsBackdrop: document.getElementById('mobile-tools-sheet-backdrop'),
  mobileToolsSheet: document.getElementById('mobile-tools-sheet'),
  mobileToolsClose: document.getElementById('mobile-tools-close'),
  btnMobilePaneMode: document.getElementById('btn-mobile-pane-mode'),
  mobilePaneModeSub: document.getElementById('mobile-pane-mode-sub'),
  mobilePaneModeBadge: document.getElementById('mobile-pane-mode-badge'),
  btnMobileStatsSheet: document.getElementById('btn-mobile-stats-sheet'),
  mobileStatsBadge: document.getElementById('mobile-stats-badge'),
  btnMobileToolAi: document.getElementById('btn-mobile-tool-ai'),
  btnMobileToolApi: document.getElementById('btn-mobile-tool-api'),
  btnMobileToolView: document.getElementById('btn-mobile-tool-view'),
  btnMobileToolRotate: document.getElementById('btn-mobile-tool-rotate'),
  candleTimer: document.getElementById('candle-timer'),
  livePrice: document.getElementById('live-price'),
  priceChange: document.getElementById('price-change'),
  statHigh: document.getElementById('stat-high'),
  statHighDist: document.getElementById('stat-high-dist'),
  statLow: document.getElementById('stat-low'),
  statLowDist: document.getElementById('stat-low-dist'),
  statTurnover: document.getElementById('stat-turnover'),
  statRangePos: document.getElementById('stat-range-pos'),
  statRangeDesc: document.getElementById('stat-range-desc'),
  rangeHud: document.getElementById('range-hud'),
  hudLowDist: document.getElementById('hud-low-dist'),
  hudHighDist: document.getElementById('hud-high-dist'),
  hudPosBadge: document.getElementById('hud-pos-badge'),
  hudFill: document.getElementById('hud-fill'),
  hudPin: document.getElementById('hud-pin'),
  col24hHigh: document.getElementById('col-24h-high'),
  col24hLow: document.getElementById('col-24h-low'),
  col24hRange: document.getElementById('col-24h-range'),
  wsStatus: document.getElementById('ws-status'),
  wsStatusText: document.getElementById('ws-status-text'),
  chartLoader: document.getElementById('chart-loader'),
  chartLoader2: document.getElementById('chart-loader-2'),
  chartWatermark: document.getElementById('chart-watermark'),
  chartWatermark2: document.getElementById('chart-watermark-2'),
  androidToast: document.getElementById('android-toast'),
  rotateBtn: document.getElementById('rotate-btn'),
  fitBtn: document.getElementById('fit-btn'),
  viewSheetBackdrop: document.getElementById('view-sheet-backdrop'),
  viewSheetClose: document.getElementById('view-sheet-close'),
  viewSheetCancel: document.getElementById('view-sheet-cancel'),
  viewSheetApply: document.getElementById('view-sheet-apply'),
  viewCandlesInput: document.getElementById('view-candles-input'),
  viewPresetRow: document.getElementById('view-preset-row'),
  // Dock buttons
  dockMarketBtn: document.getElementById('dock-market-btn'),
  dockTfBtn: document.getElementById('dock-tf-btn'),
  dockTfBadge: document.getElementById('dock-tf-badge'),
  dockTfLabel: document.getElementById('dock-tf-label'),
  dockPositionsBtn: document.getElementById('dock-positions-btn'),
  dockPosBadge: document.getElementById('dock-pos-badge'),
  // Sheets
  tfSheetBackdrop: document.getElementById('tf-sheet-backdrop'),
  tfSheetClose: document.getElementById('tf-sheet-close'),
  tfPaneTabs: document.getElementById('tf-pane-tabs'),
  tfPaneTab0: document.getElementById('tf-pane-tab-0'),
  tfPaneTab1: document.getElementById('tf-pane-tab-1'),
  tfSheetCurrentBadge: document.getElementById('tf-sheet-current-badge'),
  tfSheetBody: document.getElementById('tf-sheet-body'),
  marketBackdrop: document.getElementById('market-sheet-backdrop'),
  marketCloseBtn: document.getElementById('market-sheet-close'),
  coinSearchInput: document.getElementById('coin-search-input'),
  pairInputForm: document.getElementById('pair-input-form'),
  pairGoBtn: document.getElementById('pair-go-btn'),
  sheetCoinList: document.getElementById('sheet-coin-list'),
  coinRankOverlay: document.getElementById('coin-rank-overlay'),
  coinRankText: document.getElementById('coin-rank-text'),
  coinRankSub: document.getElementById('coin-rank-sub'),
  // Legend
  legOpen: document.getElementById('leg-open'),
  legHigh: document.getElementById('leg-high'),
  legLow: document.getElementById('leg-low'),
  legClose: document.getElementById('leg-close'),
  legChange: document.getElementById('leg-change'),
  legVol: document.getElementById('leg-vol'),
  legOpen2: document.getElementById('leg-open-2'),
  legHigh2: document.getElementById('leg-high-2'),
  legLow2: document.getElementById('leg-low-2'),
  legClose2: document.getElementById('leg-close-2'),
  legChange2: document.getElementById('leg-change-2'),
  legVol2: document.getElementById('leg-vol-2'),
  // Position Tool Toolbar & Controls
  chartPosToolbar: document.getElementById('chart-pos-toolbar'),
  btnPosLong: document.getElementById('btn-pos-long'),
  btnPosShort: document.getElementById('btn-pos-short'),
  btnPosAi: document.getElementById('btn-pos-ai'),
  btnAiAgentHeader: document.getElementById('btn-ai-agent-header'),
  posHudActive: document.getElementById('pos-hud-active'),
  posHudTag: document.getElementById('pos-hud-tag'),
  posHudRr: document.getElementById('pos-hud-rr'),
  btnPosEdit: document.getElementById('btn-pos-edit'),
  btnPosClose: document.getElementById('btn-pos-close'),
  posHudLiveOpen: document.getElementById('pos-hud-live-open'),
  posLivePill: document.getElementById('pos-live-pill'),
  posLivePnl: document.getElementById('pos-live-pnl'),
  posLiveTpsl: document.getElementById('pos-live-tpsl'),
  // Position SVG Overlay & Shapes
  tvPositionOverlay: document.getElementById('tv-position-overlay'),
  paneClipRect: document.getElementById('pane-clip-rect'),
  tvPosGroup: document.getElementById('tv-pos-group'),
  tvTargetBox: document.getElementById('tv-target-box'),
  tvStopBox: document.getElementById('tv-stop-box'),
  tvTpLine: document.getElementById('tv-tp-line'),
  tvEntryLine: document.getElementById('tv-entry-line'),
  tvSlLine: document.getElementById('tv-sl-line'),
  tvLeftLine: document.getElementById('tv-left-line'),
  tvRightLine: document.getElementById('tv-right-line'),
  tvTpHit: document.getElementById('tv-tp-hit'),
  tvSlHit: document.getElementById('tv-sl-hit'),
  tvEntryHit: document.getElementById('tv-entry-hit'),
  tvRightHit: document.getElementById('tv-right-hit'),
  tvLeftHit: document.getElementById('tv-left-hit'),
  // Drag Handles
  tvHandleTpGroup: document.getElementById('tv-handle-tp-group'),
  tvHandleSlGroup: document.getElementById('tv-handle-sl-group'),
  tvHandleEntryGroup: document.getElementById('tv-handle-entry-group'),
  tvHandleWidthGroup: document.getElementById('tv-handle-width-group'),
  // Cards & Text Badges
  // Badges & Labels
  tvInfoTarget: document.getElementById('tv-info-target'),
  tvBgTarget: document.getElementById('tv-bg-target'),
  tvTxtTargetStats: document.getElementById('tv-txt-target-stats'),
  tvInfoStop: document.getElementById('tv-info-stop'),
  tvBgStop: document.getElementById('tv-bg-stop'),
  tvTxtStopStats: document.getElementById('tv-txt-stop-stats'),
  tvInfoRr: document.getElementById('tv-info-rr'),
  tvBgRr: document.getElementById('tv-bg-rr'),
  tvTxtRrLabel: document.getElementById('tv-txt-rr-label'),
  tvInfoEntry: document.getElementById('tv-info-entry'),
  tvBgEntry: document.getElementById('tv-bg-entry'),
  tvTxtEntryLabel: document.getElementById('tv-txt-entry-label'),
  // Position Settings Sheet
  posBackdrop: document.getElementById('pos-sheet-backdrop'),
  posSheetClose: document.getElementById('pos-sheet-close'),
  posSheetTitle: document.getElementById('pos-sheet-title'),
  posPillLong: document.getElementById('pos-pill-long'),
  posPillShort: document.getElementById('pos-pill-short'),
  posInEntry: document.getElementById('pos-in-entry'),
  posInTp: document.getElementById('pos-in-tp'),
  posInTpPct: document.getElementById('pos-in-tppct'),
  posInSl: document.getElementById('pos-in-sl'),
  posInSlPct: document.getElementById('pos-in-slpct'),
  posSheetRr: document.getElementById('pos-sheet-rr'),
  posSheetDelete: document.getElementById('pos-sheet-delete'),
  posSheetApply: document.getElementById('pos-sheet-apply'),
  posSheetCancel: document.getElementById('pos-sheet-cancel'),
  btnPosExchange: document.getElementById('btn-pos-exchange'),
  posExchangeEnvTag: document.getElementById('pos-exchange-env-tag'),
  btnPosApiCfg: document.getElementById('btn-pos-api-cfg'),
  btnPosHudTrade: document.getElementById('btn-pos-hud-trade'),
  btnApiSettings: document.getElementById('btn-api-settings'),

  // Order Confirmation Sheet
  posConfirmBackdrop: document.getElementById('pos-confirm-backdrop'),
  posConfirmClose: document.getElementById('pos-confirm-close'),
  posConfirmSheet: document.getElementById('pos-confirm-sheet'),
  posConfirmBody: document.getElementById('pos-confirm-body'),
  confirmEnvBadge: document.getElementById('confirm-env-badge'),
  confirmEnvText: document.getElementById('confirm-env-text'),
  confirmMarginModeTag: document.getElementById('confirm-margin-mode-tag'),
  confirmTypeTag: document.getElementById('confirm-type-tag'),
  confirmSym: document.getElementById('confirm-sym'),
  confirmCurrPrice: document.getElementById('confirm-curr-price'),
  btnOrderTypeMarket: document.getElementById('btn-ordertype-market'),
  confirmRiskSubtext: document.getElementById('confirm-risk-subtext'),
  confirmAvailBal: document.getElementById('confirm-avail-bal'),
  confirmSizeUsdt: document.getElementById('confirm-size-usdt'),
  confirmSizeEquiv: document.getElementById('confirm-size-equiv'),
  confirmMarginCostLbl: document.getElementById('confirm-margin-cost-lbl'),
  confirmSlDistLbl: document.getElementById('confirm-sl-dist-lbl'),
  confirmLeverageVal: document.getElementById('confirm-leverage-val'),
  confirmPlanEntry: document.getElementById('confirm-plan-entry'),
  confirmPlanTp: document.getElementById('confirm-plan-tp'),
  confirmPlanSl: document.getElementById('confirm-plan-sl'),
  confirmPlanRr: document.getElementById('confirm-plan-rr'),
  confirmPlanNotional: document.getElementById('confirm-plan-notional'),
  confirmPlanMargin: document.getElementById('confirm-plan-margin'),
  confirmEstProfit: document.getElementById('confirm-est-profit'),
  confirmEstLoss: document.getElementById('confirm-est-loss'),
  confirmErrorBanner: document.getElementById('confirm-error-banner'),
  btnConfirmCancel: document.getElementById('btn-confirm-cancel'),
  btnConfirmSubmit: document.getElementById('btn-confirm-submit'),
  submitSpinner: document.getElementById('submit-spinner'),
  btnConfirmSubmitText: document.getElementById('btn-confirm-submit-text'),

  // Binance API Modal
  apiSheetBackdrop: document.getElementById('api-sheet-backdrop'),
  apiSheetClose: document.getElementById('api-sheet-close'),
  btnEnvLive: document.getElementById('btn-env-live'),
  btnEnvTestnet: document.getElementById('btn-env-testnet'),
  apiEnvHint: document.getElementById('api-env-hint'),
  apiKeyInput: document.getElementById('api-key-input'),
  apiSecretInput: document.getElementById('api-secret-input'),
  btnToggleKeyVis: document.getElementById('btn-toggle-key-vis'),
  btnToggleSecVis: document.getElementById('btn-toggle-sec-vis'),
  apiProxyInput: document.getElementById('api-proxy-input'),
  apiTestResult: document.getElementById('api-test-result'),
  btnApiClear: document.getElementById('btn-api-clear'),
  btnApiTest: document.getElementById('btn-api-test'),
  btnApiSave: document.getElementById('btn-api-save'),

  // Binance Open Positions & Account Balance Sheet
  posListBackdrop: document.getElementById('pos-list-backdrop'),
  posListSheet: document.getElementById('pos-list-sheet'),
  posListClose: document.getElementById('pos-list-close'),
  posListEnvTag: document.getElementById('pos-list-env-tag'),
  posLiveDot: document.getElementById('pos-live-dot'),
  posRealtimeBadge: document.getElementById('pos-realtime-badge'),
  posEnvLabel: document.getElementById('pos-env-label'),
  btnRefreshPositions: document.getElementById('btn-refresh-positions'),
  balTotalWallet: document.getElementById('bal-total-wallet'),
  balUnit: document.getElementById('bal-unit'),
  balUnrealizedPnl: document.getElementById('bal-unrealized-pnl'),
  balMarginTotal: document.getElementById('bal-margin-total'),
  balAvailable: document.getElementById('bal-available'),
  posSecCount: document.getElementById('pos-sec-count'),
  openPositionsContainer: document.getElementById('open-positions-container'),

  // Hugging Face AI Agent Sheet & Components
  aiBackdrop: document.getElementById('ai-sheet-backdrop'),
  aiSheet: document.getElementById('ai-sheet'),
  aiSheetClose: document.getElementById('ai-sheet-close'),
  btnToggleAiConfig: document.getElementById('btn-toggle-ai-config'),
  aiConfigCard: document.getElementById('ai-config-card'),
  aiContextTimeframe: document.getElementById('ai-context-timeframe'),
  aiContextSymbol: document.getElementById('ai-context-symbol'),
  aiContextCandles: document.getElementById('ai-context-candles'),
  aiGatewayBaseInput: document.getElementById('ai-gateway-base-input'),
  aiKeyInput: document.getElementById('ai-key-input'),
  btnToggleAiKeyVis: document.getElementById('btn-toggle-ai-key-vis'),
  aiModelInput: document.getElementById('ai-model-input'),
  btnSaveAiConfig: document.getElementById('btn-save-ai-config'),
  aiGatewayStatusDot: document.getElementById('ai-gateway-status-dot'),
  aiGatewayStatusText: document.getElementById('ai-gateway-status-text'),
  aiModelCurrentBadge: document.getElementById('ai-model-current-badge'),
  btnAiLong: document.getElementById('btn-ai-long'),
  btnAiShort: document.getElementById('btn-ai-short'),
  btnAiAuto: document.getElementById('btn-ai-auto'),
  aiPromptInput: document.getElementById('ai-prompt-input'),
  btnAiRunCustom: document.getElementById('btn-ai-run-custom'),
  aiLoadingCard: document.getElementById('ai-loading-card'),
  aiLoadingText: document.getElementById('ai-loading-text'),
  aiLoadingSubtext: document.getElementById('ai-loading-subtext'),
  aiResultCard: document.getElementById('ai-result-card'),
  aiSignalBadge: document.getElementById('ai-signal-badge'),
  aiConfBadge: document.getElementById('ai-conf-badge'),
  aiResEntry: document.getElementById('ai-res-entry'),
  aiResTp: document.getElementById('ai-res-tp'),
  aiResTpPct: document.getElementById('ai-res-tp-pct'),
  aiResSl: document.getElementById('ai-res-sl'),
  aiResSlPct: document.getElementById('ai-res-sl-pct'),
  aiResRr: document.getElementById('ai-res-rr'),
  aiRationaleTitle: document.getElementById('ai-rationale-title'),
  aiRationaleText: document.getElementById('ai-rationale-text'),
  aiInvalidationText: document.getElementById('ai-invalidation-text'),
  btnAiDrawChart: document.getElementById('btn-ai-draw-chart'),
  btnAiExecuteOrder: document.getElementById('btn-ai-execute-order'),
  btnTestAiConfig: document.getElementById('btn-test-ai-config'),
  btnClearAiConfig: document.getElementById('btn-clear-ai-config'),
  aiSheetTestResult: document.getElementById('ai-sheet-test-result'),
  aiErrorCard: document.getElementById('ai-error-card'),
  aiErrorTitle: document.getElementById('ai-error-title'),
  aiErrorMsg: document.getElementById('ai-error-msg'),
  btnAiRetry: document.getElementById('btn-ai-retry'),
  btnAiErrorSettings: document.getElementById('btn-ai-error-settings'),
  btnAiCancel: document.getElementById('btn-ai-cancel'),
  aiResultMeta: document.getElementById('ai-result-meta'),

  // Unified API Sheet Tabs & Hugging Face Modal Elements
  tabBtnBinance: document.getElementById('tab-btn-binance'),
  tabBtnHuggingFace: document.getElementById('tab-btn-huggingface'),
  panelApiBinance: document.getElementById('panel-api-binance'),
  panelApiHuggingFace: document.getElementById('panel-api-huggingface'),
  huggingfaceModalBaseInput: document.getElementById('huggingface-modal-base-input'),
  huggingfaceModalKeyInput: document.getElementById('huggingface-modal-key-input'),
  btnToggleHuggingFaceModalVis: document.getElementById('btn-toggle-huggingface-modal-vis'),
  huggingfaceModalModelInput: document.getElementById('huggingface-modal-model-input'),
  huggingfaceModalTestResult: document.getElementById('huggingface-modal-test-result'),
  btnHuggingFaceModalClear: document.getElementById('btn-huggingface-modal-clear'),
  btnHuggingFaceModalTest: document.getElementById('btn-huggingface-modal-test'),
  btnHuggingFaceModalSave: document.getElementById('btn-huggingface-modal-save'),
};


// Expose configuration and state globally
window.CONFIG = CONFIG;
window.state = state;
window.dom = dom;
