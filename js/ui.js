/**
 * Market Data, WebSockets, Navigation, Sheets, and UI State Management
 */

// Cached DOM NodeLists & lookup helpers
const cachedSheetTabBtns = document.querySelectorAll('.sheet-tab-btn');
const cachedTfCards = document.querySelectorAll('.tf-card');
const cachedSheetBackdrops = document.querySelectorAll('.sheet-backdrop');

const EXCHANGE_INFO_CACHE_KEY = 'cc_symbols_meta_v1';
const EXCHANGE_INFO_TTL_MS = 6 * 60 * 60 * 1000;
const HOURLY_CACHE_KEY = 'cc_h1_cache_v1';
const CHART_CACHE_MAX_ENTRIES = 30;

let sortedTickersCache = null;
let sortedSymbolsCache = null;
let sheetCoinsDirty = true;
const inFlightKlineRequests = new Map();

function invalidateHourlySortCache() {
  sortedTickersCache = null;
  sortedSymbolsCache = null;
}

function hydrateExchangeInfoCache() {
  try {
    const raw = localStorage.getItem(EXCHANGE_INFO_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.meta || !parsed.ts) return false;
    if (Date.now() - parsed.ts > 24 * 60 * 60 * 1000) return false;
    state.symbolsMeta = parsed.meta;
    state.symbolsMetaFetchedAt = parsed.ts;
    return Object.keys(parsed.meta).length > 0;
  } catch (_) {
    return false;
  }
}

// Binance USD-M API
async function loadExchangeInfo(force = false) {
  if (!force && state.symbolsMetaFetchedAt && (Date.now() - state.symbolsMetaFetchedAt) < EXCHANGE_INFO_TTL_MS && Object.keys(state.symbolsMeta).length > 0) {
    return;
  }
  try {
    const prevSymMeta = state.symbolsMeta[state.symbol];
    const prevPrec = prevSymMeta ? prevSymMeta.pricePrecision : undefined;
    const prevTick = prevSymMeta ? prevSymMeta.tickSize : undefined;

    const res = await fetch(`${CONFIG.restBase}/fapi/v1/exchangeInfo`);
    const data = await res.json();
    const nextMeta = {};
    if (data && Array.isArray(data.symbols)) {
      for (let i = 0; i < data.symbols.length; i++) {
        const s = data.symbols[i];
        if (s.quoteAsset === 'USDT' && s.status === 'TRADING') {
          const filters = s.filters || [];
          let pf = null, lf = null, nf = null;
          for (let j = 0; j < filters.length; j++) {
            const f = filters[j];
            if (f.filterType === 'PRICE_FILTER') pf = f;
            else if (f.filterType === 'LOT_SIZE') lf = f;
            else if (f.filterType === 'MIN_NOTIONAL') nf = f;
          }
          nextMeta[s.symbol] = {
            pricePrecision: s.pricePrecision,
            quantityPrecision: s.quantityPrecision,
            tickSize: pf ? pf.tickSize : '0.01',
            stepSize: lf ? lf.stepSize : '0.001',
            minQty: lf ? lf.minQty : '0.001',
            minNotional: nf ? parseFloat(nf.notional || '5.0') : 5.0,
            baseAsset: s.baseAsset,
          };
        }
      }
      state.symbolsMeta = nextMeta;
      state.symbolsMetaFetchedAt = Date.now();
      try {
        localStorage.setItem(EXCHANGE_INFO_CACHE_KEY, JSON.stringify({ ts: state.symbolsMetaFetchedAt, meta: nextMeta }));
      } catch (_) {}

      const curSymMeta = nextMeta[state.symbol];
      if (curSymMeta && (curSymMeta.pricePrecision !== prevPrec || curSymMeta.tickSize !== prevTick)) {
        if (typeof chartPanes !== 'undefined' && chartPanes[0] && chartPanes[0].rawCandles.length > 0) {
          renderChartData();
        }
        updateStatsRibbon();
      }
    }
  } catch (e) {
    console.warn('exchangeInfo fallback:', e);
  }
}

async function load24hTickers() {
  try {
    const res = await fetch(`${CONFIG.restBase}/fapi/v1/ticker/24hr`);
    const list = await res.json();
    if (Array.isArray(list)) {
      const filtered = [];
      const tickerMap = new Map();
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (t.symbol && t.symbol.endsWith('USDT') && /^[A-Z0-9]+$/.test(t.symbol)) {
          filtered.push(t);
          tickerMap.set(t.symbol, t);
        }
      }
      filtered.sort((a, b) => (a.symbol < b.symbol ? -1 : (a.symbol > b.symbol ? 1 : 0)));
      state.allTickers = filtered;
      state.tickerMap = tickerMap;
      invalidateHourlySortCache();

      if (dom.marketBackdrop && dom.marketBackdrop.classList.contains('open')) {
        renderSheetCoins();
      } else {
        sheetCoinsDirty = true;
      }
      renderQuickSwitcher();
      updateStatsRibbon();
      if (!state.deferHourlyChanges) {
        loadHourlyChanges();
      }
    }
  } catch (e) {
    console.error('24hr ticker error:', e);
  }
}

// --- 1h candle move ranking ---
// For each symbol, read the last CLOSED 1h candle and compute its percent change
// (close vs open). The symbol list is then sorted by absolute value, biggest first.
let h1ChangesInFlight = false;
let h1RankDone = 0;
let h1RankTotal = 0;
let h1ProgressTimer = null;

// Full-sheet loading state shown while the list is being sorted.
// It covers the sheet body, so no row can be tapped mid-sort.
function showHourlyRankOverlay(show) {
  if (!dom.coinRankOverlay) return;
  dom.coinRankOverlay.classList.toggle('show', !!show);
  if (show) updateHourlyRankProgress();
}

function syncHourlyRankOverlay() {
  if (!dom.coinRankOverlay) return;
  dom.coinRankOverlay.classList.toggle('show', h1ChangesInFlight);
  if (h1ChangesInFlight) updateHourlyRankProgress();
}

function updateHourlyRankProgress() {
  if (!dom.coinRankSub) return;
  if (!dom.marketBackdrop || !dom.marketBackdrop.classList.contains('open')) return;
  if (h1ProgressTimer) return;
  h1ProgressTimer = setTimeout(() => {
    h1ProgressTimer = null;
    if (h1RankTotal > 0 && dom.marketBackdrop && dom.marketBackdrop.classList.contains('open')) {
      dom.coinRankSub.textContent = `${h1RankDone} / ${h1RankTotal} pairs ranked`;
    }
  }, 400);
}

function getServerNow() {
  return Date.now() + (state.binanceApi.serverOffset || 0);
}

