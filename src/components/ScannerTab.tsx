import React, { useState, useMemo } from "react";
import { 
  TrendingUp, 
  TrendingDown, 
  Search, 
  Sliders, 
  Calculator, 
  Zap, 
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  Activity,
  Sparkles,
  EyeOff,
  RefreshCw,
  ExternalLink,
  Lock,
  ChevronRight,
  DollarSign,
  Trash2,
  Clock,
  X
} from "lucide-react";
import { motion } from "motion/react";
import { SymbolInfo, Candle, Trade, RiskSettings } from "../types";
import { calculateDSPRegression } from "../utils/tradingLogic";

interface ScannerTabProps {
  symbols: SymbolInfo[];
  candlesMap: Record<string, Candle[]>;
  activeTrades: Trade[];
  riskSettings: RiskSettings;
  onAddTrade: (trade: Omit<Trade, "id" | "createdAt" | "entryDate" | "entryTime" | "dayOfWeek">) => void;
  onUpdateSymbolParams: (symbol: string, length: number, deviation: number) => void;
  isScannerEnabled: boolean;
  onToggleScanner: () => void;
  onManualScan?: () => void;
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  onRemoveSymbol?: (symbol: string) => void;
  cooldowns?: Record<string, number>;
  onRemoveCooldown?: (symbol: string) => void;
  minChannelWidth: number;
  onUpdateMinChannelWidth: (value: number) => void;
  proximityRatio: number;
  onUpdateProximityRatio: (value: number) => void;
  retentionHours: number;
  onUpdateRetentionHours: (value: number) => void;
  // ⭐ TEMP TEST FEATURE — remove these two props (and every block tagged
  // "TEMP TEST FEATURE" below) once manual verification is done.
  scanDiagnostics?: {
    symbol: string;
    price: number;
    channelWidthPercent: number | null;
    candleCount: number;
    passed: boolean;
    reason: string;
  }[];
  candleTimeframe?: string;
  signalTestResults?: Record<string, { kind: string; side: string; candlesAgo: number; time: number }[]>;
  signalTestStatus?: "idle" | "running" | "done";
  onRunSignalTest?: () => void;
}

