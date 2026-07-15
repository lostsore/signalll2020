import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dns from "dns";
import https from "https";
import { calculateDSPRegression } from "./src/utils/tradingLogic";
import { runMasterSignals, MasterSignalHit } from "./src/utils/masterSignalsEngine";
import { Candle } from "./src/types";
import fs from "fs";

// ⭐ Shared candle fetch+parse helper - factored out of three near-duplicate
// copies of this exact logic (Telegram menu, backup scanner, TP/SL check).
// Fetches `limit` candles for `symbol`/`interval` from Bitunix and returns
// them in the codebase's standard order (index 0 = NEWEST), or null if the
// fetch failed / returned too few candles. Handles both of Bitunix's
// possible candle shapes (array-of-arrays or array-of-objects).
async function fetchBitunixCandles(symbol: string, interval: string, limit: number): Promise<Candle[] | null> {
  try {
    const url = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    const res = await fetchWithRetry(url, {});
    const json = await res.json();
    if (json.code !== 0 || !Array.isArray(json.data) || json.data.length < limit) return null;

    const mapped: Candle[] = json.data.map((item: any) => {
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

    if (mapped.length < limit) return null;
    // normalize to index-0-is-newest (codebase convention)
    if (mapped.length > 1 && mapped[0].time < mapped[mapped.length - 1].time) {
      mapped.reverse();
    }
    return mapped;
  } catch {
    return null;
  }
}

// ============================================================
// ⭐ FIX (proximityRatio never applied server-side)
// ============================================================
// Previously every calculateDSPRegression(...) call in this file passed a
// hardcoded `1.5` as the fixed absolute proximityThreshold, so every "near"
// decision here (used in Telegram status text) came from THAT fixed 1.5%
// number - completely ignoring syncedState.proximityRatio, even though the
// client POSTs it to /api/sync-state specifically so both sides agree.
//
// A fixed 1.5% threshold behaves very differently depending on how wide
// the channel is (which itself depends on the candle timeframe: 1m
// candles over a 150-bar window produce a much narrower/tighter channel
// than 5m candles over the same 150 bars). That mismatch is exactly why
// the "near line" condition looked inconsistent between the two
// timeframes.
//
// FIX: calculateDSPRegression() now takes proximityRatio directly (see
// tradingLogic.ts) and computes reg.isNear/isLowerNear proportionally to
// channelWidthPercent internally. Every call below passes
// syncedState.proximityRatio straight through, so there is exactly ONE
// place in the entire app (client + server) where "near" is computed -
// no separate fixed-percent threshold left anywhere.
//
// NOTE: this does NOT change which symbols enter the watchlist - that
// gate is 100% client-side (App.tsx) and was already correct. This only
// fixes the server's OWN near/far judgement so it matches the client.

// Force IPv4 first to avoid slow localhost resolution issues
dns.setDefaultResultOrder("ipv4first");

const app = express();
const PORT = 3000;

// ============================================================
// ⭐ SSL Agent با اعتبارسنجی غیرفعال (مثل پایتون)
// ============================================================
const httpsAgent = new https.Agent({
  rejectUnauthorized: false,
});

app.use(express.json());

// ============================================================
// ⭐ تابع Retry با Exponential Backoff (مثل پایتون)
// ============================================================
async function fetchWithRetry(
  url: string,
  options: any,
  maxRetries: number = 5
): Promise<Response> {
  let lastError: any;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`📡 Attempt ${attempt}/${maxRetries} for ${url.substring(0, 80)}...`);

      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(60000), // 60 seconds like Python
        agent: httpsAgent,
      });

      return response;
    } catch (error: any) {
      lastError = error;
      console.log(`⏳ Retry ${attempt}/${maxRetries} failed: ${error.message}`);

      if (attempt < maxRetries) {
        // Exponential backoff: 2, 4, 8, 16, 32 seconds (max 30s)
        const delay = Math.min(30000, Math.pow(2, attempt) * 1000);
        console.log(`⏳ Waiting ${delay/1000}s before next retry...`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError;
}

// ============================================================
// Telegram Live Integration & State Sync Store
// ============================================================
let telegramToken = process.env.TELEGRAM_TOKEN || "";
let telegramChatId = process.env.CHAT_ID || "";
let lastUpdateId = 0;
let isPolling = false;
let currentPollingSessionId = 0;

let syncedState = {
  symbols: [] as any[],
  activeTrades: [] as any[],
  completedTrades: [] as any[],
  accountBalance: 12450.00,
  stats: {
    winRate: 0,
    totalTrades: 0,
    wins: 0,
    losses: 0,
  },
  telegramConfig: {
    token: "",
    chatId: "",
  },
  sentAlerts: {} as Record<string, number>,
  // Dedup guard: trade.id -> timestamp it was notified about being CLOSED.
  // Both the client (App.tsx "Unified trade evaluator") and this server
  // (checkActiveTradesServerSide, every 15s) independently watch live prices
  // and can detect the same TP/SL hit within the same few seconds. Whichever
  // side gets here first "claims" the notification; the other side sees the
  // id already present and skips sending its own duplicate Telegram message.
  notifiedCloseIds: {} as Record<string, number>,
  // Filter thresholds synced from the client so the server-side scanner uses
  // the SAME filter logic as the client. Defaults match the client defaults
  // (minChannelWidth = 3.5%, proximityRatio = 0.25). The client POSTs its
  // current values to /api/sync-state on every change, keeping both sides
  // in sync. Without this, the server would alert on symbols the client
  // wouldn't even display (e.g. narrow channels the user filtered out).
  minChannelWidth: 3.5,
  proximityRatio: 0.25,
  // FIX: the server used to hardcode "5m" everywhere (Telegram /add /menu
  // info, backup scanner) regardless of what the panel was actually set to.
  // Now synced from the client just like minChannelWidth/proximityRatio.
  candleTimeframe: "5m" as "1m" | "5m",
  // ⭐ FIX: needed so the server-side scanner can independently apply the
  // same grace-period retention and cooldown-exclusion logic as the client,
  // keeping the canonical watchlist (syncedState.symbols) accurate even if
  // the browser tab running the panel is closed, asleep, or throttled for
  // hours. See runServerSideScanner below.
  retentionHours: 3,
  cooldowns: {} as Record<string, number>,
  // ⭐ MASTER SIGNALS: fully gates the auto-signal scanner below. Defaults
  // to false/off - synced from the panel's toggle switch.
  masterSignalsEnabled: false,
  // Dedup key format: `${symbol}_${side}_${kind}_${candleTime}` -> timestamp
  // sent. Prevents re-alerting/re-trading on the exact same candle across
  // multiple scan cycles (the scanner runs every ~60s, same as 1m candles).
  sentSignalAlerts: {} as Record<string, number>,
  // ⭐ TEST COLUMN: last-signal diagnostics per qualified symbol, updated
  // every runMasterSignalsScanner cycle REGARDLESS of masterSignalsEnabled
  // - so the user can verify detection is correct before actually turning
  // on auto-trading/alerts.
  signalDiagnostics: {} as Record<string, {
    symbol: string;
    lastKind: string | null;
    lastSide: string | null;
    barsAgo: number | null;
    totalHitsIn150: number;
    candleCount1m: number;
    candleCount5m: number;
    updatedAt: number;
    error: string | null;
  }>
};

const STATE_FILE_PATH = path.join(process.cwd(), "synced_state.json");

function loadStateFromFile() {
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const data = fs.readFileSync(STATE_FILE_PATH, "utf-8");
      const parsed = JSON.parse(data);
      if (parsed) {
        if (Array.isArray(parsed.symbols)) syncedState.symbols = parsed.symbols;
        if (Array.isArray(parsed.activeTrades)) syncedState.activeTrades = parsed.activeTrades;
        if (Array.isArray(parsed.completedTrades)) syncedState.completedTrades = parsed.completedTrades;
        if (parsed.stats) syncedState.stats = parsed.stats;
        if (parsed.accountBalance !== undefined) syncedState.accountBalance = Number(parsed.accountBalance);
        if (parsed.sentAlerts) {
          syncedState.sentAlerts = parsed.sentAlerts;
        } else {
          syncedState.sentAlerts = {};
        }
        if (parsed.telegramConfig) {
          syncedState.telegramConfig = parsed.telegramConfig;
          if (parsed.telegramConfig.token && !telegramToken) {
            telegramToken = parsed.telegramConfig.token;
          }
          if (parsed.telegramConfig.chatId && !telegramChatId) {
            telegramChatId = parsed.telegramConfig.chatId;
          }
        }
        // Restore synced filter thresholds (or keep defaults if not in file)
        if (typeof parsed.minChannelWidth === "number") {
          syncedState.minChannelWidth = parsed.minChannelWidth;
        }
        if (typeof parsed.proximityRatio === "number") {
          syncedState.proximityRatio = parsed.proximityRatio;
        }
        if (parsed.candleTimeframe === "1m" || parsed.candleTimeframe === "5m") {
          syncedState.candleTimeframe = parsed.candleTimeframe;
        }
        if (typeof parsed.retentionHours === "number") {
          syncedState.retentionHours = Math.min(12, Math.max(1, parsed.retentionHours));
        }
        if (parsed.cooldowns && typeof parsed.cooldowns === "object") {
          syncedState.cooldowns = parsed.cooldowns;
        }
        if (typeof parsed.masterSignalsEnabled === "boolean") {
          syncedState.masterSignalsEnabled = parsed.masterSignalsEnabled;
        }
        if (parsed.sentSignalAlerts && typeof parsed.sentSignalAlerts === "object") {
          syncedState.sentSignalAlerts = parsed.sentSignalAlerts;
        }
        console.log("💾 Synced state loaded successfully from file!");
      }
    }
  } catch (error: any) {
    console.error("❌ Failed to load synced state from file:", error.message);
  }
}