function hydrateHourlyCache() {
  try {
    const raw = localStorage.getItem(HOURLY_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const currentBucket = Math.floor(getServerNow() / 3600000);
    if (!parsed || parsed.bucket !== currentBucket || !parsed.data || typeof parsed.data !== 'object') {
      return false;
    }
    state.h1Change = parsed.data;
    state.h1Bucket = parsed.bucket;
    state.h1Complete = !!parsed.complete;
    state.h1FetchedAt = Date.now();
    invalidateHourlySortCache();
    return Object.keys(parsed.data).length > 0;
  } catch (_) {
    return false;
  }
}

function sortByHourlyMove(list) {
  const map = state.h1Change || {};
  const moveOf = (item) => {
    const sym = typeof item === 'string' ? item : (item && item.symbol);
    const v = map[sym];
    return Number.isFinite(v) ? Math.abs(v) : -1;
  };
  // Stable sort: symbols without data keep their previous order at the bottom
  return [...list].sort((a, b) => moveOf(b) - moveOf(a));
}

function getSortedTickers() {
  if (!sortedTickersCache) {
    sortedTickersCache = sortByHourlyMove(state.allTickers || []);
  }
  return sortedTickersCache;
}

async function fetchHourlyMove(symbol) {
  try {
    const url = `${CONFIG.restBase}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&limit=3`;
    const res = await fetch(url);
    if (res.status === 429 || res.status === 418) return 'RATE_LIMITED';
    if (!res.ok) return null;
    const raw = await res.json();
    if (!Array.isArray(raw) || raw.length === 0) return null;

    const now = getServerNow();
    let lastClosed = null;
    let lastAny = null;
    for (let i = 0; i < raw.length; i++) {
      const k = raw[i];
      const open = parseFloat(k[1]);
      const close = parseFloat(k[4]);
      const closeTime = k[6];
      if (open > 0 && close > 0) {
        const c = { open, close, closeTime };
        lastAny = c;
        if (closeTime <= now) lastClosed = c;
      }
    }
    const last = lastClosed || lastAny;
    if (!last) return null;
    return ((last.close - last.open) / last.open) * 100;
  } catch (_) {
    return null;
  }
}

async function loadHourlyChanges() {
  const tickers = state.allTickers || [];
  if (tickers.length === 0) return;

  // The last closed 1h candle is immutable for the entire hour bucket.
  // Once fetched for the current hour, do not re-fetch until the next hour.
  const bucket = Math.floor(getServerNow() / 3600000);
  if (state.h1Bucket === bucket && state.h1Complete) return;
  if (state.h1Bucket === bucket && (Date.now() - state.h1FetchedAt) < 60000) return;
  if (h1ChangesInFlight) return;

  const symbols = new Array(tickers.length);
  for (let i = 0; i < tickers.length; i++) symbols[i] = tickers[i].symbol;

  h1ChangesInFlight = true;
  h1RankDone = 0;
  h1RankTotal = symbols.length;
  const results = (state.h1Bucket === bucket && state.h1Change) ? { ...state.h1Change } : {};
  let rateLimited = false;
  showHourlyRankOverlay(true);

  // Fetch with bounded concurrency so REST pool stays healthy for interactive chart requests
  const fetchBatch = async (symList, laneCount) => {
    let cursor = 0;
    const worker = async () => {
      while (cursor < symList.length && !rateLimited) {
        const sym = symList[cursor++];
        if (results[sym] !== undefined) {
          h1RankDone++;
          continue;
        }
        const pct = await fetchHourlyMove(sym);
        if (pct === 'RATE_LIMITED') {
          rateLimited = true;
          break;
        }
        if (pct !== null && Number.isFinite(pct)) {
          results[sym] = pct;
          h1RankDone++;
          updateHourlyRankProgress();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(laneCount, symList.length) }, worker));
  };

  try {
    await fetchBatch(symbols, 6);
    if (!rateLimited) {
      const missing = symbols.filter(s => results[s] === undefined);
      if (missing.length > 0 && missing.length < symbols.length) {
        await fetchBatch(missing, 3);
      }
    }
    state.h1Change = results;
    state.h1Bucket = bucket;
    state.h1FetchedAt = Date.now();
    state.h1Complete = !rateLimited;
    invalidateHourlySortCache();
    try {
      localStorage.setItem(HOURLY_CACHE_KEY, JSON.stringify({
        bucket,
        complete: state.h1Complete,
        data: results,
      }));
    } catch (_) {}
  } catch (e) {
    console.warn('Hourly move fetch error:', e);
  } finally {
    h1ChangesInFlight = false;
    if (h1ProgressTimer) {
      clearTimeout(h1ProgressTimer);
      h1ProgressTimer = null;
    }
  }

  if (dom.marketBackdrop && dom.marketBackdrop.classList.contains('open')) {
    renderSheetCoins();
  } else {
    sheetCoinsDirty = true;
  }
  if (dom.coinRankSub && h1RankTotal > 0) {
    dom.coinRankSub.textContent = `${h1RankDone} / ${h1RankTotal} pairs ranked`;
  }
  showHourlyRankOverlay(false);
}

// 24h Price Lines on Chart

// Distance from 24h High & Low Calculator & Renderer
let lastHighLowRenderKey = '';
function updateHighLowDistances() {
  const cur = state.currentPrice;
  const high = state.high24h;
  const low = state.low24h;

  if (!cur || !high || !low || high <= 0 || low <= 0) {
    if (lastHighLowRenderKey === 'empty') return;
    lastHighLowRenderKey = 'empty';
    if (dom.statHighDist) dom.statHighDist.textContent = '--';
    if (dom.statLowDist) dom.statLowDist.textContent = '--';
    if (dom.statRangePos) dom.statRangePos.textContent = '--';
    if (dom.statRangeDesc) dom.statRangeDesc.textContent = '--';
    if (dom.hudLowDist) dom.hudLowDist.textContent = 'L: --';
    if (dom.hudHighDist) dom.hudHighDist.textContent = 'H: --';
    if (dom.hudPosBadge) dom.hudPosBadge.textContent = '--%';
    if (dom.hudFill) dom.hudFill.style.width = '50%';
    if (dom.hudPin) dom.hudPin.style.left = '50%';
    return;
  }

  const mode = state.distDisplayMode || 'both'; // 'both' | 'percent' | 'price'
  const renderKey = `${state.symbol}|${cur}|${high}|${low}|${mode}`;
  if (lastHighLowRenderKey === renderKey) return;
  lastHighLowRenderKey = renderKey;

  // Dynamic boundaries in case live price breaks 24h boundaries
  const effectiveHigh = Math.max(high, cur);
  const effectiveLow = Math.min(low, cur);

  // Distance to 24h High (cur - effectiveHigh <= 0)
  const highDiff = effectiveHigh - cur; // >= 0
  const highPct = effectiveHigh > 0 ? ((-highDiff / effectiveHigh) * 100) : 0;

  // Distance from 24h Low (cur - effectiveLow >= 0)
  const lowDiff = cur - effectiveLow; // >= 0
  const lowPct = effectiveLow > 0 ? ((lowDiff / effectiveLow) * 100) : 0;

  // Position in 24h range (0% at low, 100% at high)
  const rangeSpan = effectiveHigh - effectiveLow;
  const posPct = rangeSpan > 0 ? Math.min(100, Math.max(0, ((cur - effectiveLow) / rangeSpan) * 100)) : 50;

  // Qualitative range position description
  let posDesc = 'Mid Range';
  if (posPct >= 88) posDesc = 'At 24h High';
  else if (posPct >= 65) posDesc = 'Near High';
  else if (posPct <= 12) posDesc = 'At 24h Low';
  else if (posPct <= 35) posDesc = 'Near Low';
  else if (posPct > 50) posDesc = 'Upper Half';
  else if (posPct < 50) posDesc = 'Lower Half';

  // Secondary Stat Columns
  const formattedHighDiff = formatPrice(highDiff);
  const formattedLowDiff = formatPrice(lowDiff);

  if (dom.statHighDist) {
    if (highDiff === 0) {
      dom.statHighDist.textContent = '0.00% (At High)';
    } else if (mode === 'percent') {
      dom.statHighDist.textContent = `${highPct.toFixed(2)}% to High`;
    } else if (mode === 'price') {
      dom.statHighDist.textContent = `-${formattedHighDiff}`;
    } else {
      dom.statHighDist.textContent = `${highPct.toFixed(2)}% (-${formattedHighDiff})`;
    }
  }

  if (dom.statLowDist) {
    if (lowDiff === 0) {
      dom.statLowDist.textContent = '0.00% (At Low)';
    } else if (mode === 'percent') {
      dom.statLowDist.textContent = `+${lowPct.toFixed(2)}% from Low`;
    } else if (mode === 'price') {
      dom.statLowDist.textContent = `+${formattedLowDiff}`;
    } else {
      dom.statLowDist.textContent = `+${lowPct.toFixed(2)}% (+${formattedLowDiff})`;
    }
  }

  if (dom.statRangePos) {
    dom.statRangePos.textContent = `${posPct.toFixed(1)}%`;
  }
  if (dom.statRangeDesc) {
    dom.statRangeDesc.textContent = posDesc;
  }

  // HUD / Mini Range Meter
  if (dom.hudLowDist) {
    dom.hudLowDist.textContent = mode === 'price' ? `L +${formatVol(lowDiff)}` : `L +${lowPct.toFixed(1)}%`;
  }
  if (dom.hudHighDist) {
    dom.hudHighDist.textContent = mode === 'price' ? `H -${formatVol(highDiff)}` : `H ${highPct.toFixed(1)}%`;
  }
  if (dom.hudPosBadge) {
    dom.hudPosBadge.textContent = `${Math.round(posPct)}%`;
  }
  const posPctCss = `${posPct.toFixed(1)}%`;
  if (dom.hudFill && dom.hudFill._lastW !== posPctCss) {
    dom.hudFill.style.width = posPctCss;
    dom.hudFill._lastW = posPctCss;
  }
  if (dom.hudPin && dom.hudPin._lastL !== posPctCss) {
    dom.hudPin.style.left = posPctCss;
    dom.hudPin._lastL = posPctCss;
  }
}

function cycleDistMode() {
  haptic(15);
  if (state.distDisplayMode === 'both') {
    state.distDisplayMode = 'percent';
  } else if (state.distDisplayMode === 'percent') {
    state.distDisplayMode = 'price';
  } else {
    state.distDisplayMode = 'both';
  }
  try {
    localStorage.setItem('cc_dist_mode', state.distDisplayMode);
  } catch (_) {}
  const labels = {
    both: 'Distance: Percentage & Dollar Difference',
    percent: 'Distance: Percentage Only (%)',
    price: 'Distance: Dollar Amount Difference ($)',
  };
  showToast(labels[state.distDisplayMode]);
  updateHighLowDistances();
}

function updateStatsRibbon() {
  const t = state.tickerMap ? state.tickerMap.get(state.symbol) : state.allTickers.find(x => x.symbol === state.symbol);
  if (!t) return;

  state.high24h = parseFloat(t.highPrice);
  state.low24h = parseFloat(t.lowPrice);

  const p = parseFloat(t.lastPrice);
  updateLivePrice(p);

  const chg = parseFloat(t.priceChangePercent);
  const isBull = chg >= 0;
  dom.priceChange.textContent = `${isBull ? '+' : ''}${chg.toFixed(2)}%`;
  dom.priceChange.className = `change-badge ${isBull ? 'bull' : 'bear'}`;

  dom.statHigh.textContent = formatPrice(t.highPrice);
  dom.statLow.textContent = formatPrice(t.lowPrice);
  dom.statTurnover.textContent = `$${formatVol(t.quoteVolume)}`;

  updateHighLowDistances();
}

let lastLivePriceFormatted = '';
function updateLivePrice(newPrice) {
  if (!newPrice) return;
  const old = state.currentPrice;
  const formatted = `$${formatPrice(newPrice)}`;
  if (old === newPrice && lastLivePriceFormatted === formatted) {
    return;
  }
  state.currentPrice = newPrice;
  if (lastLivePriceFormatted !== formatted) {
    dom.livePrice.textContent = formatted;
    lastLivePriceFormatted = formatted;
  }

  if (old > 0 && newPrice !== old) {
    const isUp = newPrice > old;
    dom.livePrice.classList.toggle('flash-up', isUp);
    dom.livePrice.classList.toggle('flash-down', !isUp);
  }

  updateHighLowDistances();

  if (typeof window.onLivePriceTick === 'function') {
    window.onLivePriceTick(state.symbol, newPrice);
  }
}

const VALID_INTERVALS = CONFIG.intervals;

function setActivePane(index) {
  const idx = index === 1 ? 1 : 0;
  if (state.activePane === idx) return;
  state.activePane = idx;
  if (dom.chartPane0) dom.chartPane0.classList.toggle('active-pane', idx === 0);
  if (dom.chartPane1) dom.chartPane1.classList.toggle('active-pane', idx === 1);
  if (dom.paneTfBtn0) dom.paneTfBtn0.classList.toggle('active', idx === 0);
  if (dom.paneTfBtn1) dom.paneTfBtn1.classList.toggle('active', idx === 1);
  updateTimeframeUI();
  updateCountdownTimer();
  syncMobilePaneMode();
}

function reanchorPositionToCandles(pane) {
  if (!pane) pane = chartPanes[positionState.paneIndex] || chartPanes[0];
  if (positionState.active && positionState.paneIndex === pane.index && positionState.startTime && pane.rawCandles && pane.rawCandles.length > 0) {
    const foundIdx = pane.rawCandles.findIndex(c => c.time >= positionState.startTime);
    if (foundIdx !== -1) {
      const diff = positionState.endLogical - positionState.startLogical;
      positionState.startLogical = foundIdx;
      positionState.endLogical = foundIdx + (diff > 0 ? diff : 22);
    }
  }
}

function setChartCacheEntry(cacheKey, entry) {
  if (chartCache.has(cacheKey)) {
    chartCache.delete(cacheKey);
  }
  chartCache.set(cacheKey, entry);
  if (chartCache.size > CHART_CACHE_MAX_ENTRIES) {
    const oldestKey = chartCache.keys().next().value;
    if (oldestKey !== undefined) chartCache.delete(oldestKey);
  }
}

async function fetchPaneKlines(pane, symbol = state.symbol) {
  if (!pane) return;
  if (!symbol || typeof symbol !== 'string') symbol = state.symbol || 'BTCUSDT';
  if (!pane.interval || typeof pane.interval !== 'string' || !VALID_INTERVALS.includes(pane.interval)) {
    pane.interval = pane.index === 0 ? '5m' : '15m';
  }
  const interval = pane.interval;

  if (pane.abortController) {
    pane.abortController.abort();
  }
  pane.abortController = new AbortController();
  const signal = pane.abortController.signal;

  const cacheKey = `${symbol}_${interval}`;
  const cached = chartCache.get(cacheKey);
  const cacheAgeMs = cached ? (Date.now() - cached.timestamp) : Infinity;

  let renderedFromCache = false;
  let prevLen = 0;
  if (cached && cached.rawCandles && cached.rawCandles.length > 0) {
    setChartCacheEntry(cacheKey, cached); // Refresh LRU position
    pane.rawCandles = cached.rawCandles.slice();
    prevLen = pane.rawCandles.length;
    if (pane.index === 0) state.rawCandles = pane.rawCandles;
    else state.rawCandles2 = pane.rawCandles;
    const last = pane.rawCandles[pane.rawCandles.length - 1];
    pane.currentCandleCloseTime = last.closeTimeMs;
    if (pane.index === 0) state.currentCandleCloseTime = last.closeTimeMs;
    else state.currentCandleCloseTime2 = last.closeTimeMs;
    state.currentPrice = last.close;
    reanchorPositionToCandles(pane);
    renderChartData(pane);
    zoomToDefaultCandles(state.visibleCandles, undefined, pane);
    updateCountdownTimer();
    renderedFromCache = true;

    if (cacheAgeMs < 4000) {
      if (pane.loader) pane.loader.classList.remove('show');
      return;
    }
  }

  if (!renderedFromCache && pane.loader) {
    pane.loader.classList.add('show');
  }

  let inFlightEntry = null;
  const onPaneAbort = () => {
    if (!inFlightEntry) return;
    inFlightEntry.refs--;
    if (inFlightEntry.refs <= 0) {
      inFlightEntry.controller.abort();
      inFlightKlineRequests.delete(cacheKey);
    }
  };
  signal.addEventListener('abort', onPaneAbort, { once: true });

  try {
    inFlightEntry = inFlightKlineRequests.get(cacheKey);
    if (!inFlightEntry) {
      const reqController = new AbortController();
      const url = `${CONFIG.restBase}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${CONFIG.candleLimit}`;
      const promise = fetch(url, { signal: reqController.signal }).then(async (res) => {
        if (!res.ok) {
          let detail = '';
          try {
            const err = await res.json();
            if (err && err.msg) detail = `: ${err.msg}`;
          } catch (_) {}
          throw new Error(`HTTP ${res.status}${detail}`);
        }
        const raw = await res.json();
        const candles = new Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
          const k = raw[i];
          candles[i] = {
            time: Math.floor(k[0] / 1000),
            open: parseFloat(k[1]),
            high: parseFloat(k[2]),
            low: parseFloat(k[3]),
            close: parseFloat(k[4]),
            volume: parseFloat(k[5]),
            closeTimeMs: k[6],
          };
        }
        return candles;
      }).finally(() => {
        inFlightKlineRequests.delete(cacheKey);
      });
      inFlightEntry = { promise, controller: reqController, refs: 0 };
      inFlightKlineRequests.set(cacheKey, inFlightEntry);
    }
    inFlightEntry.refs++;

    const candles = await inFlightEntry.promise;
    if (signal.aborted || state.symbol !== symbol || pane.interval !== interval) return;

    setChartCacheEntry(cacheKey, { rawCandles: candles, timestamp: Date.now() });

    pane.rawCandles = candles.slice();
    if (pane.index === 0) state.rawCandles = pane.rawCandles;
    else state.rawCandles2 = pane.rawCandles;

    if (pane.rawCandles.length > 0) {
      const last = pane.rawCandles[pane.rawCandles.length - 1];
      pane.currentCandleCloseTime = last.closeTimeMs;
      if (pane.index === 0) state.currentCandleCloseTime = last.closeTimeMs;
      else state.currentCandleCloseTime2 = last.closeTimeMs;
      state.currentPrice = last.close;
    }

    reanchorPositionToCandles(pane);
    renderChartData(pane);
    if (!renderedFromCache || prevLen !== pane.rawCandles.length) {
      zoomToDefaultCandles(state.visibleCandles, undefined, pane);
    }
    updateCountdownTimer();
  } catch (e) {
    if (e.name === 'AbortError') return;
    console.error('fetchKlines error:', e);
    showToast(`Network error: ${e.message}`);
  } finally {
    signal.removeEventListener('abort', onPaneAbort);
    if (pane.loader) pane.loader.classList.remove('show');
  }
}

