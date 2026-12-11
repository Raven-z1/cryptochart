/**
 * Binance Open Positions & Account Balance Management Module
 * Real-time live synchronization, WebSocket mark price streaming & adaptive polling
 */

// =========================================================================
// REAL-TIME POSITIONS & BALANCE ENGINE
// =========================================================================

let isLoadingPositions = false;
let pendingForcedSync = false;

const posLiveState = {
  activePositions: [],
  activeSymbolsSignature: '',
  walletBalance: 0,
  marginBalance: 0,
  availableBalance: 0,
  unrealizedProfit: 0,
  isSheetOpen: false,
  pollTimer: null,
  pollDueAt: 0,
  ws: null,
  wsSymbolsKey: '',
  wsSymbolsSet: new Set(),
  wsStreamBase: '',
  wsReconnectTimer: null,
  lastSyncTime: 0,
  lastSyncStartedAt: 0,
  consecutiveErrors: 0,
  isInitialized: false,
  uds: {
    ws: null,
    listenKey: '',
    status: 'idle', // 'idle' | 'connecting' | 'open' | 'reconnecting'
    keepaliveTimer: null,
    reconnectTimer: null,
    reconcileTimer: null,
    orderSyncTimers: new Map(),
    backoffMs: 2000,
    connectSeq: 0,
    connectStartedAt: 0,
    lastKeepaliveAt: 0,
    envKey: '',
  },
};

/**
 * Format and render individual position card HTML
 */
function renderPositionCardHtml(pos) {
  const sym = pos.symbol;
  const amt = parseFloat(pos.positionAmt);
  const isLong = amt > 0;
  const absAmt = Math.abs(amt);
  const entryPrice = parseFloat(pos.entryPrice || 0);
  const markPrice = parseFloat(pos.markPrice || 0) || entryPrice;
  const pnl = parseFloat(pos.unRealizedProfit || pos.unrealizedProfit || 0);
  const liqPrice = parseFloat(pos.liquidationPrice || 0);
  const leverage = parseInt(pos.leverage || 10, 10);
  const notional = Math.abs(parseFloat(pos.notional || (amt * markPrice)));
  const margin = leverage > 0 ? (notional / leverage) : 0;
  const roe = margin > 0 ? ((pnl / margin) * 100) : 0;
  const isPnlBull = pnl >= 0;
  const baseAsset = sym.replace(/USDC$/, '').replace(/USDT$/, '');

  return `
    <div class="pos-card" data-sym="${sym}">
      <div class="pos-card-top">
        <div class="pos-card-title-wrap">
          <span class="pos-card-sym">${sym}</span>
          <span class="pos-card-side ${isLong ? 'long' : 'short'}">${isLong ? 'LONG' : 'SHORT'}</span>
          <span class="pos-card-lev">${leverage}x</span>
        </div>
        <div class="pos-card-pnl ${isPnlBull ? 'bull' : 'bear'}">
          <span class="pos-card-pnl-val">${isPnlBull ? '+' : ''}$${pnl.toFixed(2)}</span>
          <span class="pos-card-pnl-pct">(${isPnlBull ? '+' : ''}${roe.toFixed(2)}%)</span>
        </div>
      </div>

      <div class="pos-card-grid">
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Size</span>
          <span class="pos-grid-val pos-val-size">${absAmt} ${baseAsset}</span>
        </div>
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Entry Price</span>
          <span class="pos-grid-val pos-val-entry">$${formatPrice(entryPrice, sym)}</span>
        </div>
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Mark Price</span>
          <span class="pos-grid-val pos-val-mark">$${formatPrice(markPrice, sym)}</span>
        </div>
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Margin (USDT)</span>
          <span class="pos-grid-val pos-val-margin">$${margin.toFixed(2)}</span>
        </div>
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Liq. Price</span>
          <span class="pos-grid-val pos-val-liq ${liqPrice > 0 ? 'bear' : ''}">${liqPrice > 0 ? '$' + formatPrice(liqPrice, sym) : 'N/A'}</span>
        </div>
        <div class="pos-grid-cell">
          <span class="pos-grid-lbl">Notional</span>
          <span class="pos-grid-val pos-val-notional">$${notional.toFixed(1)}</span>
        </div>
      </div>

      <div class="pos-card-footer">
        <button type="button" class="pos-card-btn pos-btn-chart" data-action="chart" data-sym="${sym}">Chart</button>
        <button type="button" class="pos-card-btn pos-btn-close-market" data-action="close" data-sym="${sym}" data-amt="${amt}">Market Close</button>
      </div>
    </div>
  `;
}

/**
 * Perform surgical, flicker-free in-place DOM updates on existing position cards
 */
const cardRefsMap = new WeakMap();
const cardBySymbolMap = new Map();

function setTextIfChanged(el, cache, key, nextText) {
  if (!el || cache[key] === nextText) return;
  cache[key] = nextText;
  el.textContent = nextText;
}

function setClassIfChanged(el, cache, key, nextClass) {
  if (!el || cache[key] === nextClass) return;
  cache[key] = nextClass;
  el.className = nextClass;
}

function rebuildCardIndex() {
  cardBySymbolMap.clear();
  if (!dom.openPositionsContainer) return;
  const cards = dom.openPositionsContainer.querySelectorAll('.pos-card');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const sym = card.dataset ? card.dataset.sym : card.getAttribute('data-sym');
    if (sym && !cardBySymbolMap.has(sym)) {
      cardBySymbolMap.set(sym, card);
    }
  }
}

function getPositionCardElement(sym) {
  const cached = cardBySymbolMap.get(sym);
  if (cached && cached.isConnected !== false) return cached;
  if (!dom.openPositionsContainer) return null;
  const found = dom.openPositionsContainer.querySelector(`.pos-card[data-sym="${sym}"]`);
  if (found) cardBySymbolMap.set(sym, found);
  return found;
}

function getPositionCardRefs(card) {
  let refs = cardRefsMap.get(card);
  if (!refs) {
    const pnlWrap = card.querySelector('.pos-card-pnl');
    refs = {
      pnlWrap,
      pnlVal: pnlWrap ? pnlWrap.querySelector('.pos-card-pnl-val') : null,
      pnlPct: pnlWrap ? pnlWrap.querySelector('.pos-card-pnl-pct') : null,
      markEl: card.querySelector('.pos-val-mark'),
      sizeEl: card.querySelector('.pos-val-size'),
      entryEl: card.querySelector('.pos-val-entry'),
      marginEl: card.querySelector('.pos-val-margin'),
      liqEl: card.querySelector('.pos-val-liq'),
      notionalEl: card.querySelector('.pos-val-notional'),
      levEl: card.querySelector('.pos-card-lev'),
      closeBtn: card.querySelector('.pos-btn-close-market'),
      cache: {},
    };
    cardRefsMap.set(card, refs);
  }
  return refs;
}