function saveStateToFile() {
  try {
    fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(syncedState, null, 2), "utf-8");
  } catch (error: any) {
    console.error("❌ Failed to save synced state to file:", error.message);
  }
}

let pendingCommands: any[] = [];

// ============================================================
// Telegram Functions
// ============================================================
async function deleteTelegramWebhook(token: string) {
  if (!token) return;
  try {
    const url = `https://api.telegram.org/bot${token}/deleteWebhook?drop_pending_updates=true`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const res = await response.json();
    console.log("🤖 Telegram deleteWebhook response:", res);
  } catch (error: any) {
    console.error("❌ Failed to delete Telegram webhook:", error.message);
  }
}

async function registerTelegramCommands(token: string) {
  if (!token) return;
  try {
    const url = `https://api.telegram.org/bot${token}/setMyCommands`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        commands: [
          { command: "start", description: "شروع ربات و نمایش راهنما" },
          { command: "list", description: "اسکن پامپ و بروزرسانی نمادها" },
          { command: "symbols", description: "لیست نمادهای تحت پایش پنل" },
          { command: "add", description: "افزودن دستی نماد به لیست پایش" },
          { command: "remove", description: "حذف نماد از لیست پایش" },
          { command: "clear", description: "پاکسازی کامل لیست پایش" },
          { command: "trades", description: "نمایش معامله‌های باز فعلی" },
          { command: "close", description: "بستن دستی معامله فعال" },
          { command: "quicktrade", description: "ورود به معامله سریع لانگ/شورت" },
          { command: "stats", description: "گزارش و آمار عملکرد کل سیستم" },
          { command: "menu", description: "دریافت منوی معاملاتی تعاملی نماد" },
          { command: "excel", description: "دریافت فایل اکسل سوابق معاملات" },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
    const res = await response.json();
    console.log("Telegram commands registration response:", res);
  } catch (error: any) {
    console.error("Failed to register Telegram commands:", error.message);
  }
}

async function sendTelegramExcelReport(chatId: number, completedTrades: any[], stats: any) {
  if (!telegramToken) return;
  try {
    if (!completedTrades || completedTrades.length === 0) {
      await fetch(`https://api.telegram.org/bot${telegramToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: "📭 <b>تاریخچه معاملات خالی است!</b> هنوز معامله بسته‌شده‌ای جهت خروجی گرفتن ثبت نشده است.",
          parse_mode: "HTML",
        }),
      });
      return;
    }

    // Generate Excel-compatible CSV string with UTF-8 BOM
    let csv = "\ufeff";
    csv +=
      "ردیف,نماد,جهت معامله,نوع سیگنال,قیمت ورود,قیمت خروج,سود/زیان %,وضعیت,تاریخ ورود,ساعت ورود,روز هفته\n";
    completedTrades.forEach((t, index) => {
      const row = [
        index + 1,
        t.symbol ? `${t.symbol}.P` : "",
        t.tradeType === "long" ? "LONG" : "SHORT",
        t.candleType === "signal"
          ? "سیگنال"
          : t.candleType === "break"
          ? "بریک"
          : "اوردربلاک",
        t.entryPrice || 0,
        t.exitPrice || 0,
        t.profitPercent ? t.profitPercent.toFixed(2) : "0.00",
        t.status || "",
        t.entryDate || "",
        t.entryTime || "",
        t.dayOfWeek || "",
      ];
      csv += row.map((val) => `"${String(val).replace(/"/g, '""')}"`).join(",") + "\n";
    });

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const formData = new FormData();
    formData.append("chat_id", String(chatId));
    formData.append("document", blob, "trades_history_report.csv");
    formData.append(
      "caption",
      "📊 <b>گزارش اکسل سوابق معاملات سیستم DSP + GHS</b>\n\n" +
        `▪️ کل معاملات بسته‌شده: <code>${stats.totalTrades || 0}</code>\n` +
        `▪️ معاملات برنده (WIN): <code>${stats.wins || 0}</code>\n` +
        `▪️ معاملات بازنده (LOSS): <code>${stats.losses || 0}</code>\n` +
        `▪️ نسبت برد سیستم: <code>${(stats.winRate || 0).toFixed(1)}%</code>\n\n` +
        `📥 فایل پیوست را دانلود کرده و در اکسل یا Google Sheets باز کنید.`
    );

    const response = await fetch(`https://api.telegram.org/bot${telegramToken}/sendDocument`, {
      method: "POST",
      body: formData,
    });

    if (!response.ok) {
      const resJson = await response.json().catch(() => ({}));
      console.error("Failed to send telegram excel report document:", resJson);
    }
  } catch (err: any) {
    console.error("Error in sending Telegram excel report:", err.message);
  }
}

async function sendTelegramMessageDirect(chatId: string | number, text: string, reply_markup?: any) {
  if (!telegramToken) return;
  try {
    const defaultKeyboard = {
      keyboard: [
        [{ text: "/list" }, { text: "/symbols" }],
        [{ text: "/trades" }, { text: "/stats" }],
        [{ text: "/excel" }, { text: "/clear" }],
      ],
      resize_keyboard: true,
      one_time_keyboard: false,
    };

    await fetch(`https://api.telegram.org/bot${telegramToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        reply_markup: reply_markup !== undefined ? reply_markup : defaultKeyboard,
      }),
    });
  } catch (err: any) {
    console.error("Failed to send message directly:", err.message);
  }
}

async function sendTelegramTradeMenuDirect(
  chatId: number | string,
  symbol: string,
  side: string = "long",
  setupType: string = "signal",
  messageIdToEdit?: number
) {
  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  if (!token) {
    console.warn("Telegram token not set, cannot send trade menu direct.");
    return;
  }

  try {
    const url = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${symbol}&interval=${syncedState.candleTimeframe}&limit=150`;
    let response = await fetchWithRetry(url, { headers: { "Content-Type": "application/json" } });
    if (!response.ok) throw new Error(`Bitunix API HTTP ${response.status}`);
    let json = await response.json();

    // Bitunix rate-limit (code 10006 "request too frequently") is transient -
    // wait a moment and try one more time before giving up and alerting on Telegram.
    if (json.code === 10006) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      response = await fetchWithRetry(url, { headers: { "Content-Type": "application/json" } });
      if (!response.ok) throw new Error(`Bitunix API HTTP ${response.status}`);
      json = await response.json();
    }

    // Bitunix always returns HTTP 200 even for logical errors (invalid symbol,
    // not listed on futures, etc.) - the real reason lives in json.code/json.msg,
    // exactly like every other endpoint in this file checks. Previously this was
    // never checked here, so the exchange's actual error text (e.g. "Symbol not
    // exist") was silently discarded and replaced with a generic message.
    if (json.code !== undefined && json.code !== 0) {
      throw new Error(`Bitunix error ${json.code}: ${json.msg || "unknown"}`);
    }
    if (!json.data || json.data.length === 0) {
      throw new Error("Bitunix returned an empty candle set (symbol likely not listed on Futures, or not enough trading history yet).");
    }

    const candles: Candle[] = json.data.map((c: any) => ({
      time: Number(c[0] || c.time),
      open: Number(c[1] || c.open),
      high: Number(c[2] || c.high),
      low: Number(c[3] || c.low),
      close: Number(c[4] || c.close),
      volume: Number(c[5] || c.volume || 0),
    }));

    if (candles.length > 1 && candles[0].time < candles[candles.length - 1].time) {
      candles.reverse();
    }

    // syncedState.proximityRatio is passed straight into calculateDSPRegression -
    // reg.isNear/isLowerNear below are already computed proportionally to
    // channel width (effectiveProximityPercent = proximityRatio × channelWidthPercent).
    // There is no separate fixed-percent threshold left anywhere in the app.
    const reg = calculateDSPRegression(candles, 150, 2.0, syncedState.proximityRatio, syncedState.minChannelWidth);
    const currentPrice = candles[0]?.close || 0;
    const upperLineVal = reg ? reg.upperLine : currentPrice * 1.02;
    const lowerLineVal = reg ? reg.lowerLine : currentPrice * 0.98;
    const distancePercent = reg 
      ? ((Math.abs(currentPrice - reg.upperLine) / reg.upperLine) * 100)
      : 0;

    let statusStr = "📈 داخل کانال (خنثی)";
    if (reg?.isCrossed) {
      statusStr = "⚡ برخورد و کراس سقف (Crossed/Touched)";
    } else if (reg?.isLowerCrossed) {
      statusStr = "📉 شکست حمایت کف کانال";
    } else if (reg?.isNear) {
      statusStr = "⏰ بسیار نزدیک به سقف (آلارم پامپ)";
    } else if (reg?.isLowerNear) {
      statusStr = "🟢 نزدیک کف کانال (آماده بازگشت)";
    }

    const tv_link = `https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX%3A${symbol}.P`;

    const text = `🚀 <b>اطلاعات نماد ${symbol}</b>\n\n` +
      `▪️ <b>نماد:</b> <code>${symbol}.P</code>\n` +
      `▪️ <b>قیمت فعلی:</b> <code>$${currentPrice}</code>\n` +
      `▪️ <b>وضعیت کانال:</b> <code>${statusStr}</code>\n` +
      `▪️ <b>خط بالا (Upper):</b> <code>$${upperLineVal.toFixed(6)}</code>\n` +
      `▪️ <b>خط پایین (Lower):</b> <code>$${lowerLineVal.toFixed(6)}</code>\n` +
      `▪️ <b>فاصله از خط بالا:</b> <code>${distancePercent.toFixed(2)}%</code>\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🔗 <b>نمودار تریدینگ‌ویو:</b> <a href="${tv_link}">مشاهده در TradingView</a>\n\n` +
      `📥 <b>دستورات معامله سریع (برای کپی لمس کنید):</b>\n\n` +
      `📈 معامله خرید (Long):\n<code>/quicktrade ${symbol} long ob up</code>\n\n` +
      `📉 معامله فروش (Short):\n<code>/quicktrade ${symbol} short ob down</code>`;

    if (messageIdToEdit) {
      const url = `https://api.telegram.org/bot${token}/editMessageText`;
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageIdToEdit,
          text,
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [] },
        }),
      });
    } else {
      await sendTelegramMessageDirect(chatId, text, { inline_keyboard: [] });
    }
  } catch (error: any) {
    console.error(`❌ Failed to send/edit trade menu directly for ${symbol}:`, error.message);
    await sendTelegramMessageDirect(
      chatId,
      `⚠️ <b>خطا در لود اطلاعات نماد <code>${symbol}</code></b>\n\n` +
      `امکان بارگذاری اطلاعات رگرسیون وجود ندارد.\n` +
      `▪️ <b>دلیل فنی:</b> <code>${(error.message || "نامشخص").slice(0, 200)}</code>\n\n` +
      `اگر پیام بالا اشاره به «Symbol not exist» یا داده‌ی خالی دارد، این نماد احتمالاً در بازار فیوچرز بایتونیکس لیست نشده (حتی اگر در بازار اسپات موجود باشد). در غیر این صورت ممکن است مشکل موقت شبکه/صرافی باشد؛ چند دقیقه دیگر دوباره امتحان کنید.`
    );
  }
}