async function fetchKlines(symbol = state.symbol, interval = null) {
  if (interval) {
    const targets = chartPanes.filter(p => p.interval === interval);
    await Promise.all((targets.length ? targets : [chartPanes[0]]).map(p => fetchPaneKlines(p, symbol)));
    return;
  }
  await Promise.all(chartPanes.map(p => fetchPaneKlines(p, symbol)));
}

let tickRafId = null;
let pendingTickPrice = 0;
let pendingTickSymbol = '';
const pendingPaneUpdates = new Map();

function cancelPendingTickFlush(targetPaneIndex = null) {
  if (targetPaneIndex !== null && targetPaneIndex !== undefined) {
    pendingPaneUpdates.delete(targetPaneIndex);
    if (pendingPaneUpdates.size === 0 && tickRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(tickRafId);
      tickRafId = null;
      pendingTickPrice = 0;
      pendingTickSymbol = '';
    }
    return;
  }
  if (tickRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(tickRafId);
  }
  tickRafId = null;
  pendingTickPrice = 0;
  pendingTickSymbol = '';
  pendingPaneUpdates.clear();
}

function flushPendingTickUpdates() {
  tickRafId = null;
  const price = pendingTickPrice;
  const sym = pendingTickSymbol;
  pendingTickPrice = 0;
  pendingTickSymbol = '';

  const paneEntries = Array.from(pendingPaneUpdates.values());
  pendingPaneUpdates.clear();

  if (!sym || sym !== state.symbol) return;

  if (price > 0) {
    updateLivePrice(price);
  }

  const isLine = state.chartStyle === 'line';
  let overlayDirty = false;

  for (let i = 0; i < paneEntries.length; i++) {
    const entry = paneEntries[i];
    const pane = entry.pane;
    let lastBar = null;
    for (const bar of entry.bars.values()) {
      lastBar = bar;
      if (isLine) {
        if (pane.lineSeries) pane.lineSeries.update({ time: bar.time, value: bar.close });
      } else {
        if (pane.candleSeries) pane.candleSeries.update({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
      }
    }

    if (lastBar) {
      updateLegend(lastBar, pane);
    }

    if (typeof positionState !== 'undefined' && positionState && positionState.active && positionState.paneIndex === pane.index) {
      if (entry.isNewCandle) reanchorPositionToCandles(pane);
      overlayDirty = true;
    }
  }

  if (overlayDirty && typeof renderPositionOverlay === 'function') {
    renderPositionOverlay();
  }
}

function scheduleTickFlush() {
  if (tickRafId !== null) return;
  if (typeof requestAnimationFrame === 'function') {
    tickRafId = requestAnimationFrame(flushPendingTickUpdates);
  } else {
    flushPendingTickUpdates();
  }
}

function connectWebSocket(symbol) {
  if (!symbol) symbol = state.symbol || CONFIG.defaultSymbol;

  const s0 = `${symbol.toLowerCase()}@kline_${chartPanes[0].interval}`;
  const s1 = `${symbol.toLowerCase()}@kline_${chartPanes[1].interval}`;
  const uniqueStreams = s0 === s1 ? [s0] : [s0, s1];
  const streamsKey = uniqueStreams.join('/');

  if (state.ws && state.ws.readyState <= WebSocket.OPEN && state.wsStreamsKey === streamsKey) {
    return;
  }

  clearTimeout(state.wsReconnectTimer);
  clearInterval(state.wsWatchdogTimer);
  cancelPendingTickFlush();

  if (state.ws) {
    state.ws.onclose = null;
    state.ws.onerror = null;
    state.ws.onmessage = null;
    try { state.ws.close(); } catch (_) {}
    state.ws = null;
  }

  const activeStreams = registerMarketStreams('ui-klines', CONFIG.wsBase, uniqueStreams);
  if (activeStreams.length === 0) return;

  state.wsStreamsKey = streamsKey;

  if (dom.wsStatus) {
    dom.wsStatus.className = 'status-badge connecting';
  }
  dom.wsStatusText.textContent = `Connecting...`;

  const wsUrl = `${CONFIG.wsStreamBase}?streams=${activeStreams.join('/')}`;

  let lastMessageTime = Date.now();
  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.onopen = () => {
    lastMessageTime = Date.now();
    if (dom.wsStatus) {
      dom.wsStatus.className = 'status-badge';
    }
    const tf0 = chartPanes[0].interval;
    const tf1 = chartPanes[1].interval;
    dom.wsStatusText.textContent = tf0 === tf1 ? `${tf0} LIVE` : `${tf0}·${tf1} LIVE`;
  };

  ws.onmessage = (ev) => {
    try {
      lastMessageTime = Date.now();
      const raw = JSON.parse(ev.data);
      const msg = raw.data || raw;
      if (msg.e !== 'kline' || !msg.k) return;

      const k = msg.k;
      if (k.s && k.s.toUpperCase() !== state.symbol.toUpperCase()) return;

      const cTime = Math.floor(k.t / 1000);
      const o = parseFloat(k.o);
      const h = parseFloat(k.h);
      const l = parseFloat(k.l);
      const c = parseFloat(k.c);
      const v = parseFloat(k.v);

      const cObj = { time: cTime, open: o, high: h, low: l, close: c, volume: v, closeTimeMs: k.T };
      pendingTickPrice = c;
      pendingTickSymbol = state.symbol;

      for (const pane of chartPanes) {
        if (k.i && k.i !== pane.interval) continue;

        pane.currentCandleCloseTime = k.T;
        if (pane.index === 0) state.currentCandleCloseTime = k.T;
        else state.currentCandleCloseTime2 = k.T;

        const len = pane.rawCandles.length;
        let isNewCandle = false;
        if (len > 0 && pane.rawCandles[len - 1].time === cTime) {
          pane.rawCandles[len - 1] = cObj;
        } else if (len === 0 || cTime > pane.rawCandles[len - 1].time) {
          isNewCandle = true;
          pane.rawCandles.push(cObj);
          if (pane.rawCandles.length > CONFIG.candleLimit) pane.rawCandles.shift();
        }

        let entry = pendingPaneUpdates.get(pane.index);
        if (!entry) {
          entry = { pane, bars: new Map(), isNewCandle: false };
          pendingPaneUpdates.set(pane.index, entry);
        }
        entry.bars.set(cTime, cObj);
        if (isNewCandle) entry.isNewCandle = true;
      }

      scheduleTickFlush();
    } catch (e) {
      console.warn('Kline WS parse error:', e);
    }
  };

  ws.onerror = (err) => {
    console.warn('Kline WS error:', err);
  };

  ws.onclose = () => {
    cancelPendingTickFlush();
    unregisterMarketStreams('ui-klines');
    if (dom.wsStatus) {
      dom.wsStatus.className = 'status-badge offline';
    }
    dom.wsStatusText.textContent = 'Offline';
    state.wsStreamsKey = '';
    clearInterval(state.wsWatchdogTimer);
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = setTimeout(() => {
      if (!document.hidden) {
        connectWebSocket(state.symbol);
      }
    }, 2000);
  };

  // Watchdog timer: If connection is open but silent for > 20s, reconnect
  state.wsWatchdogTimer = setInterval(() => {
    if (document.hidden) return;
    if (Date.now() - lastMessageTime > 20000) {
      console.warn('Kline WS stalled (no data in 20s), reconnecting...');
      state.wsStreamsKey = '';
      connectWebSocket(state.symbol);
    }
  }, 10000);
}

// Candle Countdown & Alerts
function updateCountdownTimer() {
  const pane = getActivePane();
  const intv = pane ? pane.interval : state.interval;
  if (pane && !pane.currentCandleCloseTime) {
    const now = Date.now();
    const ms = parseIntervalMs(intv);
    pane.currentCandleCloseTime = (Math.floor(now / ms) + 1) * ms - 1;
  }

  const closeTime = pane ? pane.currentCandleCloseTime : state.currentCandleCloseTime;
  const remainingMs = Math.max(0, (closeTime || 0) - Date.now());
  const totalSec = Math.floor(remainingMs / 1000);

  if (totalSec >= 3600) {
    const hrs = Math.floor(totalSec / 3600);
    const remMins = Math.floor((totalSec % 3600) / 60);
    const remSecs = totalSec % 60;
    dom.candleTimer.textContent = `${hrs}:${String(remMins).padStart(2, '0')}:${String(remSecs).padStart(2, '0')}`;
  } else {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    dom.candleTimer.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
}


function getActiveCategorySymbols() {
  if (!state.allTickers || state.allTickers.length === 0) {
    return (state.watchlist && state.watchlist.length > 0) ? state.watchlist : CONFIG.defaultWatchlist;
  }

  if (state.activeCategory === 'watchlist') {
    return sortByHourlyMove((state.watchlist && state.watchlist.length > 0) ? state.watchlist : CONFIG.defaultWatchlist);
  }

  // Default: all USDT pairs, ranked by largest 1h candle move (cached until tickers or 1h map update)
  if (!sortedSymbolsCache) {
    const sorted = getSortedTickers();
    const syms = new Array(sorted.length);
    for (let i = 0; i < sorted.length; i++) syms[i] = sorted[i].symbol;
    sortedSymbolsCache = syms;
  }
  return sortedSymbolsCache;
}

function getCategoryDisplayName(cat) {
  const labels = { usdt: 'USDT Pairs', watchlist: 'Watchlist' };
  return labels[cat] || 'USDT Pairs';
}

function setActiveCategory(cat) {
  if (!['usdt', 'watchlist'].includes(cat)) cat = 'usdt';
  state.activeCategory = cat;
  sheetFilter = cat;
  try {
    localStorage.setItem('cc_active_category', cat);
  } catch (_) {}
  updateCategoryBadgeUI();
  renderQuickSwitcher();
  renderSheetCoins();
}

function updateCategoryBadgeUI() {
  const cat = state.activeCategory || 'usdt';
  const meta = {
    usdt: { icon: '🪙', label: 'USDT' },
    watchlist: { icon: '⭐', label: 'WATCH' },
  }[cat] || { icon: '🪙', label: 'USDT' };

  if (dom.quickCatIcon) dom.quickCatIcon.textContent = meta.icon;
  if (dom.quickCatName) dom.quickCatName.textContent = meta.label;
  if (dom.headCatTag) dom.headCatTag.textContent = meta.label;

  for (let i = 0; i < cachedSheetTabBtns.length; i++) {
    const b = cachedSheetTabBtns[i];
    b.classList.toggle('active', b.dataset.filter === cat);
  }
}

// Add to custom watchlist
function addToWatchlist(sym) {
  if (!sym) return;
  sym = sym.trim().toUpperCase();
  const idx = state.watchlist.indexOf(sym);
  if (idx !== -1) {
    state.watchlist.splice(idx, 1);
    state.watchlist.unshift(sym);
  } else {
    state.watchlist.unshift(sym);
    if (state.watchlist.length > 30) state.watchlist.pop();
  }
  try {
    localStorage.setItem('cc_watchlist', JSON.stringify(state.watchlist));
  } catch (_) {}
  if (state.activeCategory === 'watchlist') {
    renderQuickSwitcher();
  }
}

// Quick Charts Switcher Ribbon removed
function renderQuickSwitcher() {}

// Quick Switch: Next Chart in Active Tab (Gainers / Volume / Losers / Watchlist)
function switchChartNext() {
  const list = getActiveCategorySymbols();
  if (!list || list.length === 0) return;
  let idx = state.symbol ? list.indexOf(state.symbol) : -1;
  let nextSym;
  let nextIdx;
  if (idx === -1 || idx === list.length - 1) {
    nextIdx = 0;
    nextSym = list[0];
  } else {
    nextIdx = idx + 1;
    nextSym = list[nextIdx];
  }

  const cat = state.activeCategory || 'usdt';
  const icons = { usdt: '🪙', watchlist: '⭐' };
  const icon = icons[cat] || '🪙';
  const t = state.tickerMap ? state.tickerMap.get(nextSym) : state.allTickers.find(x => x.symbol === nextSym);
  let chgText = '';
  if (t) {
    const chg = parseFloat(t.priceChangePercent);
    chgText = ` (${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%)`;
  }
  showToast(`${icon} ${cat.toUpperCase()} [${nextIdx + 1}/${list.length}]: ${nextSym}${chgText}`);
  setSymbol(nextSym);
}

// Quick Switch: Previous Chart in Active Tab
function switchChartPrev() {
  const list = getActiveCategorySymbols();
  if (!list || list.length === 0) return;
  let idx = state.symbol ? list.indexOf(state.symbol) : -1;
  let prevSym;
  let prevIdx;
  if (idx <= 0) {
    prevIdx = list.length - 1;
    prevSym = list[prevIdx];
  } else {
    prevIdx = idx - 1;
    prevSym = list[prevIdx];
  }

  const cat = state.activeCategory || 'usdt';
  const icons = { usdt: '🪙', watchlist: '⭐' };
  const icon = icons[cat] || '🪙';
  const t = state.tickerMap ? state.tickerMap.get(prevSym) : state.allTickers.find(x => x.symbol === prevSym);
  let chgText = '';
  if (t) {
    const chg = parseFloat(t.priceChangePercent);
    chgText = ` (${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%)`;
  }
  showToast(`${icon} ${cat.toUpperCase()} [${prevIdx + 1}/${list.length}]: ${prevSym}${chgText}`);
  setSymbol(prevSym);
}

// Swipe Navigation for Touchscreens
function setupSwipeNavigation(element) {
  if (!element) return;
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;

  element.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchStartTime = Date.now();
  }, { passive: true });

  element.addEventListener('touchend', (e) => {
    if (e.changedTouches.length !== 1) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX;
    const deltaY = e.changedTouches[0].clientY - touchStartY;
    const deltaTime = Date.now() - touchStartTime;

    // Horizontal swipe: distance >= 40px, predominantly horizontal, under 600ms
    if (Math.abs(deltaX) >= 40 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3 && deltaTime < 600) {
      if (deltaX < 0) {
        switchChartNext();
      } else {
        switchChartPrev();
      }
    }
  }, { passive: true });
}

// Switch Symbol
function setSymbol(sym) {
  if (!sym || typeof sym !== 'string') return;
  sym = sym.trim().toUpperCase();
  if (sym === state.symbol) return;
  haptic(20);
  cancelPendingTickFlush();
  if (positionState.active) clearPosition(false);
  state.symbol = sym;
  dom.headSymbol.textContent = sym;
  sheetCoinsDirty = true;
  
  // In watchlist mode, track in custom watchlist
  if (state.activeCategory === 'watchlist') {
    addToWatchlist(sym);
  }

  if (typeof window.clearOpenedPositionPriceLines === 'function') {
    window.clearOpenedPositionPriceLines();
  }
  if (typeof window.updateOpenedPositionPriceLines === 'function') {
    window.updateOpenedPositionPriceLines();
  }
  if (typeof window.fetchOpenedPositionOrders === 'function') {
    window.fetchOpenedPositionOrders(state.symbol);
  }

  closeAllSheets();
  updateTimeframeUI();
  fetchKlines(state.symbol);
  connectWebSocket(state.symbol);
  updateStatsRibbon();
}

// Update Timeframe UI (pane pills, dock button, bottom sheet cards, watermarks)
function updateTimeframeUI() {
  const p0 = chartPanes[0];
  const p1 = chartPanes[1];
  const activePane = getActivePane();
  const targetIdx = state.tfTargetPane === 1 ? 1 : 0;
  const targetPane = chartPanes[targetIdx] || activePane;
  const styleSuffix = state.chartStyle === 'line' ? ' LINE' : '';

  if (dom.paneTfBtn0) dom.paneTfBtn0.textContent = `${p0.interval} ▾`;
  if (dom.paneTfBtn1) dom.paneTfBtn1.textContent = `${p1.interval} ▾`;
  if (dom.dockTfBadge) dom.dockTfBadge.textContent = activePane.interval;
  if (dom.dockTfLabel) dom.dockTfLabel.textContent = p0.interval === p1.interval ? `${p0.interval} ▾` : `${p0.interval}/${p1.interval}`;
  if (dom.tfPaneTab0) {
    dom.tfPaneTab0.textContent = `Top · ${p0.interval}`;
    dom.tfPaneTab0.classList.toggle('active', targetIdx === 0);
  }
  if (dom.tfPaneTab1) {
    dom.tfPaneTab1.textContent = `Bot · ${p1.interval}`;
    dom.tfPaneTab1.classList.toggle('active', targetIdx === 1);
  }
  if (dom.tfSheetCurrentBadge) dom.tfSheetCurrentBadge.textContent = `Current: ${targetPane.interval}`;

  // Highlight active timeframe card for the target pane
  for (let i = 0; i < cachedTfCards.length; i++) {
    const card = cachedTfCards[i];
    card.classList.toggle('active', card.dataset.interval === targetPane.interval);
  }

  for (const pane of chartPanes) {
    if (pane.watermark) {
      pane.watermark.textContent = `${state.symbol} ${pane.interval.toUpperCase()}${styleSuffix}`;
    }
  }
}

// Switch Timeframe
function setTimeframe(intv, paneIdx = state.tfTargetPane) {
  if (!intv || typeof intv !== 'string') return;
  if (!VALID_INTERVALS.includes(intv)) {
    const matched = VALID_INTERVALS.find(v => v.toLowerCase() === intv.toLowerCase());
    intv = matched || '5m';
  }
  const pane = chartPanes[paneIdx === 1 ? 1 : 0] || getActivePane();
  if (intv === pane.interval) {
    closeAllSheets();
    return;
  }
  haptic(20);
  cancelPendingTickFlush(pane.index);
  pane.interval = intv;
  if (pane.index === 0) {
    state.interval = intv;
    try { localStorage.setItem('cc_interval', intv); } catch (_) {}
  } else {
    state.interval2 = intv;
    try { localStorage.setItem('cc_interval_2', intv); } catch (_) {}
  }
  pane.currentCandleCloseTime = 0; // Re-align countdown timer to new timeframe boundary
  updateTimeframeUI();
  updateCountdownTimer();
  closeAllSheets();
  showToast(`${pane.index === 0 ? 'Top' : 'Bottom'}: ${intv}`);
  fetchPaneKlines(pane, state.symbol);
  connectWebSocket(state.symbol);
}

// Bottom Sheet Rendering: Coins List
let sheetFilter = state.activeCategory || 'usdt';
function renderSheetCoins() {
  if (!dom.sheetCoinList) return;
  sheetCoinsDirty = false;

  const q = dom.coinSearchInput.value.trim().toUpperCase();
  // Already sorted by 1h move; filtering preserves sort order without re-sorting
  const sorted = getSortedTickers();
  const isWatchlist = sheetFilter === 'watchlist';
  const wlSet = isWatchlist ? new Set(state.watchlist || []) : null;

  const list = [];
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    if (isWatchlist && !wlSet.has(t.symbol)) continue;
    if (q && !t.symbol.includes(q)) continue;
    list.push(t);
  }

  if (list.length === 0) {
    dom.sheetCoinList.innerHTML = `<div style="padding:32px 16px;text-align:center;color:var(--text-muted);font-size:13px;">No matching USDT pairs found</div>`;
    return;
  }

  const activeSym = state.symbol;
  const rows = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const chg = parseFloat(t.priceChangePercent);
    const isBull = chg >= 0;
    const isActive = t.symbol === activeSym;
    rows[i] = `<div class="coin-row${isActive ? ' active' : ''}" data-symbol="${t.symbol}"><div class="cr-left"><span class="cr-symbol">${t.symbol}</span></div><div class="cr-right"><span class="cr-price">${formatPrice(t.lastPrice, t.symbol)}</span><span class="cr-change ${isBull ? 'bull' : 'bear'}">${isBull ? '+' : ''}${chg.toFixed(2)}%</span></div></div>`;
  }
  dom.sheetCoinList.innerHTML = rows.join('');
}

