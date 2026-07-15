export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LinRegResults {
  upperLine: number;
  lowerLine?: number;
  linRegCurrent: number;
  deviation: number;
  slope: number;
  intercept: number;
  distancePercent: number;
  isNear: boolean;
  isCrossed: boolean;
  distanceLowerPercent?: number;
  isLowerNear?: boolean;
  isLowerCrossed?: boolean;
  proximityStatus?: "crossed" | "very_near" | "inside";
  // (upperLine - lowerLine) / lowerLine * 100 - the exact channel-width%
  // value the "must be > minChannelWidthPercent" filter is evaluated
  // against, exposed here so it can be displayed/verified in the UI
  // instead of being a hidden internal number.
  channelWidthPercent?: number;
  // The ACTUAL "near" threshold used for isNear/isLowerNear above, i.e.
  // proximityRatio × channelWidthPercent. There is no separate fixed-%
  // threshold anywhere else in the app - this is the single source of
  // truth for "how close counts as near" and it scales automatically
  // with channel width (and therefore with timeframe/volatility).
  effectiveProximityPercent?: number;
}

export interface SymbolInfo {
  symbol: string;
  price: number;
  change24h: number;
  volume24h: number;
  decimals: number;
  linReg?: LinRegResults;
  status: "active" | "idle";
  isManual?: boolean;
  // Wick range (high/low) from the most recent 1-2 one-minute candles for
  // symbols with an open trade. A single "lastPrice" tick sampled every
  // 15s can miss a brief spike that touched TP/SL and reverted in between
  // two checks - this carries the real intra-period high/low so the TP/SL
  // evaluator can catch it. Falls back to `price` when unavailable.
  recentHigh?: number;
  recentLow?: number;
  // Flag set when the MOST RECENT fetch attempt for this symbol's candles
  // failed (rate limit / network). The regression shown is computed from
  // its last successfully-fetched REAL candles (carried forward), NOT
  // fabricated data — the UI shows a "⏳ داده قدیمی" badge so the user
  // knows the numbers may be a bit older than the current scan cycle,
  // until a future scan's fetch succeeds and refreshes them.
  //
  // IMPORTANT: this is never true for a symbol that has NEVER had a
  // successful real fetch - such a symbol has no candles at all and is
  // excluded from the watchlist outright rather than being admitted on
  // guessed/random data.
  isSimulatedData?: boolean;
  // Timestamp (ms) of the most recent scan where this symbol PASSED the
  // channel-width + interaction filter. Used to implement a grace period:
  // a symbol that stops qualifying isn't evicted immediately, it's kept
  // (with inGracePeriod: true) until `retentionHours` have passed since
  // lastQualifiedAt, so the user has time to review it before it disappears.
  lastQualifiedAt?: number;
  // True when this symbol is CURRENTLY failing the filter but is still
  // shown because it's within its retention grace period.
  inGracePeriod?: boolean;
}

export interface Trade {
  id: string;
  symbol: string;
  entryDate: string;
  entryTime: string;
  dayOfWeek: string;
  tradeType: "long" | "short";
  candleType: "signal" | "break" | "orderblock";
  entryPrice: number;
  exitPrice?: number;
  reg: "up" | "down" | "";
  tpPercent: number;
  slPercent: number;
  tpPrice: number;
  slPrice: number;
  status: "active" | "WIN" | "LOSS";
  profitPercent?: number;
  createdAt: string;
  riskPercent?: number;
  leverage?: number;
  positionSize?: number;
  margin?: number;
  allowedRiskUsdt?: number;
}

export interface GHS_Signal {
  id: string;
  symbol: string;
  signalType: "BUY" | "SELL";
  price: number;
  timestamp: string;
  confirmedTf: string;
  volumeSpike: boolean;
  isProcessed: boolean;
  tradeId?: string;
  bullish1m?: boolean;
  bearish1m?: boolean;
  bullish5m?: boolean;
  bearish5m?: boolean;
}

export interface RiskSettings {
  accountBalance: number;
  riskPerTradePercent: number; // e.g. 1% or 2%
  defaultLeverage: number;
  maxDailyDrawdownPercent: number;
  winRatePercent: number; // For Kelly calculations
  avgWinPercent: number;
  avgLossPercent: number;
}