async function handleTelegramMessage(message: any) {
  const text = (message.text || "").trim();
  const chatId = message.chat.id;
  const lowerText = text.toLowerCase();

  const reply = async (replyText: string, customMarkup?: any) => {
    await sendTelegramMessageDirect(chatId, replyText, customMarkup);
  };

  // Standardize the text
  let commandText = lowerText;
  if (commandText.includes("اسکن پامپ")) commandText = "/list";
  else if (commandText.includes("نمادهای فعال")) commandText = "/symbols";
  else if (commandText.includes("معاملات باز")) commandText = "/trades";
  else if (commandText.includes("آمار سیستم")) commandText = "/stats";
  else if (commandText.includes("گزارش اکسل")) commandText = "/excel";
  else if (commandText.includes("پاکسازی لیست")) commandText = "/clear";

  if (commandText === "/start") {
    const welcome =
      `<b>📌 پلتفرم معاملاتی زنده DSP + GHS فعال شد!</b>\n\n` +
      `شناسه چت شما: <code>${chatId}</code>\n\n` +
      `<b>🔹 دستورات سریع (برای اجرا روی آن‌ها ضربه بزنید):</b>\n` +
      `▪️ /list - اجرای اسکنر پامپ و افزودن نمادها\n` +
      `▪️ /symbols - لیست نمادهای تحت پایش پنل\n` +
      `▪️ /trades - لیست معاملات باز فعلی\n` +
      `▪️ /stats - گزارش و آمار عملکرد کل سیستم\n` +
      `▪️ /excel - دریافت گزارش تفصیلی به صورت فایل اکسل\n` +
      `▪️ /clear - پاک کردن کل لیست نمادهای پایش\n\n` +
      `<b>🔸 دستورات پارامتری (کپی کرده و جایگزین کنید):</b>\n` +
      `▪️ <code>/menu SYMBOL</code> - دریافت اطلاعات نماد و لینک تحلیل (مثال: <code>/menu BTCUSDT</code>)\n` +
      `▪️ <code>/add SYMBOL</code> - افزودن دستی نماد (مثال: <code>/add BTCUSDT</code>)\n` +
      `▪️ <code>/remove SYMBOL</code> - حذف نماد (مثال: <code>/remove BTCUSDT</code>)\n` +
      `▪️ <code>/close SYMBOL</code> - بستن دستی معامله فعال (مثال: <code>/close BTCUSDT</code>)\n` +
      `▪️ <code>/quicktrade SYMBOL direction</code> - معامله سریع (مثال: <code>/quicktrade BTCUSDT long</code>)\n\n` +
      `🤖 <i>لطفاً شناسه چت خود را در بخش تنظیمات سیستم پنل کاربری وارد کرده و دکمه ذخیره را بزنید تا نوتیفیکیشن‌های خودکار ارسال شوند.</i>`;
    await reply(welcome);
    return;
  }

  if (commandText === "/list") {
    pendingCommands.push({ action: "list" });
    await reply("🔄 <b>دستور اسکن پامپ به پنل ارسال شد.</b> تا لحظاتی دیگر قیمت‌ها اسکن شده و نمادهای مناسب به پایش اضافه می‌شوند.");
  } else if (commandText === "/symbols") {
    if (!syncedState.symbols || syncedState.symbols.length === 0) {
      await reply("📭 <b>هیچ نمادی در لیست پایش پنل وجود ندارد.</b>");
    } else {
      const symList = syncedState.symbols.map((s: any) => `<code>${s.symbol}.P</code>`).join("\n");
      await reply(
        `📊 <b>لیست نمادهای تحت پایش (${syncedState.symbols.length} عدد):</b>\n\n${symList}\n\n💡 برای حذف سریع: <code>/remove SYMBOL</code>`
      );
    }
  } else if (commandText === "/add") {
    await reply(
      "❌ <b>قالب نامعتبر!</b> لطفاً نام نماد را هم بنویسید.\nمثال: <code>/add BTCUSDT</code>"
    );
  } else if (commandText.startsWith("/add ")) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await reply("❌ <b>قالب نامعتبر!</b> مثال: <code>/add BTCUSDT</code>");
      return;
    }
    const sym = parts[1].toUpperCase().replace(".P", "");
    pendingCommands.push({ action: "add", symbol: sym });
    await reply(`⏳ <b>دستور افزودن نماد <code>${sym}</code> به پنل ارسال شد — در حال بررسی شرط پهنای کانال...</b>\n\nمنوی زیر صرفاً اطلاعات فعلی رگرسیون است. نتیجه‌ی نهایی (قبول یا رد) در پیام بعدی ارسال می‌شود.`);
    await sendTelegramTradeMenuDirect(chatId, sym, "long", "signal");
  } else if (commandText === "/remove") {
    await reply(
      "❌ <b>قالب نامعتبر!</b> لطفاً نام نماد جهت حذف را بنویسید.\nمثال: <code>/remove BTCUSDT</code>"
    );
  } else if (commandText.startsWith("/remove ")) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await reply("❌ <b>قالب نامعتبر!</b> مثال: <code>/remove BTCUSDT</code>");
      return;
    }
    const sym = parts[1].toUpperCase().replace(".P", "");
    pendingCommands.push({ action: "remove", symbol: sym });
    await reply(`🗑️ <b>دستور حذف نماد <code>${sym}</code> و شروع دوره خنک‌کاری به پنل فرستاده شد.</b>`);
  } else if (commandText === "/clear") {
    pendingCommands.push({ action: "clear" });
    await reply("🗑️ <b>دستور پاک‌سازی کل نمادهای لیست پایش صادر شد.</b>");
  } else if (commandText === "/trades") {
    if (!syncedState.activeTrades || syncedState.activeTrades.length === 0) {
      await reply("📭 <b>هیچ معامله باز و فعالی در سیستم ثبت نشده است.</b>");
    } else {
      let msg = "📊 <b>معاملات باز فعلی در پنل:</b>\n\n";
      syncedState.activeTrades.forEach((t: any) => {
        const pType = t.tradeType === "long" ? "📈 LONG" : "📉 SHORT";
        const cType =
          t.candleType === "signal"
            ? "سیگنال"
            : t.candleType === "break"
            ? "بریک"
            : "اوردربلاک";
        msg += `▪️ <code>${t.symbol}.P</code> | <b>${pType}</b> | ورود: <code>$${t.entryPrice}</code> | حد سود: <code>${t.tpPercent}%</code> | (${cType})\n`;
      });
      msg += `\n💡 برای بستن دستی: <code>/close SYMBOL</code>`;
      await reply(msg);
    }
  } else if (commandText === "/close") {
    await reply(
      "❌ <b>قالب نامعتبر!</b> لطفاً نام نماد جهت بستن معامله را بنویسید.\nمثال: <code>/close BTCUSDT</code>"
    );
  } else if (commandText.startsWith("/close ")) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await reply("❌ <b>قالب نامعتبر!</b> مثال: <code>/close BTCUSDT</code>");
      return;
    }
    const sym = parts[1].toUpperCase().replace(".P", "");
    pendingCommands.push({ action: "close", symbol: sym });
    await reply(`🔴 <b>دستور بستن و تسویه معامله <code>${sym}</code> صادر و به پنل فرستاده شد.</b>`);
  } else if (commandText === "/quicktrade") {
    await reply(
      "❌ <b>قالب نامعتبر!</b>\n" +
      "قالب صحیح دستور:\n" +
      "<code>/quicktrade SYMBOL SIDE SETUP_TYPE DIRECTION</code>\n\n" +
      "💡 <b>پارامترها:</b>\n" +
      "▫️ <b>SYMBOL:</b> نام نماد (مثال: BTCUSDT)\n" +
      "▫️ <b>SIDE:</b> جهت معامله (<code>long</code> یا <code>short</code>)\n" +
      "▫️ <b>SETUP_TYPE:</b> نوع سیگنال (<code>s</code> یا <code>signal</code> برای معمولی، <code>b</code> یا <code>break</code> برای شکست کانال، <code>ob</code> برای اوردربلاک)\n" +
      "▫️ <b>DIRECTION:</b> روند رگرسیون (<code>up</code> برای صعودی، <code>down</code> برای نزولی)\n\n" +
      "📝 <b>مثال:</b>\n" +
      "<code>/quicktrade ETHUSDT long ob up</code>"
    );
  } else if (commandText.startsWith("/quicktrade ")) {
    const parts = text.split(/\s+/);
    if (parts.length < 3) {
      await reply(
        "❌ <b>قالب نامعتبر!</b> حداقل باید نماد و جهت معامله را مشخص کنید.\n" +
        "مثال: <code>/quicktrade ETHUSDT long ob up</code>"
      );
      return;
    }
    const sym = parts[1].toUpperCase().replace(".P", "");
    
    // Parse Side (long/short, or l/s)
    let side = parts[2].toLowerCase();
    if (side === "l" || side === "long") {
      side = "long";
    } else if (side === "s" || side === "short") {
      side = "short";
    } else {
      await reply("❌ جهت معامله باید <code>long</code> یا <code>short</code> باشد.");
      return;
    }

    // Parse Setup Type (s/signal, b/break, ob)
    let setupType = "signal";
    if (parts[3]) {
      const rawSetup = parts[3].toLowerCase();
      if (rawSetup === "s" || rawSetup === "signal") {
        setupType = "signal";
      } else if (rawSetup === "b" || rawSetup === "break") {
        setupType = "break";
      } else if (rawSetup === "ob" || rawSetup === "orderblock") {
        setupType = "ob";
      } else {
        await reply("❌ نوع سیگنال باید یکی از موارد <code>signal</code> (یا s)، <code>break</code> (یا b) یا <code>ob</code> باشد.");
        return;
      }
    }

    // Parse Direction (up, down)
    let direction = "up";
    if (parts[4]) {
      const rawDir = parts[4].toLowerCase();
      if (rawDir === "up" || rawDir === "u") {
        direction = "up";
      } else if (rawDir === "down" || rawDir === "d" || rawDir === "dn") {
        direction = "down";
      } else {
        await reply("❌ روند رگرسیون باید <code>up</code> یا <code>down</code> باشد.");
        return;
      }
    }

    pendingCommands.push({ 
      action: "quicktrade", 
      symbol: sym, 
      tradeType: side, 
      setupType, 
      direction 
    });

    const typeLabel =
      setupType === "signal"
        ? "سیگنال معمولی"
        : setupType === "break"
        ? "بریک کانال"
        : "اوردربلاک";
    const dirLabel = direction === "up" ? "صعودی (Up)" : "نزولی (Down)";

    await reply(
      `⚡ <b>دستور ورود به معامله سریع <code>${side.toUpperCase()}</code> به پنل ارسال شد — در حال بررسی شرط پهنای کانال...</b>\n\n` +
      `▪️ <b>نماد:</b> <code>${sym}</code>\n` +
      `▪️ <b>نوع سیگنال:</b> <code>${typeLabel}</code>\n` +
      `▪️ <b>روند رگرسیون:</b> <code>${dirLabel}</code>\n\n` +
      `نتیجه‌ی نهایی (باز شدن یا رد معامله) در پیام بعدی ارسال می‌شود.`
    );
  } else if (commandText === "/stats") {
    const stats = syncedState.stats;
    const msg =
      `📊 <b>آمار کلی سیستم معاملاتی DSP + GHS</b>\n\n` +
      `▪️ <b>تعداد نمادهای فعال تحت پایش:</b> <code>${
        syncedState.symbols ? syncedState.symbols.length : 0
      }</code>\n` +
      `▪️ <b>تعداد معاملات باز فعلی:</b> <code>${
        syncedState.activeTrades ? syncedState.activeTrades.length : 0
      }</code>\n` +
      `▪️ <b>کل معاملات بسته‌شده:</b> <code>${stats.totalTrades || 0}</code>\n` +
      `▪️ <b>معاملات با سود (WIN):</b> <code>${stats.wins || 0}</code>\n` +
      `▪️ <b>معاملات با زیان (LOSS):</b> <code>${stats.losses || 0}</code>\n` +
      `▪️ <b>نسبت برد سیستم (Win Rate):</b> <code>${(stats.winRate || 0).toFixed(1)}%</code>\n\n` +
      `⏰ <i>بروزرسانی شده بر اساس وضعیت لحظه‌ای پنل کاربری</i>`;
    await reply(msg);
  } else if (commandText === "/excel") {
    await sendTelegramExcelReport(chatId, syncedState.completedTrades, syncedState.stats);
  } else if (commandText === "/menu") {
    await reply(
      "❌ <b>قالب نامعتبر!</b> لطفاً نام نماد جهت دریافت اطلاعات و لینک تحلیل را بنویسید.\nمثال: <code>/menu BTCUSDT</code>"
    );
  } else if (commandText.startsWith("/menu ")) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await reply("❌ <b>قالب نامعتبر!</b> مثال: <code>/menu BTCUSDT</code>");
      return;
    }
    const sym = parts[1].toUpperCase().replace(".P", "");
    await reply(`⏳ <b>در حال محاسبه کانال و دریافت اطلاعات نماد <code>${sym}</code>...</b>`);
    await sendTelegramTradeMenuDirect(chatId, sym, "long", "signal");
  } else {
    await reply(
      "⚠️ <b>دستور نامعتبر!</b> برای دریافت منوی راهنما و دستورات معتبر، عبارت <code>/start</code> را بنویسید."
    );
  }
}