// Bottom Sheet Open / Close Helpers
function openSheet(backdrop) {
  haptic(15);
  backdrop.classList.add('open');
  if (backdrop === dom.marketBackdrop) {
    if (sheetCoinsDirty) renderSheetCoins();
    syncHourlyRankOverlay();
  }
}

function closeAllSheets() {
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  for (let i = 0; i < cachedSheetBackdrops.length; i++) {
    const bd = cachedSheetBackdrops[i];
    bd.classList.remove('open');
    const sheet = typeof bd.querySelector === 'function' ? bd.querySelector('.bottom-sheet') : null;
    if (sheet && sheet.style) {
      sheet.style.transform = '';
      sheet.style.transition = '';
    }
  }
}

// =========================================================================
// MOBILE-ONLY LAYOUT, STATS DRAWER, & SHEET SWIPE-DISMISS HELPERS
// =========================================================================

function isMobileViewport() {
  return window.innerWidth <= 768 || (window.innerWidth <= 920 && window.innerHeight <= 500);
}

function syncMobileDockOffset() {
  if (!dom.bottomDock || !document.documentElement) return;
  const rect = typeof dom.bottomDock.getBoundingClientRect === 'function'
    ? dom.bottomDock.getBoundingClientRect()
    : null;
  if (rect && rect.height > 0 && window.innerHeight > 0) {
    const offset = Math.max(40, Math.round(window.innerHeight - rect.top));
    document.documentElement.style.setProperty('--mobile-dock-h', `${offset}px`);
  }
}