function updatePositionCard(card, pos, oldMark) {
  if (!card) return;
  const refs = getPositionCardRefs(card);
  const c = refs.cache;
  const sym = pos.symbol;
  const amt = parseFloat(pos.positionAmt);
  const absAmt = Math.abs(amt);
  const entryPrice = parseFloat(pos.entryPrice || 0);
  const markPrice = parseFloat(pos.markPrice || 0) || entryPrice;
  const pnl = parseFloat(pos.unRealizedProfit || pos.unrealizedProfit || 0);
  const liqPrice = parseFloat(pos.liquidationPrice || 0);
  const leverage = parseInt(pos.leverage || 10, 10);
  const notional = Math.abs(parseFloat(pos.notional || (amt * markPrice)));
  const margin = leverage > 0 ? (notional / leverage) : 0;
  const roe = margin > 0 ? ((pnl / margin) * 100) : 0;
  const isPnlBull = pnl >= 0;
  const baseAsset = sym.replace(/USDC$/, '').replace(/USDT$/, '');

  // PnL & ROE
  if (refs.pnlWrap) {
    setClassIfChanged(refs.pnlWrap, c, 'pnlClass', `pos-card-pnl ${isPnlBull ? 'bull' : 'bear'}`);
    setTextIfChanged(refs.pnlVal, c, 'pnlVal', `${isPnlBull ? '+' : ''}$${pnl.toFixed(2)}`);
    setTextIfChanged(refs.pnlPct, c, 'pnlPct', `(${isPnlBull ? '+' : ''}${roe.toFixed(2)}%)`);
  }

  // Mark Price & Tick Direction (no forced layout reflow)
  if (refs.markEl) {
    const formattedMark = `$${formatPrice(markPrice, sym)}`;
    if (c.markVal !== formattedMark && refs.markEl.textContent !== formattedMark) {
      c.markVal = formattedMark;
      refs.markEl.textContent = formattedMark;
      if (oldMark && markPrice !== oldMark) {
        const isUp = markPrice > oldMark;
        if (c.markTickUp !== isUp) {
          c.markTickUp = isUp;
          refs.markEl.classList.toggle('tick-up', isUp);
          refs.markEl.classList.toggle('tick-down', !isUp);
        }
      }
    } else {
      c.markVal = formattedMark;
    }
  }

  // Grid fields (diff-checked so unchanged cells are skipped)
  setTextIfChanged(refs.sizeEl, c, 'size', `${absAmt} ${baseAsset}`);
  setTextIfChanged(refs.entryEl, c, 'entry', `$${formatPrice(entryPrice, sym)}`);
  setTextIfChanged(refs.marginEl, c, 'margin', `$${margin.toFixed(2)}`);
  if (refs.liqEl) {
    setClassIfChanged(refs.liqEl, c, 'liqClass', `pos-grid-val pos-val-liq ${liqPrice > 0 ? 'bear' : ''}`);
    setTextIfChanged(refs.liqEl, c, 'liqVal', liqPrice > 0 ? `$${formatPrice(liqPrice, sym)}` : 'N/A');
  }
  setTextIfChanged(refs.notionalEl, c, 'notional', `$${notional.toFixed(1)}`);
  setTextIfChanged(refs.levEl, c, 'lev', `${leverage}x`);
  if (refs.closeBtn) {
    const amtStr = `${amt}`;
    if (c.closeAmt !== amtStr) {
      c.closeAmt = amtStr;
      refs.closeBtn.dataset.amt = amtStr;
    }
  }
}

/**
 * Recalculate total unrealized profit and update balance overview card in real-time
 */
