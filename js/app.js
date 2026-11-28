/**
 * Binance USDⓈ-M 5m Chart - Event Listeners & Application Bootstrap
 */

dom.dockIndicatorsBtn.addEventListener('click', () => openSheet(dom.indBackdrop));
dom.indCloseBtn.addEventListener('click', closeAllSheets);
dom.indBackdrop.addEventListener('click', e => {
  if (e.target === dom.indBackdrop) closeAllSheets();
});

// Indicator toggles
if (dom.togHighLow) {
  dom.togHighLow.checked = !!state.indicators.highLowLines;
  dom.togHighLow.addEventListener('change', e => {
    haptic(15);
    state.indicators.highLowLines = e.target.checked;
    try {
      localStorage.setItem('cc_ind_highlow', state.indicators.highLowLines ? '1' : '0');
    } catch (_) {}
    updateHighLowDistances();
    showToast(e.target.checked ? '24h High/Low Lines Shown' : '24h High/Low Lines Hidden');
  });
}

// Range HUD & 24h Stat columns click-to-cycle display format (% / $ / both)
if (dom.rangeHud) dom.rangeHud.addEventListener('click', cycleDistMode);
if (dom.col24hHigh) dom.col24hHigh.addEventListener('click', cycleDistMode);
if (dom.col24hLow) dom.col24hLow.addEventListener('click', cycleDistMode);
if (dom.col24hRange) dom.col24hRange.addEventListener('click', cycleDistMode);

dom.togBb.addEventListener('change', e => {
  haptic(15);
  state.indicators.bb = e.target.checked;
  for (const pane of chartPanes) {
    if (pane.bbUpperSeries) pane.bbUpperSeries.applyOptions({ visible: e.target.checked });
    if (pane.bbMiddleSeries) pane.bbMiddleSeries.applyOptions({ visible: e.target.checked });
    if (pane.bbLowerSeries) pane.bbLowerSeries.applyOptions({ visible: e.target.checked });
  }
  if (e.target.checked) renderChartData();
});

dom.togVol.addEventListener('change', e => {
  haptic(15);
  state.indicators.volume = e.target.checked;
  for (const pane of chartPanes) {
    if (pane.volumeSeries) pane.volumeSeries.applyOptions({ visible: e.target.checked });
    if (pane.chart) {
      pane.chart.priceScale('right').applyOptions({
        scaleMargins: { top: 0.06, bottom: e.target.checked ? 0.14 : 0.04 },
      });
    }
  }
});

dom.togHa.addEventListener('change', e => {
  haptic(15);
  state.chartStyle = e.target.checked ? 'heikin' : 'candles';
  state.isHeikinAshi = e.target.checked;
  try {
    localStorage.setItem('cc_chart_style', state.chartStyle);
  } catch (_) {}
  renderChartData();
  showToast(e.target.checked ? 'Heikin-Ashi Enabled' : 'Candlestick Enabled');
});

// Header Category Tag click listener (cycle category USDT -> Watchlist)
if (dom.headCatTag) {
  dom.headCatTag.addEventListener('click', () => {
    haptic(15);
    const order = ['usdt', 'watchlist'];
    const curIdx = order.indexOf(state.activeCategory);
    const nextCat = order[(curIdx + 1) % order.length];
    setActiveCategory(nextCat);
    showToast(`Category: ${getCategoryDisplayName(nextCat)}`);
  });
}

if (dom.prevChartBtn) {
  dom.prevChartBtn.addEventListener('click', switchChartPrev);
}

if (dom.nextChartBtn) {
  dom.nextChartBtn.addEventListener('click', switchChartNext);
}

if (dom.chartStyleBtn) {
  dom.chartStyleBtn.addEventListener('click', cycleChartStyle);
}

// Swipe Gestures on Top App Bar & Stats Ribbon
if (dom.statsRibbon) setupSwipeNavigation(dom.statsRibbon);
if (dom.appHeader) setupSwipeNavigation(dom.appHeader);