async function handleTelegramCallbackQuery(callbackQuery: any) {
  const chatId = callbackQuery.message?.chat?.id;
  const data = callbackQuery.data || "";
  const queryId = callbackQuery.id;

  console.log(`🔔 [Telegram Bot] callback_query دریافت شد: ID=${queryId} | ChatID=${chatId} | Data="${data}"`);

  // 1. Answer callback query immediately to stop loading spinner on Telegram button
  if (telegramToken && queryId) {
    try {
      console.log(`⚡ [Telegram Bot] پاسخ‌دهی به callback_query با شناسه ${queryId}...`);
      const answerRes = await fetch(`https://api.telegram.org/bot${telegramToken}/answerCallbackQuery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_query_id: queryId, text: "عملیات پذیرفته شد" }),
      });
      const answerJson = await answerRes.json();
      console.log(`✅ [Telegram Bot] پاسخ answerCallbackQuery:`, answerJson);
    } catch (e: any) {
      console.error(`❌ [Telegram Bot] خطا در پاسخ‌دهی به callback_query:`, e.message);
    }
  }

  if (!chatId) {
    console.warn("⚠️ [Telegram Bot] چت‌آیدی در callback_query یافت نشد!");
    return;
  }

  // 2. Handle callback actions
  if (data.startsWith("quicktrade:")) {
    const parts = data.split(":");
    const sym = parts[1];
    const side = parts[2] || "long";
    const setupType = parts[3] || "signal";
    console.log(`📊 [Telegram Bot] اکشن معامله سریع: Symbol=${sym} | Side=${side} | Setup=${setupType}`);
    
    pendingCommands.push({ action: "quicktrade", symbol: sym, tradeType: side, setupType });

    const typeLabel =
      setupType === "signal"
        ? "سیگنال معمولی"
        : setupType === "break"
        ? "بریک کانال"
        : "اوردربلاک";
    await sendTelegramMessageDirect(
      chatId,
      `⚡ <b>دستور ورود به معامله سریع <code>${side.toUpperCase()}</code> (${typeLabel}) برای نماد <code>${sym}</code> صادر شد.</b>`
    );
  } else if (data.startsWith("menu_state:")) {
    const parts = data.split(":");
    const sym = parts[1];
    const side = parts[2] || "long";
    const setupType = parts[3] || "signal";
    console.log(`🔄 [Telegram Bot] بروزرسانی حالت منو: Symbol=${sym} | Side=${side} | Setup=${setupType}`);

    await sendTelegramTradeMenuDirect(chatId, sym, side, setupType, callbackQuery.message.message_id);
  } else if (data === "menu:scan") {
    console.log(`🔍 [Telegram Bot] اکشن اسکن پامپ`);
    pendingCommands.push({ action: "list" });
    await sendTelegramMessageDirect(
      chatId,
      "🔄 <b>دستور اسکن پامپ به پنل ارسال شد.</b> تا لحظاتی دیگر قیمت‌ها اسکن شده و نمادهای مناسب به پایش اضافه می‌شوند."
    );
  } else if (data === "menu:trades") {
    console.log(`💼 [Telegram Bot] اکشن لیست معاملات فعال`);
    if (!syncedState.activeTrades || syncedState.activeTrades.length === 0) {
      await sendTelegramMessageDirect(chatId, "📭 <b>هیچ معامله باز و فعالی در سیستم ثبت نشده است.</b>");
    } else {
      let msg = "📊 <b>معاملات باز فعلی در پنل:</b>\n\n";
      syncedState.activeTrades.forEach((t: any) => {
        const pType = t.tradeType === "long" ? "📈 LONG" : "📉 SHORT";
        const cType =
          t.candleType === "signal"
            ? "سیگنال"
            : t.candleType === "break"
            ? "بریک"
            : "اوردربلاک";
        msg += `▪️ <code>${t.symbol}.P</code> | <b>${pType}</b> | ورود: <code>$${t.entryPrice}</code> | حد سود: <code>${t.tpPercent}%</code> | (${cType})\n`;
      });
      msg += `\n💡 برای بستن دستی: <code>/close SYMBOL</code>`;
      await sendTelegramMessageDirect(chatId, msg);
    }
  } else if (data === "menu:symbols") {
    console.log(`📋 [Telegram Bot] اکشن لیست نمادهای پایش`);
    if (!syncedState.symbols || syncedState.symbols.length === 0) {
      await sendTelegramMessageDirect(chatId, "📭 <b>هیچ نمادی در لیست پایش پنل وجود ندارد.</b>");
    } else {
      const symList = syncedState.symbols.map((s: any) => `<code>${s.symbol}.P</code>`).join("\n");
      await sendTelegramMessageDirect(
        chatId,
        `📊 <b>لیست نمادهای تحت پایش (${syncedState.symbols.length} عدد):</b>\n\n${symList}\n\n💡 برای حذف سریع: <code>/remove SYMBOL</code>`
      );
    }
  } else if (data === "menu:close") {
    console.log(`❌ [Telegram Bot] اکشن بستن منو (حذف پیام)`);
    if (telegramToken) {
      try {
        await fetch(`https://api.telegram.org/bot${telegramToken}/deleteMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, message_id: callbackQuery.message.message_id }),
        });
      } catch (e) {}
    }
  }
}