function updateAggregatedBalances() {
  if (!posLiveState.activePositions) return;

  let totalUnrealized = 0;
  for (const p of posLiveState.activePositions) {
    const pnl = parseFloat(p.unRealizedProfit || p.unrealizedProfit || 0);
    totalUnrealized += pnl;
  }
  posLiveState.unrealizedProfit = totalUnrealized;

  const walletBal = posLiveState.walletBalance || 0;
  const marginBal = walletBal + totalUnrealized;
  posLiveState.marginBalance = marginBal;

  if (dom.balMarginTotal) {
    dom.balMarginTotal.textContent = `$${marginBal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  if (dom.balUnrealizedPnl) {
    const isBull = totalUnrealized >= 0;
    const pnlPct = walletBal > 0 ? ((totalUnrealized / walletBal) * 100) : 0;
    dom.balUnrealizedPnl.className = `bal-val bal-pnl-val ${isBull ? 'bull' : 'bear'}`;
    dom.balUnrealizedPnl.textContent = `${isBull ? '+' : ''}$${totalUnrealized.toFixed(2)} (${isBull ? '+' : ''}${pnlPct.toFixed(2)}%)`;
  }
}

/**
 * Handle live mark price update from WebSocket or Chart ticker
 */
function handleLiveMarkPriceUpdate(sym, newMarkPrice) {
  if (!posLiveState.activePositions || posLiveState.activePositions.length === 0) return;

  const pos = posLiveState.activePositions.find(p => p.symbol === sym);
  if (!pos) return;

  const oldMark = parseFloat(pos.markPrice || 0);
  if (oldMark === newMarkPrice) return;

  pos.markPrice = newMarkPrice;
  const amt = parseFloat(pos.positionAmt || 0);
  const entryPrice = parseFloat(pos.entryPrice || 0);
  const leverage = parseInt(pos.leverage || 10, 10);

  // Recalculate PnL
  const livePnl = (newMarkPrice - entryPrice) * amt;
  pos.unRealizedProfit = livePnl;
  pos.unrealizedProfit = livePnl;

  const notional = Math.abs(amt * newMarkPrice);
  pos.notional = notional;

  // Skip card/balance DOM work when the Positions sheet is closed
  if (posLiveState.isSheetOpen) {
    const card = getPositionCardElement(sym);
    if (card) {
      updatePositionCard(card, pos, oldMark);
    }
    updateAggregatedBalances();
  }

  if (sym === state.symbol) {
    updateOpenedPositionPriceLines();
  }
}

/**
 * Connect WebSocket for active position mark prices (1s ticks)
 */
function syncPositionsWebSocket(activePositions) {
  if (!activePositions || activePositions.length === 0) {
    disconnectPositionsWebSocket();
    return;
  }

  // Only run WS if sheet is open to preserve mobile battery
  if (!posLiveState.isSheetOpen) {
    disconnectPositionsWebSocket();
    return;
  }

  const symbols = [...new Set(activePositions.map(p => p.symbol.toUpperCase()))].sort();
  const env = (state.binanceApi && state.binanceApi.env) || 'live';
  const isCombined = symbols.length > 1;
  const wsBase = typeof window.getBinanceMarketWsBase === 'function'
    ? window.getBinanceMarketWsBase(isCombined)
    : (isCombined ? (CONFIG.wsStreamBase || 'wss://fstream.binance.com/market/stream') : CONFIG.wsBase);
  const desiredStreams = symbols.map(s => `${s.toLowerCase()}@markPrice@1s`);
  const symbolsKey = `${env}|${symbols.join(',')}`;

  if (posLiveState.wsSymbolsKey === symbolsKey && posLiveState.ws && posLiveState.ws.readyState <= WebSocket.OPEN) {
    return; // Already connected to these symbols in this env
  }

  disconnectPositionsWebSocket();

  const streamBaseId = (state.binanceApi && state.binanceApi.env === 'testnet')
    ? (CONFIG.wsTestnetBase || 'wss://stream.binancefuture.com/market/ws')
    : CONFIG.wsBase;
  const streamsToSubscribe = registerMarketStreams('positions-manager', streamBaseId, desiredStreams);
  if (streamsToSubscribe.length === 0) {
    return; // Already subscribed by another owner for exact same base + symbol + stream type
  }

  posLiveState.wsSymbolsKey = symbolsKey;
  posLiveState.wsSymbolsSet = new Set(symbols);
  posLiveState.wsStreamBase = wsBase;

  try {
    let wsUrl = '';
    if (streamsToSubscribe.length === 1 && !isCombined) {
      wsUrl = `${wsBase}/${streamsToSubscribe[0]}`;
    } else {
      const combinedBase = typeof window.getBinanceMarketWsBase === 'function'
        ? window.getBinanceMarketWsBase(true)
        : (CONFIG.wsStreamBase || 'wss://fstream.binance.com/market/stream');
      wsUrl = `${combinedBase}?streams=${streamsToSubscribe.join('/')}`;
    }

    const ws = new WebSocket(wsUrl);
    posLiveState.ws = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        const data = msg.data || msg;
        if (data && (data.e === 'markPriceUpdate' || data.p)) {
          const sym = data.s;
          const markPrice = parseFloat(data.p);
          if (sym && !isNaN(markPrice) && markPrice > 0) {
            handleLiveMarkPriceUpdate(sym, markPrice);
          }
        }
      } catch (_) {}
    };

    ws.onerror = () => {
      // Background REST poll or kline ticks automatically cover updates
    };

    ws.onclose = () => {
      posLiveState.ws = null;
      unregisterMarketStreams('positions-manager');
      clearTimeout(posLiveState.wsReconnectTimer);
      if (posLiveState.isSheetOpen && posLiveState.activePositions.length > 0 && !document.hidden) {
        posLiveState.wsReconnectTimer = setTimeout(() => {
          if (posLiveState.isSheetOpen && !document.hidden) {
            syncPositionsWebSocket(posLiveState.activePositions);
          }
        }, 3000);
      }
    };
  } catch (err) {
    unregisterMarketStreams('positions-manager');
    console.warn('Positions WebSocket error:', err.message);
  }
}

function disconnectPositionsWebSocket() {
  clearTimeout(posLiveState.wsReconnectTimer);
  posLiveState.wsReconnectTimer = null;
  unregisterMarketStreams('positions-manager');
  if (posLiveState.ws) {
    try {
      posLiveState.ws.onclose = null;
      posLiveState.ws.onerror = null;
      posLiveState.ws.onmessage = null;
      posLiveState.ws.close();
    } catch (_) {}
    posLiveState.ws = null;
  }
  posLiveState.wsSymbolsKey = '';
  posLiveState.wsSymbolsSet.clear();
  posLiveState.wsStreamBase = '';
}

function getPositionsApiCreds() {
  const key = (state.binanceApi.key || '').trim();
  const secret = (state.binanceApi.secret || '').trim();
  const env = state.binanceApi.env || 'live';
  const proxy = (state.binanceApi.proxy || '').trim();
  return {
    key,
    secret,
    envKey: `${env}|${proxy}|${key}`,
  };
}

function clearUdsTimers() {
  const uds = posLiveState.uds;
  clearInterval(uds.keepaliveTimer);
  uds.keepaliveTimer = null;
  clearTimeout(uds.reconnectTimer);
  uds.reconnectTimer = null;
  clearTimeout(uds.reconcileTimer);
  uds.reconcileTimer = null;
  for (const t of uds.orderSyncTimers.values()) {
    clearTimeout(t);
  }
  uds.orderSyncTimers.clear();
}

function stopUserDataStream({ deleteRemote = false } = {}) {
  const uds = posLiveState.uds;
  uds.connectSeq++;
  clearUdsTimers();

  const oldKey = uds.listenKey;
  uds.listenKey = '';
  uds.status = 'idle';
  uds.backoffMs = 2000;
  uds.envKey = '';

  if (uds.ws) {
    try {
      uds.ws.onopen = null;
      uds.ws.onmessage = null;
      uds.ws.onerror = null;
      uds.ws.onclose = null;
      uds.ws.close();
    } catch (_) {}
    uds.ws = null;
  }

  if (deleteRemote && oldKey && typeof window.closeListenKey === 'function') {
    window.closeListenKey(deleteRemote === 'keepalive').catch(() => {});
  }
}

function scheduleDebouncedReconcile(delayMs = 250) {
  const uds = posLiveState.uds;
  clearTimeout(uds.reconcileTimer);
  uds.reconcileTimer = setTimeout(() => {
    uds.reconcileTimer = null;
    if (!document.hidden) {
      loadPositionsAndBalance({ silent: true, force: true });
    }
  }, delayMs);
}

function scheduleDebouncedOrderRefresh(symbol, delayMs = 200) {
  if (!symbol) return;
  const sym = symbol.toUpperCase();
  const uds = posLiveState.uds;
  const prev = uds.orderSyncTimers.get(sym);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    uds.orderSyncTimers.delete(sym);
    delete lastOrderFetchTimes[sym];
    fetchOpenedPositionOrders(sym, 0);
  }, delayMs);
  uds.orderSyncTimers.set(sym, timer);
}

function handleAccountUpdateEvent(msg) {
  const acct = msg && msg.a;
  if (!acct) return;

  let balanceMutated = false;
  if (Array.isArray(acct.B)) {
    const usdtBal = acct.B.find(b => b.a === 'USDT');
    if (usdtBal) {
      const nextWallet = parseFloat(usdtBal.wb || 0);
      if (!Number.isNaN(nextWallet)) {
        balanceMutated = true;
        posLiveState.walletBalance = nextWallet;
        state.binanceApi.totalBalance = nextWallet;
        if (dom.balTotalWallet) {
          dom.balTotalWallet.textContent = `$${nextWallet.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        }
      }
    }
  }

  let structureOrSizeChanged = false;
  if (Array.isArray(acct.P)) {
    const positions = posLiveState.activePositions ? posLiveState.activePositions.slice() : [];
    for (let i = 0; i < acct.P.length; i++) {
      const upd = acct.P[i];
      if (!upd || !upd.s) continue;
      const sym = String(upd.s).toUpperCase();
      const ps = upd.ps || 'BOTH';
      const amt = parseFloat(upd.pa || 0);
      if (Number.isNaN(amt)) continue;

      const idx = positions.findIndex(p => p.symbol === sym && ((p.positionSide || 'BOTH') === ps || !upd.ps));
      if (Math.abs(amt) === 0) {
        if (idx !== -1) {
          positions.splice(idx, 1);
          structureOrSizeChanged = true;
        }
        continue;
      }

      if (idx !== -1) {
        const existing = positions[idx];
        const prevAmt = parseFloat(existing.positionAmt || 0);
        if (prevAmt !== amt) structureOrSizeChanged = true;
        existing.positionAmt = String(upd.pa);
        if (upd.ep !== undefined) existing.entryPrice = String(upd.ep);
        if (upd.up !== undefined) {
          existing.unRealizedProfit = String(upd.up);
          existing.unrealizedProfit = String(upd.up);
        }
        if (upd.mt !== undefined) existing.marginType = upd.mt;
        if (upd.iw !== undefined) existing.isolatedWallet = upd.iw;
        existing.positionSide = ps;
        if (!parseFloat(existing.markPrice || 0) && sym === state.symbol && state.currentPrice > 0) {
          existing.markPrice = String(state.currentPrice);
        }
      } else {
        structureOrSizeChanged = true;
        const fallbackMark = (sym === state.symbol && state.currentPrice > 0) ? state.currentPrice : parseFloat(upd.ep || 0);
        positions.push({
          symbol: sym,
          positionAmt: String(upd.pa),
          entryPrice: String(upd.ep || 0),
          markPrice: String(fallbackMark || 0),
          unRealizedProfit: String(upd.up || 0),
          unrealizedProfit: String(upd.up || 0),
          liquidationPrice: '0',
          leverage: String((state.orderForm && state.orderForm.leverage) || 10),
          marginType: upd.mt || 'cross',
          isolatedWallet: String(upd.iw || 0),
          positionSide: ps,
        });
      }
    }
    posLiveState.activePositions = positions;
  }

  updateAggregatedBalances();
  reconcileActivePositionsUI();
  updateOpenedPositionPriceLines();

  // ACCOUNT_UPDATE omits availableBalance, liquidationPrice, and leverage:
  // run one debounced REST reconciliation when balance/position structure mutates.
  if (structureOrSizeChanged || balanceMutated) {
    scheduleDebouncedReconcile(250);
  }
}

