// ============================================================
// MasterSignals Engine — faithful TypeScript port of MasterSignals.pine
// ============================================================
// This is a PURE, replay-based port: given an array of candles (oldest
// to newest, matching Pine's chronological order) it walks bar-by-bar
// and reproduces exactly what the Pine script's zigzag/MSB/OB/BB/inside
// bar state machine would have done, then evaluates the three signal
// types on every bar. The SAME function is used for:
//   - live detection (call once per scan, look only at the result for
//     the LAST candle)
//   - the panel's test column / backtest (call once, inspect the whole
//     `signals` array to see every historical occurrence)
//
// ⭐ Design choice confirmed with the user: proximity to the channel is
// evaluated against the PANEL's own DSP regression channel (length 150,
// HL2-based, already computed by calculateDSPRegression) - NOT a
// separate Pine-style ta.linreg(length=100, close). Callers must pass
// `upperLine`/`lowerLine` from the existing DSP regression result.
//
// Fixed parameters (per user - not configurable from the panel):
//   zigzag_len = 9, fib_factor = 0.27, retroScanBars = 60
import { Candle } from "../types";

const ZIGZAG_LEN = 9;
const FIB_FACTOR = 0.27;
const RETRO_SCAN_BARS = 60;

export interface MSBox {
  top: number;
  bottom: number;
  createdIndex: number;
  closedIndex: number | null; // null while still active
}

export type SignalKind = "signal" | "break";
export type SignalSide = "long" | "short";

export interface MasterSignalHit {
  index: number; // candle index (0-based, oldest-first) where the signal fired
  time: number;
  price: number;
  side: SignalSide;
  kind: SignalKind;
}

export interface MasterSignalsResult {
  signals: MasterSignalHit[];
  buBbBoxes: MSBox[];
  beBbBoxes: MSBox[];
  buObBoxes: MSBox[];
  beObBoxes: MSBox[];
}

// ---------- small numeric helpers (mirror Pine's ta.* on a fixed array) ----------

function highestOverWindow(candles: Candle[], i: number, length: number, key: "high" | "low"): number {
  const start = Math.max(0, i - length + 1);
  let m = -Infinity;
  for (let k = start; k <= i; k++) m = Math.max(m, candles[k][key]);
  return m;
}
function lowestOverWindow(candles: Candle[], i: number, length: number, key: "high" | "low"): number {
  const start = Math.max(0, i - length + 1);
  let m = Infinity;
  for (let k = start; k <= i; k++) m = Math.min(m, candles[k][key]);
  return m;
}
// mirrors ta.barssince(cond) evaluated AT index `uptoIndex` (inclusive):
// returns smallest n>=0 such that condArr[uptoIndex-n] is true, else -1 (na).
function barsSinceAt(condArr: boolean[], uptoIndex: number): number {
  for (let n = 0; uptoIndex - n >= 0; n++) {
    if (condArr[uptoIndex - n]) return n;
  }
  return -1;
}
// mirrors ta.barssince(low_val == low) style "find nearest bar backward
// from i whose `key` value equals `value`"
function findIndexOfValue(candles: Candle[], i: number, value: number, key: "high" | "low"): number {
  for (let k = i; k >= 0; k--) {
    if (candles[k][key] === value) return k;
  }
  return i;
}
function isInsideBarAt(candles: Candle[], i: number): boolean {
  if (i < 1) return false;
  return candles[i - 1].high > candles[i].high && candles[i - 1].low < candles[i].low;
}

// ---------- box overlap / proximity helpers (mirror the Pine helpers) ----------

function boxTouches(box: MSBox, low: number, high: number): boolean {
  return low <= box.top && high >= box.bottom;
}

interface ProximityCtx {
  upperLine: number;
  lowerLine: number;
  effectiveProximity: number; // already = proximityRatio * channelWidthPercent, in PRICE units here (see caller)
}

