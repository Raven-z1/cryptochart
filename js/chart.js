/**
 * TradingView Lightweight Charts Setup, Dual Panes, Series, and Data Rendering
 */

if (typeof LightweightCharts === 'undefined') {
  alert('Could not load chart library. Please ensure you are connected to internet.');
}

function createChartPane(index, opts) {
  const isCompact = window.innerWidth <= 768;
  const chart = (typeof LightweightCharts !== 'undefined' && opts.container) ? LightweightCharts.createChart(opts.container, {
    layout: {
      background: { color: '#0b0e11' },
      textColor: '#848e9c',
      fontFamily: "'JetBrains Mono', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      fontSize: isCompact ? 9 : 10,
    },
    grid: {
      vertLines: { color: 'rgba(35, 39, 46, 0.4)' },
      horzLines: { color: 'rgba(35, 39, 46, 0.4)' },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: {
        color: '#4f5b70',
        width: 1,
        style: LightweightCharts.LineStyle.Dashed,
        labelBackgroundColor: '#181a20',
      },
      horzLine: {
        color: '#4f5b70',
        width: 1,
        style: LightweightCharts.LineStyle.Dashed,
        labelBackgroundColor: '#181a20',
      },
    },
    rightPriceScale: {
      borderColor: '#23272e',
      scaleMargins: {
        top: 0.06,
        bottom: 0.04,
      },
    },
    timeScale: {
      borderColor: '#23272e',
      timeVisible: true,
      secondsVisible: false,
      rightOffset: isCompact ? 4 : 6,
      minBarSpacing: 1,
    },
    handleScroll: {
      mouseWheel: true,
      pressedMouseMove: true,
      horzTouchDrag: true,
      vertTouchDrag: true,
    },
    handleScale: {
      axisPressedMouseMove: true,
      mouseWheel: true,
      pinch: true,
    },
  }) : null;

  const candleSeries = chart ? chart.addCandlestickSeries({
    upColor: '#0ecb81',
    downColor: '#f6465d',
    borderVisible: false,
    wickUpColor: '#0ecb81',
    wickDownColor: '#f6465d',
  }) : null;

  const lineSeries = chart ? chart.addAreaSeries({
    topColor: 'rgba(240, 185, 11, 0.35)',
    bottomColor: 'rgba(240, 185, 11, 0.02)',
    lineColor: '#f0b90b',
    lineWidth: 2,
    visible: false,
  }) : null;

  const pane = {
    index,
    el: opts.el,
    container: opts.container,
    watermark: opts.watermark,
    loader: opts.loader,
    tfBtn: opts.tfBtn,
    legend: opts.legend,
    interval: opts.interval,
    rawCandles: [],
    currentCandleCloseTime: 0,
    lastPrecision: null,
    lastMinMove: null,
    lastChartStyle: null,
    lastLegend: null,
    abortController: null,
    chart,
    candleSeries,
    lineSeries,
  };

  if (chart && opts.container) {
    const ro = new ResizeObserver(entries => {
      if (!entries || entries.length === 0) return;
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        chart.applyOptions({ width, height });
        if (typeof positionState !== 'undefined' && positionState.active && positionState.paneIndex === index && typeof window.requestChartOverlaySync === 'function') {
          window.requestChartOverlaySync();
        }
      }
    });
    ro.observe(opts.container);

    chart.subscribeCrosshairMove(param => {
      if (!param || !param.time || !param.seriesData) {
        if (pane.rawCandles.length > 0) {
          updateLegend(pane.rawCandles[pane.rawCandles.length - 1], pane);
        }
        return;
      }
      let cd = param.seriesData.get(candleSeries);
      let rawMatch = null;
      if (pane.rawCandles && pane.rawCandles.length > 0) {
        rawMatch = pane.rawCandles.find(c => c.time === param.time);
        if (!cd) cd = rawMatch;
      }
      if (cd) {
        updateLegend(
          { open: cd.open, high: cd.high, low: cd.low, close: cd.close, volume: rawMatch ? rawMatch.volume : cd.volume },
          pane
        );
      }
    });
  }

  return pane;
}

var chartPanes = [
  createChartPane(0, {
    el: dom.chartPane0,
    container: dom.chartContainer,
    watermark: dom.chartWatermark,
    loader: dom.chartLoader,
    tfBtn: dom.paneTfBtn0,
    interval: state.interval,
    legend: {
      open: dom.legOpen,
      high: dom.legHigh,
      low: dom.legLow,
      close: dom.legClose,
      change: dom.legChange,
      vol: dom.legVol,
    },
  }),
  createChartPane(1, {
    el: dom.chartPane1,
    container: dom.chartContainer2,
    watermark: dom.chartWatermark2,
    loader: dom.chartLoader2,
    tfBtn: dom.paneTfBtn1,
    interval: state.interval2,
    legend: {
      open: dom.legOpen2,
      high: dom.legHigh2,
      low: dom.legLow2,
      close: dom.legClose2,
      change: dom.legChange2,
      vol: dom.legVol2,
    },
  }),
];

function getActivePane() {
  return chartPanes[state.activePane] || chartPanes[0];
}

// Primary pane aliases for backward compatibility
var chart = chartPanes[0].chart;
var candleSeries = chartPanes[0].candleSeries;
var lineSeries = chartPanes[0].lineSeries;