function handleOrderUpdateEvent(msg) {
  const o = msg && msg.o;
  if (!o || !o.s) return;
  const sym = String(o.s).toUpperCase();
  const status = String(o.X || '').toUpperCase();
  const relevantStatus = ['NEW', 'CANCELED', 'EXPIRED', 'FILLED', 'FINISHED', 'TRIGGERED', 'REJECTED'];
  if (!relevantStatus.includes(status)) return;

  const isTrackedSym = sym === state.symbol || (posLiveState.activePositions || []).some(p => p.symbol === sym);
  if (isTrackedSym) {
    scheduleDebouncedOrderRefresh(sym, 200);
  }
}

function handleUserDataStreamDrop({ expired = false } = {}) {
  const uds = posLiveState.uds;
  clearInterval(uds.keepaliveTimer);
  uds.keepaliveTimer = null;
  clearTimeout(uds.reconnectTimer);
  uds.reconnectTimer = null;

  if (uds.ws) {
    try {
      uds.ws.onopen = null;
      uds.ws.onmessage = null;
      uds.ws.onerror = null;
      uds.ws.onclose = null;
      uds.ws.close();
    } catch (_) {}
    uds.ws = null;
  }

  if (expired) {
    uds.listenKey = '';
    uds.backoffMs = 2000;
  }

  const { key, secret } = getPositionsApiCreds();
  if (!key || !secret) {
    uds.status = 'idle';
    return;
  }

  // Fallback condition: immediately enable 2.5s/12s REST polling while UDS is down/reconnecting
  uds.status = 'reconnecting';
  scheduleNextPoll();

  if (document.hidden) return;

  const delay = expired ? 500 : uds.backoffMs;
  uds.backoffMs = Math.min(60000, Math.round(uds.backoffMs * 2));
  uds.reconnectTimer = setTimeout(() => {
    uds.reconnectTimer = null;
    startUserDataStream();
  }, delay);
}

async function startUserDataStream() {
  const { key, secret, envKey } = getPositionsApiCreds();
  if (!key || !secret) {
    stopUserDataStream();
    return;
  }
  if (document.hidden) return;
  if (typeof window.createListenKey !== 'function' || typeof window.getBinancePrivateWsBase !== 'function') {
    scheduleNextPoll();
    return;
  }

  const uds = posLiveState.uds;
  if (uds.envKey && uds.envKey !== envKey) {
    stopUserDataStream({ deleteRemote: true });
  }
  if (uds.ws && uds.ws.readyState <= WebSocket.OPEN && uds.envKey === envKey) {
    return;
  }
  if (uds.status === 'connecting' && uds.envKey === envKey) {
    return;
  }

  clearTimeout(uds.reconnectTimer);
  uds.reconnectTimer = null;

  const seq = ++uds.connectSeq;
  uds.status = 'connecting';
  uds.envKey = envKey;
  uds.connectStartedAt = Date.now();

  // Keep adaptive REST polling active until UDS socket confirms open
  scheduleNextPoll();

  try {
    const listenKey = await window.createListenKey();
    if (seq !== uds.connectSeq || document.hidden) return;
    const latestCreds = getPositionsApiCreds();
    if (!latestCreds.key || !latestCreds.secret || latestCreds.envKey !== envKey) return;

    uds.listenKey = listenKey;
    const wsUrl = `${window.getBinancePrivateWsBase()}/${listenKey}`;
    const ws = new WebSocket(wsUrl);
    uds.ws = ws;

    ws.onopen = () => {
      if (seq !== uds.connectSeq || uds.ws !== ws) return;
      uds.status = 'open';
      uds.backoffMs = 2000;
      uds.lastKeepaliveAt = Date.now();
      clearPollTimer();

      clearInterval(uds.keepaliveTimer);
      uds.keepaliveTimer = setInterval(async () => {
        if (uds.status !== 'open' || !uds.listenKey) return;
        try {
          if (typeof window.keepaliveListenKey === 'function') {
            await window.keepaliveListenKey();
            uds.lastKeepaliveAt = Date.now();
          }
        } catch (err) {
          console.warn('UDS listenKey keepalive failed:', err.message);
          handleUserDataStreamDrop({ expired: true });
        }
      }, 45 * 60 * 1000);

      // Ensure authoritative baseline state after connect/reconnect without double-fetching fresh startup data
      const syncAlreadyCurrent = posLiveState.lastSyncStartedAt >= uds.connectStartedAt || posLiveState.lastSyncTime >= uds.connectStartedAt;
      if (!syncAlreadyCurrent) {
        loadPositionsAndBalance({ silent: true, force: true });
      }
    };

    ws.onmessage = (ev) => {
      if (seq !== uds.connectSeq) return;
      try {
        const msg = JSON.parse(ev.data);
        if (!msg || !msg.e) return;
        if (msg.e === 'ACCOUNT_UPDATE') {
          handleAccountUpdateEvent(msg);
        } else if (msg.e === 'ORDER_TRADE_UPDATE' || msg.e === 'ALGO_UPDATE') {
          handleOrderUpdateEvent(msg);
        } else if (msg.e === 'listenKeyExpired') {
          handleUserDataStreamDrop({ expired: true });
        }
      } catch (_) {}
    };

    ws.onerror = () => {
      // onclose handles fallback & reconnect
    };

    ws.onclose = () => {
      if (seq !== uds.connectSeq) return;
      handleUserDataStreamDrop();
    };
  } catch (err) {
    if (seq !== uds.connectSeq) return;
    console.warn('UDS listenKey init failed, staying on REST fallback:', err.message);
    handleUserDataStreamDrop();
  }
}

function clearPollTimer() {
  clearTimeout(posLiveState.pollTimer);
  posLiveState.pollTimer = null;
  posLiveState.pollDueAt = 0;
}

/**
 * Adaptive Polling Scheduler (REST Fallback)
 * Runs only when User Data Stream is not healthy/open.
 * High frequency (2.5s) when sheet is open; background frequency (12s) when closed.
 */
function scheduleNextPoll() {
  if (document.hidden) {
    clearPollTimer();
    return; // Paused when tab is hidden
  }

  const { key, secret } = getPositionsApiCreds();
  if (!key || !secret) {
    clearPollTimer();
    return;
  }

  if (posLiveState.uds && posLiveState.uds.status === 'open') {
    clearPollTimer(); // Healthy UDS replaces periodic REST polling
    return;
  }

  const interval = posLiveState.isSheetOpen ? 2500 : 12000;
  const now = Date.now();
  // Preserve an active fallback timer unless switching to a shorter cadence (e.g. sheet opened)
  if (posLiveState.pollTimer && posLiveState.pollDueAt > 0 && (posLiveState.pollDueAt - now) <= interval) {
    return;
  }

  clearPollTimer();
  posLiveState.pollDueAt = now + interval;
  posLiveState.pollTimer = setTimeout(async () => {
    posLiveState.pollTimer = null;
    posLiveState.pollDueAt = 0;
    await loadPositionsAndBalance({ silent: true });
  }, interval);
}

function pausePositionsBackgroundWork() {
  clearPollTimer();
  clearTimeout(posLiveState.wsReconnectTimer);
  posLiveState.wsReconnectTimer = null;
  clearTimeout(posLiveState.uds.reconnectTimer);
  posLiveState.uds.reconnectTimer = null;
}

