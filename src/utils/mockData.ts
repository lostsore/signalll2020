import { Candle, Trade, GHS_Signal, SymbolInfo } from "../types";

// Generates simulated historical candles for a symbol
export function generateSimulatedCandles(
  symbol: string,
  length: number = 200,
  currentPrice: number = 100,
  volatility: number = 0.015,
  trend: number = 0.0002,
  isPump: boolean = false
): Candle[] {
  const candles: Candle[] = [];
  let price = currentPrice;
  let currentTime = Date.now(); // 5 minute interval ending now

  for (let i = 0; i < length; i++) {
    // Generate previous close by backtracking.
    let change = price * volatility * (Math.random() - 0.52) - price * trend;
    
    if (isPump && i < 12) {
      // Force price to drop as we backtrack (i.e., a recent massive pump forward in time!)
      // This ensures the current price is far above the regression channel's historical average
      change = price * volatility * (0.15 + Math.random() * 0.35);
    }

    const close = price;
    const open = price - change;
    
    // Make high touch or cross above the channel for the newest candle, or have realistic highs
    let high = Math.max(open, close) + Math.random() * price * (volatility * 0.4);
    let low = Math.min(open, close) - Math.random() * price * (volatility * 0.4);
    
    if (isPump && i === 0) {
      // Ensure the very latest candle actively touches/crosses the upper line
      high = Math.max(open, close) + price * 0.03; // extra high spike
    }

    const isPumpCandle = Math.random() > 0.95;
    const volume = Math.round((1000 + Math.random() * 9000) * (isPumpCandle || (isPump && i < 12) ? 8 : 1) * (currentPrice / 10));

    candles.push({
      time: currentTime,
      open,
      high,
      low,
      close,
      volume,
    });

    price = open;
    currentTime -= 5 * 60 * 1000;
  }

  // Already ordered newest first (index 0 is newest, index length-1 is oldest)
  return candles;
}

export const INITIAL_SYMBOLS_CONFIG = [
  { symbol: "BTCUSDT", basePrice: 67250, volatility: 0.008, trend: 0.0001, decimals: 2 },
];

export const MOCK_TRADE_HISTORY: Trade[] = [
  {
    id: "hist-1",
    symbol: "BTCUSDT",
    entryDate: "2026-06-22",
    entryTime: "14:25:00",
    dayOfWeek: "Monday",
    tradeType: "long",
    candleType: "signal",
    entryPrice: 65120,
    exitPrice: 67724,
    reg: "up",
    tpPercent: 4.0,
    slPercent: 2.0,
    tpPrice: 67724.8,
    slPrice: 63817.6,
    status: "WIN",
    profitPercent: 4.0,
    createdAt: new Date(Date.now() - 48 * 3600000).toISOString(),
  },
  {
    id: "hist-2",
    symbol: "SOLUSDT",
    entryDate: "2026-06-23",
    entryTime: "09:12:00",
    dayOfWeek: "Tuesday",
    tradeType: "short",
    candleType: "break",
    entryPrice: 138.5,
    exitPrice: 141.27,
    reg: "down",
    tpPercent: 4.0,
    slPercent: 2.0,
    tpPrice: 132.96,
    slPrice: 141.27,
    status: "LOSS",
    profitPercent: -2.0,
    createdAt: new Date(Date.now() - 24 * 3600000).toISOString(),
  },
  {
    id: "hist-3",
    symbol: "ETHUSDT",
    entryDate: "2026-06-23",
    entryTime: "18:40:00",
    dayOfWeek: "Tuesday",
    tradeType: "long",
    candleType: "signal",
    entryPrice: 3410,
    exitPrice: 3546.4,
    reg: "up",
    tpPercent: 4.0,
    slPercent: 2.0,
    tpPrice: 3546.4,
    slPrice: 3341.8,
    status: "WIN",
    profitPercent: 4.0,
    createdAt: new Date(Date.now() - 12 * 3600000).toISOString(),
  },
  {
    id: "hist-4",
    symbol: "XRPUSDT",
    entryDate: "2026-06-24",
    entryTime: "02:15:00",
    dayOfWeek: "Wednesday",
    tradeType: "short",
    candleType: "signal",
    entryPrice: 0.612,
    exitPrice: 0.5875,
    reg: "down",
    tpPercent: 4.0,
    slPercent: 2.0,
    tpPrice: 0.5875,
    slPrice: 0.6242,
    status: "WIN",
    profitPercent: 4.0,
    createdAt: new Date(Date.now() - 8 * 3600000).toISOString(),
  },
  {
    id: "hist-5",
    symbol: "LINKUSDT",
    entryDate: "2026-06-24",
    entryTime: "06:30:00",
    dayOfWeek: "Wednesday",
    tradeType: "long",
    candleType: "break",
    entryPrice: 14.8,
    exitPrice: 14.504,
    reg: "up",
    tpPercent: 4.0,
    slPercent: 2.0,
    tpPrice: 15.392,
    slPrice: 14.504,
    status: "LOSS",
    profitPercent: -2.0,
    createdAt: new Date(Date.now() - 4 * 3600000).toISOString(),
  }
];

export const MOCK_INITIAL_SIGNALS: GHS_Signal[] = [
  {
    id: "sig-1",
    symbol: "BTCUSDT",
    signalType: "BUY",
    price: 67120,
    timestamp: new Date(Date.now() - 15 * 60000).toISOString(),
    confirmedTf: "5",
    volumeSpike: true,
    isProcessed: false,
    bullish5m: true,
  },
  {
    id: "sig-2",
    symbol: "ETHUSDT",
    signalType: "SELL",
    price: 3542,
    timestamp: new Date(Date.now() - 45 * 60000).toISOString(),
    confirmedTf: "5",
    volumeSpike: false,
    isProcessed: true,
    tradeId: "active-1",
    bearish1m: true,
  }
];