// Global Keyboard Shortcuts for Lightning Chart Switching
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    if (e.key === 'Escape') {
      closeAllSheets();
    }
    return;
  }

  if (e.key === 'Escape') {
    closeAllSheets();
    return;
  }

  // Delete active position drawing
  if ((e.key === 'Delete' || e.key === 'Backspace') && positionState.active) {
    e.preventDefault();
    clearPosition(true);
    return;
  }

  // Quick shortcuts: Alt+L or Shift+L for Long, Alt+S or Shift+S for Short
  if ((e.key === 'l' || e.key === 'L') && (e.altKey || e.shiftKey)) {
    e.preventDefault();
    drawPosition('long');
    return;
  }
  if ((e.key === 's' || e.key === 'S') && (e.altKey || e.shiftKey)) {
    e.preventDefault();
    drawPosition('short');
    return;
  }

  // Switch next / prev chart: Right / Left arrows, brackets [ ], or j / k
  if (e.key === 'ArrowRight' || e.key === ']' || e.key === 'j') {
    e.preventDefault();
    switchChartNext();
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === '[' || e.key === 'k') {
    e.preventDefault();
    switchChartPrev();
    return;
  }

  // Switch timeframe: Up / Down arrows (active pane)
  const activePane = getActivePane();
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    const curIdx = VALID_INTERVALS.indexOf(activePane.interval);
    if (curIdx > 0) setTimeframe(VALID_INTERVALS[curIdx - 1], activePane.index);
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    const curIdx = VALID_INTERVALS.indexOf(activePane.interval);
    if (curIdx !== -1 && curIdx < VALID_INTERVALS.length - 1) setTimeframe(VALID_INTERVALS[curIdx + 1], activePane.index);
    return;
  }

  // Number keys for timeframes: 1=1m, 2=3m, 3=5m, 4=15m, 5=30m, 6=1h, 7=4h, 8=1d
  const numMap = { '1': '1m', '2': '3m', '3': '5m', '4': '15m', '5': '30m', '6': '1h', '7': '4h', '8': '1d' };
  if (numMap[e.key]) {
    setTimeframe(numMap[e.key], activePane.index);
    return;
  }

  // 'c' or 'C' key to cycle chart style (Candlestick / Heikin-Ashi / Line)
  if (e.key.toLowerCase() === 'c') {
    cycleChartStyle();
    return;
  }

  // '/' or any single letter key A-Z: open pair search with that letter
  if (e.key === '/' || (/^[a-zA-Z]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey)) {
    e.preventDefault();
    openSheet(dom.marketBackdrop);
    dom.coinSearchInput.value = e.key === '/' ? '' : e.key.toUpperCase();
    renderSheetCoins();
    setTimeout(() => {
      dom.coinSearchInput.focus();
      dom.coinSearchInput.setSelectionRange(dom.coinSearchInput.value.length, dom.coinSearchInput.value.length);
    }, 60);
  }
});

// Timeframe Sheet Listeners (Slide-in from bottom)
function openTimeframeSheet(paneIndex = state.activePane) {
  state.tfTargetPane = paneIndex === 1 ? 1 : 0;
  setActivePane(state.tfTargetPane);
  openSheet(dom.tfSheetBackdrop);
  updateTimeframeUI();
}
if (dom.dockTfBtn) {
  dom.dockTfBtn.addEventListener('click', () => openTimeframeSheet(state.activePane));
}
if (dom.paneTfBtn0) {
  dom.paneTfBtn0.addEventListener('click', () => openTimeframeSheet(0));
}
if (dom.paneTfBtn1) {
  dom.paneTfBtn1.addEventListener('click', () => openTimeframeSheet(1));
}
if (dom.tfPaneTabs) {
  dom.tfPaneTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.tf-pane-tab');
    if (!tab) return;
    haptic(10);
    state.tfTargetPane = tab.dataset.pane === '1' ? 1 : 0;
    setActivePane(state.tfTargetPane);
    updateTimeframeUI();
  });
}
if (dom.tfSheetClose) {
  dom.tfSheetClose.addEventListener('click', closeAllSheets);
}
if (dom.tfSheetBackdrop) {
  dom.tfSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.tfSheetBackdrop) closeAllSheets();
  });
}
if (dom.tfSheetBody) {
  dom.tfSheetBody.addEventListener('click', (e) => {
    const card = e.target.closest('.tf-card');
    if (card && card.dataset.interval) {
      setTimeframe(card.dataset.interval, state.tfTargetPane);
    }
  });
}

