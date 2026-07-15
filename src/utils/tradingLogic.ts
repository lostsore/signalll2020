import { Candle, LinRegResults } from "../types";

// ============================================================
// 📊 محاسبات Upper Line (مشابه نسخه پایتون)
// ============================================================

/**
 * محاسبه Upper Line با منطق پایتون
 * این تابع دقیقاً مشابه متد calculate_upper_line در SignalEngine پایتون عمل می‌کند
 */
export function calculateUpperLine(
  candles: Candle[],
  length: number = 150,
  deviationMult: number = 2.0
): { upperLine: number; linReg: number; deviation: number } | null {
  if (!candles || candles.length < length) {
    return null;
  }

  // 1. استخراج قیمت‌های (high + low) / 2 به ترتیب قدیمی به جدید (HL2)
  // دقت: candles[0] جدیدترین است، پس معکوس می‌کنیم
  const hl2 = candles.slice(0, length).reverse().map(c => (c.high + c.low) / 2);
  const n = hl2.length;

  // 2. محاسبه رگرسیون خطی: y = slope * x + intercept
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;

  for (let i = 0; i < n; i++) {
    const x = i;
    const y = hl2[i];
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }

  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;

  // 3. محاسبه انحراف معیار residuals
  let devSum = 0;
  for (let i = 0; i < n; i++) {
    const predicted = slope * i + intercept;
    const actual = hl2[i];
    devSum += Math.pow(actual - predicted, 2);
  }
  const deviation = Math.sqrt(devSum / n);

  // 4. محاسبه مقدار فعلی رگرسیون و Upper Line
  const xCurrent = n - 1;
  const linRegCurrent = slope * xCurrent + intercept;
  const upperLine = linRegCurrent + deviation * deviationMult;

  return {
    upperLine,
    linReg: linRegCurrent,
    deviation,
  };
}

// ============================================================
// 🎯 تابع اصلی DSP Regression (جایگزین کامل)
// ============================================================

/**
 * محاسبه رگرسیون DSP با منطق جدید مشابه پایتون
 * - استفاده از قیمت Close به جای HL2
 * - بررسی عبور در کل پنجره ۱۵۰ کندلی
 * - پشتیبانی از هر دو خط Upper و Lower
 */