function updateLegend(candle, pane = chartPanes[0]) {
  if (!candle || !pane || !pane.legend) return;
  const prev = pane.lastLegend;
  if (
    prev &&
    prev.open === candle.open &&
    prev.high === candle.high &&
    prev.low === candle.low &&
    prev.close === candle.close &&
    prev.volume === candle.volume &&
    prev.symbol === state.symbol
  ) {
    return;
  }
  pane.lastLegend = {
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
    symbol: state.symbol,
  };
  const leg = pane.legend;
  if (leg.open) leg.open.textContent = formatPrice(candle.open);
  if (leg.high) leg.high.textContent = formatPrice(candle.high);
  if (leg.low) leg.low.textContent = formatPrice(candle.low);
  if (leg.close) leg.close.textContent = formatPrice(candle.close);
  if (leg.change) {
    const chg = candle.close - candle.open;
    const chgPct = candle.open ? ((chg / candle.open) * 100).toFixed(2) : '0.00';
    leg.change.textContent = `${chg >= 0 ? '+' : ''}${chgPct}%`;
    const color = chg >= 0 ? 'var(--color-bull)' : 'var(--color-bear)';
    if (leg.change._lastColor !== color) {
      leg.change.style.color = color;
      leg.change._lastColor = color;
    }
  }
  if (leg.vol && candle.volume !== undefined) leg.vol.textContent = formatVol(candle.volume);
}

// In-Memory Chart Cache for Instant 0ms Switching
var chartCache = new Map();
window.chartCache = chartCache;

function updateChartStyleBtnUI() {
  if (!dom.chartStyleBtn) return;
  dom.chartStyleBtn.textContent = state.chartStyle === 'line' ? '📈 Line' : '🕯️ Candles';
}

function cycleChartStyle() {
  haptic(15);
  state.chartStyle = state.chartStyle === 'candles' ? 'line' : 'candles';
  try {
    localStorage.setItem('cc_chart_style', state.chartStyle);
  } catch (_) {}
  renderChartData();
  showToast(`Chart: ${state.chartStyle === 'line' ? 'Line (Area)' : 'Candlestick'}`);
}

function zoomToDefaultCandles(count = state.visibleCandles, rightOffset = (window.innerWidth <= 768 ? 4 : 6), targetPane = null) {
  const panes = targetPane ? [targetPane] : chartPanes;
  for (const pane of panes) {
    if (!pane.chart) continue;
    const len = pane.rawCandles ? pane.rawCandles.length : 0;
    if (len === 0) continue;
    if (!count || count <= 0 || len <= count) {
      pane.chart.timeScale().fitContent();
      continue;
    }
    const from = Math.max(0, len - count);
    const to = (len - 1) + rightOffset;
    pane.chart.timeScale().setVisibleLogicalRange({ from, to });
  }
}

function setVisibleCandles(count) {
  let n = parseInt(count, 10);
  if (!Number.isFinite(n) || n < 0) n = 0;
  n = Math.min(n, CONFIG.candleLimit);
  state.visibleCandles = n;
  try {
    localStorage.setItem('cc_visible_candles', String(n));
  } catch (_) {}
  zoomToDefaultCandles();
  return n;
}

function renderPaneData(pane) {
  if (!pane || !pane.rawCandles || pane.rawCandles.length === 0 || !pane.chart) return;

  const prec = getPrecision(state.symbol);
  const minMove = state.symbolsMeta[state.symbol]?.tickSize ? parseFloat(state.symbolsMeta[state.symbol].tickSize) : Math.pow(10, -prec);
  if (pane.lastPrecision !== prec || pane.lastMinMove !== minMove) {
    const priceFormat = { type: 'price', precision: prec, minMove: minMove };
    pane.candleSeries.applyOptions({ priceFormat });
    pane.lineSeries.applyOptions({ priceFormat });
    pane.lastPrecision = prec;
    pane.lastMinMove = minMove;
  }

  const styleChanged = pane.lastChartStyle !== state.chartStyle;
  if (state.chartStyle === 'line') {
    if (styleChanged) {
      pane.candleSeries.applyOptions({ visible: false });
      pane.lineSeries.applyOptions({ visible: true });
    }
    const len = pane.rawCandles.length;
    const lineData = new Array(len);
    for (let i = 0; i < len; i++) {
      const c = pane.rawCandles[i];
      lineData[i] = { time: c.time, value: c.close };
    }
    pane.lineSeries.setData(lineData);
  } else {
    if (styleChanged) {
      pane.lineSeries.applyOptions({ visible: false });
      pane.candleSeries.applyOptions({ visible: true });
    }
    pane.candleSeries.setData(pane.rawCandles);
  }
  pane.lastChartStyle = state.chartStyle;

  pane.lastLegend = null;
  updateLegend(pane.rawCandles[pane.rawCandles.length - 1], pane);
  const styleSuffix = state.chartStyle === 'line' ? ' LINE' : '';
  const watermarkText = `${state.symbol} ${pane.interval.toUpperCase()}${styleSuffix}`;
  if (pane.watermark && pane.watermark.textContent !== watermarkText) {
    pane.watermark.textContent = watermarkText;
  }

  if (typeof positionState !== 'undefined' && positionState.active && positionState.paneIndex === pane.index) {
    updatePositionUI();
  }
}

function renderChartData(targetPane = null) {
  const panes = targetPane ? [targetPane] : chartPanes;
  for (const pane of panes) {
    renderPaneData(pane);
  }
  updateChartStyleBtnUI();
  updateHighLowDistances();
  if (typeof window.updateOpenedPositionPriceLines === 'function') {
    window.updateOpenedPositionPriceLines();
  }
}

window.chart = chart;
window.candleSeries = candleSeries;
window.lineSeries = lineSeries;
window.chartPanes = chartPanes;
window.getActivePane = getActivePane;
window.renderPaneData = renderPaneData;
window.renderChartData = renderChartData;
window.updateLegend = updateLegend;
window.updateChartStyleBtnUI = updateChartStyleBtnUI;
window.cycleChartStyle = cycleChartStyle;
window.zoomToDefaultCandles = zoomToDefaultCandles;
window.setVisibleCandles = setVisibleCandles;