function resumePositionsBackgroundWork({ hiddenDuration = 0 } = {}) {
  const { key, secret } = getPositionsApiCreds();
  if (!key || !secret) return;

  if (posLiveState.isSheetOpen && posLiveState.activePositions.length > 0) {
    syncPositionsWebSocket(posLiveState.activePositions);
  }
  const uds = posLiveState.uds;
  if (uds.status !== 'open') {
    startUserDataStream();
  } else if (uds.listenKey && (Date.now() - uds.lastKeepaliveAt) > 30 * 60 * 1000 && typeof window.keepaliveListenKey === 'function') {
    window.keepaliveListenKey()
      .then(() => { uds.lastKeepaliveAt = Date.now(); })
      .catch(() => { handleUserDataStreamDrop({ expired: true }); });
  }
  if (hiddenDuration > 4000 || uds.status !== 'open') {
    loadPositionsAndBalance({ silent: true });
  }
}

function reconcileActivePositionsUI() {
  const activePositions = posLiveState.activePositions || [];

  if (dom.dockPosBadge) {
    if (activePositions.length > 0) {
      dom.dockPosBadge.textContent = activePositions.length;
      dom.dockPosBadge.classList.remove('hidden');
    } else {
      dom.dockPosBadge.classList.add('hidden');
    }
  }

  if (dom.posSecCount) {
    dom.posSecCount.textContent = `${activePositions.length} Open`;
  }

  if (dom.openPositionsContainer) {
    if (activePositions.length === 0) {
      disconnectPositionsWebSocket();
      posLiveState.activeSymbolsSignature = '';
      cardBySymbolMap.clear();
      dom.openPositionsContainer.innerHTML = `
        <div class="pos-empty-state">
          <span style="font-size: 32px; margin-bottom: 8px;">📈</span>
          <span style="font-weight: 700; color: var(--text-main); margin-bottom: 4px; font-size: 14px;">No Open Positions</span>
          <span style="font-size: 12px; color: var(--text-muted); text-align: center; line-height: 1.4; max-width: 260px;">You have no active USDⓈ-M Futures positions open on Binance.</span>
        </div>
      `;
    } else {
      const newSig = activePositions.map(p => `${p.symbol}:${p.positionSide || ''}:${parseFloat(p.positionAmt) > 0 ? 'L' : 'S'}`).sort().join('|');
      const hasExistingCards = cardBySymbolMap.size > 0 || !!dom.openPositionsContainer.querySelector('.pos-card');

      if (newSig === posLiveState.activeSymbolsSignature && hasExistingCards) {
        for (let i = 0; i < activePositions.length; i++) {
          const pos = activePositions[i];
          const card = getPositionCardElement(pos.symbol);
          if (card) updatePositionCard(card, pos);
        }
      } else {
        posLiveState.activeSymbolsSignature = newSig;
        dom.openPositionsContainer.innerHTML = activePositions.map(pos => renderPositionCardHtml(pos)).join('');
        rebuildCardIndex();
      }

      syncPositionsWebSocket(activePositions);
    }
  }
}

/**
 * Main Data Loader & Reconciler
 */