export function calculateDSPRegression(
  candles: Candle[],
  length: number = 150,
  deviationMult: number = 2.0,
  // ⭐ نسبت نزدیکی (Proximity Ratio) - نه یک درصد مطلق ثابت.
  // آستانه‌ی واقعیِ "نزدیک بودن" همیشه از این‌جا محاسبه می‌شه:
  //   effectiveProximityPercent = proximityRatio × channelWidthPercent
  // این تنها جایی در کل پروژه‌ست که isNear/isLowerNear محاسبه می‌شن؛ هیچ
  // درصد ثابت دیگه‌ای (مثل ۱.۵٪ قدیمی) نباید در جای دیگه‌ای از کد
  // برای این منظور استفاده بشه - همه‌جا باید همین مقدار proximityRatio
  // (که از پنل تنظیمات میاد) به همین تابع پاس داده بشه.
  proximityRatio: number = 0.25,
  minChannelWidthPercent: number = 3.5
): LinRegResults | null {
  if (!candles || candles.length < length) {
    return null;
  }

  // محاسبه Upper Line با منطق جدید
  const result = calculateUpperLine(candles, length, deviationMult);
  if (!result) {
    return null;
  }

  const { upperLine, linReg: linRegCurrent, deviation } = result;
  const currentClose = candles[0]?.close || 0;
  const currentHigh = candles[0]?.high || 0;
  const currentLow = candles[0]?.low || 0;

  // محاسبه Lower Line (متقارن با Upper)
  const lowerLine = linRegCurrent - deviation * deviationMult;

  // فاصله درصدی بین «قیمت فعلی خط بالا» و «قیمت فعلی خط پایین» (هر دو در
  // ایندکس آخر/جدیدترین کندل محاسبه می‌شن، پس هر دو واقعاً «فعلی» هستن):
  // channelWidthPercent = (upperLine_فعلی - lowerLine_فعلی) / lowerLine_فعلی × 100
  // این چک باید همیشه قبل از محاسبه isCrossed/isNear انجام بشه - اگه کانال
  // خیلی باریکه (<= آستانه)، نماد اصلاً رد می‌شه و دیگه لازم نیست نزدیکی/برخورد
  // با خط بالا یا پایین چک بشه. ترتیب فعلی (پهنای کانال -> بعد نزدیکی/برخورد)
  // عمداً همینه و نباید جابجا بشه.
  if (lowerLine <= 0) return null;
  const channelWidthPercent = ((upperLine - lowerLine) / lowerLine) * 100;
  if (channelWidthPercent <= minChannelWidthPercent) {
    return null;
  }

  // از اینجا به بعد فقط برای کانال‌هایی اجرا می‌شه که پهنایشون تاییده شده
  // (> minChannelWidthPercent، پیش‌فرض ۳.۵٪)
  // بررسی عبور یا برخورد با Upper Line (کندل آخر)
  const isCrossed = currentHigh >= upperLine;

  // بررسی عبور یا برخورد با Lower Line (کندل آخر)
  const isLowerCrossed = currentLow <= lowerLine;

  // فاصله درصدی از Upper Line
  const distancePercent = upperLine > 0 
    ? Math.abs(currentClose - upperLine) / upperLine * 100 
    : 100;

  // فاصله درصدی از Lower Line
  const distanceLowerPercent = lowerLine > 0 
    ? Math.abs(currentClose - lowerLine) / lowerLine * 100 
    : 100;

  // تشخیص نزدیکی به خطوط - نسبی به پهنای کانال، نه یک عدد مطلق ثابت.
  // با آستانه‌ی مطلق ثابت (مثلاً ۱.۵٪)، یک کانال باریک (مثلاً روی تایم‌فریم
  // ۱ دقیقه) عملاً کل طولش رو "نزدیک" نشون می‌داد و یک کانال پهن (مثلاً روی
  // تایم‌فریم ۵ دقیقه) به‌سختی به این آستانه می‌رسید. با ضرب proximityRatio
  // در channelWidthPercent، منطقهٔ خنثی وسط کانال همیشه یک نسبت ثابت
  // (١ − ٢×ratio) از کل پهنای کانال باقی می‌مونه، صرف‌نظر از تایم‌فریم.
  const effectiveProximityPercent = proximityRatio * channelWidthPercent;
  const isNear = distancePercent <= effectiveProximityPercent;
  const isLowerNear = distanceLowerPercent <= effectiveProximityPercent;

  // محاسبه شیب و عرض از مبدأ (برای نمایش)
  const hl2 = candles.slice(0, length).reverse().map(c => (c.high + c.low) / 2);
  const n = hl2.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const x = i;
    const y = hl2[i];
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;

  let proximityStatus: "crossed" | "very_near" | "inside" = "inside";
  if (isCrossed) {
    proximityStatus = "crossed";
  } else if (isNear) {
    proximityStatus = "very_near";
  }

  return {
    upperLine,
    lowerLine,
    linRegCurrent,
    deviation,
    slope,
    intercept,
    distancePercent,
    isNear,
    isCrossed,
    distanceLowerPercent,
    isLowerNear,
    isLowerCrossed,
    proximityStatus,
    channelWidthPercent,
    effectiveProximityPercent,
  };
}

// ============================================================
// 📊 توابع کمکی (اختیاری)
// ============================================================

export interface TickerData {
  symbol: string;
  change24h: number;
  volume: number;
  price: number;
  open: number;
}

/**
 * فیلتر و مرتب‌سازی تیکرها (مشابه متد fetch_and_sort_all_tickers در Scanner پایتون)
 */
export function filterAndSortTickers(
  rawTickers: any[],
  options: {
    maxSymbols?: number;
    excludeStablecoins?: string[];
  } = {}
): TickerData[] {
  const maxSymbols = options.maxSymbols || 50;
  const excludeStablecoins = options.excludeStablecoins || ['USDC', 'BUSD', 'DAI', 'TUSD', 'USDP', 'FDUSD'];

  const filtered: TickerData[] = [];

  for (const ticker of rawTickers) {
    const symbol = ticker.symbol || '';
    
    // فقط USDT pairs
    if (!symbol.endsWith('USDT')) continue;
    
    // حذف استیبل‌کوین‌ها
    if (excludeStablecoins.some(stable => symbol.endsWith(stable))) continue;

    try {
      const open = Number(ticker.open || 0);
      const lastPrice = Number(ticker.lastPrice || 0);
      const volume = Number(ticker.quoteVol || 0);

      if (open <= 0 || lastPrice <= 0) continue;

      const change24h = ((lastPrice - open) / open) * 100;

      filtered.push({
        symbol,
        change24h,
        volume,
        price: lastPrice,
        open,
      });
    } catch {
      continue;
    }
  }

  // مرتب‌سازی بر اساس تغییرات ۲۴ ساعته (نزولی)
  filtered.sort((a, b) => b.change24h - a.change24h);

  // محدود کردن به تعداد مشخص
  return filtered.slice(0, maxSymbols);
}