// ============================================================
// API: Telegram Webhooks and Callback POST Handlers
// ============================================================
app.post("/api/telegram-webhook", async (req, res) => {
  console.log("📩 [Telegram API] پیام خام دریافتی روی Webhook:", JSON.stringify(req.body));
  const update = req.body;
  if (!update) {
    res.status(400).json({ code: -1, msg: "Empty update payload" });
    return;
  }

  try {
    if (update.message) {
      if (update.message.text) {
        console.log(`💬 Webhook message text: "${update.message.text}" | Chat=${update.message.chat.id}`);
        await handleTelegramMessage(update.message);
      }
    } else if (update.callback_query) {
      console.log(`🔘 Webhook callback_query received: Data="${update.callback_query.data}"`);
      await handleTelegramCallbackQuery(update.callback_query);
    }
    res.json({ success: true });
  } catch (error: any) {
    console.error("❌ Webhook processing error:", error.message);
    res.status(500).json({ code: -1, msg: error.message });
  }
});

app.post("/api/telegram-callback", async (req, res) => {
  console.log("📩 [Telegram API] پیام خام دریافتی روی Callback URL:", JSON.stringify(req.body));
  const { callback_query } = req.body;
  const directQuery = callback_query || req.body;

  if (!directQuery || (!directQuery.id && !directQuery.data)) {
    res.status(400).json({ code: -1, msg: "Missing callback_query fields" });
    return;
  }

  try {
    console.log(`🔘 Callback route processing: Data="${directQuery.data}"`);
    await handleTelegramCallbackQuery(directQuery);
    res.json({ success: true });
  } catch (error: any) {
    console.error("❌ Callback route processing error:", error.message);
    res.status(500).json({ code: -1, msg: error.message });
  }
});

// ============================================================
// Telegram Long Polling Background Engine
// ============================================================
async function startTelegramPolling() {
  if (!telegramToken) {
    console.log("No TELEGRAM_TOKEN available for background bot listener.");
    return;
  }

  // Stop any active session by incrementing session ID
  currentPollingSessionId++;
  const mySessionId = currentPollingSessionId;

  isPolling = true;
  console.log(`🤖 Telegram Long-Polling Bot Service started (Session: ${mySessionId}).`);

  // Clear webhooks to prevent conflict from other bot building platforms or services
  await deleteTelegramWebhook(telegramToken);

  await registerTelegramCommands(telegramToken);

  while (isPolling && telegramToken && mySessionId === currentPollingSessionId) {
    try {
      const url = `https://api.telegram.org/bot${telegramToken}/getUpdates?offset=${
        lastUpdateId + 1
      }&timeout=15`;
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
      
      // Check again if we've been superseded during the long poll fetch
      if (mySessionId !== currentPollingSessionId) {
        break;
      }

      if (!response.ok) {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        continue;
      }
      const data = await response.json();
      
      // Double check in case we were superseded while parsing JSON
      if (mySessionId !== currentPollingSessionId) {
        break;
      }

      if (data.ok && data.result && data.result.length > 0) {
        for (const update of data.result) {
          lastUpdateId = Math.max(lastUpdateId, update.update_id);
          if (update.message && update.message.text) {
            await handleTelegramMessage(update.message);
          } else if (update.callback_query) {
            await handleTelegramCallbackQuery(update.callback_query);
          }
        }
      }
    } catch (err: any) {
      if (mySessionId !== currentPollingSessionId) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }

  if (mySessionId === currentPollingSessionId) {
    isPolling = false;
    console.log(`🛑 Telegram Long-Polling Bot Service stopped (Session: ${mySessionId}).`);
  } else {
    console.log(`🛑 Superseded Telegram Long-Polling Session ${mySessionId} terminated.`);
  }
}

// ============================================================
// ⭐ API: Tickers proxy (با Retry مثل پایتون)
// ============================================================
app.get("/api/tickers", async (req, res) => {
  try {
    const url = "https://fapi.bitunix.com/api/v1/futures/market/tickers";

    const response = await fetchWithRetry(url, {
      headers: { "Content-Type": "application/json" },
    });

    if (!response.ok) {
      throw new Error(`Bitunix API returned status ${response.status}`);
    }

    const data = await response.json();
    res.json(data);
  } catch (error: any) {
    console.error("Error in /api/tickers:", error.message);
    res.status(500).json({ code: -1, msg: error.message || "Failed to fetch tickers" });
  }
});

// ============================================================
// ⭐ API: Candles proxy (با Retry مثل پایتون)
// ============================================================
app.get("/api/candles", async (req, res) => {
  const { symbol, interval, limit } = req.query;
  if (!symbol) {
    res.status(400).json({ code: -1, msg: "Missing symbol parameter" });
    return;
  }

  try {
    const url = new URL("https://fapi.bitunix.com/api/v1/futures/market/kline");
    url.searchParams.append("symbol", String(symbol));
    url.searchParams.append("interval", String(interval || "5m"));
    url.searchParams.append("limit", String(limit || "150"));

    const response = await fetchWithRetry(url.toString(), {
      headers: { "Content-Type": "application/json" },
    });

    if (!response.ok) {
      throw new Error(`Bitunix API returned status ${response.status}`);
    }

    const data = await response.json();
    res.json(data);
  } catch (error: any) {
    console.error(`Error in /api/candles for ${symbol}:`, error.message);
    res.status(500).json({ code: -1, msg: error.message || "Failed to fetch candles" });
  }
});

// ============================================================
// API: Send Telegram Message
// ============================================================
app.post("/api/send-telegram", async (req, res) => {
  const { message, token: bodyToken, chatId: bodyChatId, reply_markup } = req.body;
  const token = bodyToken || telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = bodyChatId || telegramChatId || process.env.CHAT_ID;

  if (!token || !chatId) {
    res
      .status(400)
      .json({
        code: -1,
        msg: "توکن تلگرام (Token) یا چت‌آیدی (Chat ID) یافت نشد. لطفاً در بخش تنظیمات سیستم مقادیر را وارد کنید یا فایل .env را پیکربندی نمایید.",
      });
    return;
  }

  try {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: "HTML",
        reply_markup: reply_markup,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.description || `کد خطا: ${response.status} - پاسخ تلگرام نامعتبر است`);
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error("Error sending Telegram message:", error.message);
    res.status(500).json({ code: -1, msg: error.message || "خطا در برقراری ارتباط با سرورهای تلگرام" });
  }
});

// ============================================================
// API: Edit Telegram Message
// ============================================================
app.post("/api/edit-telegram", async (req, res) => {
  const { message, messageId, reply_markup, chatId: bodyChatId } = req.body;
  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = bodyChatId || telegramChatId || process.env.CHAT_ID;

  if (!token || !chatId || !messageId) {
    res.status(400).json({ code: -1, msg: "توکن، چت‌آیدی یا شناسه پیام یافت نشد." });
    return;
  }

  try {
    const url = `https://api.telegram.org/bot${token}/editMessageText`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text: message,
        parse_mode: "HTML",
        reply_markup: reply_markup,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.description || `کد خطا: ${response.status}`);
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error("Error editing Telegram message:", error.message);
    res.status(500).json({ code: -1, msg: error.message || "خطا در ویرایش پیام تلگرام" });
  }
});

// ============================================================
// API: Sync state from React
// ============================================================
app.get("/api/sync-state", (req, res) => {
  // ⭐ SECURITY FIX: this endpoint has no authentication and is reachable by
  // anyone who can reach this server's URL. It used to return the FULL
  // syncedState object as-is, including telegramConfig.token - the raw bot
  // token - in plaintext, in every single response. Anyone who requested
  // this URL (browser devtools, curl, a scanner bot crawling the internet)
  // could read the live token directly and use it to send messages as this
  // bot from anywhere, with no access to this server or its filesystem
  // required. This is almost certainly how the bot token got leaked and
  // used to send unsolicited spam through the bot.
  //
  // The frontend (App.tsx) never actually reads telegramConfig from this
  // response - it manages the token entirely through its own localStorage
  // (see SystemTab.tsx) - so redacting it here breaks nothing.
  const { telegramConfig, ...safeState } = syncedState;
  res.json({
    ...safeState,
    telegramConfig: { chatId: telegramConfig.chatId, tokenConfigured: !!telegramConfig.token },
  });
});

// ⭐ TEST COLUMN: lightweight endpoint returning just the signal
// diagnostics map, so the client can poll it frequently without pulling
// the full (heavier) syncedState every time.
app.get("/api/signal-diagnostics", (req, res) => {
  res.json({ diagnostics: syncedState.signalDiagnostics, masterSignalsEnabled: syncedState.masterSignalsEnabled });
});