export default function ScannerTab({
  symbols,
  candlesMap,
  activeTrades,
  riskSettings,
  onAddTrade,
  onUpdateSymbolParams,
  isScannerEnabled,
  onToggleScanner,
  onManualScan,
  selectedSymbol,
  onSelectSymbol,
  onRemoveSymbol,
  cooldowns = {},
  onRemoveCooldown,
  minChannelWidth,
  onUpdateMinChannelWidth,
  proximityRatio,
  onUpdateProximityRatio,
  retentionHours,
  onUpdateRetentionHours,
  scanDiagnostics = [],
  candleTimeframe = "5m",
  signalTestResults = {},
  signalTestStatus = "idle",
  onRunSignalTest
}: ScannerTabProps) {
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [filterType, setFilterType] = useState<"all" | "crossed" | "near" | "active" | "test">("all");
  const [isScanning, setIsScanning] = useState<boolean>(false);
  
  // Global/Local parameters that apply to instant orders
  const [regLength, setRegLength] = useState<number>(150);
  const [regDeviation, setRegDeviation] = useState<number>(2.0);
  // NOTE: there used to be a separate local `proximityThreshold` state here,
  // hardcoded to 1.5% and never wired to any UI control. It was passed into
  // calculateDSPRegression() while the ACTUAL "near" gating logic below used
  // a completely different proportional calculation (computeProportionalProximity).
  // That fixed 1.5% is gone now — calculateDSPRegression() takes the real
  // `proximityRatio` prop (from the settings panel) directly, so there is
  // exactly one proximity setting in the whole app.

  // Default parameters for instant orders from the list
  const [tpPercent, setTpPercent] = useState<number>(4.0);
  const [slPercent, setSlPercent] = useState<number>(2.0);
  const [leverage, setLeverage] = useState<number>(riskSettings.defaultLeverage);
  const [riskPercent, setRiskPercent] = useState<number>(riskSettings.riskPerTradePercent);

  // Filters and sorts the list of coins — MUST be declared before selectedCoin
  // because selectedCoin now draws from filteredSymbols (not the raw symbols
  // list) so the risk calculator never shows a symbol that failed the filter.
  const filteredSymbols = useMemo(() => {
    return symbols
      .filter((s) => {
        const matchesSearch = s.symbol.toLowerCase().includes(searchTerm.toLowerCase());
        const isTradeActive = activeTrades.some((t) => t.symbol === s.symbol);
        
        // Exclude symbols that are currently in cooldown (12 hours limit)
        const hasActiveCooldown = cooldowns && cooldowns[s.symbol] && cooldowns[s.symbol] > Date.now();
        if (hasActiveCooldown) {
          return false;
        }

        // Active trades are always shown (for TP/SL monitoring) — they bypass
        // the channel-width and interaction filters because they're already in.
        if (isTradeActive) {
          return matchesSearch;
        }

        // Symbols in their retention grace period (App.tsx already decided
        // to keep them despite no longer passing the filter) bypass the
        // re-check here too - otherwise this redundant filter would
        // immediately re-exclude exactly the symbols the grace period is
        // meant to keep visible. They only show under "all" and "active"
        // (if applicable) - not under "near"/"crossed", since they no
        // longer actually satisfy those conditions.
        if (s.inGracePeriod) {
          if (filterType === "near" || filterType === "crossed") return false;
          if (filterType === "active") return matchesSearch && isTradeActive;
          return matchesSearch;
        }

        // Force checking exactly 150 candles for the regression ("150 کندل چک بشه")
        const symbolCandles = candlesMap[s.symbol] || [];
        const reg = calculateDSPRegression(symbolCandles, 150, regDeviation, proximityRatio, minChannelWidth);

        if (!reg) return false;

        // Symbol must pass BOTH conditions to be displayed:
        // 1. Channel width (distance between upper/lower lines) >= minChannelWidth (default 3.5%)
        // 2. Price is interacting with boundaries (crossed or near, upper or lower)
        // NOTE: No bypass for BTCUSDT or manual symbols — only passing symbols are shown.
        // NOTE: "near" (reg.isNear / reg.isLowerNear) is computed PROPORTIONAL to
        // channel width via proximityRatio, inside calculateDSPRegression itself -
        // not as a fixed absolute threshold (which would catch middle-of-channel
        // symbols in narrow channels).
        const passesChannelWidth = reg.channelWidthPercent >= minChannelWidth;
        const isInteracting = !!(reg.isCrossed || reg.isLowerCrossed || reg.isNear || reg.isLowerNear);

        if (!passesChannelWidth || !isInteracting) return false;

        if (filterType === "near") {
          return matchesSearch && (reg.isNear || reg.isLowerNear);
        }
        if (filterType === "crossed") {
          return matchesSearch && (!!reg.isCrossed || !!reg.isLowerCrossed);
        }
        if (filterType === "active") {
          return matchesSearch && isTradeActive;
        }
        // By default ("all"), show symbols that passed both filters above
        return matchesSearch;
      })
      .sort((a, b) => b.change24h - a.change24h);
  }, [symbols, searchTerm, filterType, activeTrades, candlesMap, regDeviation, cooldowns, minChannelWidth, proximityRatio]);

  // Retrieve current data for selected coin — drawn from FILTERED list so the
  // risk calculator on the left sidebar never shows a symbol that failed the
  // channel-width + interaction filter. If the previously-selected symbol was
  // filtered out, fall back to the first passing symbol (or undefined if the
  // list is empty, in which case the calculator renders zeros).
  const selectedCoin = useMemo(() => {
    return filteredSymbols.find((s) => s.symbol === selectedSymbol) || filteredSymbols[0];
  }, [filteredSymbols, selectedSymbol]);

  // Handle Manual Scan Trigger with spinning animation
  const handleManualScanClick = () => {
    if (onManualScan) {
      setIsScanning(true);
      onManualScan();
      setTimeout(() => {
        setIsScanning(false);
      }, 800);
    }
  };

  // Position Sizing Calculations for a hypothetical or selected coin
  const calculatedPosition = useMemo(() => {
    if (!selectedCoin) return { positionSize: 0, margin: 0, rrr: 0, tpPriceLong: 0, slPriceLong: 0, tpPriceShort: 0, slPriceShort: 0, allowedRiskUsdt: 0 };
    const price = selectedCoin.price;
    const allowedRiskUsdt = (riskSettings.accountBalance * riskPercent) / 100;
    
    // Stop loss size as a decimal
    const slDecimal = slPercent / 100;
    
    // Position size = Risk in USD / Stop Loss %
    const positionSize = allowedRiskUsdt / slDecimal;
    const margin = positionSize / leverage;
    const rrr = tpPercent / slPercent;

    const tpPriceLong = price * (1 + tpPercent / 100);
    const slPriceLong = price * (1 - slPercent / 100);
    const tpPriceShort = price * (1 - tpPercent / 100);
    const slPriceShort = price * (1 + slPercent / 100);

    return {
      positionSize,
      margin,
      rrr,
      tpPriceLong,
      slPriceLong,
      tpPriceShort,
      slPriceShort,
      allowedRiskUsdt,
    };
  }, [selectedCoin, riskSettings, riskPercent, slPercent, tpPercent, leverage]);

  // Guards against double-submitting the same symbol while its live price is
  // being fetched (button disables itself for that symbol during the fetch)
  const [openingSymbol, setOpeningSymbol] = useState<string | null>(null);

  // Handle direct trade submission from the symbol cards/rows
  const handleDirectTrade = async (coin: SymbolInfo, type: "long" | "short", e: React.MouseEvent) => {
    e.stopPropagation(); // Avoid selecting the coin row
    if (openingSymbol) return;
    setOpeningSymbol(coin.symbol);

    // IMPORTANT: `coin.price` here comes from the watchlist state, which for
    // a symbol WITHOUT an open trade yet only gets refreshed on the periodic
    // background scan (every few minutes) - not the 5/15-second live updater,
    // which only tracks symbols that already have an active trade. That means
    // by the time the user clicks Long/Short, coin.price can be several
    // minutes stale. Pull the current ticker price right now so the trade
    // actually opens at today's real market price.
    let price = coin.price;
    try {
      const res = await fetch("/api/tickers");
      const json = await res.json();
      if (json.code === 0 && Array.isArray(json.data)) {
        const ticker = json.data.find((t: any) => t.symbol === coin.symbol);
        if (ticker && Number(ticker.lastPrice) > 0) {
          price = Number(ticker.lastPrice);
        }
      }
    } catch {
      // Network hiccup - fall back to the last known price rather than
      // blocking the trade entirely.
    }

    const tpPrice = type === "long" 
      ? price * (1 + tpPercent / 100) 
      : price * (1 - tpPercent / 100);

    const slPrice = type === "long" 
      ? price * (1 - slPercent / 100) 
      : price * (1 + slPercent / 100);

    const allowedRiskUsdt = (riskSettings.accountBalance * riskPercent) / 100;
    const slDecimal = slPercent / 100;
    const positionSize = allowedRiskUsdt / slDecimal;
    const margin = positionSize / leverage;

    onAddTrade({
      symbol: coin.symbol,
      tradeType: type,
      candleType: "signal",
      entryPrice: price,
      reg: type === "long" ? "up" : "down",
      tpPercent,
      slPercent,
      tpPrice,
      slPrice,
      status: "active",
      riskPercent,
      leverage,
      positionSize,
      margin,
      allowedRiskUsdt,
    });

    setOpeningSymbol(null);
  };

  return (
    <div className="flex flex-col space-y-6 text-right font-sans" id="scanner-wrapper" dir="rtl">
      
      {/* CORE TWO-COLUMN TERMINAL GRID */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6" id="terminal-grid">
        
        {/* RIGHT SIDE (8/12): THE ULTIMATE MARKET SCANNER BOARD */}
        <div className="xl:col-span-8 flex flex-col space-y-4" id="market-scanner-board">
          
          {/* DENSE MARKET SYMBOLS LIST BOARD */}
          <div className="glass-card rounded-xl overflow-hidden border border-white/10 shadow-lg flex-1 flex flex-col" id="market-symbols-board">
            
            {/* Integrated Header: Title, Statistics & Live Filter Controls */}
            <div className="p-4 bg-white/5 border-b border-white/10 space-y-4">
              {/* Top Row: Title & Count */}
              <div className="flex items-center justify-between">
                <div className="flex flex-col text-right">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-bold text-slate-300">لیست نمادهای تحت تحلیل الگوریتم DSP</span>
                  </div>
                  <span className="text-[10px] text-emerald-400/80 mt-1 font-sans">
                    تحلیل همزمان ۵۰ نماد برتر: مرز بالایی (Upper Line)، مرز پایینی (Lower Line) و موقعیت درون کانال بر اساس آخرین ۱۵۰ کندل ۵ دقیقه‌ای
                  </span>
                </div>
                <span className="text-[10px] text-slate-500 font-mono">Total: {filteredSymbols.length} Symbols</span>
              </div>

              {/* Bottom Row: Search, Filters, and Scan Button */}
              <div className="flex flex-col lg:flex-row items-center justify-between gap-4 pt-1">
                {/* Search Input and Filter Tabs */}
                <div className="flex flex-col sm:flex-row items-center gap-3 w-full lg:w-auto">
                  {/* Search bar */}
                  <div className="relative w-full sm:w-56">
                    <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      placeholder="جستجوی نمادها..."
                      className="w-full pr-9 pl-4 py-1.5 text-xs bg-white/5 border border-white/10 rounded-lg focus:outline-none focus:border-emerald-500 text-right text-white placeholder-slate-500"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                  </div>

                  {/* Filter tabs */}
                  <div className="flex bg-black/40 p-1 rounded-lg text-xs font-medium border border-white/5 w-full sm:w-auto">
                    {(["all", "crossed", "near", "active", "test"] as const).map((type) => (
                      <button
                        key={type}
                        onClick={() => setFilterType(type)}
                        className={`px-3 py-1.5 rounded-md text-center transition-all cursor-pointer ${
                          filterType === type
                            ? type === "test"
                              ? "bg-amber-500/10 text-amber-400 border border-amber-500/20 shadow-sm font-semibold"
                              : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shadow-sm font-semibold"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {type === "all" ? "همه" : type === "crossed" ? "شکست/برخورد سقف" : type === "near" ? "نزدیک سقف (آماده شکست)" : type === "active" ? "پوزیشن‌های فعال" : "🧪 تست"}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Manual Scan Action Button */}
                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={handleManualScanClick}
                  className="w-full lg:w-auto px-5 py-2.5 bg-emerald-500 text-slate-950 rounded-lg text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/10 hover:bg-emerald-400 transition-all cursor-pointer"
                  id="manual-scan-btn"
                >
                  <RefreshCw className={`h-4 w-4 ${isScanning ? "animate-spin" : ""}`} />
                  <span>اسکن و به‌روزرسانی دستی بازار</span>
                </motion.button>
              </div>
            </div>

            {/* ⭐ TEMP TEST FEATURE — remove this entire conditional block
                once manual verification of the width/proximity filter is
                done. Shows EVERY symbol evaluated in the last scan (pass or
                fail), with only the raw numbers needed to verify the math
                by hand: price, channel width %, candle count, timeframe,
                and why it did/didn't qualify. */}
            {filterType === "test" ? (
              <div className="max-h-[650px] overflow-y-auto">
                <div className="px-4 py-2 text-[10px] text-amber-400/90 bg-amber-500/5 border-b border-amber-500/10 flex items-center justify-between gap-3 flex-wrap">
                  <span>
                    🧪 حالت تست — این لیست شامل همه‌ی {scanDiagnostics.length} نمادِ بررسی‌شده در آخرین اسکنه (رد شده یا قبول شده)، فقط برای راستی‌آزمایی دستی. تایم‌فریم فعلی: <span className="font-mono">{candleTimeframe}</span> — بعد از تست، این تب باید حذف شود.
                  </span>
                  {onRunSignalTest && (
                    <button
                      onClick={onRunSignalTest}
                      disabled={signalTestStatus === "running"}
                      className="px-3 py-1.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-400 border border-amber-500/30 hover:bg-amber-500/25 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                      title="فقط برای نمادهای فعلاً قبول‌شده‌ی لیست اجرا می‌شه (نه کل ۵۰ نماد) - ۱۵۰ کندل ۱m و ۵m جدا می‌گیره"
                    >
                      {signalTestStatus === "running" ? "⏳ در حال بررسی سیگنال‌ها..." : "🔎 بررسی سیگنال‌های MasterSignals (فقط لیست فعلی)"}
                    </button>
                  )}
                </div>
                <table className="w-full text-[11px] text-right">
                  <thead className="bg-black/40 text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-medium">نماد</th>
                      <th className="px-3 py-2 font-medium">قیمت</th>
                      <th className="px-3 py-2 font-medium">پهنای کانال٪</th>
                      <th className="px-3 py-2 font-medium">تعداد کندل</th>
                      <th className="px-3 py-2 font-medium">تایم‌فریم</th>
                      <th className="px-3 py-2 font-medium">نتیجه فیلتر</th>
                      <th className="px-3 py-2 font-medium">دلیل</th>
                      <th className="px-3 py-2 font-medium">سیگنال‌های ۱۵۰ کندل اخیر (۱m)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {scanDiagnostics.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                          هنوز اسکنی اجرا نشده — دکمه «اسکن و به‌روزرسانی دستی بازار» رو بزن.
                        </td>
                      </tr>
                    ) : (
                      scanDiagnostics.map((d) => {
                        const kindFa: Record<string, string> = { signal: "سیگنال", break: "بریک" };
                        const sideFa: Record<string, string> = { long: "خرید", short: "فروش" };
                        const hits = signalTestResults[d.symbol];
                        return (
                          <tr key={d.symbol} className="text-slate-300 hover:bg-white/5">
                            <td className="px-3 py-2 font-mono">{d.symbol}</td>
                            <td className="px-3 py-2 font-mono">{d.price}</td>
                            <td className="px-3 py-2 font-mono">
                              {d.channelWidthPercent === null ? "—" : `${d.channelWidthPercent.toFixed(2)}%`}
                            </td>
                            <td className="px-3 py-2 font-mono">{d.candleCount}</td>
                            <td className="px-3 py-2 font-mono">{candleTimeframe}</td>
                            <td className="px-3 py-2">
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${d.passed ? "bg-emerald-500/20 text-emerald-400" : "bg-rose-500/20 text-rose-400"}`}>
                                {d.passed ? "قبول ✓" : "رد ✗"}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-slate-500">{d.reason}</td>
                            <td className="px-3 py-2">
                              {!d.passed ? (
                                <span className="text-slate-600">— (رد شده، بررسی نمی‌شه)</span>
                              ) : !hits ? (
                                <span className="text-slate-600">{signalTestStatus === "running" ? "در حال بررسی..." : "دکمه‌ی بالا رو بزن"}</span>
                              ) : hits.length === 0 ? (
                                <span className="text-slate-500">بدون سیگنال در ۱۵۰ کندل اخیر</span>
                              ) : (
                                <div className="flex flex-col gap-0.5">
                                  {hits.map((h, idx) => (
                                    <span key={idx} className={`text-[10px] font-mono ${h.kind === "break" ? "text-orange-400" : "text-emerald-400"}`}>
                                      {kindFa[h.kind] || h.kind} ({sideFa[h.side] || h.side}) — {h.candlesAgo} کندل قبل
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
            /* Custom Responsive Table/List View */
            <div className="divide-y divide-white/5 max-h-[650px] overflow-y-auto">
              {filteredSymbols.map((coin) => {
                const isSelected = coin.symbol === selectedSymbol;
                const isTradeActive = activeTrades.some((t) => t.symbol === coin.symbol);
                const cCandles = candlesMap[coin.symbol] || [];
                const reg = calculateDSPRegression(cCandles, 150, regDeviation, proximityRatio, minChannelWidth);

                // Determine styling based on regression + proportional proximity status
                // (reg.isNear / reg.isLowerNear / reg.distancePercent / reg.distanceLowerPercent
                // are already computed proportionally to channel width inside
                // calculateDSPRegression - no separate helper needed here anymore)
                let boundaryBadgeClass = "bg-slate-800/60 text-slate-400 border border-slate-700/50";
                let boundaryLabel = "داخل کانال (خنثی)";

                if (reg?.isCrossed) {
                  boundaryBadgeClass = "bg-orange-500/20 text-orange-400 border border-orange-500/30 font-bold animate-pulse";
                  boundaryLabel = "⚡ برخورد و کراس سقف (Crossed/Touched)";
                } else if (reg?.isLowerCrossed) {
                  boundaryBadgeClass = "bg-sky-500/15 text-sky-400 border border-sky-500/25 animate-pulse";
                  boundaryLabel = "📉 شکست کف کانال (نزولی)";
                } else if (reg?.isNear) {
                  boundaryBadgeClass = "bg-amber-500/15 text-amber-400 border border-amber-500/25";
                  boundaryLabel = `⏰ نزدیک سقف (${reg.distancePercent.toFixed(2)}% فاصله)`;
                } else if (reg?.isLowerNear) {
                  boundaryBadgeClass = "bg-indigo-500/15 text-indigo-400 border border-indigo-500/25";
                  boundaryLabel = `🟢 نزدیک کف کانال (${(reg.distanceLowerPercent ?? 0).toFixed(2)}% فاصله)`;
                }

                return (
                  <div
                    key={coin.symbol}
                    onClick={() => onSelectSymbol(coin.symbol)}
                    className={`p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer transition-all ${
                      isSelected
                        ? "bg-slate-800/40 border-r-4 border-emerald-500"
                        : "hover:bg-slate-900/30"
                    }`}
                  >
                    
                    {/* Coin Identification & TradingView Link */}
                    <div className="flex items-center justify-between md:justify-start gap-4">
                      <div className="flex flex-col text-right">
                        <div className="flex items-center gap-2">
                          <span className="font-display font-bold text-sm tracking-wide text-white">
                            {coin.symbol}.P
                          </span>
                          {isTradeActive && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500 text-slate-950 leading-none">
                              فعال
                            </span>
                          )}
                          {coin.isSimulatedData && (
                            <span
                              className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30 leading-none"
                              title="دریافت کندل تازه برای این نماد در آخرین اسکن با خطا مواجه شد (rate limit یا قطعی شبکه). محاسبات فعلی روی آخرین داده‌ی واقعیِ موفق انجام شده، نه داده‌ی تصادفی. در اسکن بعدی که دریافت موفق شود، به‌روزرسانی می‌شود."
                            >
                              ⏳ داده قدیمی (fetch ناموفق)
                            </span>
                          )}
                          {coin.inGracePeriod && (() => {
                            const elapsedMs = coin.lastQualifiedAt ? Date.now() - coin.lastQualifiedAt : 0;
                            const totalMs = retentionHours * 60 * 60 * 1000;
                            const hoursLeft = Math.max(0, (totalMs - elapsedMs) / (60 * 60 * 1000));
                            return (
                              <span
                                className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-orange-500/15 text-orange-400 border border-orange-500/25 leading-none"
                                title="این نماد دیگر شرط پهنای کانال یا نزدیکی/برخورد را ندارد، اما تا پایان دوره‌ی نگه‌داری (قابل تنظیم در تنظیمات فیلتر) در لیست باقی می‌ماند تا فرصت بررسی داشته باشید."
                              >
                                🕒 در دوره‌ی نگه‌داری ({hoursLeft.toFixed(1)}h مانده)
                              </span>
                            );
                          })()}
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono">
                          حجم: ${(coin.volume24h / 1e6).toFixed(1)}M USD
                        </span>
                      </div>

                      {/* TradingView Icon Button */}
                      <a
                        href={`https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX:${coin.symbol}.P`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="p-1.5 bg-white/5 hover:bg-emerald-500/20 text-slate-400 hover:text-emerald-400 border border-white/10 rounded-lg transition-all flex items-center gap-1.5 text-[10px]"
                        title="نمودار در تریدینگ‌ویو"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span className="font-display font-medium tracking-tight">TradingView</span>
                      </a>

                      {/* Remove/Delete Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveSymbol?.(coin.symbol);
                        }}
                        className="p-1.5 bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-white/10 rounded-lg transition-all flex items-center justify-center cursor-pointer"
                        title="حذف از لیست پایش"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Price, 24h Change, and DSP Channel Status */}
                    <div className="grid grid-cols-2 md:flex md:items-center gap-4 md:space-x-8 md:space-x-reverse">
                      
                      {/* Price Section */}
                      <div className="flex flex-col text-right">
                        <span className="font-mono text-xs font-semibold text-amber-400">
                          ${coin.price.toLocaleString(undefined, { minimumFractionDigits: coin.decimals, maximumFractionDigits: coin.decimals })}
                        </span>
                        <span
                          className={`text-[11px] font-bold flex items-center justify-end ${
                            coin.change24h >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {coin.change24h >= 0 ? "+" : ""}
                          {coin.change24h.toFixed(2)}%
                        </span>
                      </div>

                      {/* Channel Distance Stats */}
                      <div className="flex flex-col text-right">
                        <span className="text-[10px] text-slate-400 block">فاصله تا مرز کانال DSP</span>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-semibold text-center mt-0.5 leading-normal ${boundaryBadgeClass}`}>
                          {boundaryLabel}
                        </span>
                        {reg?.channelWidthPercent !== undefined && (
                          <span
                            className={`text-[9px] font-mono mt-0.5 ${
                              reg.channelWidthPercent >= minChannelWidth
                                ? "text-emerald-400"
                                : "text-rose-400/70"
                            }`}
                            title={`(قیمت فعلی خط بالا − قیمت فعلی خط پایین) ÷ قیمت فعلی خط پایین × ۱۰۰ — حداقل مورد نیاز: ${minChannelWidth.toFixed(2)}٪`}
                          >
                            پهنای کانال: {reg.channelWidthPercent.toFixed(2)}%{" "}
                            {reg.channelWidthPercent >= minChannelWidth
                              ? "✓"
                              : `✗ (< ${minChannelWidth.toFixed(2)}%)`}
                          </span>
                        )}
                        {reg && !!reg.effectiveProximityPercent && reg.effectiveProximityPercent > 0 && (
                          <span className="text-[9px] text-slate-600 font-mono" title="حداکثر فاصله مجاز از هر مرز برای 'نزدیک' محسوب شدن = نسبت × پهنای کانال">
                            حد نزدیکی: {reg.effectiveProximityPercent.toFixed(2)}%
                          </span>
                        )}
                      </div>
                    </div>

                    {/* DIRECT TRADING ACTIONS: LONG & SHORT (NO FORMS!) */}
                    <div className="flex items-center gap-2 shrink-0 justify-end" onClick={(e) => e.stopPropagation()}>
                      
                      {/* LONG Button */}
                      <motion.button
                        whileHover={{ scale: 1.03 }}
                        whileTap={{ scale: 0.97 }}
                        onClick={(e) => handleDirectTrade(coin, "long", e)}
                        disabled={openingSymbol === coin.symbol}
                        className="px-3.5 py-1.5 bg-emerald-600/15 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-600 hover:text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-wait shadow-md shadow-emerald-950/10"
                      >
                        <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                        <span>{openingSymbol === coin.symbol ? "در حال دریافت قیمت..." : "ثبت لانگ (خرید)"}</span>
                      </motion.button>

                      {/* SHORT Button */}
                      <motion.button
                        whileHover={{ scale: 1.03 }}
                        whileTap={{ scale: 0.97 }}
                        onClick={(e) => handleDirectTrade(coin, "short", e)}
                        disabled={openingSymbol === coin.symbol}
                        className="px-3.5 py-1.5 bg-rose-600/15 border border-rose-500/30 text-rose-400 hover:bg-rose-600 hover:text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-wait shadow-md shadow-rose-950/10"
                      >
                        <TrendingDown className="h-3.5 w-3.5 shrink-0" />
                        <span>{openingSymbol === coin.symbol ? "در حال دریافت قیمت..." : "ثبت شورت (فروش)"}</span>
                      </motion.button>
                    </div>

                  </div>
                );
              })}

              {isScanning ? (
                <div className="p-16 flex flex-col items-center justify-center space-y-4 text-slate-400 text-center">
                  <RefreshCw className="h-8 w-8 text-emerald-400 animate-spin" />
                  <span className="text-sm font-semibold text-slate-300">در حال حذف لیست قبلی و شروع اسکن جدید...</span>
                  <span className="text-xs text-slate-500 font-sans leading-relaxed">
                    در حال دریافت قیمت‌های جدید و محاسبه مجدد مرزهای کانال رگرسیون DSP برای ۵۰ نماد برتر
                  </span>
                </div>
              ) : filteredSymbols.length === 0 ? (
                <div className="p-12 text-center text-slate-500 text-sm">
                  هیچ نمادی مطابق فیلتر یا واژه جستجوی شما یافت نشد.
                </div>
              ) : null}
            </div>
            )}
          </div>
        </div>

        {/* LEFT SIDE (4/12): CONTROL TOWER & RISK CALCULATOR BAR */}
        <div className="xl:col-span-4 flex flex-col space-y-6" id="control-tower-sidebar">
          
          {/* THE GLOBAL RISK CONTROLLER PANEL */}
          <div className="glass-card p-5 rounded-xl border border-white/10 shadow-lg flex flex-col space-y-4">
            <div className="flex items-center gap-2 border-b border-white/5 pb-3">
              <Sliders className="h-4.5 w-4.5 text-emerald-400" />
              <h3 className="text-sm font-bold text-white">برج مراقبت و پارامترهای معاملات فوری</h3>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              تغییر این اسلایدرها بلافاصله مقادیر پیش‌فرض برای دکمه‌های خرید مستقیم (<span className="text-emerald-400 font-bold">لانگ</span> و <span className="text-rose-400 font-bold">شورت</span>) هر نماد را تغییر می‌دهد.
            </p>

            {/* Control Sliders & Inputs */}
            <div className="space-y-4 text-xs">
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between items-center text-slate-300">
                  <span>ریسک در هر معامله (Risk):</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.01"
                      min="0.05"
                      max="100"
                      value={riskPercent}
                      onChange={(e) => setRiskPercent(Math.max(0.01, Number(e.target.value)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-emerald-400 font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">%</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="0.1"
                  max="10"
                  step="0.05"
                  value={riskPercent}
                  onChange={(e) => setRiskPercent(Number(e.target.value))}
                  className="w-full accent-emerald-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
              </div>

              {/* Leverage */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between items-center text-slate-300">
                  <span>اهرم معاملاتی (Leverage):</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="1"
                      min="1"
                      max="125"
                      value={leverage}
                      onChange={(e) => setLeverage(Math.max(1, Number(e.target.value)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-emerald-400 font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">x</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="1"
                  max="125"
                  step="1"
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                  className="w-full accent-emerald-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
              </div>

              {/* TP Percent */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between items-center text-slate-300">
                  <span>حد سود (Take Profit %):</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.01"
                      min="0.1"
                      max="100"
                      value={tpPercent}
                      onChange={(e) => setTpPercent(Math.max(0.01, Number(e.target.value)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-emerald-400 font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">%</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="0.1"
                  max="50"
                  step="0.05"
                  value={tpPercent}
                  onChange={(e) => setTpPercent(Number(e.target.value))}
                  className="w-full accent-emerald-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
              </div>

              {/* SL Percent */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between items-center text-slate-300">
                  <span>حد ضرر (Stop Loss %):</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.01"
                      min="0.1"
                      max="50"
                      value={slPercent}
                      onChange={(e) => setSlPercent(Math.max(0.01, Number(e.target.value)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-rose-400 font-mono font-bold focus:outline-none focus:border-rose-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">%</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="0.1"
                  max="20"
                  step="0.05"
                  value={slPercent}
                  onChange={(e) => setSlPercent(Number(e.target.value))}
                  className="w-full accent-rose-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
              </div>

              {/* Minimum Channel Width Filter — the 3.5% gate */}
              <div className="flex flex-col space-y-1 pt-3 border-t border-white/5">
                <div className="flex justify-between items-center text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <span>حداقل فاصله کانال (Channel Width):</span>
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.1"
                      min="0.5"
                      max="20"
                      value={minChannelWidth}
                      onChange={(e) => onUpdateMinChannelWidth(Math.max(0.1, Number(e.target.value)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-emerald-400 font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">%</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="1.0"
                  max="10.0"
                  step="0.1"
                  value={minChannelWidth}
                  onChange={(e) => onUpdateMinChannelWidth(Number(e.target.value))}
                  className="w-full accent-emerald-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
                <p className="text-[10px] text-slate-500 leading-relaxed mt-1">
                  تنها نمادهایی وارد لیست می‌شوند که فاصله بین خط آبی بالا و پایین اندیکاتور DSP حداقل این مقدار (پیش‌فرض ۳.۵٪) باشد <span className="text-emerald-400 font-bold">و</span> قیمت با مرزهای کانال برخورد یا نزدیکی داشته باشد. معاملات فعال برای پایش TP/SL همیشه نگه داشته می‌شوند.
                </p>
              </div>

              {/* Proximity Ratio Filter — relative "near boundary" threshold */}
              <div className="flex flex-col space-y-1 pt-3 border-t border-white/5">
                <div className="flex justify-between items-center text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <span>نسبت نزدیکی به مرز (Proximity Ratio):</span>
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="1"
                      min="5"
                      max="45"
                      value={Math.round(proximityRatio * 100)}
                      onChange={(e) => onUpdateProximityRatio(Math.min(0.49, Math.max(0.05, Number(e.target.value) / 100)))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-emerald-400 font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">%</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="5"
                  max="45"
                  step="1"
                  value={Math.round(proximityRatio * 100)}
                  onChange={(e) => onUpdateProximityRatio(Number(e.target.value) / 100)}
                  className="w-full accent-emerald-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
                <p className="text-[10px] text-slate-500 leading-relaxed mt-1">
                  حد نزدیکی به مرز به‌صورت <span className="text-emerald-400 font-bold">نسبتی از پهنای کانال</span> محاسبه می‌شود (نه درصد ثابت). مثلاً ۲۵٪ یعنی فقط ۲۵٪ بالای کانال و ۲۵٪ پایین کانال به‌عنوان «نزدیک مرز» شناخته می‌شوند و ۵۰٪ وسط کانال خنثی است. این کار باعث می‌شود نمادهای وسط کانالِ تنگ (مثل ۴٪) اشتباهاً وارد لیست نشوند. فرمول: حد نزدیکی = نسبت × پهنای کانال.
                </p>
              </div>

              {/* Retention / Grace Period — how long a symbol that stops
                  qualifying stays visible before being evicted */}
              <div className="flex flex-col space-y-1 pt-3 border-t border-white/5">
                <div className="flex justify-between items-center text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <span>مدت نگه‌داری نماد رد شده از فیلتر (ساعت):</span>
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="1"
                      min="1"
                      max="12"
                      value={retentionHours}
                      onChange={(e) => onUpdateRetentionHours(Math.min(12, Math.max(1, Number(e.target.value))))}
                      className="w-16 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs text-center text-amber-400 font-mono font-bold focus:outline-none focus:border-amber-500"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">h</span>
                  </div>
                </div>
                <input
                  type="range"
                  min="1"
                  max="12"
                  step="1"
                  value={retentionHours}
                  onChange={(e) => onUpdateRetentionHours(Number(e.target.value))}
                  className="w-full accent-amber-500 bg-white/10 h-1.5 rounded-lg appearance-none cursor-pointer"
                />
                <p className="text-[10px] text-slate-500 leading-relaxed mt-1">
                  وقتی نمادی دیگر شرط پهنای کانال یا نزدیکی/برخورد را ندارد، بلافاصله از لیست حذف نمی‌شود — تا این مدت (پیش‌فرض ۳ ساعت، قابل تنظیم از ۱ تا ۱۲ ساعت) از آخرین باری که واجد شرایط بوده، در لیست با نشان <span className="text-amber-400 font-bold">«در دوره‌ی نگه‌داری»</span> باقی می‌ماند تا فرصت بررسی داشته باشید، بعد به‌طور خودکار حذف می‌شود.
                </p>
              </div>
            </div>


          </div>

          {/* DYNAMIC POSITION SIZING BREAKDOWN REMOVED */}

        </div>

      </div>

    </div>
  );
}