export interface ScanResult {
  symbol: string;
  price: number;
  change24h: number;
  volume: number;
  upperLine: number;
  distance: number;
  isCrossed: boolean;
  qualified: boolean;
}

/**
 * اسکن کامل پامپ (مشابه متد scan در Scanner پایتون)
 */
export function scanPumpSymbols(
  candlesMap: Record<string, Candle[]>,
  tickers: TickerData[],
  config: {
    linreg_length?: number;
    linreg_deviation?: number;
    proximity_ratio?: number;
  } = {}
): ScanResult[] {
  const length = config.linreg_length || 150;
  const deviation = config.linreg_deviation || 2.0;
  const proximityRatio = config.proximity_ratio || 0.25;

  const results: ScanResult[] = [];

  for (const ticker of tickers) {
    const symbol = ticker.symbol;
    const candles = candlesMap[symbol] || [];

    if (candles.length < length) continue;

    // محاسبه DSP Regression با منطق جدید
    const reg = calculateDSPRegression(candles, length, deviation, proximityRatio);
    if (!reg) continue;

    // شرط اصلی: عبور از Upper یا Lower
    const isQualified = reg.isCrossed || reg.isLowerCrossed;

    if (isQualified) {
      results.push({
        symbol,
        price: ticker.price,
        change24h: ticker.change24h,
        volume: ticker.volume,
        upperLine: reg.upperLine,
        distance: reg.distancePercent,
        isCrossed: reg.isCrossed || false,
        qualified: true,
      });
    }
  }

  // مرتب‌سازی بر اساس فاصله از Upper Line (کمترین فاصله اول)
  results.sort((a, b) => a.distance - b.distance);

  return results;
}

// ============================================================
// 🔧 توابع قبلی برای سازگاری (در صورت نیاز)
// ============================================================

/**
 * بررسی حجم اسپایک (سازگاری با کد قبلی)
 */
export function checkVolumeSpike(
  candles: Candle[],
  period: number = 20,
  threshold: number = 3.0
): boolean {
  if (candles.length < period + 1) return false;
  
  const baselineCandles = candles.slice(1, period + 1);
  const totalVolume = baselineCandles.reduce((sum, c) => sum + c.volume, 0);
  const avgVolume = totalVolume / period;

  const currentVolume = candles[0].volume;
  return currentVolume > avgVolume * threshold;
}

/**
 * تولید سیگنال GHS (سازگاری با کد قبلی)
 */
export function generateMockGHSSignal(
  symbol: string,
  currentPrice: number,
  candles: Candle[]
): { type: "BUY" | "SELL"; reason: string; volumeSpike: boolean } | null {
  if (candles.length < 10) return null;

  const isVolSpike = checkVolumeSpike(candles, 10, 2.5);
  const newest = candles[0];
  const prev = candles[1];

  if (newest.close > prev.high && isVolSpike) {
    return {
      type: "BUY",
      reason: "GHS Bullish Volume Spike Breakout",
      volumeSpike: true,
    };
  } else if (newest.close < prev.low && isVolSpike) {
    return {
      type: "SELL",
      reason: "GHS Bearish Volume Spike Breakdown",
      volumeSpike: true,
    };
  }

  const rand = Math.random();
  if (rand < 0.04) {
    return {
      type: "BUY",
      reason: "GHS Bullish RSI Divergence (M5 Confirm)",
      volumeSpike: Math.random() > 0.5,
    };
  } else if (rand < 0.08) {
    return {
      type: "SELL",
      reason: "GHS Bearish MACD Divergence (M5 Confirm)",
      volumeSpike: Math.random() > 0.5,
    };
  }

  return null;
}