function candleNearOrBelowLower(ctx: ProximityCtx, low: number): boolean {
  const dist = Math.abs(low - ctx.lowerLine);
  return dist <= ctx.effectiveProximity || low <= ctx.lowerLine;
}
function candleNearOrAboveUpper(ctx: ProximityCtx, high: number): boolean {
  const dist = Math.abs(high - ctx.upperLine);
  return dist <= ctx.effectiveProximity || high >= ctx.upperLine;
}
function boxNearOrBelowLower(ctx: ProximityCtx, box: MSBox): boolean {
  const distTop = Math.abs(box.top - ctx.lowerLine);
  const distBot = Math.abs(box.bottom - ctx.lowerLine);
  return distTop <= ctx.effectiveProximity || distBot <= ctx.effectiveProximity || box.top <= ctx.lowerLine;
}
function boxNearOrAboveUpper(ctx: ProximityCtx, box: MSBox): boolean {
  const distTop = Math.abs(box.top - ctx.upperLine);
  const distBot = Math.abs(box.bottom - ctx.upperLine);
  return distTop <= ctx.effectiveProximity || distBot <= ctx.effectiveProximity || box.bottom >= ctx.upperLine;
}

// ============================================================
// MAIN REPLAY
// ============================================================
// candles: oldest -> newest (IMPORTANT: this is the OPPOSITE order of
// the rest of this codebase's Bitunix candle arrays, which are
// newest-first — callers must reverse before calling this).
// upperLine/lowerLine: from the panel's existing DSP regression
// (calculateDSPRegression) for THIS symbol, on the 1m timeframe.
// effectiveProximityPercent: reg.effectiveProximityPercent (already
// proximityRatio * channelWidthPercent, as a PERCENTAGE) - converted to
// price units internally.
// candles5m: same symbol's 5m candles (oldest->newest), used only to
// determine the "break" upgrade (is the concurrent 5m candle a
// bu_ob/be_ob-forming candle). Pass an empty array to skip the upgrade
// (every hit will be kind "signal" only, never upgraded to "break").
export function runMasterSignals(
  candles: Candle[],
  upperLine: number,
  lowerLine: number,
  effectiveProximityPercent: number,
  candles5m: Candle[] = []
): MasterSignalsResult {
  const n = candles.length;
  const channelMid = (upperLine + lowerLine) / 2;
  const proximityCtx: ProximityCtx = {
    upperLine,
    lowerLine,
    effectiveProximity: (effectiveProximityPercent / 100) * channelMid,
  };

  const toUpArr: boolean[] = new Array(n);
  const toDownArr: boolean[] = new Array(n);

  let trend = 1;
  let market = 1;
  const highPoints: number[] = [];
  const highIndices: number[] = [];
  const lowPoints: number[] = [];
  const lowIndices: number[] = [];
  let marketFlipL0: number | null = null;
  let marketFlipH0: number | null = null;

  let buObIndex = 0;
  let beObIndex = 0;
  let buBbIndex = 0;
  let beBbIndex = 0;

  const l0iHistory: number[] = new Array(n).fill(NaN);
  const h0iHistory: number[] = new Array(n).fill(NaN);

  const buObBoxes: MSBox[] = [];
  const beObBoxes: MSBox[] = [];
  const buBbBoxes: MSBox[] = [];
  const beBbBoxes: MSBox[] = [];

  const signals: MasterSignalHit[] = [];

  // 5m "break candle" index lookup: for each 5m candle, is it a
  // bu_ob/be_ob-forming candle? We compute this with a lightweight
  // pass mirroring the same OB-index logic, then map by timestamp.
  const break5mTimes = compute5mBreakCandleTimes(candles5m);

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    toUpArr[i] = c.high >= highestOverWindow(candles, i, ZIGZAG_LEN, "high");
    toDownArr[i] = c.low <= lowestOverWindow(candles, i, ZIGZAG_LEN, "low");

    const prevTrend = trend;
    if (prevTrend === 1 && toDownArr[i]) trend = -1;
    else if (prevTrend === -1 && toUpArr[i]) trend = 1;

    if (trend !== prevTrend) {
      if (trend === 1) {
        const since = i >= 1 ? barsSinceAt(toUpArr, i - 1) : -1;
        const windowLen = since > 0 ? since : 1;
        const lowVal = lowestOverWindow(candles, i, windowLen, "low");
        const lowIdx = findIndexOfValue(candles, i, lowVal, "low");
        lowPoints.push(lowVal);
        lowIndices.push(lowIdx);
      } else {
        const since = i >= 1 ? barsSinceAt(toDownArr, i - 1) : -1;
        const windowLen = since > 0 ? since : 1;
        const highVal = highestOverWindow(candles, i, windowLen, "high");
        const highIdx = findIndexOfValue(candles, i, highVal, "high");
        highPoints.push(highVal);
        highIndices.push(highIdx);
      }
    }

    const hSz = highPoints.length;
    const lSz = lowPoints.length;
    const h0 = hSz > 0 ? highPoints[hSz - 1] : NaN;
    const h0i = hSz > 0 ? highIndices[hSz - 1] : NaN;
    const h1 = hSz > 1 ? highPoints[hSz - 2] : NaN;
    const h1i = hSz > 1 ? highIndices[hSz - 2] : NaN;
    const l0 = lSz > 0 ? lowPoints[lSz - 1] : NaN;
    const l0i = lSz > 0 ? lowIndices[lSz - 1] : NaN;
    const l1 = lSz > 1 ? lowPoints[lSz - 2] : NaN;
    const l1i = lSz > 1 ? lowIndices[lSz - 2] : NaN;

    l0iHistory[i] = l0i;
    h0iHistory[i] = h0i;

    if (!isNaN(h0) && !isNaN(h1) && !isNaN(l0) && !isNaN(l1)) {
      const sameAsLastFlip = marketFlipL0 === l0 || marketFlipH0 === h0;
      let newMarket = market;
      if (!sameAsLastFlip) {
        if (market === 1 && l0 < l1 && l0 < l1 - Math.abs(h0 - l1) * FIB_FACTOR) newMarket = -1;
        else if (market === -1 && h0 > h1 && h0 > h1 + Math.abs(h1 - l0) * FIB_FACTOR) newMarket = 1;
      }

      // bu_ob_index / be_ob_index / bu_bb_index / be_bb_index carry-forward
      const l0iBack = i - ZIGZAG_LEN >= 0 ? l0iHistory[i - ZIGZAG_LEN] : NaN;
      const h0iBack = i - ZIGZAG_LEN >= 0 ? h0iHistory[i - ZIGZAG_LEN] : NaN;

      if (!isNaN(h1i) && !isNaN(l0iBack) && h1i <= l0iBack) {
        for (let idx = h1i; idx <= l0iBack; idx++) {
          if (idx >= 0 && idx < n && candles[idx].open > candles[idx].close) buObIndex = idx;
        }
      }
      if (!isNaN(l1i) && !isNaN(h0iBack) && l1i <= h0iBack) {
        for (let idx = l1i; idx <= h0iBack; idx++) {
          if (idx >= 0 && idx < n && candles[idx].open < candles[idx].close) beObIndex = idx;
        }
      }
      if (!isNaN(h1i) && !isNaN(l1i) && h1i - ZIGZAG_LEN <= l1i) {
        for (let idx = h1i - ZIGZAG_LEN; idx <= l1i; idx++) {
          if (idx >= 0 && idx < n && candles[idx].open > candles[idx].close) beBbIndex = idx;
        }
      }
      if (!isNaN(l1i) && !isNaN(h1i) && l1i - ZIGZAG_LEN <= h1i) {
        for (let idx = l1i - ZIGZAG_LEN; idx <= h1i; idx++) {
          if (idx >= 0 && idx < n && candles[idx].open < candles[idx].close) buBbIndex = idx;
        }
      }

      if (newMarket !== market) {
        marketFlipL0 = l0;
        marketFlipH0 = h0;
        if (newMarket === 1) {
          const obTop = highSafe(candles, buObIndex);
          const obBot = lowSafe(candles, buObIndex);
          const bbTop = highSafe(candles, buBbIndex);
          const bbBot = lowSafe(candles, buBbIndex);
          buObBoxes.push({ top: obTop, bottom: obBot, createdIndex: buObIndex, closedIndex: null });
          const newBuBb: MSBox = { top: bbTop, bottom: bbBot, createdIndex: buBbIndex, closedIndex: null };
          buBbBoxes.push(newBuBb);

          // retroactive scan inside the fresh Bu-BB box
          const retro = findRetroSignal(candles, buBbIndex, i, newBuBb, true, proximityCtx);
          if (retro !== null) {
            addHit(signals, candles, retro, "long", "signal", candles5m, break5mTimes);
          }
        } else {
          const obTop = highSafe(candles, beObIndex);
          const obBot = lowSafe(candles, beObIndex);
          const bbTop = highSafe(candles, beBbIndex);
          const bbBot = lowSafe(candles, beBbIndex);
          beObBoxes.push({ top: obTop, bottom: obBot, createdIndex: beObIndex, closedIndex: null });
          const newBeBb: MSBox = { top: bbTop, bottom: bbBot, createdIndex: beBbIndex, closedIndex: null };
          beBbBoxes.push(newBeBb);

          const retro = findRetroSignal(candles, beBbIndex, i, newBeBb, false, proximityCtx);
          if (retro !== null) {
            addHit(signals, candles, retro, "short", "signal", candles5m, break5mTimes);
          }
        }
      }
      market = newMarket;
    }

    // invalidate boxes whose boundary has been closed through
    invalidateBoxes(buObBoxes, c.close, "bull", i);
    invalidateBoxes(beObBoxes, c.close, "bear", i);
    invalidateBoxes(buBbBoxes, c.close, "bull", i);
    invalidateBoxes(beBbBoxes, c.close, "bear", i);

    // ---- real-time SIGNAL 1 (signal/break) ----
    if (isInsideBarAt(candles, i)) {
      const bullReady = activeBoxes(buBbBoxes, i).some(
        (b) => boxTouches(b, c.low, c.high) && (candleNearOrBelowLower(proximityCtx, c.low) || boxNearOrBelowLower(proximityCtx, b))
      );
      if (bullReady) addHit(signals, candles, i, "long", "signal", candles5m, break5mTimes);

      const bearReady = activeBoxes(beBbBoxes, i).some(
        (b) => boxTouches(b, c.low, c.high) && (candleNearOrAboveUpper(proximityCtx, c.high) || boxNearOrAboveUpper(proximityCtx, b))
      );
      if (bearReady) addHit(signals, candles, i, "short", "signal", candles5m, break5mTimes);
    }
  }

  return { signals, buBbBoxes, beBbBoxes, buObBoxes, beObBoxes };
}