async function loadPositionsAndBalance(options = {}) {
  const isForce = !!options.force;
  const isSilent = !!options.silent && !isForce;

  if (isLoadingPositions) {
    if (isForce) pendingForcedSync = true;
    return;
  }

  const key = (state.binanceApi.key || '').trim();
  const secret = (state.binanceApi.secret || '').trim();

  const isLive = state.binanceApi.env === 'live';
  if (dom.posListEnvTag) {
    dom.posListEnvTag.className = `pos-env-tag ${isLive ? 'live' : 'testnet'}`;
  }
  if (dom.posEnvLabel) {
    dom.posEnvLabel.textContent = isLive ? 'LIVE' : 'TESTNET';
  }

  // Handle Missing API Keys
  if (!key || !secret) {
    stopUserDataStream();
    disconnectPositionsWebSocket();
    clearPollTimer();
    posLiveState.activePositions = [];
    posLiveState.activeSymbolsSignature = '';
    cardBySymbolMap.clear();

    if (dom.openPositionsContainer) {
      dom.openPositionsContainer.innerHTML = `
        <div class="pos-empty-state">
          <span style="font-size: 32px; margin-bottom: 8px;">🔑</span>
          <span style="font-weight: 700; color: var(--text-main); margin-bottom: 4px; font-size: 14px;">Binance API Keys Required</span>
          <span style="font-size: 12px; color: var(--text-muted); text-align: center; margin-bottom: 14px; max-width: 280px; line-height: 1.4;">Configure your Binance API Key and Secret to view your real-time open positions and account balance.</span>
          <button type="button" class="pos-sheet-preset" id="btn-open-api-from-pos" style="height: 36px; padding: 0 16px; font-size: 12px; font-weight: 700;">🔑 Configure API Keys</button>
        </div>
      `;
      const cfgBtn = document.getElementById('btn-open-api-from-pos');
      if (cfgBtn) {
        cfgBtn.addEventListener('click', () => {
          closeAllSheets();
          openApiSheet();
        });
      }
    }
    if (dom.balTotalWallet) dom.balTotalWallet.textContent = '$0.00';
    if (dom.balMarginTotal) dom.balMarginTotal.textContent = '$0.00';
    if (dom.balAvailable) dom.balAvailable.textContent = '$0.00';
    if (dom.balUnrealizedPnl) {
      dom.balUnrealizedPnl.className = 'bal-val bal-pnl-val';
      dom.balUnrealizedPnl.textContent = '$0.00';
    }
    if (dom.posSecCount) dom.posSecCount.textContent = '0 Open';
    if (dom.dockPosBadge) dom.dockPosBadge.classList.add('hidden');
    return;
  }

  try {
    isLoadingPositions = true;
    posLiveState.lastSyncStartedAt = Date.now();
    if (isForce || !isSilent) {
      if (dom.btnRefreshPositions) dom.btnRefreshPositions.classList.add('rotating');
    }

    if (typeof window.syncBinanceServerTimeIfStale === 'function') {
      await window.syncBinanceServerTimeIfStale(300000);
    } else {
      await syncBinanceServerTime();
    }

    // Fetch account data (includes USDT balance & positions) and position risks in parallel
    const [accountData, riskData] = await Promise.all([
      binanceSignedRequest('/fapi/v2/account', 'GET'),
      binanceSignedRequest('/fapi/v2/positionRisk', 'GET').catch(() => null),
    ]);

    // Account Balance Overview: USDT is the quote asset for all traded pairs
    const usdtAsset = Array.isArray(accountData?.assets) ? accountData.assets.find(a => a.asset === 'USDT') : null;

    // Extract USDT amounts
    const walletBalance = parseFloat(usdtAsset?.walletBalance || accountData?.totalWalletBalance || 0);
    const availableBalance = parseFloat(usdtAsset?.availableBalance || accountData?.availableBalance || walletBalance);
    const unrealizedProfit = parseFloat(usdtAsset?.unrealizedProfit || accountData?.totalUnrealizedProfit || 0);
    const marginBalance = parseFloat(usdtAsset?.marginBalance || accountData?.totalMarginBalance || (walletBalance + unrealizedProfit));
    const activeAsset = 'USDT';

    posLiveState.walletBalance = walletBalance;
    posLiveState.marginBalance = marginBalance;
    posLiveState.unrealizedProfit = unrealizedProfit;
    posLiveState.availableBalance = availableBalance;
    posLiveState.activeAsset = activeAsset;

    state.binanceApi.availBalance = availableBalance;
    state.binanceApi.totalBalance = walletBalance;

    if (dom.balTotalWallet) {
      dom.balTotalWallet.textContent = `$${walletBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (dom.balUnit) {
      dom.balUnit.textContent = activeAsset;
    }
    if (dom.balMarginTotal) {
      dom.balMarginTotal.textContent = `$${marginBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (dom.balAvailable) {
      dom.balAvailable.textContent = `$${availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (dom.confirmAvailBal) {
      dom.confirmAvailBal.textContent = `Avail: $${availableBalance.toFixed(2)} ${activeAsset}`;
    }

    if (dom.balUnrealizedPnl) {
      const isBull = unrealizedProfit >= 0;
      const pnlPct = walletBalance > 0 ? ((unrealizedProfit / walletBalance) * 100) : 0;
      dom.balUnrealizedPnl.className = `bal-val bal-pnl-val ${isBull ? 'bull' : 'bear'}`;
      dom.balUnrealizedPnl.textContent = `${isBull ? '+' : ''}$${unrealizedProfit.toFixed(2)} (${isBull ? '+' : ''}${pnlPct.toFixed(2)}%)`;
    }
    // Merge Active Positions & Reconcile UI
    const sourceList = (Array.isArray(riskData) && riskData.length > 0) ? riskData : (accountData.positions || []);
    posLiveState.activePositions = sourceList.filter(p => Math.abs(parseFloat(p.positionAmt || 0)) > 0);
    reconcileActivePositionsUI();

    // Synchronize opened position on-chart price lines (ENTRY, TP, SL, LIQ)
    updateOpenedPositionPriceLines();

    posLiveState.lastSyncTime = Date.now();
    posLiveState.consecutiveErrors = 0;

  } catch (err) {
    posLiveState.consecutiveErrors++;
    console.warn('Positions sync error:', err.message);

    // Only render full error empty state if forced, persistent errors, or no cards currently displayed
    const hasExistingCards = dom.openPositionsContainer && !!dom.openPositionsContainer.querySelector('.pos-card');
    if (dom.openPositionsContainer && (isForce || posLiveState.consecutiveErrors >= 3 || !hasExistingCards)) {
      cardBySymbolMap.clear();
      dom.openPositionsContainer.innerHTML = `
        <div class="pos-empty-state">
          <span style="font-size: 32px; margin-bottom: 8px;">⚠️</span>
          <span style="font-weight: 700; color: var(--color-bear); margin-bottom: 4px;">Failed to Load Positions</span>
          <span style="font-size: 12px; color: var(--text-muted); text-align: center; margin-bottom: 12px; max-width: 260px;">${err.message || 'Check your network or API keys.'}</span>
          <button type="button" class="pos-sheet-preset" id="btn-retry-pos-load" style="height: 32px; padding: 0 14px; font-size: 12px; font-weight: 700;">🔄 Retry</button>
        </div>
      `;
      const retryBtn = document.getElementById('btn-retry-pos-load');
      if (retryBtn) retryBtn.addEventListener('click', () => loadPositionsAndBalance({ force: true }));
    }
  } finally {
    isLoadingPositions = false;
    if (dom.btnRefreshPositions && (isForce || !isSilent)) {
      dom.btnRefreshPositions.classList.remove('rotating');
    }
    if (pendingForcedSync) {
      pendingForcedSync = false;
      loadPositionsAndBalance({ silent: true, force: true });
    } else {
      scheduleNextPoll();
    }
  }
}

/**
 * Open Positions Sheet & Trigger Instant Fast Sync
 */
function openPositionsSheet() {
  haptic(15);
  openSheet(dom.posListBackdrop);
  posLiveState.isSheetOpen = true;
  loadPositionsAndBalance({ silent: false, force: false });
  syncPositionsWebSocket(posLiveState.activePositions);
  scheduleNextPoll();
}

// =========================================================================
// OPENED POSITION ON-CHART PRICE LINES (ENTRY, TP, SL, LIQ)
// =========================================================================

const openedPositionOrders = {}; // symbol -> { tpPrice, slPrice, entryPrice, isLong }
const lastOrderFetchTimes = {}; // symbol -> timestamp
const inFlightOrderFetches = new Set();

const openedPositionLinesByPane = new Map();

function clearOpenedPositionPriceLines() {
  for (const slot of openedPositionLinesByPane.values()) {
    if (slot.series) {
      for (const k of ['entry', 'tp', 'sl', 'liq']) {
        if (slot[k]) {
          try { slot.series.removePriceLine(slot[k]); } catch (_) {}
          slot[k] = null;
        }
      }
    }
    slot.series = null;
    slot.symbol = null;
    slot.lastKeys = null;
  }

  if (dom.posHudLiveOpen) {
    dom.posHudLiveOpen.classList.add('hidden');
  }
}

function syncOpenedLine(slot, key, series, opts, optKey) {
  if (!slot.lastKeys) slot.lastKeys = {};
  if (opts) {
    if (slot[key] && slot.lastKeys[key] === optKey) return;
    try {
      if (!slot[key]) slot[key] = series.createPriceLine(opts);
      else slot[key].applyOptions(opts);
      slot.lastKeys[key] = optKey;
    } catch (_) {}
  } else if (slot[key]) {
    try { series.removePriceLine(slot[key]); } catch (_) {}
    slot[key] = null;
    slot.lastKeys[key] = '';
  }
}

function saveOpenedPositionPlan(symbol, plan) {
  if (!symbol || !plan) return;
  symbol = symbol.trim().toUpperCase();
  openedPositionOrders[symbol] = {
    entryPrice: parseFloat(plan.entryPrice || 0),
    tpPrice: parseFloat(plan.tpPrice || 0),
    slPrice: parseFloat(plan.slPrice || 0),
    isLong: !!plan.isLong,
    timestamp: Date.now(),
  };
  delete lastOrderFetchTimes[symbol];
  try {
    localStorage.setItem('cc_open_pos_' + symbol, JSON.stringify(openedPositionOrders[symbol]));
  } catch (_) {}
  updateOpenedPositionPriceLines();
}

async function fetchOpenedPositionOrders(symbol, minIntervalMs = 4000) {
  if (!symbol || typeof symbol !== 'string') return;
  symbol = symbol.trim().toUpperCase();
  const key = (state.binanceApi.key || '').trim();
  const secret = (state.binanceApi.secret || '').trim();
  if (!key || !secret) return;
  if (inFlightOrderFetches.has(symbol)) return;

  const now = Date.now();
  if (lastOrderFetchTimes[symbol] && (now - lastOrderFetchTimes[symbol] < minIntervalMs)) {
    return;
  }
  lastOrderFetchTimes[symbol] = now;
  inFlightOrderFetches.add(symbol);

  try {
    let algoOk = true;
    let regOk = true;
    const [algoOrders, regOrders] = await Promise.all([
      binanceSignedRequest('/fapi/v1/openAlgoOrders', 'GET', { symbol }).catch(() => { algoOk = false; return []; }),
      binanceSignedRequest('/fapi/v1/openOrders', 'GET', { symbol }).catch(() => { regOk = false; return []; })
    ]);

    const all = [...(Array.isArray(algoOrders) ? algoOrders : []), ...(Array.isArray(regOrders) ? regOrders : [])];
    const pos = (posLiveState.activePositions || []).find(p => p.symbol === symbol && Math.abs(parseFloat(p.positionAmt || 0)) > 0);
    const isLong = pos ? (parseFloat(pos.positionAmt) > 0) : (openedPositionOrders[symbol]?.isLong ?? true);
    const entryPrice = pos ? parseFloat(pos.entryPrice || 0) : (openedPositionOrders[symbol]?.entryPrice || 0);

    let tp = 0;
    let sl = 0;

    for (const o of all) {
      const oType = (o.orderType || o.type || '').toUpperCase();
      const oPrice = parseFloat(o.triggerPrice || o.stopPrice || o.price || 0);
      if (!oPrice || oPrice <= 0) continue;

      const isExitSide = isLong ? (o.side === 'SELL') : (o.side === 'BUY');
      if (!isExitSide) continue;

      if (oType.includes('TAKE_PROFIT') || (entryPrice > 0 && (isLong ? oPrice > entryPrice : oPrice < entryPrice) && (o.reduceOnly === true || o.closePosition === true || oType.includes('LIMIT')))) {
        if (!tp || (isLong ? oPrice < tp : oPrice > tp)) {
          tp = oPrice;
        }
      } else if (oType.includes('STOP') || (entryPrice > 0 && (isLong ? oPrice < entryPrice : oPrice > entryPrice) && (o.reduceOnly === true || o.closePosition === true))) {
        if (!sl || (isLong ? oPrice > sl : oPrice < sl)) {
          sl = oPrice;
        }
      }
    }

    if (!openedPositionOrders[symbol]) {
      openedPositionOrders[symbol] = {};
    }
    if (algoOk || regOk) {
      openedPositionOrders[symbol].tpPrice = tp;
      openedPositionOrders[symbol].slPrice = sl;
    } else {
      if (tp > 0) openedPositionOrders[symbol].tpPrice = tp;
      if (sl > 0) openedPositionOrders[symbol].slPrice = sl;
    }
    if (entryPrice > 0) openedPositionOrders[symbol].entryPrice = entryPrice;
    openedPositionOrders[symbol].isLong = isLong;

    try {
      localStorage.setItem('cc_open_pos_' + symbol, JSON.stringify(openedPositionOrders[symbol]));
    } catch (_) {}

    updateOpenedPositionPriceLines();
  } catch (e) {
    console.warn('fetchOpenedPositionOrders error:', e.message);
  } finally {
    inFlightOrderFetches.delete(symbol);
  }
}

function updateOpenedPositionPriceLines() {
  const currentSymbol = state.symbol;
  if (!currentSymbol) {
    clearOpenedPositionPriceLines();
    return;
  }

  // Check if position is active on current symbol
  const openPos = (posLiveState.activePositions || []).find(p => p.symbol === currentSymbol && Math.abs(parseFloat(p.positionAmt || 0)) > 0);
  if (!openPos) {
    clearOpenedPositionPriceLines();
    return;
  }

  const amt = parseFloat(openPos.positionAmt || 0);
  const isLong = amt > 0;
  const entryPrice = parseFloat(openPos.entryPrice || 0);
  const markPrice = parseFloat(openPos.markPrice || state.currentPrice || entryPrice);
  const liqPrice = parseFloat(openPos.liquidationPrice || 0);
  const pnl = parseFloat(openPos.unRealizedProfit || openPos.unrealizedProfit || ((markPrice - entryPrice) * amt));

  // Retrieve TP and SL from in-memory cache or localStorage
  if (!openedPositionOrders[currentSymbol]) {
    try {
      const saved = JSON.parse(localStorage.getItem('cc_open_pos_' + currentSymbol));
      if (saved && typeof saved === 'object') {
        openedPositionOrders[currentSymbol] = saved;
      } else {
        openedPositionOrders[currentSymbol] = {};
      }
    } catch (_) {
      openedPositionOrders[currentSymbol] = {};
    }
  }

  const cached = openedPositionOrders[currentSymbol] || {};
  let tpPrice = cached.tpPrice ? parseFloat(cached.tpPrice) : 0;
  let slPrice = cached.slPrice ? parseFloat(cached.slPrice) : 0;

  // Throttled background refresh of orders from exchange (15s cadence)
  fetchOpenedPositionOrders(currentSymbol, 15000);

  // Build price line options shared across both chart panes
  const posTag = isLong ? 'OPEN LONG' : 'OPEN SHORT';
  const pnlSign = pnl >= 0 ? '+' : '';
  const pnlFixed = pnl.toFixed(2);
  const entryTitle = `${posTag} @ $${formatPrice(entryPrice, currentSymbol)} (PnL: ${pnlSign}$${pnlFixed})`;
  const entryKey = entryPrice > 0 ? `${entryPrice}|${isLong}|${entryTitle}` : '';
  const entryOpts = entryPrice > 0 ? {
    price: entryPrice,
    color: isLong ? 'rgba(41, 98, 255, 0.9)' : 'rgba(255, 109, 0, 0.9)',
    lineWidth: 2,
    lineStyle: LightweightCharts.LineStyle.Solid,
    axisLabelVisible: true,
    title: entryTitle,
  } : null;

  const tpPct = entryPrice > 0 ? (isLong ? ((tpPrice - entryPrice) / entryPrice * 100) : ((entryPrice - tpPrice) / entryPrice * 100)) : 0;
  const tpTitle = tpPrice > 0 ? `OPEN TP: $${formatPrice(tpPrice, currentSymbol)} (+${tpPct.toFixed(2)}%)` : '';
  const tpKey = tpPrice > 0 ? `${tpPrice}|${tpTitle}` : '';
  const tpOpts = tpPrice > 0 ? {
    price: tpPrice,
    color: '#0ecb81',
    lineWidth: 2,
    lineStyle: LightweightCharts.LineStyle.Dashed,
    axisLabelVisible: true,
    title: tpTitle,
  } : null;

  const slPct = entryPrice > 0 ? (isLong ? ((entryPrice - slPrice) / entryPrice * 100) : ((slPrice - entryPrice) / entryPrice * 100)) : 0;
  const slTitle = slPrice > 0 ? `OPEN SL: $${formatPrice(slPrice, currentSymbol)} (-${slPct.toFixed(2)}%)` : '';
  const slKey = slPrice > 0 ? `${slPrice}|${slTitle}` : '';
  const slOpts = slPrice > 0 ? {
    price: slPrice,
    color: '#f6465d',
    lineWidth: 2,
    lineStyle: LightweightCharts.LineStyle.Dashed,
    axisLabelVisible: true,
    title: slTitle,
  } : null;

  const liqTitle = liqPrice > 0 ? `LIQ: $${formatPrice(liqPrice, currentSymbol)}` : '';
  const liqKey = liqPrice > 0 ? `${liqPrice}|${liqTitle}` : '';
  const liqOpts = liqPrice > 0 ? {
    price: liqPrice,
    color: '#ff334b',
    lineWidth: 1,
    lineStyle: LightweightCharts.LineStyle.Dotted,
    axisLabelVisible: true,
    title: liqTitle,
  } : null;

  const panes = window.chartPanes || [{ index: 0, candleSeries: window.candleSeries, lineSeries: window.lineSeries }];
  for (const pane of panes) {
    const targetSeries = (state.chartStyle === 'line' ? pane.lineSeries : pane.candleSeries);
    if (!targetSeries) continue;

    let slot = openedPositionLinesByPane.get(pane.index);
    if (!slot) {
      slot = { entry: null, tp: null, sl: null, liq: null, series: null, symbol: null, lastKeys: null };
      openedPositionLinesByPane.set(pane.index, slot);
    }

    if (slot.series && (slot.series !== targetSeries || slot.symbol !== currentSymbol)) {
      for (const k of ['entry', 'tp', 'sl', 'liq']) {
        if (slot[k]) {
          try { slot.series.removePriceLine(slot[k]); } catch (_) {}
          slot[k] = null;
        }
      }
      slot.lastKeys = null;
    }

    syncOpenedLine(slot, 'entry', targetSeries, entryOpts, entryKey);
    syncOpenedLine(slot, 'tp', targetSeries, tpOpts, tpKey);
    syncOpenedLine(slot, 'sl', targetSeries, slOpts, slKey);
    syncOpenedLine(slot, 'liq', targetSeries, liqOpts, liqKey);

    slot.series = targetSeries;
    slot.symbol = currentSymbol;
  }

  // 5. UPDATE LIVE ON-CHART HUD
  if (dom.posHudLiveOpen) {
    dom.posHudLiveOpen.classList.remove('hidden');
    if (dom.posLivePill) {
      dom.posLivePill.className = `pos-live-pill ${isLong ? 'long' : 'short'}`;
      dom.posLivePill.textContent = isLong ? 'OPEN LONG' : 'OPEN SHORT';
    }
    if (dom.posLivePnl) {
      const isBull = pnl >= 0;
      dom.posLivePnl.className = `pos-live-pnl ${isBull ? 'bull' : 'bear'}`;
      dom.posLivePnl.textContent = `${isBull ? '+' : ''}$${pnlFixed}`;
    }
    if (dom.posLiveTpsl) {
      const tpStr = tpPrice > 0 ? `$${formatPrice(tpPrice, currentSymbol)}` : '--';
      const slStr = slPrice > 0 ? `$${formatPrice(slPrice, currentSymbol)}` : '--';
      dom.posLiveTpsl.textContent = `TP: ${tpStr} | SL: ${slStr}`;
    }
  }
}


/**
 * Positions Manager Lifecycle Initializer
 */
function initPositionsManager() {
  const { key, secret } = getPositionsApiCreds();

  if (posLiveState.isInitialized) {
    if (!key || !secret) {
      loadPositionsAndBalance({ force: true });
      return;
    }
    startUserDataStream();
    loadPositionsAndBalance({ force: true });
    return;
  }
  posLiveState.isInitialized = true;

  // Observe Positions Bottom Sheet Open/Close State
  if (dom.posListBackdrop) {
    posLiveState.isSheetOpen = dom.posListBackdrop.classList.contains('open');

    const sheetObserver = new MutationObserver(() => {
      const isOpen = dom.posListBackdrop.classList.contains('open');
      if (isOpen !== posLiveState.isSheetOpen) {
        posLiveState.isSheetOpen = isOpen;
        if (isOpen) {
          // Instantly sync on sheet open and switch fallback polling cadence if UDS is offline
          loadPositionsAndBalance({ silent: false, force: false });
          syncPositionsWebSocket(posLiveState.activePositions);
          scheduleNextPoll();
        } else {
          // Closed: disconnect markPrice WS and throttle fallback polling if UDS is offline
          disconnectPositionsWebSocket();
          scheduleNextPoll();
        }
      }
    });
    sheetObserver.observe(dom.posListBackdrop, { attributes: true, attributeFilter: ['class'] });
  }

  // Initial load & User Data Stream startup if API keys configured
  if (key && secret) {
    startUserDataStream();
    loadPositionsAndBalance({ silent: true });
  }
}

// Live Price Tick Hook for Chart Symbol
window.onLivePriceTick = function(symbol, price) {
  if (!posLiveState.activePositions || posLiveState.activePositions.length === 0) return;
  // When @markPrice@1s WS is open for this symbol, avoid overwriting true markPrice with @kline last price
  if (
    posLiveState.ws &&
    posLiveState.ws.readyState === WebSocket.OPEN &&
    posLiveState.wsSymbolsSet &&
    posLiveState.wsSymbolsSet.has(symbol)
  ) {
    return;
  }
  handleLiveMarkPriceUpdate(symbol, price);
};

// Positions Sheet Listeners
if (dom.dockPositionsBtn) {
  dom.dockPositionsBtn.addEventListener('click', openPositionsSheet);
}
if (dom.posListClose) {
  dom.posListClose.addEventListener('click', closeAllSheets);
}
if (dom.btnRefreshPositions) {
  dom.btnRefreshPositions.addEventListener('click', () => {
    haptic(15);
    loadPositionsAndBalance({ force: true });
  });
}
if (dom.posListBackdrop) {
  dom.posListBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.posListBackdrop) closeAllSheets();
  });
}

if (dom.posHudLiveOpen) {
  dom.posHudLiveOpen.addEventListener('click', openPositionsSheet);
}
// Position Card Actions (Chart Switch & Market Close)
if (dom.openPositionsContainer) {
  dom.openPositionsContainer.addEventListener('click', async (e) => {
    const chartBtn = e.target.closest('button[data-action="chart"]');
    if (chartBtn && chartBtn.dataset.sym) {
      haptic(15);
      closeAllSheets();
      setSymbol(chartBtn.dataset.sym);
      return;
    }

    const closeBtn = e.target.closest('button[data-action="close"]');
    if (closeBtn && closeBtn.dataset.sym && closeBtn.dataset.amt) {
      haptic(25);
      const sym = closeBtn.dataset.sym;
      const amt = parseFloat(closeBtn.dataset.amt);
      const side = amt > 0 ? 'SELL' : 'BUY';
      const absAmt = Math.abs(amt);
      const qty = quantizeQuantity(sym, absAmt);

      const confirmed = window.confirm(`Close ${sym} ${amt > 0 ? 'LONG' : 'SHORT'} position (${qty}) at market price?`);
      if (!confirmed) return;

      try {
        closeBtn.disabled = true;
        closeBtn.textContent = 'Closing...';
        await binanceSignedRequest('/fapi/v1/order', 'POST', {
          symbol: sym,
          side,
          type: 'MARKET',
          quantity: qty,
          reduceOnly: 'true',
        });
        showToast(`✅ ${sym} position closed at market!`);
        haptic(35);
        playChime();
        await loadPositionsAndBalance({ force: true });
      } catch (err) {
        console.error('Market close failed:', err);
        showToast(`❌ Close failed: ${err.message}`, 4000);
      } finally {
        closeBtn.disabled = false;
        closeBtn.textContent = 'Market Close';
      }
    }
  });
}

// Expose position manager methods globally
window.posLiveState = posLiveState;
window.loadPositionsAndBalance = loadPositionsAndBalance;
window.openPositionsSheet = openPositionsSheet;
window.initPositionsManager = initPositionsManager;
window.syncPositionsWebSocket = syncPositionsWebSocket;
window.disconnectPositionsWebSocket = disconnectPositionsWebSocket;
window.startUserDataStream = startUserDataStream;
window.resetPositionsUserDataStream = () => stopUserDataStream({ deleteRemote: true });
window.stopPositionsUserDataStream = stopUserDataStream;
window.pausePositionsBackgroundWork = pausePositionsBackgroundWork;
window.resumePositionsBackgroundWork = resumePositionsBackgroundWork;
window.handleLiveMarkPriceUpdate = handleLiveMarkPriceUpdate;
window.saveOpenedPositionPlan = saveOpenedPositionPlan;
window.fetchOpenedPositionOrders = fetchOpenedPositionOrders;
window.updateOpenedPositionPriceLines = updateOpenedPositionPriceLines;
window.clearOpenedPositionPriceLines = clearOpenedPositionPriceLines;