let wasMobileSinglePane = null;

function getEffectiveMobileSinglePane() {
  if (!isMobileViewport()) return false;
  const mode = state.mobilePaneMode || 'auto';
  if (mode === 'single') return true;
  if (mode === 'dual') return false;
  return window.innerHeight < 640;
}

function syncMobilePaneMode() {
  const single = getEffectiveMobileSinglePane();
  if (dom.chartViewport) {
    dom.chartViewport.classList.toggle('mobile-single-pane', single);
  }

  // Keep .chart-pos-toolbar accessible on whichever pane is visible in Single-Focus mode
  if (dom.chartPosToolbar && typeof chartPanes !== 'undefined') {
    const targetPane = single ? getActivePane() : chartPanes[0];
    const overlay = targetPane && targetPane.el && typeof targetPane.el.querySelector === 'function'
      ? targetPane.el.querySelector('.chart-header-overlay')
      : null;
    if (overlay && dom.chartPosToolbar.parentElement !== overlay) {
      overlay.appendChild(dom.chartPosToolbar);
    }
  }

  if (dom.mobilePaneModeBadge) {
    dom.mobilePaneModeBadge.textContent = single ? 'SINGLE' : 'DUAL';
  }
  if (dom.mobilePaneModeSub) {
    const mode = state.mobilePaneMode || 'auto';
    if (mode === 'auto') {
      dom.mobilePaneModeSub.textContent = single ? 'Auto (Single Focus <640px)' : 'Auto (Dual Split)';
    } else {
      dom.mobilePaneModeSub.textContent = single ? 'Pinned Single Focus' : 'Pinned Dual Split';
    }
  }

  if (wasMobileSinglePane === true && single === false && typeof chartPanes !== 'undefined') {
    const inactivePane = chartPanes[state.activePane === 1 ? 0 : 1];
    if (inactivePane && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        zoomToDefaultCandles(state.visibleCandles, undefined, inactivePane);
      });
    }
  }
  wasMobileSinglePane = single;
}