function highSafe(candles: Candle[], idx: number): number {
  return candles[Math.max(0, Math.min(candles.length - 1, idx))].high;
}
function lowSafe(candles: Candle[], idx: number): number {
  return candles[Math.max(0, Math.min(candles.length - 1, idx))].low;
}

function activeBoxes(boxes: MSBox[], atIndex: number): MSBox[] {
  return boxes.filter((b) => b.closedIndex === null || b.closedIndex >= atIndex);
}

function invalidateBoxes(boxes: MSBox[], close: number, kind: "bull" | "bear", atIndex: number) {
  for (const b of boxes) {
    if (b.closedIndex !== null) continue;
    if (kind === "bull" && close < b.bottom) b.closedIndex = atIndex;
    if (kind === "bear" && close > b.top) b.closedIndex = atIndex;
  }
}

// mirrors f_find_retro_signal: looks back from the bar the box was
// created on, for the inside bar that qualifies (candle-near OR box-near).
function findRetroSignal(
  candles: Candle[],
  fromIndex: number,
  createdAtIndex: number,
  box: MSBox,
  isBull: boolean,
  ctx: ProximityCtx
): number | null {
  const boxNear = isBull ? boxNearOrBelowLower(ctx, box) : boxNearOrAboveUpper(ctx, box);
  const maxLook = Math.min(RETRO_SCAN_BARS, createdAtIndex - fromIndex + 2);
  if (maxLook <= 0) return null;
  for (let off = 0; off <= maxLook; off++) {
    const srcIndex = createdAtIndex - off;
    if (srcIndex >= fromIndex && isInsideBarAt(candles, srcIndex)) {
      const c = candles[srcIndex];
      const inBox = c.low <= box.top && c.high >= box.bottom;
      const candleNear = isBull ? candleNearOrBelowLower(ctx, c.low) : candleNearOrAboveUpper(ctx, c.high);
      if (inBox && (candleNear || boxNear)) return srcIndex;
    }
  }
  return null;
}