// Focus active chart pane on touch/pointer inside chart canvas
chartPanes.forEach((pane) => {
  if (pane.container) {
    pane.container.addEventListener('pointerdown', () => setActivePane(pane.index), { capture: true, passive: true });
  }
});

// Also tap chart watermarks to open timeframe selector for that pane
if (dom.chartWatermark) {
  dom.chartWatermark.style.cursor = 'pointer';
  dom.chartWatermark.addEventListener('click', () => openTimeframeSheet(0));
}
if (dom.chartWatermark2) {
  dom.chartWatermark2.style.cursor = 'pointer';
  dom.chartWatermark2.addEventListener('click', () => openTimeframeSheet(1));
}

// Chart View (custom default candle count, saved in browser)
function syncViewSheetUI() {
  const n = state.visibleCandles || 0;
  if (dom.viewCandlesInput) dom.viewCandlesInput.value = n > 0 ? String(n) : '';
  if (dom.viewPresetRow) {
    dom.viewPresetRow.querySelectorAll('.pos-sheet-preset').forEach((b) => {
      b.classList.toggle('active', parseInt(b.dataset.candles, 10) === n);
    });
  }
}

function applyViewCandles(count) {
  const raw = (count !== undefined) ? count : (dom.viewCandlesInput ? dom.viewCandlesInput.value : '');
  const saved = setVisibleCandles(raw === '' ? 0 : raw);
  syncViewSheetUI();
  closeAllSheets();
  showToast(saved > 0 ? `Zoom: ${saved} Candles (Saved)` : 'Zoom: Fit All (Saved)');
}

// Fit button now opens the saved candle-view settings
if (dom.fitBtn) {
  dom.fitBtn.addEventListener('click', () => {
    haptic(15);
    if (!dom.viewSheetBackdrop) {
      zoomToDefaultCandles();
      showToast(state.visibleCandles > 0 ? `Zoom: ${state.visibleCandles} Candles` : 'Zoom: Fit All');
      return;
    }
    syncViewSheetUI();
    openSheet(dom.viewSheetBackdrop);
  });
}
if (dom.viewSheetClose) dom.viewSheetClose.addEventListener('click', closeAllSheets);
if (dom.viewSheetCancel) dom.viewSheetCancel.addEventListener('click', closeAllSheets);
if (dom.viewSheetBackdrop) {
  dom.viewSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.viewSheetBackdrop) closeAllSheets();
  });
}
if (dom.viewSheetApply) dom.viewSheetApply.addEventListener('click', () => applyViewCandles());
if (dom.viewCandlesInput) {
  dom.viewCandlesInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyViewCandles();
    }
  });
}
if (dom.viewPresetRow) {
  dom.viewPresetRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.pos-sheet-preset');
    if (!btn) return;
    haptic(15);
    applyViewCandles(btn.dataset.candles);
  });
}

// Rotate / Fullscreen
dom.rotateBtn.addEventListener('click', toggleLandscapeFullscreen);

// Visibility Change (App resume)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (state.symbol) {
      fetchKlines(state.symbol);
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        connectWebSocket(state.symbol);
      }
    }
    if (typeof window.loadPositionsAndBalance === 'function') {
      window.loadPositionsAndBalance({ silent: true });
    }
  }
});

// Window Focus (Tab / Screen focus resume)
window.addEventListener('focus', () => {
  if (!document.hidden && state.symbol) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      connectWebSocket(state.symbol);
    }
  }
});

// App Init
async function init() {
  showToast('Connecting Binance USD-M...');
  updateTimeframeUI();
  updateChartStyleBtnUI();
  updateCategoryBadgeUI();
  renderQuickSwitcher();
  updateApiEnvDisplay();
  syncBinanceServerTime();

  if (typeof window.initPositionsManager === 'function') {
    window.initPositionsManager();
  } else if (state.binanceApi.key && state.binanceApi.secret && typeof window.loadPositionsAndBalance === 'function') {
    window.loadPositionsAndBalance();
  }

  await Promise.all([loadExchangeInfo(), load24hTickers()]);
  await fetchKlines(state.symbol);
  connectWebSocket(state.symbol);

  state.candleTimerInterval = window.setInterval(updateCountdownTimer, 1000);
  state.statRefreshInterval = window.setInterval(load24hTickers, 15000);
}

// Application Bootstrap
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