function toggleMobilePaneMode() {
  haptic(15);
  const currentlySingle = getEffectiveMobileSinglePane();
  state.mobilePaneMode = currentlySingle ? 'dual' : 'single';
  try {
    localStorage.setItem('cc_mobile_pane_mode', state.mobilePaneMode);
  } catch (_) {}
  syncMobilePaneMode();
  showToast(state.mobilePaneMode === 'single' ? 'Layout: Single Focus' : 'Layout: Dual Split');
}

function syncMobileStatsUI() {
  const expanded = !!(dom.statsRibbon && dom.statsRibbon.classList.contains('stats-expanded'));
  if (dom.btnToggleMobileStats) {
    dom.btnToggleMobileStats.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }
  if (dom.mobileStatsBadge) {
    dom.mobileStatsBadge.textContent = expanded ? 'ON' : 'OFF';
  }
}

function toggleMobileStats(forceState) {
  if (!dom.statsRibbon) return;
  haptic(10);
  if (typeof forceState === 'boolean') {
    dom.statsRibbon.classList.toggle('stats-expanded', forceState);
  } else {
    dom.statsRibbon.classList.toggle('stats-expanded');
  }
  syncMobileStatsUI();
  syncMobileDockOffset();
}

function setupSheetSwipeDismiss() {
  if (!document || typeof document.querySelectorAll !== 'function') return;
  const sheets = document.querySelectorAll('.bottom-sheet');
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if (sheet._swipeDismissBound) continue;
    sheet._swipeDismissBound = true;

    let startY = 0;
    let startTime = 0;
    let currentDy = 0;
    let dragging = false;

    sheet.addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      const inHandleOrHeader = e.target && typeof e.target.closest === 'function'
        && e.target.closest('.sheet-drag-handle, .sheet-header');
      if (!inHandleOrHeader) return;
      if (e.target.closest('button, input, textarea, select')) return;

      dragging = true;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      currentDy = 0;
      sheet.style.transition = 'none';
    }, { passive: true });

    sheet.addEventListener('touchmove', (e) => {
      if (!dragging || !e.touches || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 0) {
        currentDy = dy;
        sheet.style.transform = `translate3d(0, ${dy}px, 0)`;
        if (e.cancelable) e.preventDefault();
      } else {
        currentDy = 0;
        sheet.style.transform = '';
      }
    }, { passive: false });

    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      const elapsed = Math.max(1, Date.now() - startTime);
      const velocity = currentDy / elapsed;
      sheet.style.transition = '';
      if (currentDy > 80 || (currentDy > 35 && velocity > 0.45)) {
        closeAllSheets();
      } else {
        sheet.style.transform = '';
      }
      currentDy = 0;
    };

    sheet.addEventListener('touchend', finishDrag, { passive: true });
    sheet.addEventListener('touchcancel', finishDrag, { passive: true });
  }
}

