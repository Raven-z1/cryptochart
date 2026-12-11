/**
 * Utility Functions: Audio, Haptics, and Price/Volume Formatting
 */

function haptic(duration = 15) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(duration);
    } catch (e) {}
  }
}

// Android Toast Helper
let toastTimer = null;
function showToast(msg, duration = 2000) {
  dom.androidToast.textContent = msg;
  dom.androidToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.androidToast.classList.remove('show');
  }, duration);
}

// Web Audio API Chime (Zero external dependencies, single reused AudioContext)
let sharedAudioCtx = null;
function playChime() {
  if (state.alerts && !state.alerts.sound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    const ctx = sharedAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12); // E6

    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch (e) {}
}


// Formatting (cached Intl.NumberFormat per precision to avoid repeated options parsing)
const priceFormatterCache = [];
function getPrecision(sym) {
  return state.symbolsMeta[sym]?.pricePrecision !== undefined ? state.symbolsMeta[sym].pricePrecision : 2;
}

function formatPrice(val, sym = state.symbol) {
  if (val === null || val === undefined || val === '') return '--';
  const num = typeof val === 'number' ? val : Number(val);
  if (Number.isNaN(num)) return '--';
  const rawPrec = getPrecision(sym);
  const p = rawPrec < 0 ? 0 : (rawPrec > 20 ? 20 : rawPrec | 0);
  let fmt = priceFormatterCache[p];
  if (!fmt) {
    fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: p, maximumFractionDigits: p });
    priceFormatterCache[p] = fmt;
  }
  return fmt.format(num);
}

function formatVol(val) {
  if (!val || isNaN(val)) return '--';
  if (val >= 1e9) return (val / 1e9).toFixed(2) + 'B';
  if (val >= 1e6) return (val / 1e6).toFixed(2) + 'M';
  if (val >= 1e3) return (val / 1e3).toFixed(1) + 'K';
  return Number(val).toFixed(1);
}

// Legend update

function parseIntervalMs(intv) {
  if (!intv || typeof intv !== 'string') return 5 * 60 * 1000;
  const num = parseInt(intv) || 5;
  if (intv.endsWith('m')) return num * 60 * 1000;
  if (intv.endsWith('h')) return num * 60 * 60 * 1000;
  if (intv.endsWith('d')) return num * 24 * 60 * 60 * 1000;
  if (intv.endsWith('w')) return num * 7 * 24 * 60 * 60 * 1000;
  if (intv.endsWith('M')) return num * 30 * 24 * 60 * 60 * 1000;
  return 5 * 60 * 1000;
}

// Helper: display name for coin chips (e.g. 1000PEPEUSDT -> PEPE, BTCUSDT -> BTC)
function getCoinDisplayName(sym) {
  if (!sym) return '';
  let base = sym.replace(/USDC$/, '').replace(/USDT$/, '').replace(/BUSD$/, '');
  if (base.startsWith('1000')) base = base.slice(4);
  return base;
}

// Helper: get the list of symbols for the currently active category/tab

// Shared WebSocket Stream Registry (prevents duplicate same-base + same-stream subscriptions)
const ccMarketStreamRegistry = new Map();

function registerMarketStreams(ownerId, baseUrl, streamNames) {
  unregisterMarketStreams(ownerId);
  const accepted = [];
  for (let i = 0; i < streamNames.length; i++) {
    const name = streamNames[i];
    const key = `${baseUrl}|${name}`;
    const existingOwner = ccMarketStreamRegistry.get(key);
    if (!existingOwner || existingOwner === ownerId) {
      ccMarketStreamRegistry.set(key, ownerId);
      accepted.push(name);
    }
  }
  return accepted;
}

function unregisterMarketStreams(ownerId) {
  for (const [k, owner] of ccMarketStreamRegistry.entries()) {
    if (owner === ownerId) ccMarketStreamRegistry.delete(k);
  }
}

// Expose utils globally
window.haptic = haptic;
window.showToast = showToast;
window.playChime = playChime;
window.getPrecision = getPrecision;
window.formatPrice = formatPrice;
window.formatVol = formatVol;
window.parseIntervalMs = parseIntervalMs;
window.getCoinDisplayName = getCoinDisplayName;
window.registerMarketStreams = registerMarketStreams;
window.unregisterMarketStreams = unregisterMarketStreams;