app.post("/api/sync-state", (req, res) => {
  const { symbols, activeTrades, completedTrades, stats, accountBalance, minChannelWidth, proximityRatio, candleTimeframe, retentionHours, cooldowns, masterSignalsEnabled } = req.body;
  if (Array.isArray(symbols)) syncedState.symbols = symbols;
  if (Array.isArray(activeTrades)) syncedState.activeTrades = activeTrades;
  if (Array.isArray(completedTrades)) syncedState.completedTrades = completedTrades;
  if (stats) syncedState.stats = stats;
  if (accountBalance !== undefined) syncedState.accountBalance = Number(accountBalance);
  // Sync filter thresholds from client so server-side scanner uses the same
  // channel-width + proximity gate the user configured in the UI.
  if (typeof minChannelWidth === "number" && minChannelWidth > 0) {
    syncedState.minChannelWidth = minChannelWidth;
  }
  if (typeof proximityRatio === "number" && proximityRatio > 0 && proximityRatio < 0.5) {
    syncedState.proximityRatio = proximityRatio;
  }
  // FIX: keep the server's candle timeframe in lockstep with the panel's -
  // previously the server always used a hardcoded "5m" no matter what the
  // panel was actually set to.
  if (candleTimeframe === "1m" || candleTimeframe === "5m") {
    syncedState.candleTimeframe = candleTimeframe;
  }
  // ⭐ FIX: sync retentionHours and cooldowns too, so the server's own
  // scanner can independently maintain the watchlist (add + evict on grace
  // period expiry + skip cooled-down symbols) exactly like the client does,
  // instead of only ever adding symbols and never removing them.
  if (typeof retentionHours === "number") {
    syncedState.retentionHours = Math.min(12, Math.max(1, retentionHours));
  }
  if (cooldowns && typeof cooldowns === "object" && !Array.isArray(cooldowns)) {
    syncedState.cooldowns = cooldowns;
  }
  // ⭐ MASTER SIGNALS on/off toggle from the panel's header switch. The
  // server-side signal scanner checks this on every run and does nothing
  // at all while it's false.
  if (typeof masterSignalsEnabled === "boolean") {
    syncedState.masterSignalsEnabled = masterSignalsEnabled;
  }
  saveStateToFile();
  res.json({ success: true });
});

// ============================================================
// API: Notify trade closed (deduped against the server-side auto-closer)
// ============================================================
// The client (App.tsx) and this server's own checkActiveTradesServerSide()
// both independently watch live prices and can detect the same TP/SL hit
// within seconds of each other. This endpoint makes sure only ONE Telegram
// message actually goes out per trade id, no matter which side detects it
// first.
app.post("/api/notify-trade-closed", async (req, res) => {
  const { id, message } = req.body;
  if (!id || !message) {
    return res.status(400).json({ success: false, msg: "Missing id or message" });
  }
  if (syncedState.notifiedCloseIds[id]) {
    // Already sent (most likely by the server-side watcher a moment ago) - skip.
    return res.json({ success: true, deduped: true });
  }
  syncedState.notifiedCloseIds[id] = Date.now();

  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = telegramChatId || process.env.CHAT_ID;
  if (!token || !chatId) {
    return res.status(400).json({ success: false, msg: "Telegram config not set. Token or Chat ID is missing." });
  }
  try {
    await sendTelegramMessageDirect(chatId, message, { inline_keyboard: [] });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, msg: error.message || "Failed to send" });
  }
});

// ============================================================
// API: Trigger automated signal alert
// ============================================================
app.post("/api/trigger-signal-alert", async (req, res) => {
  const { symbol, side } = req.body;
  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = telegramChatId || process.env.CHAT_ID;

  if (!token || !chatId) {
    return res.status(400).json({ success: false, msg: "Telegram config not set. Token or Chat ID is missing." });
  }

  const alertKey = `${symbol}_${side}`;
  const lastSent = syncedState.sentAlerts[alertKey] || 0;
  const now = Date.now();

  // 30 minutes cooldown
  if (now - lastSent > 30 * 60 * 1000) {
    syncedState.sentAlerts[alertKey] = now;
    saveStateToFile();

    try {
      console.log(`📡 Triggering Telegram signal alert for ${symbol} (${side})`);
      await sendTelegramTradeMenuDirect(chatId, symbol, side, "signal");
      return res.json({ success: true, sent: true });
    } catch (err: any) {
      console.error(`❌ Error triggering signal alert for ${symbol}:`, err.message);
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  return res.json({ success: true, sent: false, reason: "cooldown" });
});

// ============================================================
// API: Pull pending Telegram commands
// ============================================================
app.get("/api/telegram-pending-commands", (req, res) => {
  const commands = [...pendingCommands];
  pendingCommands = [];
  res.json({ commands });
});

// ============================================================
// API: Save/Update Telegram config dynamically
// ============================================================
app.post("/api/save-telegram-config", (req, res) => {
  const { token, chatId } = req.body;
  if (token) {
    const oldToken = telegramToken;
    telegramToken = token.trim();
    syncedState.telegramConfig.token = telegramToken;
    if (telegramToken !== oldToken || !isPolling) {
      lastUpdateId = 0;
      startTelegramPolling();
    } else {
      registerTelegramCommands(telegramToken);
    }
  }
  if (chatId) {
    telegramChatId = chatId.trim();
    syncedState.telegramConfig.chatId = telegramChatId;
  }
  saveStateToFile();
  res.json({ success: true, isPolling });
});

// ============================================================
// API: System status
// ============================================================
app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    version: "1.0.0",
    algorithms: ["DSP-LinearRegression", "GHS-Divergence", "RiskReward-Optimizer"],
  });
});