// Android Fullscreen & Landscape Rotate Handler
async function toggleLandscapeFullscreen() {
  haptic(25);
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock('landscape').catch(() => {});
      }
      showToast('Landscape Pro Mode');
    } else {
      if (screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
      }
      await document.exitFullscreen().catch(() => {});
      showToast('Portrait Mode');
    }
  } catch (e) {
    // fallback
  } finally {
    setTimeout(() => zoomToDefaultCandles(), 100);
  }
}

// Event Listeners
dom.openMarketBtn.addEventListener('click', () => {
  dom.coinSearchInput.value = '';
  updateCategoryBadgeUI();
  renderSheetCoins();
  loadHourlyChanges();
  openSheet(dom.marketBackdrop);
});
dom.dockMarketBtn.addEventListener('click', () => dom.openMarketBtn.click());
dom.marketCloseBtn.addEventListener('click', closeAllSheets);
dom.marketBackdrop.addEventListener('click', e => {
  if (e.target === dom.marketBackdrop) closeAllSheets();
});

function handlePairInput() {
  let raw = (dom.coinSearchInput.value || '').trim().toUpperCase();
  if (!raw) return;

  // Auto-complete USDT if omitted
  let candidate = raw;
  if (!candidate.endsWith('USDT') && !candidate.endsWith('USDC') && !candidate.endsWith('BUSD')) {
    candidate = candidate + 'USDT';
  }

  // 1. Direct match in tickerMap / allTickers
  const direct = state.tickerMap ? state.tickerMap.get(candidate) : state.allTickers.find(t => t.symbol === candidate);
  if (direct) {
    setSymbol(direct.symbol);
    return;
  }

  // 2. Exact match with raw
  const exact = state.tickerMap ? state.tickerMap.get(raw) : state.allTickers.find(t => t.symbol === raw);
  if (exact) {
    setSymbol(exact.symbol);
    return;
  }

  // 3. Substring match (e.g. PEPE -> 1000PEPEUSDT, BONK -> 1000BONKUSDT)
  const cleanRaw = raw.replace('USDC', '').replace('USDT', '').replace('BUSD', '');
  const sub = state.allTickers.find(t => t.symbol.includes(cleanRaw));
  if (sub) {
    setSymbol(sub.symbol);
    return;
  }

  // 4. Default try setting candidate
  setSymbol(candidate);
}