// Lightweight pass over the 5m series: returns a Set of candle OPEN
// timestamps that are "break" candles (the bu_ob/be_ob-forming candle
// on THAT timeframe) - used only to decide the "break" upgrade, so we
// don't need full box tracking on 5m, just the index-finding logic.
function compute5mBreakCandleTimes(candles5m: Candle[]): Set<number> {
  const times = new Set<number>();
  if (candles5m.length < ZIGZAG_LEN * 2) return times;
  const n = candles5m.length;
  const toUpArr: boolean[] = new Array(n);
  const toDownArr: boolean[] = new Array(n);
  let trend = 1;
  const highPoints: number[] = [];
  const highIndices: number[] = [];
  const lowPoints: number[] = [];
  const lowIndices: number[] = [];
  let buObIndex = 0;
  let beObIndex = 0;

  for (let i = 0; i < n; i++) {
    const c = candles5m[i];
    toUpArr[i] = c.high >= highestOverWindow(candles5m, i, ZIGZAG_LEN, "high");
    toDownArr[i] = c.low <= lowestOverWindow(candles5m, i, ZIGZAG_LEN, "low");
    const prevTrend = trend;
    if (prevTrend === 1 && toDownArr[i]) trend = -1;
    else if (prevTrend === -1 && toUpArr[i]) trend = 1;

    if (trend !== prevTrend) {
      if (trend === 1) {
        const since = i >= 1 ? barsSinceAt(toUpArr, i - 1) : -1;
        const windowLen = since > 0 ? since : 1;
        const lowVal = lowestOverWindow(candles5m, i, windowLen, "low");
        lowPoints.push(lowVal);
        lowIndices.push(findIndexOfValue(candles5m, i, lowVal, "low"));
      } else {
        const since = i >= 1 ? barsSinceAt(toDownArr, i - 1) : -1;
        const windowLen = since > 0 ? since : 1;
        const highVal = highestOverWindow(candles5m, i, windowLen, "high");
        highPoints.push(highVal);
        highIndices.push(findIndexOfValue(candles5m, i, highVal, "high"));
      }
    }

    const hSz = highPoints.length;
    const lSz = lowPoints.length;
    const h1i = hSz > 1 ? highIndices[hSz - 2] : NaN;
    const l0i = lSz > 0 ? lowIndices[lSz - 1] : NaN;
    const l1i = lSz > 1 ? lowIndices[lSz - 2] : NaN;
    const h0i = hSz > 0 ? highIndices[hSz - 1] : NaN;

    if (!isNaN(h1i) && !isNaN(l0i) && h1i <= l0i) {
      for (let idx = h1i; idx <= l0i; idx++) {
        if (idx >= 0 && idx < n && candles5m[idx].open > candles5m[idx].close) buObIndex = idx;
      }
      times.add(candles5m[buObIndex].time);
    }
    if (!isNaN(l1i) && !isNaN(h0i) && l1i <= h0i) {
      for (let idx = l1i; idx <= h0i; idx++) {
        if (idx >= 0 && idx < n && candles5m[idx].open < candles5m[idx].close) beObIndex = idx;
      }
      times.add(candles5m[beObIndex].time);
    }
  }
  return times;
}