async function checkActiveTradesServerSide() {
  if (!syncedState.activeTrades || syncedState.activeTrades.length === 0) return;

  // Prune notifiedCloseIds entries older than 15 minutes - a trade id is
  // only ever relevant for dedup during the short race window right after
  // it closes, so nothing needs to live in this map for longer than that.
  const dedupCutoff = Date.now() - 15 * 60 * 1000;
  Object.keys(syncedState.notifiedCloseIds).forEach((id) => {
    if (syncedState.notifiedCloseIds[id] < dedupCutoff) {
      delete syncedState.notifiedCloseIds[id];
    }
  });
  
  try {
    const url = "https://fapi.bitunix.com/api/v1/futures/market/tickers";
    const response = await fetchWithRetry(url, {});
    if (!response.ok) return;
    const json = await response.json();
    
    if (json.code === 0 && Array.isArray(json.data)) {
      let stateChanged = false;
      const tickers = json.data;
      
      for (const trade of [...syncedState.activeTrades]) {
        const ticker = tickers.find((t: any) => t.symbol === trade.symbol);
        if (!ticker) continue;
        
        const currentPrice = Number(ticker.lastPrice);

        // Also check the most recent 1-minute candle's high/low, not just the
        // current live tick. A price can wick through TP/SL and revert within
        // the ~15s gap between two checks here, and a single "lastPrice"
        // snapshot can easily miss that - the wick is still a real fill on
        // the exchange.
        let wickHigh = currentPrice;
        let wickLow = currentPrice;
        try {
          const candleUrl = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${trade.symbol}&interval=1m&limit=2`;
          const candleRes = await fetchWithRetry(candleUrl, {});
          const candleJson = await candleRes.json();
          if (candleJson.code === 0 && Array.isArray(candleJson.data)) {
            for (const item of candleJson.data) {
              let h: number | undefined, l: number | undefined;
              if (Array.isArray(item)) {
                h = Number(item[2]);
                l = Number(item[3]);
              } else if (item && typeof item === "object") {
                // FIX: Bitunix returns objects, not arrays - this branch
                // was missing, so the wick check silently never fired and
                // fell back to tick-only (no error, just silently weaker).
                h = Number(item.high);
                l = Number(item.low);
              }
              if (h !== undefined && h > wickHigh) wickHigh = h;
              if (l !== undefined && l < wickLow) wickLow = l;
            }
          }
        } catch {
          // Candle fetch failed - silently fall back to tick-only check below
        }
        // Small pacing delay so checking several open trades in a row
        // doesn't itself trip Bitunix's rate limit.
        await new Promise((resolve) => setTimeout(resolve, 250));
        
        // Check if TP/SL hit - using the wick range (which always includes
        // the live tick as a floor/ceiling) instead of just the single tick.
        let hitTP = false;
        let hitSL = false;
        
        if (trade.tradeType === "long") {
          if (wickHigh >= trade.tpPrice) hitTP = true;
          else if (wickLow <= trade.slPrice) hitSL = true;
        } else { // short
          if (wickLow <= trade.tpPrice) hitTP = true;
          else if (wickHigh >= trade.slPrice) hitSL = true;
        }
        
        if (hitTP || hitSL) {
          const targetPrice = hitTP ? trade.tpPrice : trade.slPrice;
          const status = hitTP ? "WIN" : "LOSS";
          
          let profitPercent = 0;
          if (trade.tradeType === "long") {
            profitPercent = ((targetPrice - trade.entryPrice) / trade.entryPrice) * 100;
          } else {
            profitPercent = ((trade.entryPrice - targetPrice) / trade.entryPrice) * 100;
          }
          
          // Risk reward calculations
          const balance = syncedState.accountBalance || 12450.00;
          const tradeRiskPercent = trade.riskPercent || 1.5;
          const allowedRisk = trade.allowedRiskUsdt || (balance * tradeRiskPercent) / 100;
          const positionSize = trade.positionSize || (allowedRisk / (trade.slPercent / 100));
          const balanceAdjustment = positionSize * (profitPercent / 100);
          
          syncedState.accountBalance = Number((balance + balanceAdjustment).toFixed(2));
          
          const closed = {
            ...trade,
            exitPrice: targetPrice,
            status,
            profitPercent,
          };
          
          syncedState.completedTrades = [closed, ...syncedState.completedTrades];
          syncedState.activeTrades = syncedState.activeTrades.filter((t: any) => t.id !== trade.id);
          
          // Update stats
          const total = syncedState.completedTrades.length;
          const wins = syncedState.completedTrades.filter((t: any) => t.status === "WIN").length;
          const losses = total - wins;
          syncedState.stats = {
            totalTrades: total,
            wins,
            losses,
            winRate: Number(((wins / total) * 100).toFixed(1))
          };
          
          // Remove from scanner symbols (simulating client handleCloseTrade)
          syncedState.symbols = syncedState.symbols.filter((s: any) => s.symbol !== trade.symbol);
          stateChanged = true;
          
          // Send Telegram alert (deduped against the client's own close notification -
          // whichever side gets here first for this trade id "wins")
          if (!syncedState.notifiedCloseIds[trade.id]) {
            syncedState.notifiedCloseIds[trade.id] = Date.now();

            const isWin = status === "WIN";
            const candleTypeLabel = trade.candleType === "signal" ? "سیگنال" : trade.candleType === "break" ? "بریک" : "اوردربلاک";
            const tgMsg = `${isWin ? "✅" : "❌"} <b>معامله بسته شد! (ثبت در اکسل)</b>\n\n` +
              `▪️ <b>نماد:</b> <code>${trade.symbol}.P</code>\n` +
              `▪️ <b>نوع سیگنال:</b> <code>${candleTypeLabel}</code>\n` +
              `▪️ <b>جهت:</b> <code>${trade.tradeType.toUpperCase()}</code>\n` +
              `▪️ <b>قیمت ورود:</b> <code>$${trade.entryPrice}</code>\n` +
              `▪️ <b>قیمت خروج:</b> <code>$${targetPrice}</code>\n` +
              `▪️ <b>نتیجه:</b> <code>${status}</code>\n` +
              `▪️ <b>سود/زیان:</b> <code>${isWin ? "+" : ""}${profitPercent.toFixed(2)}%</code>\n` +
              `▪️ <b>تغییر موجودی:</b> <code>${isWin ? "+" : ""}$${balanceAdjustment.toFixed(2)}</code>\n\n` +
              `📊 <i>آرشیو و لاگ DSP Log بروزرسانی شد.</i>`;

            const chatId = telegramChatId || process.env.CHAT_ID;
            if (chatId) {
              await sendTelegramMessageDirect(chatId, tgMsg, { inline_keyboard: [] });
            }
          }
        }
      }
      
      if (stateChanged) {
        saveStateToFile();
      }
    }
  } catch (error: any) {
    console.error("❌ Error in server-side active trade check loop:", error.message);
  }
}

// ============================================================
// ⭐ MASTER SIGNALS SCANNER
// ============================================================
// Runs the ported MasterSignals engine (Inside-Bar + Breaker-Block, see
// src/utils/masterSignalsEngine.ts) for every symbol
// CURRENTLY in the panel's qualified watchlist (syncedState.symbols) -
// never the full top-50, to keep API load small (per the user's
// explicit requirement). Fully gated by syncedState.masterSignalsEnabled
// - does nothing at all while that's false.
//
// For each qualified symbol (skipping ones that already have an active
// trade - signals are deliberately ignored for those, per the user's
// explicit answer):
//   1. Fetch 150 1m candles + 150 5m candles (both needed regardless of
//      whatever candleTimeframe the main channel scanner is using -
//      Signal 1/2 are defined specifically on 1m with a 5m break-check).
//   2. Reuse the symbol's EXISTING DSP regression (s.linReg, computed by
//      the main scanner at the panel's configured channel timeframe) for
//      the upper/lower line + proximity - this was the user's explicit
//      choice (option "الف") over computing a separate regression.
//   3. Run the engine, look only at hits on the LAST (current) 1m candle.
//   4. Dedup per exact candle time so the same bar never fires twice.
//   5. Send a Telegram alert AND dispatch an auto-trade via the exact
//      same pendingCommands "quicktrade" pipeline already used by
//      /quicktrade - which already handles: skipping if a trade is
//      already active, re-validating the channel filter, using the
//      panel's default TP/SL, and reporting the real outcome back to
//      Telegram either way.
async function runMasterSignalsScanner() {
  // Fully gated by the toggle - detection, alerts, and diagnostics all
  // stay idle (zero API calls) while this is off. On-demand testing
  // (regardless of the toggle) is handled separately by the client's
  // "🔎 بررسی سیگنال‌های MasterSignals" button, which only fetches when
  // explicitly clicked - not on a timer.
  if (!syncedState.masterSignalsEnabled) return;
  if (!Array.isArray(syncedState.symbols) || syncedState.symbols.length === 0) return;

  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = telegramChatId || process.env.CHAT_ID;

  const kindLabel: Record<string, string> = {
    signal: "سیگنال معمولی",
    break: "بریک",
  };
  const sideLabel: Record<string, string> = { long: "خرید (Long)", short: "فروش (Short)" };

  for (const s of syncedState.symbols) {
    try {
      // Signals are ignored entirely for symbols that already have an
      // active trade - per explicit instruction, no exceptions. Still
      // clear any stale diagnostic entry so the test column doesn't show
      // leftover data for a symbol no longer being evaluated.
      if (syncedState.activeTrades.some((t: any) => t.symbol === s.symbol)) {
        delete syncedState.signalDiagnostics[s.symbol];
        continue;
      }
      if (!s.linReg || !s.linReg.upperLine || !s.linReg.lowerLine) {
        syncedState.signalDiagnostics[s.symbol] = {
          symbol: s.symbol, lastKind: null, lastSide: null, barsAgo: null,
          totalHitsIn150: 0, candleCount1m: 0, candleCount5m: 0,
          updatedAt: Date.now(), error: "کانال DSP هنوز محاسبه نشده",
        };
        continue;
      }

      const candles1mRaw = await fetchBitunixCandles(s.symbol, "1m", 150);
      if (!candles1mRaw) {
        syncedState.signalDiagnostics[s.symbol] = {
          symbol: s.symbol, lastKind: null, lastSide: null, barsAgo: null,
          totalHitsIn150: 0, candleCount1m: 0, candleCount5m: 0,
          updatedAt: Date.now(), error: "دریافت کندل ۱m ناموفق",
        };
        continue;
      }
      const candles5mRaw = await fetchBitunixCandles(s.symbol, "5m", 150);
      // 5m is used only for the break-upgrade check - proceed with an
      // empty array (every hit stays "signal", never upgraded to "break")
      // rather than skipping the symbol entirely if just the 5m fetch failed.
      const candles5m = candles5mRaw ? [...candles5mRaw].reverse() : [];
      const candles1m = [...candles1mRaw].reverse(); // engine expects oldest-first

      const effectiveProximityPercent = s.linReg.effectiveProximityPercent ?? 1.0;
      const result = runMasterSignals(
        candles1m,
        s.linReg.upperLine,
        s.linReg.lowerLine,
        effectiveProximityPercent,
        candles5m
      );

      const lastIndex = candles1m.length - 1;

      // ⭐ TEST COLUMN: record the MOST RECENT hit anywhere in the 150-bar
      // window (not just the current bar), so the user can see e.g. "این
      // نماد ۷۰ کندل قبل سیگنال بریک داده" even if nothing is firing
      // right now.
      let lastHit: MasterSignalHit | null = null;
      for (const hit of result.signals) {
        if (!lastHit || hit.index > lastHit.index) lastHit = hit;
      }
      syncedState.signalDiagnostics[s.symbol] = {
        symbol: s.symbol,
        lastKind: lastHit ? lastHit.kind : null,
        lastSide: lastHit ? lastHit.side : null,
        barsAgo: lastHit ? lastIndex - lastHit.index : null,
        totalHitsIn150: result.signals.length,
        candleCount1m: candles1m.length,
        candleCount5m: candles5m.length,
        updatedAt: Date.now(),
        error: null,
      };

      // ─── Alert + auto-trade — only when the toggle is ON ───────────
      if (token && chatId) {
        const freshHits = result.signals.filter((h) => h.index === lastIndex);
        for (const hit of freshHits) {
          const dedupKey = `${s.symbol}_${hit.side}_${hit.kind}_${hit.time}`;
          if (syncedState.sentSignalAlerts[dedupKey]) continue;
          syncedState.sentSignalAlerts[dedupKey] = Date.now();

          const tgMsg =
            `⚡ <b>سیگنال اتوماتیک</b>\n\n` +
            `▪️ <b>نماد:</b> <code>${s.symbol}</code>\n` +
            `▪️ <b>نوع سیگنال:</b> <code>${kindLabel[hit.kind] || hit.kind}</code>\n` +
            `▪️ <b>جهت:</b> <code>${sideLabel[hit.side] || hit.side}</code>\n` +
            `▪️ <b>قیمت:</b> <code>${hit.price}</code>\n\n` +
            `🔄 <i>در حال باز کردن معامله خودکار برای ژورنال/بک‌تست...</i>`;
          await sendTelegramMessageDirect(chatId, tgMsg, { inline_keyboard: [] });

          // Reuse the exact same pipeline /quicktrade uses - it already
          // handles active-trade skip (redundant safety net), filter
          // re-check, default TP/SL, and Telegram pass/fail feedback.
          pendingCommands.push({
            action: "quicktrade",
            symbol: s.symbol,
            tradeType: hit.side,
            setupType: hit.kind,
            direction: hit.side === "long" ? "up" : "down",
          });
        }
      }

      // Small pacing delay between symbols (this list is small - only
      // currently-qualified panel symbols - but still avoid hammering
      // Bitunix back-to-back).
      await new Promise((resolve) => setTimeout(resolve, 300));
    } catch (err: any) {
      console.error(`❌ MasterSignals error for ${s.symbol}:`, err.message);
      syncedState.signalDiagnostics[s.symbol] = {
        symbol: s.symbol, lastKind: null, lastSide: null, barsAgo: null,
        totalHitsIn150: 0, candleCount1m: 0, candleCount5m: 0,
        updatedAt: Date.now(), error: err.message || "خطای نامشخص",
      };
    }
  }

  saveStateToFile();
}

async function runServerSideScanner() {
  const token = telegramToken || process.env.TELEGRAM_TOKEN;
  const chatId = telegramChatId || process.env.CHAT_ID;
  if (!token || !chatId) return;
  
  try {
    console.log("🔍 Server-side background scanner running...");
    const url = "https://fapi.bitunix.com/api/v1/futures/market/tickers";
    const response = await fetchWithRetry(url, {});
    if (!response.ok) return;
    const json = await response.json();
    
    if (json.code === 0 && Array.isArray(json.data)) {
      const usdtPairs = json.data.filter((t: any) => t.symbol && t.symbol.endsWith("USDT"));
      const allSymbols = usdtPairs.map((t: any) => {
        const price = Number(t.lastPrice);
        const openPrice = Number(t.open) || price;
        const change24h = openPrice > 0 ? ((price - openPrice) / openPrice) * 100 : 0;
        return {
          symbol: t.symbol,
          price,
          change24h,
          volume24h: Number(t.quoteVol) || 0,
        };
      });
      
      const sortedByChange = allSymbols.sort((a, b) => b.change24h - a.change24h);
      const top50 = sortedByChange.slice(0, 50);
      
      let stateChanged = false;
      const scanNow = Date.now();
      
      for (const s of top50) {
        if (s.symbol === "BTCUSDT") continue;
        
        // Skip if in active trades
        if (syncedState.activeTrades.some((t: any) => t.symbol === s.symbol)) continue;

        // ⭐ FIX: skip symbols currently in a cooldown (12h after manual
        // removal or a trade closing) - previously the server-side scanner
        // ignored cooldowns entirely and could re-add a symbol the user (or
        // a just-closed trade) had just removed, seconds later.
        const cooldownUntil = (syncedState.cooldowns || {})[s.symbol];
        if (cooldownUntil && cooldownUntil > scanNow) continue;

        // ISSUE 3 FIX: Previously the server skipped symbols already in the
        // client's watchlist, assuming the client was tracking them. But the
        // client only re-scans every 10 minutes, so a symbol could cross a
        // channel boundary between two client scans and neither side would
        // notice. Now the server re-evaluates watchlist symbols too — but it
        // only sends a Telegram alert for NEW crosses that haven't been
        // alerted in the last 30 minutes (the sentAlerts cooldown below
        // handles that dedup). This way the server acts as a backup catcher
        // for crosses the client might miss during its 10-minute gap.
        //
        // No `continue` here — proceed to fetch candles and recompute.

        // Small pacing delay between symbols to avoid Bitunix's
        // "request too frequently" (code 10006) rate limit.
        await new Promise((resolve) => setTimeout(resolve, 300));
        
        // Fetch 5m candles
        try {
          const candleUrl = `https://fapi.bitunix.com/api/v1/futures/market/kline?symbol=${s.symbol}&interval=${syncedState.candleTimeframe}&limit=150`;
          const candleRes = await fetchWithRetry(candleUrl, {});
          const candleJson = await candleRes.json();
          if (candleJson.code === 0 && Array.isArray(candleJson.data) && candleJson.data.length >= 150) {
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
                // FIX: Bitunix returns objects, not arrays - same bug as the
                // other two spots in this file / App.tsx. Previously every
                // candle here was dropped, so this backup scanner's own
                // `mappedCandles` was always empty and its cross-detection
                // never actually ran on real data.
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

            // ISSUE 1 FIX: pass syncedState.minChannelWidth so the function
            // uses the user's configured threshold (default 3.5) instead of
            // its own hardcoded default. Without this, the server would use
            // a different filter than the client and alert on symbols the
            // user filtered out (or miss symbols the user wanted).
            const reg = calculateDSPRegression(mappedCandles, 150, 2.0, syncedState.proximityRatio, syncedState.minChannelWidth);
            const existingIndex = syncedState.symbols.findIndex((ps: any) => ps.symbol === s.symbol);

            if (reg) {
              const passesChannelWidth = reg.channelWidthPercent >= syncedState.minChannelWidth;
              const isUpperCrossed = s.price >= reg.upperLine;
              const isLowerCrossed = s.price <= reg.lowerLine;
              const isNear = !!reg.isNear;
              const isLowerNear = !!reg.isLowerNear;
              const isInteracting = isUpperCrossed || isLowerCrossed || isNear || isLowerNear;

              if (passesChannelWidth && isInteracting) {
                // ⭐ Qualifies right now - add it (or refresh it) in the
                // canonical list with lastQualifiedAt reset, exactly
                // mirroring the client's own evaluateInclusion() success
                // path. This runs on EVERY cycle a symbol still qualifies,
                // not just when a fresh alert fires, so the grace-period
                // clock stays accurate even between alerts.
                const decimals = s.price < 0.00001 ? 8 : s.price < 0.0001 ? 7 : 6;
                const status = isUpperCrossed ? "crossed" : isLowerCrossed ? "lower_crossed" : isNear ? "near_upper" : "near_lower";
                const newSym = {
                  symbol: s.symbol,
                  price: s.price,
                  change24h: s.change24h,
                  volume24h: s.volume24h,
                  decimals,
                  status,
                  linReg: reg,
                  lastQualifiedAt: scanNow,
                  inGracePeriod: false,
                };

                if (existingIndex >= 0) {
                  syncedState.symbols[existingIndex] = { ...syncedState.symbols[existingIndex], ...newSym };
                } else {
                  syncedState.symbols.push(newSym);
                }
                stateChanged = true;

                // Send a Telegram alert only for a NEW cross/near that
                // hasn't been alerted in the last 30 minutes (unchanged
                // dedup behavior).
                const side = (isUpperCrossed || isNear) ? "short" : "long";
                const alertKey = `${s.symbol}_${side}`;
                const lastSent = syncedState.sentAlerts[alertKey] || 0;
                if (scanNow - lastSent > 30 * 60 * 1000) {
                  syncedState.sentAlerts[alertKey] = scanNow;
                  await sendTelegramTradeMenuDirect(chatId, s.symbol, side, "signal");
                  console.log(`🚀 Server scanner: Detected ${side} signal for ${s.symbol} and sent alert.`);
                }
              } else if (existingIndex >= 0) {
                // ⭐ FIX (retention/grace period): this symbol no longer
                // passes the filter. Previously the server scanner simply
                // did nothing here, so a symbol it had added could sit in
                // syncedState.symbols FOREVER even long after it stopped
                // qualifying - the server never evicted anything. Now it
                // mirrors the client's grace-period logic: keep it, marked
                // inGracePeriod, until retentionHours have passed since it
                // last qualified: then evict.
                const prevEntry = syncedState.symbols[existingIndex];
                const lastQualifiedAt = prevEntry.lastQualifiedAt || scanNow;
                const retentionMs = (syncedState.retentionHours || 3) * 60 * 60 * 1000;
                if (scanNow - lastQualifiedAt <= retentionMs) {
                  syncedState.symbols[existingIndex] = {
                    ...prevEntry,
                    price: s.price,
                    linReg: reg,
                    inGracePeriod: true,
                  };
                } else {
                  syncedState.symbols.splice(existingIndex, 1);
                }
                stateChanged = true;
              }
              // else: brand-new candidate that doesn't qualify - nothing to do.
            }
            // else: reg is null (insufficient candles / width computed as
            // invalid) - leave any existing entry untouched this cycle
            // rather than guessing.
          }
          // else: candle fetch failed or returned too few candles this
          // cycle - deliberately do NOT touch syncedState.symbols for this
          // symbol. If it was already in the list, it's carried forward
          // unchanged (same "never fabricate data" principle as the
          // client's candle-fetch-failure handling). If it wasn't in the
          // list, it stays out - no data means no basis to add it.
        } catch (err: any) {
          // ignore individual symbol fetch errors - same carry-forward
          // behavior as above.
        }
      }
      
      if (stateChanged) {
        saveStateToFile();
      }
    }
  } catch (error: any) {
    console.error("❌ Error in server-side scanner loop:", error.message);
  }
}

// ============================================================
// Vite Integration
// ============================================================
async function start() {
  // Load state from file on startup
  loadStateFromFile();

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`DSP GHS Platform server running on http://0.0.0.0:${PORT}`);
    
    if (telegramToken) {
      startTelegramPolling();
    }

    // Start background loops
    setInterval(checkActiveTradesServerSide, 15000);
    setInterval(runServerSideScanner, 180000);
    // ⭐ MASTER SIGNALS: runs every 60s (matching 1m candle granularity)
    // for the panel's currently-qualified symbols. Detection always runs
    // (powers the test column); only the Telegram alert + auto-trade
    // dispatch inside it is gated by syncedState.masterSignalsEnabled.
    setInterval(runMasterSignalsScanner, 60000);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
});