if (dom.pairGoBtn) {
  dom.pairGoBtn.addEventListener('click', handlePairInput);
}
if (dom.pairInputForm) {
  dom.pairInputForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handlePairInput();
  });
}
dom.coinSearchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handlePairInput();
  }
});

let coinSearchDebounceTimer = null;
dom.coinSearchInput.addEventListener('input', () => {
  clearTimeout(coinSearchDebounceTimer);
  coinSearchDebounceTimer = setTimeout(renderSheetCoins, 50);
});
for (let i = 0; i < cachedSheetTabBtns.length; i++) {
  const btn = cachedSheetTabBtns[i];
  btn.addEventListener('click', () => {
    haptic(10);
    if (btn.dataset.filter) {
      setActiveCategory(btn.dataset.filter);
    }
  });
}

dom.sheetCoinList.addEventListener('click', e => {
  const row = e.target.closest('.coin-row');
  if (row && row.dataset.symbol) setSymbol(row.dataset.symbol);
});

// Expose UI methods globally
window.hydrateExchangeInfoCache = hydrateExchangeInfoCache;
window.hydrateHourlyCache = hydrateHourlyCache;
window.loadExchangeInfo = loadExchangeInfo;
window.load24hTickers = load24hTickers;
window.loadHourlyChanges = loadHourlyChanges;
window.sortByHourlyMove = sortByHourlyMove;
window.updateHighLowDistances = updateHighLowDistances;
window.cycleDistMode = cycleDistMode;
window.updateStatsRibbon = updateStatsRibbon;
window.updateLivePrice = updateLivePrice;
window.setActivePane = setActivePane;
window.fetchPaneKlines = fetchPaneKlines;
window.fetchKlines = fetchKlines;
window.connectWebSocket = connectWebSocket;
window.cancelPendingTickFlush = cancelPendingTickFlush;
window.updateCountdownTimer = updateCountdownTimer;
window.getActiveCategorySymbols = getActiveCategorySymbols;
window.setActiveCategory = setActiveCategory;
window.updateCategoryBadgeUI = updateCategoryBadgeUI;
window.addToWatchlist = addToWatchlist;
window.renderQuickSwitcher = renderQuickSwitcher;
window.switchChartNext = switchChartNext;
window.switchChartPrev = switchChartPrev;
window.setupSwipeNavigation = setupSwipeNavigation;
window.setSymbol = setSymbol;
window.updateTimeframeUI = updateTimeframeUI;
window.setTimeframe = setTimeframe;
window.renderSheetCoins = renderSheetCoins;
window.openSheet = openSheet;
window.closeAllSheets = closeAllSheets;
window.isMobileViewport = isMobileViewport;
window.syncMobileDockOffset = syncMobileDockOffset;
window.getEffectiveMobileSinglePane = getEffectiveMobileSinglePane;
window.syncMobilePaneMode = syncMobilePaneMode;
window.toggleMobilePaneMode = toggleMobilePaneMode;
window.syncMobileStatsUI = syncMobileStatsUI;
window.toggleMobileStats = toggleMobileStats;
window.setupSheetSwipeDismiss = setupSheetSwipeDismiss;
window.toggleLandscapeFullscreen = toggleLandscapeFullscreen;
window.handlePairInput = handlePairInput;
window.reanchorPositionToCandles = reanchorPositionToCandles;