function addHit(
  signals: MasterSignalHit[],
  candles: Candle[],
  index: number,
  side: SignalSide,
  kind: SignalKind,
  candles5m: Candle[],
  break5mTimes: Set<number>
) {
  // avoid duplicate hits at the same index+side+kind (retro scan and
  // real-time check can both fire on the exact same bar in rare cases)
  const exists = signals.some((s) => s.index === index && s.side === side && s.kind === kind);
  if (exists) return;

  let finalKind: SignalKind = kind;
  if (kind === "signal" && candles5m.length > 0) {
    const parent5mTime = find5mParentTime(candles[index].time, candles5m);
    if (parent5mTime !== null && break5mTimes.has(parent5mTime)) {
      finalKind = "break";
    }
  }

  signals.push({
    index,
    time: candles[index].time,
    price: candles[index].close,
    side,
    kind: finalKind,
  });
}

// finds which 5m candle (by open time) the given 1m candle time falls
// into - i.e. the 5m bar covering [parentOpen, parentOpen+5min).
function find5mParentTime(time1m: number, candles5m: Candle[]): number | null {
  if (candles5m.length === 0) return null;
  const fiveMinMs = 5 * 60 * 1000;
  for (let k = candles5m.length - 1; k >= 0; k--) {
    const open = candles5m[k].time;
    if (time1m >= open && time1m < open + fiveMinMs) return open;
    if (open <= time1m) return open; // fallback: nearest earlier 5m candle
  }
  return candles5m[0].time;
}
