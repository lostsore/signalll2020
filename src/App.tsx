import React, { useState, useEffect, useCallback, useRef } from "react";
import { 
  ShieldCheck, 
  AlertTriangle, 
  Play, 
  Pause, 
  FastForward, 
  Cpu, 
  TrendingUp, 
  Info, 
  RefreshCw, 
  Send, 
  CheckCircle2, 
  AlertCircle,
  Award,
  LogOut,
  Bell,
  HelpCircle,
  Maximize2
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";

import { SymbolInfo, Candle, Trade, GHS_Signal, RiskSettings } from "./types";
import { 
  INITIAL_SYMBOLS_CONFIG, 
  MOCK_TRADE_HISTORY, 
  MOCK_INITIAL_SIGNALS 
} from "./utils/mockData";
import { calculateDSPRegression, generateMockGHSSignal } from "./utils/tradingLogic";
import { runMasterSignals } from "./utils/masterSignalsEngine";

// Tab imports
import ScannerTab from "./components/ScannerTab";
import TradesTab from "./components/TradesTab";
import RiskTab from "./components/RiskTab";
import StatsTab from "./components/StatsTab";
import SystemTab from "./components/SystemTab";

// ─── PROXIMITY ──────────────────────────────────────────────────────
// NOTE: there used to be a separate computeProportionalProximity() helper
// here that re-derived "near boundary" flags from reg.channelWidthPercent.
// That has been removed - calculateDSPRegression() in tradingLogic.ts now
// takes `proximityRatio` directly and returns isNear / isLowerNear /
// effectiveProximityPercent already computed proportionally
// (effectiveProximityPercent = proximityRatio × channelWidthPercent).
// Every call site below just reads those fields straight off `reg` -
// there is exactly ONE place in the whole app that computes "near", so
// there's no risk of a stray fixed percentage (like the old 1.5%)
// drifting out of sync with the panel's Proximity Ratio setting.

// ⭐ FIX: single source of truth for trade entry date/time/day-of-week.
// Previously there were TWO different, inconsistent code paths:
//   1. handleAddTrade (manual open) - used the SERVER/BROWSER's local
//      system timezone (whatever that happened to be, not necessarily
//      Iran time), via date.toISOString()/date.toTimeString().
//   2. The Telegram /quicktrade path - used new Date().toLocaleDateString
//      ("fa-IR")/toLocaleTimeString("fa-IR"), which produces the PERSIAN
//      (Jalali) calendar and Persian-formatted digits, and even worse
//      hardcoded dayOfWeek to the literal string "Telegram" instead of
//      computing the actual weekday.
// This helper fixes all of that: explicit Asia/Tehran timezone (so it's
// correct regardless of what timezone the server/browser is actually set
// to), Gregorian calendar, English digits/weekday names - used by BOTH
// trade-opening paths now so every trade's date/time/day is consistent.
function getIranEntryDateTime(): { entryDate: string; entryTime: string; dayOfWeek: string } {
  const now = new Date();
  // en-CA locale formats as YYYY-MM-DD (Gregorian, unambiguous, English digits)
  const entryDate = now.toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" });
  // en-GB + hour12:false gives 24-hour HH:MM:SS in English digits
  const entryTime = now.toLocaleTimeString("en-GB", { timeZone: "Asia/Tehran", hour12: false });
  const dayOfWeek = now.toLocaleDateString("en-US", { timeZone: "Asia/Tehran", weekday: "long" });
  return { entryDate, entryTime, dayOfWeek };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<"scanner" | "trades" | "risk" | "stats" | "system">("scanner");
  
  // State: Symbols and Candlesticks
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [candlesMap, setCandlesMap] = useState<Record<string, Candle[]>>({});
  // ⭐ FIX: tracks when the panel's watchlist was last successfully updated
  // by a real scan. Browsers can silently throttle/suspend the scan
  // interval in a backgrounded tab for hours, during which the server's
  // independent Telegram scanner keeps working fine - making it look like
  // "symbols reach Telegram but never show up in the panel." This timestamp
  // powers a visible warning banner so the user notices immediately instead
  // of hours later.
  const [lastScanAt, setLastScanAt] = useState<number | null>(null);

  // ⭐ TEMP TEST FEATURE — remove this state + every block tagged
  // "TEMP TEST FEATURE" once manual verification of the width/proximity
  // filter is done. Holds a raw snapshot of EVERY candidate symbol
  // evaluated in the last scan (not just the ones that passed and made it
  // into `symbols`), purely for the "تست" tab in ScannerTab.
  const [scanDiagnostics, setScanDiagnostics] = useState<{
    symbol: string;
    price: number;
    channelWidthPercent: number | null;
    candleCount: number;
    passed: boolean;
    reason: string;
  }[]>([]);

  // ⭐ TEMP TEST FEATURE — MasterSignals test column. On-demand only (button
  // click, not automatic every scan) to keep API load minimal - runs ONLY
  // for symbols currently in the qualified watchlist (`symbols`), never the
  // full top-50, per the explicit "فشار به API نیاد" requirement.
  const [signalTestResults, setSignalTestResults] = useState<
    Record<string, { kind: string; side: string; candlesAgo: number; time: number }[]>
  >({});
  const [signalTestStatus, setSignalTestStatus] = useState<"idle" | "running" | "done">("idle");

  const runSignalTest = useCallback(async () => {
    setSignalTestStatus("running");
    const results: Record<string, { kind: string; side: string; candlesAgo: number; time: number }[]> = {};

    const parseCandles = (data: any[]): Candle[] => {
      return data.map((item: any) => {
        if (Array.isArray(item)) {
          return { time: Number(item[0]), open: Number(item[1]), high: Number(item[2]), low: Number(item[3]), close: Number(item[4]), volume: Number(item[5] || 0) };
        } else if (item && typeof item === "object") {
          const timeVal = Number(item.time || item.timestamp || item.openTime || Date.now());
          return { time: timeVal, open: Number(item.open), high: Number(item.high), low: Number(item.low), close: Number(item.close), volume: Number(item.volume || item.vol || 0) };
        }
        return null;
      }).filter(Boolean) as Candle[];
    };

    const qualifiedSymbols = symbolsRef.current;
    for (const s of qualifiedSymbols) {
      try {
        if (!s.linReg || !s.linReg.upperLine || !s.linReg.lowerLine) {
          results[s.symbol] = [];
          continue;
        }
        const [res1m, res5m] = await Promise.all([
          fetch(`/api/candles?symbol=${s.symbol}&interval=1m&limit=150`),
          fetch(`/api/candles?symbol=${s.symbol}&interval=5m&limit=150`),
        ]);
        const [json1m, json5m] = await Promise.all([res1m.json(), res5m.json()]);

        const candles1m = json1m.code === 0 && Array.isArray(json1m.data) ? parseCandles(json1m.data) : [];
        const candles5m = json5m.code === 0 && Array.isArray(json5m.data) ? parseCandles(json5m.data) : [];

        if (candles1m.length < 150) {
          results[s.symbol] = [];
          continue;
        }
        // Sort ascending by time (oldest-first) - the engine's required
        // order - regardless of whatever order the API returned them in.
        candles1m.sort((a, b) => a.time - b.time);
        candles5m.sort((a, b) => a.time - b.time);

        const effectiveProximityPercent = s.linReg.effectiveProximityPercent ?? 1.0;
        const result = runMasterSignals(candles1m, s.linReg.upperLine, s.linReg.lowerLine, effectiveProximityPercent, candles5m);

        const lastIdx = candles1m.length - 1;
        results[s.symbol] = result.signals
          .map((h) => ({ kind: h.kind, side: h.side, candlesAgo: lastIdx - h.index, time: h.time }))
          .sort((a, b) => a.candlesAgo - b.candlesAgo)
          .slice(0, 5);
      } catch (e) {
        results[s.symbol] = [];
      }
      // small pacing delay - this list is small (qualified symbols only)
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    setSignalTestResults(results);
    setSignalTestStatus("done");
  }, []);
  
  // State: Trading logs
  const [activeTrades, setActiveTrades] = useState<Trade[]>([]);
  const [completedTrades, setCompletedTrades] = useState<Trade[]>(MOCK_TRADE_HISTORY);
  const [ghsSignals, setGhsSignals] = useState<GHS_Signal[]>(MOCK_INITIAL_SIGNALS);

  // State: System alerts
  const [toastMessage, setToastMessage] = useState<{ text: string; type: "success" | "warn" | "info" } | null>(null);

  // State: Cooldown list for symbols (12-hour period)
  const [cooldowns, setCooldowns] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem("dsp_cooldowns");
      if (saved) {
        const parsed = JSON.parse(saved);
        const now = Date.now();
        const cleaned: Record<string, number> = {};
        Object.keys(parsed).forEach((sym) => {
          if (parsed[sym] > now) {
            cleaned[sym] = parsed[sym];
          }
        });
        return cleaned;
      }
    } catch (e) {
      console.warn("Failed to load cooldowns from localStorage", e);
    }
    return {};
  });

  // Save cooldowns to localStorage
  useEffect(() => {
    localStorage.setItem("dsp_cooldowns", JSON.stringify(cooldowns));
  }, [cooldowns]);

  const handleAddCooldown = useCallback((symbol: string) => {
    setCooldowns((prev) => ({
      ...prev,
      [symbol]: Date.now() + 12 * 60 * 60 * 1000, // 12 hours from now
    }));
  }, []);

  const handleRemoveCooldown = useCallback((symbol: string) => {
    setCooldowns((prev) => {
      const updated = { ...prev };
      delete updated[symbol];
      return updated;
    });
    triggerToast(`نماد ${symbol} زودتر از موعد از لیست خنک‌کاری خارج شد و مجدد پایش می‌شود.`, "success");
  }, []);

  // State: Track which symbol trade menus have already been sent to Telegram in this session to avoid duplicate spamming
  const [sentTelegramMenus, setSentTelegramMenus] = useState<string[]>([]);

  const sentTelegramMenusRef = useRef<string[]>(sentTelegramMenus);
  useEffect(() => {
    sentTelegramMenusRef.current = sentTelegramMenus;
  }, [sentTelegramMenus]);

  // Global Risk Settings
  const [riskSettings, setRiskSettings] = useState<RiskSettings>({
    accountBalance: 12450.0,
    riskPerTradePercent: 1.5,
    defaultLeverage: 10,
    maxDailyDrawdownPercent: 5.0,
    winRatePercent: 62.0,
    avgWinPercent: 4.0,
    avgLossPercent: 2.0,
  });

  // State: Simulation parameters
  const [simRunning, setSimRunning] = useState<boolean>(true);
  const [simSpeed, setSimSpeed] = useState<number>(3000); // interval ms
  const [tickCounter, setTickCounter] = useState<number>(0);
  const [isFetchingReal, setIsFetchingReal] = useState<boolean>(false);
  const [isScannerEnabled, setIsScannerEnabled] = useState<boolean>(false); // Disabled by default, per user request
  const [selectedSymbol, setSelectedSymbol] = useState<string>("BTCUSDT");

  // Dynamic Scan Interval in Minutes (defaults to 10 minutes)
  const [scanInterval, setScanInterval] = useState<number>(() => {
    const saved = localStorage.getItem("dsp_scan_interval");
    return saved ? parseInt(saved, 10) : 10;
  });

  useEffect(() => {
    localStorage.setItem("dsp_scan_interval", scanInterval.toString());
  }, [scanInterval]);

  // Candle timeframe used for fetching the 150-candle regression window.
  // "5m" (default) or "1m". Changing this invalidates previously-fetched
  // candles, since a 5m candle set and a 1m candle set are not interchangeable.
  const [candleTimeframe, setCandleTimeframe] = useState<"1m" | "5m">(() => {
    const saved = localStorage.getItem("dsp_candle_timeframe");
    return saved === "1m" ? "1m" : "5m";
  });

  useEffect(() => {
    localStorage.setItem("dsp_candle_timeframe", candleTimeframe);
  }, [candleTimeframe]);

  // Minimum channel width (distance between upper and lower regression lines as %).
  // Symbols must have a channel wider than this to ENTER the watchlist.
  // Default 3.5% per user requirement. Active trades bypass this for TP/SL monitoring.
  const [minChannelWidth, setMinChannelWidth] = useState<number>(() => {
    const saved = localStorage.getItem("dsp_min_channel_width");
    return saved ? parseFloat(saved) : 3.5;
  });

  useEffect(() => {
    localStorage.setItem("dsp_min_channel_width", minChannelWidth.toString());
  }, [minChannelWidth]);

  // Proximity ratio: how close to a boundary counts as "near", expressed as
  // a FRACTION of channel width (not a fixed percentage). This prevents
  // middle-of-channel symbols from sneaking in when the channel is narrow.
  //   ratio = 0.25 → "near" zone = top 25% + bottom 25%, neutral middle = 50%
  //   effectiveProximity% = ratio × channelWidthPercent
  // Default 0.25 (25%). User can tune from the Scanner tab UI.
  const [proximityRatio, setProximityRatio] = useState<number>(() => {
    const saved = localStorage.getItem("dsp_proximity_ratio");
    return saved ? parseFloat(saved) : 0.25;
  });

  useEffect(() => {
    localStorage.setItem("dsp_proximity_ratio", proximityRatio.toString());
  }, [proximityRatio]);

  // How long (hours) a symbol that STOPS qualifying (fails the channel-width
  // or interaction filter on a later scan) stays visible in the watchlist
  // before actually being evicted. Gives the user a window to review a
  // symbol's recent behavior instead of it vanishing the instant a scan
  // re-evaluates it and it happens to fail. Default 3h, adjustable 1-12h.
  const [retentionHours, setRetentionHours] = useState<number>(() => {
    const saved = localStorage.getItem("dsp_retention_hours");
    const parsed = saved ? parseFloat(saved) : 3;
    return Math.min(12, Math.max(1, parsed || 3));
  });

  useEffect(() => {
    localStorage.setItem("dsp_retention_hours", retentionHours.toString());
  }, [retentionHours]);

  // ⭐ MASTER SIGNALS (Inside-Bar + Breaker-Block auto-signal
  // engine). Defaults to OFF - the indicator hasn't been fully verified
  // yet, and this toggle is required to gate the server-side scanner +
  // auto-trade opening entirely before it does anything. Synced to the
  // server so the server-side scanner respects it too (see server.ts).
  const [masterSignalsEnabled, setMasterSignalsEnabled] = useState<boolean>(() => {
    return localStorage.getItem("dsp_master_signals_enabled") === "true";
  });

  useEffect(() => {
    localStorage.setItem("dsp_master_signals_enabled", masterSignalsEnabled.toString());
  }, [masterSignalsEnabled]);

  const handleUpdateCandleTimeframe = useCallback((tf: "1m" | "5m") => {
    setCandleTimeframe((prev) => {
      if (prev === tf) return prev;
      // Old candles were fetched at the previous timeframe - wipe them so
      // nothing accidentally mixes 1m and 5m bars in the same regression calc.
      setCandlesMap({});
      // Re-run the scan right away at the new timeframe instead of leaving
      // the watchlist stale until the next manual click or scheduled tick.
      setTimeout(() => handleFetchRealPricesRef.current?.(true), 0);
      return tf;
    });
  }, []);

  // Fetch real candles for active symbol from proxy server API
  const fetchRealCandles = useCallback(async (symbol: string) => {
    try {
      const res = await fetch(`/api/candles?symbol=${symbol}&interval=${candleTimeframe}&limit=200`);
      if (!res.ok) throw new Error(`HTTP error ${res.status}`);
      const json = await res.json();
      if (json.code === 0 && Array.isArray(json.data)) {
        const mappedCandles: Candle[] = json.data.map((item: any) => {
          if (Array.isArray(item)) {
            return {
              time: Number(item[0]),
              open: Number(item[1]),
              high: Number(item[2]),
              low: Number(item[3]),
              close: Number(item[4]),
              volume: Number(item[5] || 0),
            };
          } else if (item && typeof item === "object") {
            const timeVal = Number(item.time || item.timestamp || item.openTime || Date.now());
            return {
              time: timeVal,
              open: Number(item.open),
              high: Number(item.high),
              low: Number(item.low),
              close: Number(item.close),
              volume: Number(item.volume || item.vol || 0),
            };
          }
          return null;
        }).filter(Boolean) as Candle[];

        if (mappedCandles.length > 1 && mappedCandles[0].time < mappedCandles[mappedCandles.length - 1].time) {
          mappedCandles.reverse();
        }

        if (mappedCandles.length > 0) {
          setCandlesMap((prev) => ({
            ...prev,
            [symbol]: mappedCandles,
          }));
          // Also sync the real price back to symbols state
          setSymbols((prevSymbols) =>
            prevSymbols.map((s) => s.symbol === symbol ? { ...s, price: mappedCandles[0].close } : s)
          );
        }
      }
    } catch (e: any) {
      console.warn("Failed to fetch real candles for " + symbol, e.message);
    }
  }, [candleTimeframe]);

  // Sync real-time candles on symbol selection
  useEffect(() => {
    fetchRealCandles(selectedSymbol);
  }, [selectedSymbol, fetchRealCandles]);

  // -----------------------------------------------------------------
  // EFFECT: INITIALIZE DATA
  // Load state from Cloud Run server-side API or fall back to localStorage
  // -----------------------------------------------------------------
  useEffect(() => {
    const fetchServerState = async () => {
      let loadedFromServer = false;
      try {
        const res = await fetch("/api/sync-state");
        if (res.ok) {
          const serverState = await res.json();
          if (serverState) {
            let hasServerData = false;
            if (Array.isArray(serverState.activeTrades) && serverState.activeTrades.length > 0) {
              setActiveTrades(serverState.activeTrades);
              hasServerData = true;
            }
            if (Array.isArray(serverState.completedTrades) && serverState.completedTrades.length > 0) {
              setCompletedTrades(serverState.completedTrades);
              hasServerData = true;
            }
            if (Array.isArray(serverState.symbols) && serverState.symbols.length > 0) {
              // NOTE: this used to re-validate each symbol against randomly
              // generated fake candles (generateSimulatedCandles) before the
              // real scan had a chance to run. That meant a symbol's fate
              // (kept or dropped) could be decided by pure chance on fake
              // data. We no longer do that: symbols are loaded as-is here,
              // then handleFetchRealPrices(true) — which fires immediately
              // in live mode, a few lines below — re-evaluates every one of
              // them against REAL candle data and replaces this list outright.
              // Nothing here is treated as "confirmed passing" - it's just a
              // starting point while the real check is in flight.
              setSymbols(serverState.symbols as SymbolInfo[]);
              hasServerData = true;
            }
            if (serverState.accountBalance !== undefined) {
              setRiskSettings((prev) => ({ ...prev, accountBalance: Number(serverState.accountBalance) }));
            }
            if (hasServerData) {
              loadedFromServer = true;
              console.log("🌍 State successfully synced from Cloud Run/VPS server!");
            }
          }
        }
      } catch (err) {
        console.warn("Failed to load server state:", err);
      }

      if (!loadedFromServer) {
        // Fallback: Load config or initialize
        const savedBalance = localStorage.getItem("dsp_balance");
        if (savedBalance) {
          setRiskSettings((prev) => ({ ...prev, accountBalance: Number(savedBalance) }));
        }

        const savedCompleted = localStorage.getItem("dsp_completed_trades");
        if (savedCompleted) {
          try {
            setCompletedTrades(JSON.parse(savedCompleted));
          } catch (e) {
            // Fallback
          }
        }
      }
    };

    fetchServerState();

    // Sync saved Telegram config to serverside dynamically
    const savedToken = localStorage.getItem("dsp_telegram_token");
    const savedChatId = localStorage.getItem("dsp_telegram_chat_id");
    if (savedToken || savedChatId) {
      fetch("/api/save-telegram-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: savedToken ? savedToken.trim() : undefined,
          chatId: savedChatId ? savedChatId.trim() : undefined,
        }),
      }).catch(() => {});
    }

    let initialSymbols: SymbolInfo[] = [];
    const savedSymbols = localStorage.getItem("dsp_symbols");
    if (savedSymbols) {
      try {
        // NOTE: no longer re-validated against fake candles here (see the
        // matching comment in the server-sync path above) - loaded as-is,
        // the imminent real scan replaces this with a properly-verified list.
        initialSymbols = JSON.parse(savedSymbols);
      } catch (e) {
        console.warn("Failed to load symbols from localStorage", e);
      }
    }

    if (!initialSymbols || initialSymbols.length === 0) {
      initialSymbols = INITIAL_SYMBOLS_CONFIG.map((cfg) => ({
        symbol: cfg.symbol,
        price: cfg.basePrice,
        change24h: (Math.random() - 0.4) * 8, // realistic change %
        volume24h: 2450000 + Math.random() * 20000000,
        decimals: Math.max(6, cfg.decimals),
        status: "idle" as const,
      }));
      // This default BTCUSDT placeholder is likewise unverified until the
      // real scan runs — it used to be filtered against fake candles here,
      // which could keep or drop it by chance before any real data existed.
    }

    // NOTE: candles for these symbols are intentionally left unpopulated here
    // (no generateSimulatedCandles call) - `candlesMap` stays empty for them
    // until the real scan fetches actual market data within moments. Any
    // chart/regression display for a symbol with no candles yet simply shows
    // a loading state, which is preferable to inventing numbers.
    setSymbols(initialSymbols);

    // Trigger loaded info toast
    triggerToast("پلتفرم معاملاتی DSP + GHS با موفقیت بارگذاری شد.", "success");
  }, []);

  // Save symbols to localStorage
  useEffect(() => {
    localStorage.setItem("dsp_symbols", JSON.stringify(symbols));
  }, [symbols]);

  // Save balance and completed trades on state change
  useEffect(() => {
    localStorage.setItem("dsp_balance", riskSettings.accountBalance.toString());
  }, [riskSettings.accountBalance]);

  useEffect(() => {
    localStorage.setItem("dsp_completed_trades", JSON.stringify(completedTrades));
  }, [completedTrades]);

  // Utility to fire a beautiful animated toast
  const triggerToast = (text: string, type: "success" | "warn" | "info" = "info") => {
    setToastMessage({ text, type });
    setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  };

  // Helper to send messages to the Telegram Channel / Group via our proxy
  const sendTelegramNotification = async (message: string) => {
    try {
      const response = await fetch("/api/send-telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        console.warn("Telegram notification warning:", err.msg || response.statusText);
      }
    } catch (error: any) {
      console.warn("Failed to dispatch Telegram notification:", error.message);
    }
  };

  // Send a fully styled, interactive trade menu for a symbol to Telegram
  const sendTelegramTradeMenu = async (
    sym: string,
    forceFetch = false,
    side = "long",
    setupType = "signal",
    messageIdToEdit?: number,
    chatIdToEdit?: number
  ) => {
    // Mark as sent immediately to prevent any concurrent duplicate sends (e.g. from handleFetchRealPrices)
    if (!messageIdToEdit) {
      if (!sentTelegramMenusRef.current.includes(sym)) {
        sentTelegramMenusRef.current = [...sentTelegramMenusRef.current, sym];
      }
      setSentTelegramMenus((prev) => {
        if (!prev.includes(sym)) {
          return [...prev, sym];
        }
        return prev;
      });
    }

    try {
      let s = symbols.find((coin) => coin.symbol === sym);
      let candles = candlesMap[sym] || [];
      
      if (!s || !candles.length || forceFetch) {
        await fetchRealCandles(sym);
        const response = await fetch(`/api/candles?symbol=${sym}&interval=${candleTimeframe}&limit=150`);
        const json = await response.json();
        if (json.code === 0 && json.data?.length > 0) {
          const price = Number(json.data[0][4] || json.data[0].close || 0);
          candles = json.data.map((c: any) => ({
            time: Number(c[0] || c.time),
            open: Number(c[1] || c.open),
            high: Number(c[2] || c.high),
            low: Number(c[3] || c.low),
            close: Number(c[4] || c.close),
            volume: Number(c[5] || c.volume || 0),
          }));
          
          if (!s) {
            s = {
              symbol: sym,
              price,
              change24h: 0,
              volume24h: 2450000,
              decimals: 6,
              status: "idle",
            };
          } else {
            s.price = price;
          }
        }
      }

      if (!s) {
        console.warn("Could not retrieve symbol info for Telegram menu:", sym);
        return;
      }

      const reg = calculateDSPRegression(candles, 150, 2.0, proximityRatio, minChannelWidth);
      const upperLineVal = reg ? reg.upperLine : s.price * 1.02;
      const lowerLineVal = reg ? reg.lowerLine : s.price * 0.98;
      
      const distancePercent = reg 
        ? ((Math.abs(s.price - reg.upperLine) / reg.upperLine) * 100)
        : 0;

      const tv_link = `https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX%3A${sym}.P`;
      
      let statusStr = "📈 داخل کانال (خنثی)";
      if (reg?.proximityStatus === "crossed") {
        statusStr = "⚡ برخورد و کراس سقف (Crossed/Touched)";
      } else if (reg?.proximityStatus === "very_near") {
        statusStr = "⏰ بسیار نزدیک به سقف (آلارم پامپ)";
      } else if (reg?.isLowerCrossed) {
        statusStr = "📉 شکست حمایت کف کانال";
      } else if (reg?.isLowerNear) {
        statusStr = "🟢 نزدیک کف کانال (آماده بازگشت)";
      }

      const text = `🚀 <b>اطلاعات نماد ${sym}</b>\n\n` +
        `▪️ <b>نماد:</b> <code>${sym}.P</code>\n` +
        `▪️ <b>قیمت فعلی:</b> <code>$${s.price}</code>\n` +
        `▪️ <b>وضعیت کانال:</b> <code>${statusStr}</code>\n` +
        `▪️ <b>خط بالا (Upper):</b> <code>$${upperLineVal.toFixed(s.decimals || 6)}</code>\n` +
        `▪️ <b>خط پایین (Lower):</b> <code>$${lowerLineVal.toFixed(s.decimals || 6)}</code>\n` +
        `▪️ <b>فاصله از خط بالا:</b> <code>${distancePercent.toFixed(2)}%</code>\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `🔗 <b>نمودار تریدینگ‌ویو:</b> <a href="${tv_link}">مشاهده در TradingView</a>\n\n` +
        `📥 <b>دستورات معامله سریع (برای کپی لمس کنید):</b>\n\n` +
        `📈 معامله خرید (Long):\n<code>/quicktrade ${sym} long ob up</code>\n\n` +
        `📉 معامله فروش (Short):\n<code>/quicktrade ${sym} short ob down</code>`;

      const reply_markup = {
        inline_keyboard: []
      };

      if (messageIdToEdit) {
        await fetch("/api/edit-telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text, messageId: messageIdToEdit, reply_markup, chatId: chatIdToEdit }),
        });
      } else {
        await fetch("/api/send-telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text, reply_markup }),
        });
        setSentTelegramMenus((prev) => {
          if (!prev.includes(sym)) {
            return [...prev, sym];
          }
          return prev;
        });
      }
    } catch (err: any) {
      console.error("Error sending/editing trade menu:", err.message);
    }
  };

  // -----------------------------------------------------------------
  // HANDLER: ADD ACTIVE TRADE
  // -----------------------------------------------------------------
  const handleAddTrade = (newTradeData: Omit<Trade, "id" | "createdAt" | "entryDate" | "entryTime" | "dayOfWeek">) => {
    // Check if trade already exists
    if (activeTrades.some((t) => t.symbol === newTradeData.symbol)) {
      triggerToast(`یک معامله فعال برای نماد ${newTradeData.symbol} هم‌اکنون باز است.`, "warn");
      return;
    }

    const date = new Date();
    const { entryDate, entryTime, dayOfWeek } = getIranEntryDateTime();

    const trade: Trade = {
      ...newTradeData,
      id: "active-" + Math.random().toString(36).substring(2, 9),
      createdAt: date.toISOString(),
      entryDate,
      entryTime,
      dayOfWeek,
    };

    setActiveTrades((prev) => [trade, ...prev]);

    // CRITICAL FIX: Sync the symbol's watchlist price with the fresh entryPrice and
    // reset recentHigh/recentLow. Without this, the TP/SL evaluator (which runs on
    // every `symbols` change) would compare the trade's freshly-fetched entry/tp/sl
    // prices against the symbol's STALE watchlist price (which may be several minutes
    // old for symbols without a previously-open trade), causing the trade to instantly
    // trigger TP or SL on the very first evaluator pass — the "سریع بسته میشه" bug.
    // Resetting the wick range to entryPrice ensures no stale wick from before the
    // trade opened can falsely trigger a TP/SL hit.
    setSymbols((prev) => prev.map((s) =>
      s.symbol === trade.symbol
        ? { ...s, price: trade.entryPrice, recentHigh: trade.entryPrice, recentLow: trade.entryPrice }
        : s
    ));

    triggerToast(`معامله ${trade.tradeType.toUpperCase()} ${trade.symbol} با موفقیت ثبت شد.`, "success");

    // Send Telegram Alert
    const candleTypeLabel = trade.candleType === "signal" ? "سیگنال" : trade.candleType === "break" ? "بریک" : "اوردربلاک";
    const tgMsg = `🔔 <b>معامله جدید باز شد!</b>\n\n` +
      `▪️ <b>نماد:</b> <code>${trade.symbol}.P</code>\n` +
      `▪️ <b>نوع سیگنال:</b> <code>${candleTypeLabel}</code>\n` +
      `▪️ <b>جهت:</b> <code>${trade.tradeType.toUpperCase()}</code>\n` +
      `▪️ <b>قیمت ورود:</b> <code>$${trade.entryPrice}</code>\n` +
      `▪️ <b>حد سود (TP):</b> <code>$${trade.tpPrice} (${trade.tpPercent}%)</code>\n` +
      `▪️ <b>حد ضرر (SL):</b> <code>$${trade.slPrice} (${trade.slPercent}%)</code>\n` +
      `▪️ <b>حجم معامله:</b> <code>$${trade.positionSize || 1000}</code>\n\n` +
      `🤖 <i>سیستم معاملاتی DSP + GHS</i>`;
    sendTelegramNotification(tgMsg);
  };

  // -----------------------------------------------------------------
  // HANDLER: CLOSE ACTIVE TRADE
  // -----------------------------------------------------------------
  const handleCloseTrade = useCallback((id: string, exitPrice: number) => {
    const trade = activeTrades.find((t) => t.id === id);
    if (!trade) return;

    // Check if it was fully complete (has trend/reg configured)
    const isComplete = trade.reg !== "";

    let profitPercent = 0;
    if (trade.tradeType === "long") {
      profitPercent = ((exitPrice - trade.entryPrice) / trade.entryPrice) * 100;
    } else {
      profitPercent = ((trade.entryPrice - exitPrice) / trade.entryPrice) * 100;
    }

    const status: "WIN" | "LOSS" = profitPercent >= 0 ? "WIN" : "LOSS";

    // Deduct/add from virtual account balance using proper TradingView position sizing risk model
    // 1. Get the stored position size (or calculate it as a fallback for legacy trades)
    const tradeRiskPercent = trade.riskPercent || riskSettings.riskPerTradePercent;
    const allowedRisk = trade.allowedRiskUsdt || (riskSettings.accountBalance * tradeRiskPercent) / 100;
    const positionSize = trade.positionSize || (allowedRisk / (trade.slPercent / 100));

    // 2. Profit or Loss is: Position Size * Price Change %
    const balanceAdjustment = positionSize * (profitPercent / 100);

    setRiskSettings((prev) => ({
      ...prev,
      accountBalance: Number((prev.accountBalance + balanceAdjustment).toFixed(2)),
    }));

    const closed: Trade = {
      ...trade,
      exitPrice,
      status,
      profitPercent,
    };

    setCompletedTrades((prev) => [closed, ...prev]);
    setActiveTrades((prev) => prev.filter((t) => t.id !== id));

    // Send Telegram Alert on close - routed through /api/notify-trade-closed
    // (not sendTelegramNotification) so it's deduped against the server's
    // own checkActiveTradesServerSide() watcher, which polls independently
    // every 15s and can detect the exact same TP/SL hit around the same time.
    const isWin = status === "WIN";
    const candleTypeLabel = trade.candleType === "signal" ? "سیگنال" : trade.candleType === "break" ? "بریک" : "اوردربلاک";
    const tgMsg = `${isWin ? "✅" : "❌"} <b>معامله بسته شد! (ثبت در اکسل)</b>\n\n` +
      `▪️ <b>نماد:</b> <code>${trade.symbol}.P</code>\n` +
      `▪️ <b>نوع سیگنال:</b> <code>${candleTypeLabel}</code>\n` +
      `▪️ <b>جهت:</b> <code>${trade.tradeType.toUpperCase()}</code>\n` +
      `▪️ <b>قیمت ورود:</b> <code>$${trade.entryPrice}</code>\n` +
      `▪️ <b>قیمت خروج:</b> <code>$${exitPrice}</code>\n` +
      `▪️ <b>نتیجه:</b> <code>${status}</code>\n` +
      `▪️ <b>سود/زیان:</b> <code>${isWin ? "+" : ""}${profitPercent.toFixed(2)}%</code>\n` +
      `▪️ <b>تغییر موجودی:</b> <code>${isWin ? "+" : ""}$${balanceAdjustment.toFixed(2)}</code>\n\n` +
      `📊 <i>آرشیو و لاگ DSP Log بروزرسانی شد.</i>`;
    fetch("/api/notify-trade-closed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, message: tgMsg }),
    }).catch(() => {
      // Silent - if this fails the trade still closes locally either way
    });

    // Add symbol to 12h cooldown and remove from active scanner list immediately
    handleAddCooldown(trade.symbol);
    setSymbols((prev) => {
      const updated = prev.filter((s) => s.symbol !== trade.symbol);
      if (selectedSymbol === trade.symbol && updated.length > 0) {
        setSelectedSymbol(updated[0].symbol);
      }
      return updated;
    });

    if (isComplete) {
      triggerToast(
        `معامله ${trade.symbol} بسته شد. سود/زیان: ${profitPercent.toFixed(2)}% (${status === "WIN" ? "برد" : "باخت"}) - این نماد به مدت ۱۲ ساعت وارد دوره خنک‌کاری شد.`,
        status === "WIN" ? "success" : "warn"
      );
    } else {
      triggerToast(
        `معامله ${trade.symbol} به دلیل عدم تنظیم 'روند کلی' ناقص است ولی جهت خنک‌کاری ۱۲ ساعته ثبت گردید.`,
        "warn"
      );
    }
  }, [activeTrades, riskSettings, handleAddCooldown, selectedSymbol]);

  // Handle immediate hard triggers (to demo TP/SL triggers)
  const handleForceTriggerTrade = (id: string, type: "win" | "loss") => {
    const trade = activeTrades.find((t) => t.id === id);
    if (!trade) return;

    const targetPrice = type === "win" ? trade.tpPrice : trade.slPrice;
    handleCloseTrade(id, targetPrice);
  };

  const handleDeleteTrade = (id: string) => {
    const trade = activeTrades.find((t) => t.id === id);
    if (trade) {
      handleAddCooldown(trade.symbol);
      setSymbols((prev) => {
        const updated = prev.filter((s) => s.symbol !== trade.symbol);
        if (selectedSymbol === trade.symbol && updated.length > 0) {
          setSelectedSymbol(updated[0].symbol);
        }
        return updated;
      });
      triggerToast(`معامله فعال برای ${trade.symbol} حذف گردید و این نماد به مدت ۱۲ ساعت وارد دوره خنک‌کاری شد.`, "info");
    } else {
      triggerToast("معامله فعال با موفقیت حذف گردید.", "info");
    }
    setActiveTrades((prev) => prev.filter((t) => t.id !== id));
  };

  const handleUpdateTradeReg = (id: string, reg: "up" | "down" | "") => {
    setActiveTrades((prev) =>
      prev.map((t) => (t.id === id ? { ...t, reg } : t))
    );
    triggerToast("روند کلی معامله با موفقیت تکمیل شد.", "success");
  };

  const handleUpdateTradeFields = (id: string, fields: Partial<Trade>) => {
    setActiveTrades((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...fields } : t))
    );
    triggerToast("جزئیات معامله با موفقیت ویرایش شد.", "success");
  };

  // Lets each OPEN trade have its own TP%/SL%, independent from the global
  // risk settings default and independent from every other open trade.
  // Recomputes tpPrice/slPrice from the trade's own entryPrice, and - since
  // position size was originally chosen so that hitting SL loses exactly
  // `allowedRiskUsdt` - resizes positionSize too when SL% changes, so the
  // dollar risk on this specific trade stays what it was when it was opened.
  const handleUpdateTradeTpSl = (id: string, newTpPercent: number, newSlPercent: number) => {
    setActiveTrades((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const isLong = t.tradeType === "long";

        const tpPrice = isLong
          ? t.entryPrice * (1 + newTpPercent / 100)
          : t.entryPrice * (1 - newTpPercent / 100);
        const slPrice = isLong
          ? t.entryPrice * (1 - newSlPercent / 100)
          : t.entryPrice * (1 + newSlPercent / 100);

        const allowedRisk =
          t.allowedRiskUsdt ??
          (t.positionSize && t.slPercent ? (t.positionSize * t.slPercent) / 100 : undefined);
        const positionSize =
          allowedRisk !== undefined && newSlPercent > 0
            ? allowedRisk / (newSlPercent / 100)
            : t.positionSize;

        return {
          ...t,
          tpPercent: newTpPercent,
          slPercent: newSlPercent,
          tpPrice,
          slPrice,
          positionSize,
        };
      })
    );
    triggerToast(`درصد TP/SL معامله بروزرسانی شد.`, "success");
  };

  const handleViewSymbol = (symbol: string) => {
    setSelectedSymbol(symbol);
    setActiveTab("scanner");
  };

  const handleRemoveSymbol = (symbol: string) => {
    setSymbols((prev) => {
      const updated = prev.filter((s) => s.symbol !== symbol);
      if (selectedSymbol === symbol && updated.length > 0) {
        setSelectedSymbol(updated[0].symbol);
      }
      return updated;
    });
    setSentTelegramMenus((prev) => prev.filter((s) => s !== symbol));
    handleAddCooldown(symbol);
    triggerToast(`نماد ${symbol} از لیست پایش حذف شد و به مدت ۱۲ ساعت وارد دوره خنک‌کاری گردید.`, "info");
  };

  const handleDeleteCompletedTrade = (id: string) => {
    const trade = completedTrades.find((t) => t.id === id);
    if (trade) {
      // NOTE: only remove the historical record. Deleting a CLOSED trade from
      // the Excel/history log must never touch the live watchlist (`symbols`) -
      // that symbol may since have re-entered monitoring on its own merit
      // (e.g. cooldown expired and it re-qualified), and this used to rip it
      // out of active monitoring as an unrelated side-effect.
      setCompletedTrades((prev) => prev.filter((t) => t.id !== id));
      triggerToast(`معامله ${trade.symbol} از تاریخچه اکسل حذف شد.`, "info");
    }
  };

  // State: Active Trading Connection Mode ("live" = real Bitunix API, "sim" = local simulation)
  const [tradingMode, setTradingMode] = useState<"live" | "sim">("live");

  // -----------------------------------------------------------------
  // COIN-SPECIFIC PARAMETER SYNCHRONIZER
  // -----------------------------------------------------------------
  const handleUpdateSymbolParams = (symbol: string, length: number, deviation: number) => {
    // This allows real-time local channel overrides
    // We update map, triggering recalculations immediately
  };

  // -----------------------------------------------------------------
  // REAL-TIME / SIMULATION CLOCK TICK
  // Simulated Price Updates & Core Trigger Evaluator
  // -----------------------------------------------------------------
  const handleSimTick = useCallback(() => {
    // 1. Clone candlesMap to update it purely
    const nextCandlesMap = { ...candlesMap };
    
    setSymbols((prevSymbols) => {
      const updatedSymbols = prevSymbols.map((coin) => {
        const candles = nextCandlesMap[coin.symbol] || [];
        if (!candles.length) return coin;

        // Perform random walk change on price
        const volMultiplier = coin.symbol === "SOLUSDT" ? 0.015 : coin.symbol === "BTCUSDT" ? 0.005 : 0.01;
        const change = coin.price * volMultiplier * (Math.random() - 0.49);
        const nextPrice = Number((coin.price + change).toFixed(coin.decimals));
        
        // Push a simulated mini tick price change into the newest candlestick
        const updatedCandles = [...candles];
        const currentNewest = { ...updatedCandles[0] };
        
        currentNewest.close = nextPrice;
        if (nextPrice > currentNewest.high) currentNewest.high = nextPrice;
        if (nextPrice < currentNewest.low) currentNewest.low = nextPrice;
        updatedCandles[0] = currentNewest;
        
        nextCandlesMap[coin.symbol] = updatedCandles;

        const reg = calculateDSPRegression(updatedCandles, 150, 2.0, proximityRatio, minChannelWidth) || undefined;

        // Handle GHS signal generator randomly during tick - only if scanner is enabled by user
        if (isScannerEnabled) {
          const ghsSig = generateMockGHSSignal(coin.symbol, nextPrice, updatedCandles);
          if (ghsSig) {
            const newSignal: GHS_Signal = {
              id: "sig-" + Math.random().toString(36).substring(2, 9),
              symbol: coin.symbol,
              signalType: ghsSig.type,
              price: nextPrice,
              timestamp: new Date().toISOString(),
              confirmedTf: "5",
              volumeSpike: ghsSig.volumeSpike,
              isProcessed: false,
            };
            setGhsSignals((prev) => [newSignal, ...prev].slice(0, 50));
            triggerToast(`سیگنال هوشمند GHS صادر شد: ${newSignal.symbol} -> ${newSignal.signalType}`, "info");

            // Dispatch a beautiful Telegram notification for the newly generated GHS signal
            const sideLabel = newSignal.signalType === "BUY" ? "🟢 BUY (Long)" : "🔴 SELL (Short)";
            const quickActionDirection = newSignal.signalType === "BUY" ? "long" : "short";
            const tvLink = `https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX%3A${newSignal.symbol}.P`;
            const tgMsg = `🎯 <b>سیگنال جدید GHS صادر شد!</b>\n\n` +
              `▪️ <b>نماد:</b> <code>${newSignal.symbol}.P</code>\n` +
              `▪️ <b>جهت:</b> <code>${sideLabel}</code>\n` +
              `▪️ <b>قیمت پایش:</b> <code>$${newSignal.price}</code>\n` +
              `▪️ <b>تایم‌فریم:</b> <code>5 دقیقه</code>\n` +
              `▪️ <b>اسپایک حجم:</b> <code>${newSignal.volumeSpike ? "⚠️ بله" : "✅ عادی"}</code>\n\n` +
              `🔗 <a href="${tvLink}">مشاهده نمودار در TradingView</a>\n\n` +
              `⚡ <i>برای ثبت معامله سریع، دستور زیر را ارسال کنید:</i>\n` +
              `<code>/quicktrade ${newSignal.symbol} ${quickActionDirection}</code>\n\n` +
              `🤖 <i>سیستم معاملاتی DSP + GHS</i>`;
            sendTelegramNotification(tgMsg);
          }
        }

        return {
          ...coin,
          price: nextPrice,
          linReg: reg,
        };
      });

      // Filter: Keep only symbols that pass channel width + interaction conditions,
      // OR symbols with active trades (must stay for TP/SL monitoring).
      // NOTE: No bypass for BTCUSDT or manual symbols — only passing symbols stay.
      const filtered = updatedSymbols.filter((s) => {
        // Active trades must stay in the list for TP/SL monitoring (bypass channel width check)
        const isTradeActive = activeTrades.some((t) => t.symbol === s.symbol);
        if (isTradeActive) return true;

        const reg = s.linReg;
        if (!reg) return false;

        const passesChannelWidth = reg.channelWidthPercent >= minChannelWidth;
        const isInteracting = !!(reg.isCrossed || reg.isLowerCrossed || reg.isNear || reg.isLowerNear);
        return passesChannelWidth && isInteracting;
      });

      return filtered;
    });

    // 2. Set the updated candlesMap state purely
    setCandlesMap(nextCandlesMap);
    setTickCounter((prev) => prev + 1);
  }, [candlesMap, isScannerEnabled, activeTrades, minChannelWidth, proximityRatio]);

  // Fetch real-time public data from our server API Proxy if requested
  const handleFetchRealPrices = useCallback(async (silent: boolean | React.MouseEvent = false) => {
    const isSilent = silent === true;
    if (!isSilent) {
      setIsFetchingReal(true);
      // Immediately clear other symbols to show a clean scan reset
      setSymbols([]);
      triggerToast("در حال دریافت قیمت‌های لحظه‌ای و پاکسازی اسکنر...", "info");
      // Give the UI some time to render the completely empty state and display the loader
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    try {
      const res = await fetch("/api/tickers");
      const json = await res.json();
      
      if (json.code === 0 && Array.isArray(json.data)) {
        const now = Date.now();
        const activeCooldowns = Object.keys(cooldowns).filter((sym) => cooldowns[sym] > now);

        // Filter USDT futures contract pairs and exclude cooled down symbols
        const usdtPairs = json.data
          .filter((t: any) => t.symbol && t.symbol.endsWith("USDT") && !activeCooldowns.includes(t.symbol));

        // Map them to SymbolInfo format
        const allSymbols: SymbolInfo[] = usdtPairs.map((t: any) => {
          const sym = t.symbol;
          const price = Number(t.lastPrice);
          const openPrice = Number(t.open) || price;
          const change24h = openPrice > 0 ? ((price - openPrice) / openPrice) * 100 : 0;
          const volume24h = Number(t.quoteVol) || 0;
          
          let decimals = 6;
          if (price < 0.00001) decimals = 8;
          else if (price < 0.0001) decimals = 7;

          return {
            symbol: sym,
            price,
            change24h,
            volume24h,
            decimals,
            status: "idle" as const
          };
        });

        // Sort by 24h change descending (Exactly like Python!)
        const sortedByChange = [...allSymbols].sort((a, b) => b.change24h - a.change24h);

        // Take the top 50 symbols (Exactly like Python!)
        const top50 = sortedByChange.slice(0, 50);

        // Ensure BTCUSDT is present
        if (!top50.some((s) => s.symbol === "BTCUSDT")) {
          const btcItem = allSymbols.find((s) => s.symbol === "BTCUSDT");
          if (btcItem) {
            top50.push(btcItem);
          }
        }

        // Ensure every symbol with a currently OPEN trade stays in the pipeline,
        // even if it fell out of the top-50-by-24h-change ranking. Without this,
        // the live TP/SL auto-close watcher and the live P&L in the Trades tab
        // silently stop updating for that trade (its symbol just disappears from
        // `symbols`, and nothing ever adds it back).
        activeTrades.forEach((t) => {
          if (top50.some((s) => s.symbol === t.symbol)) return;
          const tickerItem = allSymbols.find((s) => s.symbol === t.symbol);
          if (tickerItem) {
            top50.push(tickerItem);
          } else {
            // Exchange ticker endpoint didn't return it at all (rare) -
            // fall back to the last known price so monitoring doesn't just stop.
            const prevSym = symbols.find((s) => s.symbol === t.symbol);
            if (prevSym) top50.push(prevSym);
          }
        });

        // Initialize/update candles map.
        // CRITICAL: Always start from an EMPTY map so that EVERY scan fetches
        // fresh candles for all top-50 symbols. Previously, when `isSilent`
        // was true (auto-scan every 10 min), we kept the old `candlesMap` and
        // only fetched candles for symbols NOT already in the map — which
        // meant symbols that were already there NEVER got their candles
        // refreshed. The regression channel (upperLine / lowerLine /
        // channelWidthPercent) was computed from stale candles up to 10
        // minutes old, so symbols stayed in the watchlist based on outdated
        // conditions even after the market had moved them out of the channel.
        //
        // Now: every scan (manual AND silent) wipes the map and re-fetches
        // 150 fresh candles for all 50 symbols. This adds maybe 10 seconds
        // of fetch time per scan, which is acceptable for a 10-minute cadence.
        const nextCandlesMap: Record<string, Candle[]> = {};

        // Fetch candles (150 limit, at the configured timeframe) for ALL top 50 symbols
        // in batches of 10, with a short pause between batches, to stay under
        // Bitunix's rate limit (error 10006 "request too frequently" was firing
        // when we fired all ~50 requests in quick back-to-back parallel bursts).
        const batchSize = 10;
        const delayBetweenBatchesMs = 2000;
        const symbolsToFetch = top50;
        
        for (let i = 0; i < symbolsToFetch.length; i += batchSize) {
          const batch = symbolsToFetch.slice(i, i + batchSize);
          await Promise.all(batch.map(async (s) => {
            try {
              const response = await fetch(`/api/candles?symbol=${s.symbol}&interval=${candleTimeframe}&limit=150`);
              const candleJson = await response.json();
              if (candleJson.code === 0 && Array.isArray(candleJson.data) && candleJson.data.length > 0) {
                const mappedCandles: Candle[] = candleJson.data.map((item: any) => {
                  if (Array.isArray(item)) {
                    return {
                      time: Number(item[0]),
                      open: Number(item[1]),
                      high: Number(item[2]),
                      low: Number(item[3]),
                      close: Number(item[4]),
                      volume: Number(item[5] || 0),
                    };
                  } else if (item && typeof item === "object") {
                    // FIX: Bitunix's actual kline response is an array of
                    // OBJECTS (e.g. {open, high, low, close, ...}), not
                    // arrays. This branch was missing here (it already
                    // existed in fetchRealCandles above), so every candle
                    // was silently dropped -> "کندل ناکافی (0/150)" for
                    // every symbol, in every timeframe.
                    const timeVal = Number(item.time || item.timestamp || item.openTime || Date.now());
                    return {
                      time: timeVal,
                      open: Number(item.open),
                      high: Number(item.high),
                      low: Number(item.low),
                      close: Number(item.close),
                      volume: Number(item.volume || item.vol || 0),
                    };
                  }
                  return null;
                }).filter(Boolean) as Candle[];

                // Ensure correct newest-to-oldest order
                if (mappedCandles.length > 1 && mappedCandles[0].time < mappedCandles[mappedCandles.length - 1].time) {
                  mappedCandles.reverse();
                }

                if (mappedCandles.length > 0) {
                  nextCandlesMap[s.symbol] = mappedCandles;
                }
              }
            } catch (err) {
              console.warn(`Failed to fetch candles for scanner symbol ${s.symbol}:`, err);
            }
          }));

          // Pause before the next batch of 10, unless this was the last one
          if (i + batchSize < symbolsToFetch.length) {
            await new Promise((resolve) => setTimeout(resolve, delayBetweenBatchesMs));
          }
        }

        // FIX: no more falling back to generateSimulatedCandles here. That
        // fallback fabricated a random candle set whenever a real fetch
        // failed (rate limit / network blip), and because it's random, it
        // could by pure chance satisfy BOTH the channel-width and
        // near/crossed checks below — letting a symbol into (or keep it in)
        // the watchlist that never actually had real data proving it
        // qualified. That's exactly how narrow-channel symbols were sneaking
        // past minChannelWidth.
        //
        // New behavior on fetch failure for a symbol:
        //   - If we have REAL candles for it from a previous successful
        //     fetch (candlesMapRef.current), carry those forward unchanged
        //     for this cycle instead of inventing new data. Its inclusion
        //     this round is still fully re-checked below against that (real,
        //     just slightly older) data — nothing gets a free pass.
        //   - If we have never successfully fetched real candles for it
        //     (brand new candidate), we have no real evidence it qualifies,
        //     so it's left with no candles and excluded from this cycle's
        //     watchlist below (reg will be null → filtered out). It can be
        //     picked up on a later scan once its candles actually load.
        const staleDataSymbols = new Set<string>();
        top50.forEach((s) => {
          if (!nextCandlesMap[s.symbol] || nextCandlesMap[s.symbol].length < 150) {
            const previousRealCandles = candlesMapRef.current[s.symbol];
            if (previousRealCandles && previousRealCandles.length >= 150) {
              nextCandlesMap[s.symbol] = previousRealCandles;
              staleDataSymbols.add(s.symbol);
            }
            // else: no real data ever obtained for this symbol - leave it
            // out of nextCandlesMap entirely; the filter below excludes it.
          } else {
            // Sync the latest candle with the freshest ticker price
            const currentList = [...nextCandlesMap[s.symbol]];
            if (currentList.length > 0) {
              currentList[0] = {
                ...currentList[0],
                close: s.price,
                high: Math.max(currentList[0].high, s.price),
                low: Math.min(currentList[0].low, s.price),
              };
              nextCandlesMap[s.symbol] = currentList;
            }
          }
        });

        // Map and Filter symbols to only include those interacting with the channel boundaries or having active trades, and save linReg
        const mappedSymbols = top50.map((s) => {
          const symbolCandles = nextCandlesMap[s.symbol] || [];
          const reg = calculateDSPRegression(symbolCandles, 150, 2.0, proximityRatio, minChannelWidth) || undefined;
          return {
            ...s,
            linReg: reg,
            // Flag symbols currently running on stale-but-real candle data
            // (fresh fetch failed this cycle) so the UI can indicate it -
            // this is REAL market data, just not from THIS cycle's fetch.
            isSimulatedData: staleDataSymbols.has(s.symbol),
            _candleCount: symbolCandles.length,
          };
        });

        const evaluateInclusion = (s: typeof mappedSymbols[number]) => {
          const isTradeActive = activeTrades.some((t) => t.symbol === s.symbol);
          if (isTradeActive) return { passed: true, reason: "معامله فعال (بایپس)" };

          const reg = s.linReg;
          if (!reg) {
            return {
              passed: false,
              reason: s._candleCount < 150 ? `کندل ناکافی (${s._candleCount}/150)` : "پهنای کانال <= آستانه",
            };
          }

          const passesChannelWidth = reg.channelWidthPercent >= minChannelWidth;
          const isInteracting = s.price >= reg.upperLine || s.price <= reg.lowerLine || reg.isNear || reg.isLowerNear;
          if (!passesChannelWidth) return { passed: false, reason: `پهنا ${reg.channelWidthPercent.toFixed(2)}% < ${minChannelWidth}%` };
          if (!isInteracting) return { passed: false, reason: "نه نزدیک نه برخورد (وسط کانال)" };
          return { passed: true, reason: "پهنا + نزدیکی/برخورد ✓" };
        };

        // ⭐ RETENTION / GRACE PERIOD: a symbol that stops passing the filter
        // (channel narrowed, price moved back to mid-channel, etc.) is NOT
        // evicted immediately on the next scan that fails it. It's kept -
        // marked inGracePeriod - until `retentionHours` have passed since the
        // last scan where it DID qualify. This gives the user a window to
        // keep reviewing a symbol's recent behavior instead of it vanishing
        // the instant one scan re-evaluates it unfavorably. A symbol that
        // has NEVER qualified (brand new candidate that fails immediately)
        // gets no grace period - there's nothing to "retain" yet.
        const retentionNow = Date.now();
        const retentionMs = retentionHoursRef.current * 60 * 60 * 1000;
        const previousSymbolsMap = new Map(symbolsRef.current.map((s) => [s.symbol, s]));

        const evaluatedSymbols = mappedSymbols.map((s) => {
          const { passed, reason } = evaluateInclusion(s);
          const prev = previousSymbolsMap.get(s.symbol);

          if (passed) {
            return { ...s, lastQualifiedAt: retentionNow, inGracePeriod: false, _keep: true, _reason: reason };
          }

          const lastQualifiedAt = prev?.lastQualifiedAt;
          if (lastQualifiedAt && retentionNow - lastQualifiedAt <= retentionMs) {
            const hoursLeft = ((retentionMs - (retentionNow - lastQualifiedAt)) / (60 * 60 * 1000)).toFixed(1);
            return {
              ...s,
              lastQualifiedAt, // unchanged - keep counting down from when it LAST qualified
              inGracePeriod: true,
              _keep: true,
              _reason: `در دوره‌ی نگه‌داری (${hoursLeft}h مانده) — ${reason}`,
            };
          }

          return { ...s, _keep: false, _reason: reason };
        });

        const filteredSymbols = evaluatedSymbols
          .filter((s) => s._keep)
          .map(({ _candleCount, _keep, _reason, ...rest }) => rest);

        // ⭐ TEMP TEST FEATURE — remove this block along with scanDiagnostics
        // state once verification is done. Snapshot of EVERY top-50
        // candidate this scan (pass, fail, or in grace period), for the
        // "تست" tab.
        setScanDiagnostics(
          evaluatedSymbols.map((s) => ({
            symbol: s.symbol,
            price: s.price,
            channelWidthPercent: s.linReg?.channelWidthPercent ?? null,
            candleCount: s._candleCount,
            passed: s._keep,
            reason: s._reason,
          }))
        );

        // Symbols that don't pass the channel width + interaction filter are removed.
        // Manual symbols are no longer exempt — they must pass the same conditions.
        // Active trade symbols are already preserved by the filter above.
        const finalSymbols = filteredSymbols;

        // Determine which symbols are currently crossing and trigger alert via the server (which handles deduplication/cooldown)
        finalSymbols.forEach((fs) => {
          const reg = fs.linReg;
          if (reg) {
            // Only trigger alert if channel width passes the filter too
            // (no point alerting on a symbol that wouldn't be in the watchlist)
            const passesChannelWidth = reg.channelWidthPercent >= minChannelWidth;
            if (!passesChannelWidth) return;

            const isUpperCrossed = fs.price >= reg.upperLine;
            const isLowerCrossed = fs.price <= reg.lowerLine;
            if (isUpperCrossed || isLowerCrossed) {
              const side = isUpperCrossed ? "short" : "long";
              fetch("/api/trigger-signal-alert", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ symbol: fs.symbol, side }),
              }).catch((e) => console.warn("Failed to trigger signal alert via API:", e));
            }
          }
        });

        setCandlesMap(nextCandlesMap);
        setSymbols(finalSymbols);
        setLastScanAt(Date.now());
        
        // Refresh active selected symbol candles with real historical kline data
        fetchRealCandles(selectedSymbol);

        if (!isSilent) triggerToast("اسکن ۵۰ نماد برتر و همگام‌سازی تیکرها با موفقیت انجام شد.", "success");
      } else {
        throw new Error(json.msg || "Invalid response structure");
      }
    } catch (err: any) {
      console.warn("Failed to fetch real prices:", err.message);
      if (!isSilent) triggerToast("سرور صرافی پاسخ نداد. پلتفرم با الگوریتم شبیه‌ساز دقیق نوسان ادامه می‌دهد.", "warn");
    } finally {
      if (!isSilent) setIsFetchingReal(false);
    }
  }, [selectedSymbol, fetchRealCandles, cooldowns, symbols, activeTrades, candleTimeframe, minChannelWidth, proximityRatio]);
  // NOTE: `candlesMap` was previously a dependency because we reused it for
  // silent scans. We now wipe and re-fetch on every scan, so it's no longer
  // a dependency of this callback.

  // -----------------------------------------------------------------
  // EFFECT: SYNC STATE TO SERVERSIDE FOR TELEGRAM STATUS COMMANDS
  // -----------------------------------------------------------------
  useEffect(() => {
    const syncState = async () => {
      try {
        const wins = completedTrades.filter((t) => t.status === "WIN").length;
        const losses = completedTrades.filter((t) => t.status === "LOSS").length;
        const totalTrades = completedTrades.length;
        const winRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;

        await fetch("/api/sync-state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbols,
            activeTrades,
            completedTrades,
            accountBalance: riskSettings.accountBalance,
            stats: {
              winRate,
              totalTrades,
              wins,
              losses,
            },
            // Sync filter thresholds so the server-side scanner uses the same
            // channel-width + proximity gate the user configured in the UI.
            minChannelWidth,
            proximityRatio,
            // FIX: the server's backup scanner and Telegram /add /menu
            // /quicktrade info were previously HARDCODED to "5m" regardless
            // of what timeframe the panel was actually set to - meaning if
            // the panel used 1m candles, the server would still alert on
            // (or show info based on) a completely different 5m channel.
            // Now the server always uses whatever the panel is set to.
            candleTimeframe,
            // ⭐ FIX: lets the server-side scanner independently maintain
            // the canonical watchlist (apply the same retention grace
            // period and skip cooled-down symbols) instead of only ever
            // adding symbols and never evicting them - see
            // runServerSideScanner in server.ts.
            retentionHours,
            cooldowns,
            // ⭐ Master Signals on/off - the server-side signal scanner
            // (detection + Telegram alert + auto-trade) is fully gated by
            // this flag and does nothing at all while it's false.
            masterSignalsEnabled,
          }),
        });
      } catch (e) {
        // Silent catch
      }
    };
    
    const timer = setTimeout(syncState, 1000); // Debounce sync
    return () => clearTimeout(timer);
  }, [symbols, activeTrades, completedTrades, riskSettings.accountBalance, minChannelWidth, proximityRatio, candleTimeframe, retentionHours, cooldowns, masterSignalsEnabled]);

  // -----------------------------------------------------------------
  // REFS FOR BACKGROUND POLLER (TO PREVENT STALE CLOSURES AND RE-CREATING INTERVALS)
  // -----------------------------------------------------------------
  const symbolsRef = useRef(symbols);
  const activeTradesRef = useRef(activeTrades);
  const riskSettingsRef = useRef(riskSettings);
  const sendTelegramTradeMenuRef = useRef(sendTelegramTradeMenu);
  const handleRemoveSymbolRef = useRef(handleRemoveSymbol);
  const handleCloseTradeRef = useRef(handleCloseTrade);
  const fetchRealCandlesRef = useRef(fetchRealCandles);
  const handleFetchRealPricesRef = useRef(handleFetchRealPrices);
  const candleTimeframeRef = useRef(candleTimeframe);
  // Refs needed for Telegram command handlers (which run inside an effect with
  // empty deps and would otherwise close over stale values of these states).
  const minChannelWidthRef = useRef(minChannelWidth);
  const candlesMapRef = useRef(candlesMap);
  const proximityRatioRef = useRef(proximityRatio);
  const retentionHoursRef = useRef(retentionHours);

  useEffect(() => {
    symbolsRef.current = symbols;
    activeTradesRef.current = activeTrades;
    riskSettingsRef.current = riskSettings;
    sendTelegramTradeMenuRef.current = sendTelegramTradeMenu;
    handleRemoveSymbolRef.current = handleRemoveSymbol;
    handleCloseTradeRef.current = handleCloseTrade;
    fetchRealCandlesRef.current = fetchRealCandles;
    handleFetchRealPricesRef.current = handleFetchRealPrices;
    candleTimeframeRef.current = candleTimeframe;
    minChannelWidthRef.current = minChannelWidth;
    candlesMapRef.current = candlesMap;
    retentionHoursRef.current = retentionHours;
    proximityRatioRef.current = proximityRatio;
  }); // Run on every single render to keep refs perfectly in sync

  // -----------------------------------------------------------------
  // EFFECT: PULL PENDING TELEGRAM COMMANDS
  // -----------------------------------------------------------------
  useEffect(() => {
    let isMounted = true;
    
    const pullCommands = async () => {
      try {
        const res = await fetch("/api/telegram-pending-commands");
        if (!res.ok) return;
        const json = await res.json();
        if (json.commands && json.commands.length > 0 && isMounted) {
          for (const cmd of json.commands) {
            if (cmd.action === "list") {
              handleFetchRealPricesRef.current(false);
            } else if (cmd.action === "add" && cmd.symbol) {
              const sym = cmd.symbol;
              
              // Mark as sent immediately to prevent any concurrent duplicate sends (e.g. from handleFetchRealPrices)
              if (!sentTelegramMenusRef.current.includes(sym)) {
                sentTelegramMenusRef.current = [...sentTelegramMenusRef.current, sym];
              }
              setSentTelegramMenus((prev) => {
                if (!prev.includes(sym)) {
                  return [...prev, sym];
                }
                return prev;
              });

              // ─── FILTER GATE (/channel-width + interaction) ───────────
              // Symbols added via Telegram /add must pass the SAME filter as
              // every other entry point. We fetch fresh candles first, then
              // validate. If the symbol fails the filter, it is rejected (and
              // if it was already in the list and has no active trade, it is
              // removed). Active trades bypass removal for TP/SL monitoring.
              await fetchRealCandlesRef.current(sym);
              // Give the state update from fetchRealCandles a tick to land
              // so candlesMapRef.current[sym] is populated when we read it.
              await new Promise((resolve) => setTimeout(resolve, 600));

              const candles = candlesMapRef.current[sym] || [];
              const reg = calculateDSPRegression(candles, 150, 2.0, proximityRatioRef.current, minChannelWidthRef.current);
              const lastClose = candles[0]?.close ?? 0;

              if (!reg || lastClose === 0) {
                triggerToast(`نماد ${sym} به لیست اضافه نشد — داده‌های کندل کافی نیست.`, "warn");
                sendTelegramNotification(
                  `❌ <b>نماد ${sym} به لیست پایش اضافه نشد.</b>\nدلیل: داده‌های کندل کافی دریافت نشد (fetch ناموفق یا نماد نامعتبر). منوی بالا صرفاً محاسبه‌ی اطلاعاتی بود، نه تأیید ورود به لیست.`
                );
                continue;
              }

              const passesChannelWidth = reg.channelWidthPercent >= minChannelWidthRef.current;
              const isInteracting = !!(reg.isCrossed || reg.isLowerCrossed || reg.isNear || reg.isLowerNear);
              const hasActiveTrade = activeTradesRef.current.some((t) => t.symbol === sym);

              if (!passesChannelWidth || !isInteracting) {
                const reason = !passesChannelWidth
                  ? `فاصله کانال ${reg.channelWidthPercent.toFixed(2)}٪ کمتر از حداقل ${minChannelWidthRef.current}٪`
                  : "برخورد یا نزدیکی به مرزهای کانال ندارد";
                triggerToast(`نماد ${sym} به لیست اضافه نشد — ${reason}.`, "warn");

                // If the symbol was already in the watchlist and has no
                // active trade, evict it now so the list stays clean.
                if (!hasActiveTrade) {
                  setSymbols((prev) => prev.filter((s) => s.symbol !== sym));
                }

                // FIX: close the loop with Telegram - the /add command already
                // sent a regression info menu regardless of outcome, so without
                // this the Telegram user would never learn the panel actually
                // rejected the symbol.
                sendTelegramNotification(
                  `❌ <b>نماد ${sym} به لیست پایش اضافه نشد.</b>\nدلیل: ${reason}.\nمنوی بالا صرفاً محاسبه‌ی اطلاعاتی بود، نه تأیید ورود به لیست.`
                );
                continue;
              }

              setSymbols((prevSymbols) => {
                const exists = prevSymbols.some((s) => s.symbol === sym);
                if (!exists) {
                  const newSym: SymbolInfo = {
                    symbol: sym,
                    price: lastClose,
                    change24h: 0,
                    volume24h: 2450000,
                    decimals: 6,
                    status: "idle",
                    isManual: true,
                  };
                  triggerToast(`نماد ${sym} از طریق ربات تلگرام به پایش اضافه شد (شرط فیلتر پاس شد).`, "success");
                  return [newSym, ...prevSymbols];
                } else {
                  return prevSymbols.map((s) => s.symbol === sym ? { ...s, isManual: true, price: lastClose } : s);
                }
              });
              sendTelegramNotification(
                `✅ <b>نماد ${sym} با موفقیت به لیست پایش پنل اضافه شد.</b>\nپهنای کانال: ${reg.channelWidthPercent.toFixed(2)}٪ (شرط پاس شد)`
              );
            } else if (cmd.action === "remove" && cmd.symbol) {
              handleRemoveSymbolRef.current(cmd.symbol);
            } else if (cmd.action === "clear") {
              setSymbols([]);
              setSentTelegramMenus([]);
              triggerToast("کل لیست نمادها از طریق ربات تلگرام پاک‌سازی شد.", "info");
            } else if (cmd.action === "close" && cmd.symbol) {
              const sym = cmd.symbol;
              const trade = activeTradesRef.current.find((t) => t.symbol === sym);
              if (trade) {
                handleCloseTradeRef.current(trade.id, trade.entryPrice);
              } else {
                triggerToast(`معامله فعالی برای نماد ${sym} جهت بستن یافت نشد.`, "warn");
              }
            } else if (cmd.action === "quicktrade" && cmd.symbol) {
              const sym = cmd.symbol;
              const side = cmd.tradeType || "long";
              const sType = cmd.setupType || "signal";
              const direction = cmd.direction || "up";
              
              // Mark as sent immediately to prevent scanner from sending a trade menu for this symbol
              if (!sentTelegramMenusRef.current.includes(sym)) {
                sentTelegramMenusRef.current = [...sentTelegramMenusRef.current, sym];
              }
              setSentTelegramMenus((prev) => {
                if (!prev.includes(sym)) {
                  return [...prev, sym];
                }
                return prev;
              });

              // ─── FILTER GATE (channel-width + interaction) ───────────
              // /quicktrade must respect the same filter as /add and the
              // scanner. We fetch fresh candles, validate, and only proceed
              // to open the trade if the symbol passes. Active trades on
              // this symbol already exist? Skip — handleAddTrade would
              // reject the duplicate anyway, so we bail out early.
              const existingTrade = activeTradesRef.current.find((t) => t.symbol === sym);
              if (existingTrade) {
                triggerToast(`معامله فعالی برای نماد ${sym} از قبل وجود دارد — /quicktrade رد شد.`, "warn");
                continue;
              }

              await fetchRealCandlesRef.current(sym);
              // Give the state update from fetchRealCandles a tick to land.
              await new Promise((resolve) => setTimeout(resolve, 600));

              // Also fetch the latest ticker price so entryPrice is fresh.
              let targetPrice = 0;
              try {
                const tickerRes = await fetch("/api/tickers");
                const tickerJson = await tickerRes.json();
                if (tickerJson.code === 0 && Array.isArray(tickerJson.data)) {
                  const ticker = tickerJson.data.find((t: any) => t.symbol === sym);
                  if (ticker && Number(ticker.lastPrice) > 0) {
                    targetPrice = Number(ticker.lastPrice);
                  }
                }
              } catch {
                // Fall back to last known price below
              }

              const symbolObj = symbolsRef.current.find((s) => s.symbol === sym);
              if (!targetPrice) targetPrice = symbolObj?.price ?? 0;

              const candles = candlesMapRef.current[sym] || [];
              const reg = calculateDSPRegression(candles, 150, 2.0, proximityRatioRef.current, minChannelWidthRef.current);

              if (!reg || targetPrice === 0) {
                triggerToast(`معامله ${sym} باز نشد — داده‌های کندل یا قیمت کافی نیست.`, "warn");
                sendTelegramNotification(
                  `❌ <b>معامله سریع ${sym} باز نشد.</b>\nدلیل: داده‌های کندل یا قیمت کافی دریافت نشد.`
                );
                continue;
              }

              const passesChannelWidth = reg.channelWidthPercent >= minChannelWidthRef.current;
              const isInteracting = !!(reg.isCrossed || reg.isLowerCrossed || reg.isNear || reg.isLowerNear);

              if (!passesChannelWidth || !isInteracting) {
                const reason = !passesChannelWidth
                  ? `فاصله کانال ${reg.channelWidthPercent.toFixed(2)}٪ کمتر از حداقل ${minChannelWidthRef.current}٪`
                  : "برخورد یا نزدیکی به مرزهای کانال ندارد";
                triggerToast(`معامله ${sym} باز نشد — ${reason}.`, "warn");
                // FIX: /quicktrade previously replied "دستور صادر شد" immediately
                // and then failed silently here with no way for the Telegram
                // user to find out - they could believe a trade opened when it
                // didn't. Now the actual outcome is reported back either way.
                sendTelegramNotification(
                  `❌ <b>معامله سریع ${sym} باز نشد.</b>\nدلیل: ${reason}.`
                );
                // Make sure the symbol is NOT lingering in the watchlist
                // without a trade if it failed the filter.
                setSymbols((prev) => prev.filter((s) => s.symbol !== sym));
                continue;
              }

              // ─── Filter passed — proceed to open the trade ───────────
              const price = targetPrice;
              const default_tp = riskSettingsRef.current.avgWinPercent || 4.0;
              const default_sl = riskSettingsRef.current.avgLossPercent || 2.0;
              const tp_price = side === "long" ? price * (1 + default_tp / 100) : price * (1 - default_tp / 100);
              const sl_price = side === "long" ? price * (1 - default_sl / 100) : price * (1 + default_sl / 100);
              
              const sTypeLabel = sType === "signal" ? "سیگنال معمولی" : sType === "break" ? "بریک کانال" : "اوردربلاک";
              
              const { entryDate, entryTime, dayOfWeek } = getIranEntryDateTime();
              const newTrade: Trade = {
                id: "tg_" + Date.now().toString(36),
                symbol: sym,
                entryDate,
                entryTime,
                dayOfWeek,
                tradeType: side as "long" | "short",
                candleType: (sType === "ob" ? "orderblock" : sType) as "signal" | "break" | "orderblock",
                entryPrice: price,
                reg: direction as "up" | "down",
                tpPercent: default_tp,
                slPercent: default_sl,
                tpPrice: Number(tp_price.toFixed(symbolObj?.decimals || 6)),
                slPrice: Number(sl_price.toFixed(symbolObj?.decimals || 6)),
                status: "active",
                createdAt: new Date().toISOString(),
              };
              
              // Ensure the symbol is in the watchlist (it must be, since
              // it passed the filter and we need to monitor TP/SL on it).
              setSymbols((prev) => {
                const exists = prev.some((s) => s.symbol === sym);
                if (!exists) {
                  const newSym: SymbolInfo = {
                    symbol: sym,
                    price: newTrade.entryPrice,
                    change24h: 0,
                    volume24h: 2500000,
                    decimals: symbolObj?.decimals || 6,
                    status: "idle",
                  };
                  return [newSym, ...prev];
                }
                return prev;
              });

              setActiveTrades((prev) => [newTrade, ...prev]);

              // CRITICAL FIX: Same stale-price protection as handleAddTrade.
              // Sync the symbol's watchlist price with the fresh entryPrice and reset
              // wick range so the TP/SL evaluator doesn't instantly fire on stale data.
              setSymbols((prev) => prev.map((s) =>
                s.symbol === sym
                  ? { ...s, price: newTrade.entryPrice, recentHigh: newTrade.entryPrice, recentLow: newTrade.entryPrice }
                  : s
              ));

              triggerToast(`معامله سریع ${side.toUpperCase()} (${sTypeLabel}) برای ${sym} از طریق ربات تلگرام باز شد.`, "success");
              
              // Notify Telegram that the trade has opened successfully!
              const tgMsg = `🔔 <b>معامله جدید باز شد! (ثبت از ربات تلگرام)</b>\n\n` +
                `▪️ <b>نماد:</b> <code>${newTrade.symbol}.P</code>\n` +
                `▪️ <b>نوع سیگنال:</b> <code>${sTypeLabel}</code>\n` +
                `▪️ <b>جهت:</b> <code>${newTrade.tradeType.toUpperCase()}</code>\n` +
                `▪️ <b>قیمت ورود:</b> <code>$${newTrade.entryPrice}</code>\n` +
                `▪️ <b>حد سود (TP):</b> <code>$${newTrade.tpPrice} (${newTrade.tpPercent}%)</code>\n` +
                `▪️ <b>حد ضرر (SL):</b> <code>$${newTrade.slPrice} (${newTrade.slPercent}%)</code>\n\n` +
                `🤖 <i>سیستم معاملاتی DSP + GHS</i>`;
              sendTelegramNotification(tgMsg);
            }
          }
        }
      } catch (e) {
        // Silent catch
      }
    };

    const interval = setInterval(pullCommands, 400);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  // Periodic background real-time ticker updater (Runs dynamically based on scanInterval config if tradingMode is "live")
  useEffect(() => {
    if (tradingMode !== "live") return;
    
    // Fetch once immediately
    handleFetchRealPricesRef.current(true);

    const interval = setInterval(() => {
      handleFetchRealPricesRef.current(true);
    }, scanInterval * 60 * 1000);

    return () => clearInterval(interval);
  }, [tradingMode, scanInterval]);

  // ⭐ FIX: browsers throttle/suspend setInterval timers in backgrounded tabs
  // (and pause entirely if the laptop sleeps). After a few hours of the tab
  // being backgrounded, the interval above can silently stop firing, so the
  // panel's own watchlist stops updating - while the SERVER's independent
  // backup scanner (setInterval(runServerSideScanner, ...) in server.ts,
  // which is NOT tied to this browser tab) keeps running fine and keeps
  // sending Telegram alerts. That mismatch is exactly "symbols get sent to
  // Telegram but never show up in the panel."
  //
  // This effect forces an immediate rescan whenever the tab becomes visible
  // or focused again, so a stalled timer recovers as soon as the user comes
  // back, instead of waiting for the next (possibly throttled) tick.
  useEffect(() => {
    if (tradingMode !== "live") return;

    const handleWake = () => {
      if (document.visibilityState === "visible") {
        handleFetchRealPricesRef.current(true);
      }
    };

    document.addEventListener("visibilitychange", handleWake);
    window.addEventListener("focus", handleWake);
    return () => {
      document.removeEventListener("visibilitychange", handleWake);
      window.removeEventListener("focus", handleWake);
    };
  }, [tradingMode]);

  // Fast 5-second live price updater for active trades ONLY (high precision P&L + instant TP/SL checks)
  useEffect(() => {
    if (tradingMode !== "live" || activeTrades.length === 0) return;

    const fetchActivePrices = async () => {
      try {
        const res = await fetch("/api/tickers");
        const json = await res.json();
        if (json.code === 0 && Array.isArray(json.data)) {
          const activeSymbolsList = activeTrades.map((t) => t.symbol);
          const activeSymbols = new Set(activeSymbolsList);

          // Also pull the most recent 1-minute candle's high/low for every
          // symbol with an open trade. A "لحظه‌ای" tick sampled once every
          // 15 seconds can miss a spike that briefly touched TP/SL and
          // reverted before the next check - the wick is still a real fill
          // on the exchange even if `lastPrice` has since moved away from it.
          // We fetch the last 5 one-minute candles (5 minutes of wick history)
          // instead of just 2, so a spike that happened 3-4 minutes ago but
          // was missed by the 15-second polling gap still gets caught.
          const wickMap: Record<string, { high: number; low: number }> = {};
          await Promise.all(activeSymbolsList.map(async (sym) => {
            try {
              const candleRes = await fetch(`/api/candles?symbol=${sym}&interval=1m&limit=5`);
              const candleJson = await candleRes.json();
              if (candleJson.code === 0 && Array.isArray(candleJson.data)) {
                let high = -Infinity;
                let low = Infinity;
                candleJson.data.forEach((item: any) => {
                  let h: number, l: number;
                  if (Array.isArray(item)) {
                    h = Number(item[2]);
                    l = Number(item[3]);
                  } else if (item && typeof item === "object") {
                    // FIX: same array-only bug as the main scanner fetch -
                    // Bitunix returns objects, not arrays, so this branch
                    // was needed here too (previously every candle was
                    // silently skipped, high/low stayed at ±Infinity, and
                    // wickMap[sym] was never set - TP/SL silently fell back
                    // to the live tick alone with no warning).
                    h = Number(item.high);
                    l = Number(item.low);
                  } else {
                    return;
                  }
                  if (h > high) high = h;
                  if (l < low) low = l;
                });
                if (isFinite(high) && isFinite(low)) {
                  wickMap[sym] = { high, low };
                }
              }
            } catch {
              // Silent - evaluator falls back to the live tick alone for this symbol
            }
          }));
          
          setSymbols((prevSymbols) =>
            prevSymbols.map((coin) => {
              if (activeSymbols.has(coin.symbol)) {
                const ticker = json.data.find((t: any) => t.symbol === coin.symbol);
                if (ticker) {
                  const livePrice = Number(ticker.lastPrice);
                  const wick = wickMap[coin.symbol];
                  return {
                    ...coin,
                    price: livePrice,
                    recentHigh: wick ? Math.max(wick.high, livePrice) : livePrice,
                    recentLow: wick ? Math.min(wick.low, livePrice) : livePrice,
                  };
                }
              }
              return coin;
            })
          );
        }
      } catch (e: any) {
        console.warn("Failed to update active trade prices dynamically:", e.message);
      }
    };

    // Run once immediately when a trade becomes active
    fetchActivePrices();

    const interval = setInterval(fetchActivePrices, 15000); // 15 seconds high frequency update to prevent rate limits

    return () => clearInterval(interval);
  }, [tradingMode, activeTrades]);

  // NOTE: Watchlist (pnl scanner) is updated ONLY by the 10-minute full scan
  // (handleFetchRealPrices). Symbols without an active trade get their prices,
  // candles, and regression recomputed only during that scan — symbols that
  // no longer pass the channel-width + interaction filter are evicted at that
  // point. This is intentional: it keeps API usage minimal.
  //
  // The 15-second updater above ONLY tracks symbols that have an active trade
  // (for accurate TP/SL monitoring). The "fetch fresh price on Long/Short click"
  // in ScannerTab.handleDirectTrade ensures the trade itself opens at the real
  // market price even though the watchlist price shown was up to 10 minutes old.

  // Sync real-time candles on symbol selection & periodically in Live mode
  useEffect(() => {
    fetchRealCandles(selectedSymbol);
    if (tradingMode !== "live") return;
    
    const interval = setInterval(() => {
      fetchRealCandles(selectedSymbol);
    }, 600000); // refresh selected coin kline every 10 minutes to reduce rate limits

    return () => clearInterval(interval);
  }, [selectedSymbol, fetchRealCandles, tradingMode]);

  // Run simulation effect
  useEffect(() => {
    if (tradingMode !== "sim" || !simRunning) return;
    const interval = setInterval(() => {
      handleSimTick();
    }, simSpeed);
    return () => clearInterval(interval);
  }, [tradingMode, simRunning, simSpeed, handleSimTick]);

  // Unified trade evaluator: watches symbol prices and triggers TP/SL hits
  const closedRef = useRef<Set<string>>(new Set());
  
  useEffect(() => {
    const activeIds = new Set(activeTrades.map((t) => t.id));
    Array.from(closedRef.current).forEach((id) => {
      if (!activeIds.has(id)) {
        closedRef.current.delete(id);
      }
    });
  }, [activeTrades]);

  useEffect(() => {
    // Newly-opened trades are protected from TP/SL evaluation for a short grace
    // period. This prevents false triggers caused by stale wick data that hasn't
    // been refreshed yet by the 15-second live updater — the very window during
    // which the "سریع بسته میشه" bug would fire even after the price-sync fix,
    // because the live updater may not have run a single tick yet.
    const TRADE_PROTECTION_MS = 20000;

    activeTrades.forEach((trade) => {
      if (closedRef.current.has(trade.id)) return;

      // Skip evaluation for trades opened less than TRADE_PROTECTION_MS ago.
      // This gives the 15-second live updater at least one cycle to fetch fresh
      // wick data (recentHigh/recentLow) before we trust it for TP/SL decisions.
      const tradeAgeMs = Date.now() - new Date(trade.createdAt).getTime();
      if (tradeAgeMs < TRADE_PROTECTION_MS) return;

      const currentCoin = symbols.find((s) => s.symbol === trade.symbol);
      if (!currentCoin) return;

      const price = currentCoin.price;
      // Use the wick range (recentHigh/recentLow from the last 1-2 minute
      // candles) rather than just the single live tick - a price can spike
      // through TP/SL and revert within the gap between two checks, and
      // that spike is still a real fill on the exchange. Falls back to the
      // live tick alone if wick data isn't available yet.
      const wickHigh = currentCoin.recentHigh ?? price;
      const wickLow = currentCoin.recentLow ?? price;
      let hitTp = false;
      let hitSl = false;

      if (trade.tradeType === "long") {
        hitTp = wickHigh >= trade.tpPrice;
        hitSl = wickLow <= trade.slPrice;
      } else {
        hitTp = wickLow <= trade.tpPrice;
        hitSl = wickHigh >= trade.slPrice;
      }

      if (hitTp) {
        closedRef.current.add(trade.id);
        handleCloseTrade(trade.id, trade.tpPrice);
      } else if (hitSl) {
        closedRef.current.add(trade.id);
        handleCloseTrade(trade.id, trade.slPrice);
      }
    });
  }, [symbols, activeTrades, handleCloseTrade]);

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-slate-300 flex flex-col font-sans selection:bg-emerald-500 selection:text-slate-950">
      
      {/* GLOBAL TOAST BANNER */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: -40, x: "-50%" }}
            animate={{ opacity: 1, y: 16 }}
            exit={{ opacity: 0, y: -40 }}
            className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-xl border shadow-xl flex items-center space-x-3 space-x-reverse text-xs md:text-sm font-semibold tracking-wide ${
              toastMessage.type === "success"
                ? "bg-emerald-950/90 text-emerald-400 border-emerald-500/30 glow-green"
                : toastMessage.type === "warn"
                ? "bg-rose-950/90 text-rose-400 border-rose-500/30 glow-red"
                : "bg-[#0f0f0f] text-slate-200 border-white/10 glow-glow"
            }`}
          >
            {toastMessage.type === "success" && <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
            {toastMessage.type === "warn" && <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />}
            {toastMessage.type === "info" && <Info className="h-4 w-4 text-emerald-400 shrink-0" />}
            <span>{toastMessage.text}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CORE TOP BAR HEADER */}
      <header className="border-b border-white/10 bg-[#0f0f0f] sticky top-0 z-40 px-6 py-4 flex flex-col md:flex-row items-center justify-between gap-4">
        
        {/* LOGO & TITLE */}
        <div className="flex items-center space-x-3 space-x-reverse justify-end w-full md:w-auto">
          <div className="w-8 h-8 bg-emerald-500 rounded flex items-center justify-center text-black font-bold">Δ</div>
          <div className="text-right">
            <h1 className="text-lg font-display font-black tracking-tight text-white flex items-center space-x-2 space-x-reverse italic">
              <span>AXIOM<span className="text-emerald-500">TRADER</span></span>
              <span className="text-[10px] font-bold bg-emerald-500 text-black px-1.5 py-0.2 rounded uppercase not-italic">DSP</span>
            </h1>
            <p className="text-[9px] text-slate-500 tracking-wider uppercase font-mono">
              Algorithmic Risk Management Engine
            </p>
          </div>
        </div>

        {/* CONTROLS: TRADING MODE SELECTOR & METRICS */}
        <div className="flex flex-wrap items-center gap-4 justify-center md:justify-end w-full md:w-auto font-mono text-xs">
          
          {/* GHS AUTOMATIC SIGNAL ENGINE SWITCH */}
          <div className="flex items-center space-x-2 space-x-reverse bg-white/5 p-1 px-3 rounded-lg border border-white/10 select-none">
            <Cpu className={`h-3.5 w-3.5 ${isScannerEnabled ? "text-amber-400 animate-pulse" : "text-slate-500"}`} />
            <span className="text-[11px] font-bold text-slate-300">سیگنال خودکار GHS</span>
            <button
              onClick={() => {
                setIsScannerEnabled(!isScannerEnabled);
                triggerToast(
                  !isScannerEnabled
                    ? "رصدخانه و موتور تولید سیگنال خودکار GHS فعال شد."
                    : "رصدخانه و موتور تولید سیگنال خودکار GHS غیرفعال شد.",
                  !isScannerEnabled ? "success" : "info"
                );
              }}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                isScannerEnabled ? "bg-amber-500" : "bg-slate-700"
              }`}
              title={isScannerEnabled ? "خاموش کردن ردیابی خودکار GHS" : "روشن کردن ردیابی خودکار GHS"}
            >
              <span
                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                  isScannerEnabled ? "-translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          {/* TRADING MODE SELECTOR */}
          <div className="flex items-center space-x-1 space-x-reverse bg-white/5 p-1 rounded-lg border border-white/10">
            <button
              onClick={() => {
                setTradingMode("live");
                triggerToast("اتصال مستقیم و زنده به بازار صرافی فعال شد.", "success");
              }}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition flex items-center space-x-1 space-x-reverse cursor-pointer ${
                tradingMode === "live"
                  ? "bg-emerald-500 text-black font-extrabold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${tradingMode === "live" ? "bg-black animate-pulse" : "bg-slate-500"}`}></span>
              <span>اتصال زنده (Live)</span>
            </button>
            <button
              onClick={() => {
                setTradingMode("sim");
                triggerToast("شبیه‌ساز قیمت محلی فعال شد (مناسب تست).", "info");
              }}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition flex items-center space-x-1 space-x-reverse cursor-pointer ${
                tradingMode === "sim"
                  ? "bg-amber-500 text-black font-extrabold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <span>شبیه‌ساز (Sim)</span>
            </button>
          </div>

          {/* ACTIVE STATUS OR MANUAL TICK CONTROLS */}
          {tradingMode === "live" ? (
            <div className="flex items-center space-x-2 space-x-reverse text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-lg font-sans">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span>به‌روزرسانی خودکار ۱۰ دقیقه</span>
              <button
                onClick={() => handleFetchRealPrices(false)}
                disabled={isFetchingReal}
                title="به‌روزرسانی فوری دستی قیمت‌ها"
                className="hover:text-emerald-300 hover:bg-emerald-500/20 mr-1 p-1 rounded flex items-center justify-center transition cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${isFetchingReal ? "animate-spin text-emerald-400" : ""}`} />
              </button>
            </div>
          ) : (
            <div className="flex items-center space-x-1 bg-white/5 p-1 rounded-lg border border-white/10">
              <button
                onClick={() => setSimRunning(!simRunning)}
                title={simRunning ? "توقف شبیه‌ساز" : "شروع شبیه‌ساز نوسان"}
                className={`p-1.5 rounded transition ${simRunning ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
              >
                {simRunning ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </button>
              <button
                onClick={handleSimTick}
                title="تک غلتک قیمت (Time Tick)"
                className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-white/5"
              >
                <FastForward className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* SYSTEM HEALTH / METRICS PANEL */}
          <div className="flex items-center gap-4 px-4 py-1.5 bg-white/5 border border-white/10 rounded-md">
            <div className="flex flex-col items-end">
              <span className="text-[9px] uppercase text-slate-500 leading-none">Latency</span>
              <span className="text-xs font-mono text-emerald-400 font-bold">12.4ms</span>
            </div>
            <div className="w-[1px] h-6 bg-white/10"></div>
            <div className="flex flex-col items-end">
              <span className="text-[9px] uppercase text-slate-500 leading-none">Engine</span>
              <span className="text-xs font-mono text-emerald-400 font-bold">STABLE</span>
            </div>
          </div>

          {/* ⭐ MASTER SIGNALS ON/OFF TOGGLE — must be ON for the
              server-side auto-signal scanner (detection + Telegram alert +
              auto-trade) to do anything at all. Defaults to OFF. */}
          <button
            onClick={() => {
              setMasterSignalsEnabled((prev) => {
                const next = !prev;
                triggerToast(
                  next
                    ? "⚡ سیگنال خودکار (MasterSignals) روشن شد — از این لحظه سیگنال‌های تازه شناسایی و معامله می‌شن."
                    : "🔕 سیگنال خودکار (MasterSignals) خاموش شد.",
                  next ? "success" : "info"
                );
                return next;
              });
            }}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-all cursor-pointer ${
              masterSignalsEnabled
                ? "bg-amber-500/10 border-amber-500/30 text-amber-400"
                : "bg-white/5 border-white/10 text-slate-500"
            }`}
            title="سیگنال خودکار MasterSignals (Inside-Bar + Breaker-Block + بازگشت) - روشن/خاموش"
          >
            <span
              className={`relative inline-block w-8 h-4 rounded-full transition-colors ${
                masterSignalsEnabled ? "bg-amber-500" : "bg-slate-600"
              }`}
            >
              <span
                className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${
                  masterSignalsEnabled ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </span>
            <span className="text-[10px] font-bold whitespace-nowrap">
              سیگنال خودکار {masterSignalsEnabled ? "روشن" : "خاموش"}
            </span>
          </button>

          {/* VIRTUAL WALLET BALANCE */}
          <div className="bg-white/5 border border-white/10 rounded-lg p-1.5 px-3 flex items-center space-x-2 space-x-reverse text-right">
            <div>
              <span className="text-[9px] text-slate-500 block">اعتبار شبیه‌سازی</span>
              <span className="font-bold text-emerald-400 font-mono">
                ${riskSettings.accountBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="p-1 bg-emerald-500/10 rounded border border-emerald-500/20 text-emerald-400">
              <ShieldCheck className="h-4 w-4" />
            </div>
          </div>
        </div>
      </header>

      {/* NAVIGATION TABS RAIL */}
      <nav className="bg-[#0a0a0a] border-b border-white/10 px-6 py-2.5 flex overflow-x-auto gap-2">
        {[
          { id: "scanner", label: "📊 اسکنر پامپ (DSP)" },
          { id: "trades", label: "💰 نظارت و معاملات باز" },
          { id: "risk", label: "🛡️ کنترل ریسک و اهرام" },
          { id: "stats", label: "📈 آمار عملکرد و سود" },
          { id: "system", label: "⚙️ معماری و ریاضیات" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={`px-4 py-2 rounded-xl text-xs font-bold tracking-wide transition-all whitespace-nowrap cursor-pointer ${
              activeTab === tab.id
                ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30"
                : "text-slate-400 hover:text-slate-200 hover:bg-white/5"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* ⭐ FIX: stale-scan warning. If the panel's own scan loop hasn't
          completed successfully in a while (browser throttled/suspended
          the tab's setInterval - see the visibilitychange fix above), this
          becomes visible immediately instead of silently going hours
          without updating while Telegram alerts (server-driven, unaffected)
          keep arriving normally. */}
      {tradingMode === "live" && lastScanAt !== null && (Date.now() - lastScanAt) > scanInterval * 60 * 1000 * 2.5 && (
        <div className="bg-rose-500/10 border-b border-rose-500/30 px-6 py-2 text-[11px] text-rose-400 flex items-center gap-2">
          <span>⚠️</span>
          <span>
            آخرین اسکن موفق پنل حدود {Math.floor((Date.now() - lastScanAt) / 60000)} دقیقه پیش بوده — احتمالاً تب مرورگر در پس‌زمینه متوقف شده (سرور و ربات تلگرام مستقل از این هنوز کار می‌کنن). یه بار روی تب کلیک کن یا دکمه‌ی اسکن دستی رو بزن.
          </span>
        </div>
      )}

      {/* CORE BODY CONTAINER */}
      <main className="flex-1 p-6 md:p-8 max-w-7xl mx-auto w-full">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.2 }}
            className="h-full"
          >
            {activeTab === "scanner" && (
              <ScannerTab
                symbols={symbols}
                candlesMap={candlesMap}
                activeTrades={activeTrades}
                riskSettings={riskSettings}
                onAddTrade={handleAddTrade}
                onUpdateSymbolParams={handleUpdateSymbolParams}
                isScannerEnabled={isScannerEnabled}
                onToggleScanner={() => setIsScannerEnabled(!isScannerEnabled)}
                onManualScan={handleFetchRealPrices}
                selectedSymbol={selectedSymbol}
                onSelectSymbol={setSelectedSymbol}
                onRemoveSymbol={handleRemoveSymbol}
                cooldowns={cooldowns}
                onRemoveCooldown={handleRemoveCooldown}
                minChannelWidth={minChannelWidth}
                onUpdateMinChannelWidth={(val) => {
                  setMinChannelWidth(val);
                  triggerToast(`حداقل فاصله کانال به ${val.toFixed(2)}٪ تغییر یافت.`, "success");
                }}
                proximityRatio={proximityRatio}
                onUpdateProximityRatio={(val) => {
                  setProximityRatio(val);
                  triggerToast(`نسبت نزدیکی به مرز کانال به ${(val * 100).toFixed(0)}٪ تغییر یافت.`, "success");
                }}
                retentionHours={retentionHours}
                onUpdateRetentionHours={(val) => {
                  const clamped = Math.min(12, Math.max(1, val));
                  setRetentionHours(clamped);
                  triggerToast(`مدت نگه‌داری نماد رد شده از فیلتر به ${clamped} ساعت تغییر یافت.`, "success");
                }}
                // ⭐ TEMP TEST FEATURE — remove these props along with the
                // "تست" tab in ScannerTab once verification is done.
                scanDiagnostics={scanDiagnostics}
                candleTimeframe={candleTimeframe}
                signalTestResults={signalTestResults}
                signalTestStatus={signalTestStatus}
                onRunSignalTest={runSignalTest}
              />
            )}

            {activeTab === "trades" && (
              <TradesTab
                activeTrades={activeTrades}
                completedTrades={completedTrades}
                currentPrices={symbols.reduce((acc, s) => ({ ...acc, [s.symbol]: s.price }), {} as Record<string, number>)}
                onCloseTrade={handleCloseTrade}
                onDeleteTrade={handleDeleteTrade}
                onUpdateTradeReg={handleUpdateTradeReg}
                onUpdateTradeFields={handleUpdateTradeFields}
                onUpdateTradeTpSl={handleUpdateTradeTpSl}
                onForceTriggerTrade={handleForceTriggerTrade}
                onViewSymbol={handleViewSymbol}
                onDeleteCompletedTrade={handleDeleteCompletedTrade}
              />
            )}

            {activeTab === "risk" && (
              <RiskTab
                settings={riskSettings}
                onSaveSettings={(newSettings) => {
                  setRiskSettings(newSettings);
                  triggerToast("تنظیمات ریسک سیستم با موفقیت بروزرسانی شد.", "success");
                }}
              />
            )}

            {activeTab === "stats" && (
              <StatsTab
                completedTrades={completedTrades}
                accountBalance={riskSettings.accountBalance}
              />
            )}

            {activeTab === "system" && (
              <SystemTab 
                symbols={symbols}
                onRemoveSymbol={handleRemoveSymbol}
                scanInterval={scanInterval}
                onUpdateScanInterval={(mins) => {
                  setScanInterval(mins);
                  triggerToast(`فرکانس اسکن خودکار به ${mins} دقیقه تغییر یافت.`, "success");
                }}
                candleTimeframe={candleTimeframe}
                onUpdateCandleTimeframe={(tf) => {
                  handleUpdateCandleTimeframe(tf);
                  triggerToast(`تایم‌فریم استخراج ۱۵۰ کندل به ${tf === "1m" ? "۱ دقیقه" : "۵ دقیقه"} تغییر یافت. در حال بارگذاری مجدد کندل‌ها...`, "success");
                }}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* ARCHITECTURAL STATUS FOOTER */}
      <footer className="border-t border-white/10 bg-[#0f0f0f] px-6 py-4 flex flex-col md:flex-row items-center justify-between text-xs text-slate-500 font-mono">
        <div className="flex items-center space-x-2 space-x-reverse justify-end w-full md:w-auto mb-2 md:mb-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
          <span className="font-sans">پروکسی محلی Express و ماژول شبیه‌ساز هوشمند متصل است.</span>
        </div>
        <div className="font-sans text-center md:text-right">
          <span>توسعه یافته طبق اصول ریاضی رگرسیون DSP و مدیریت پورتفولیو Kelly Criterion</span>
        </div>
      </footer>
    </div>
  );
}
