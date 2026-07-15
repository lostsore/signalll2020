import React, { useState, useMemo } from "react";
import { 
  ShieldAlert, 
  Percent, 
  TrendingUp, 
  Info, 
  CheckSquare, 
  HelpCircle,
  TrendingDown,
  Gauge,
  CheckCircle2
} from "lucide-react";
import { motion } from "motion/react";
import { RiskSettings } from "../types";

interface RiskTabProps {
  settings: RiskSettings;
  onSaveSettings: (settings: RiskSettings) => void;
}

export default function RiskTab({ settings, onSaveSettings }: RiskTabProps) {
  const [balance, setBalance] = useState<number>(settings.accountBalance);
  const [riskPercent, setRiskPercent] = useState<number>(settings.riskPerTradePercent);
  const [stopLossPercent, setStopLossPercent] = useState<number>(2.0);
  const [leverage, setLeverage] = useState<number>(settings.defaultLeverage);
  const [winRate, setWinRate] = useState<number>(settings.winRatePercent || 55);
  const [payoutRatio, setPayoutRatio] = useState<number>(2.0); // e.g. average win is 2x average loss

  // Calculate position sizing details
  const calculation = useMemo(() => {
    const riskUsdt = (balance * riskPercent) / 100;
    const slDecimal = stopLossPercent / 100;
    
    // Position Size (USDT) = Allowed Risk (USDT) / Stop Loss %
    const positionSize = riskUsdt / slDecimal;
    const requiredMargin = positionSize / leverage;
    
    // Suggest safe leverage based on margin safety
    const safeLeverageMax = Math.floor(100 / stopLossPercent);
    const leverageWarning = leverage > safeLeverageMax;

    return {
      riskUsdt,
      positionSize,
      requiredMargin,
      safeLeverageMax,
      leverageWarning,
    };
  }, [balance, riskPercent, stopLossPercent, leverage]);

  // Kelly Criterion Calculation
  // Formula: K = W - (1 - W) / R
  const kellyResult = useMemo(() => {
    const w = winRate / 100;
    const r = payoutRatio;
    
    if (r <= 0) return { percent: 0, text: "Payout ratio must be positive" };
    
    const k = w - (1 - w) / r;
    const optimalRisk = k * 100; // Optimal risk % of capital

    // Recommendation safety cap (fractional Kelly)
    const halfKelly = optimalRisk / 2;

    return {
      percent: optimalRisk,
      halfKelly: halfKelly,
      fractionalKelly: Math.max(0, Math.min(halfKelly, 5.0)), // Cap recommended at 5% for professional safety
    };
  }, [winRate, payoutRatio]);

  const handleSaveToGlobal = () => {
    onSaveSettings({
      accountBalance: balance,
      riskPerTradePercent: riskPercent,
      defaultLeverage: leverage,
      maxDailyDrawdownPercent: settings.maxDailyDrawdownPercent,
      winRatePercent: winRate,
      avgWinPercent: winRate * payoutRatio,
      avgLossPercent: winRate,
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 text-right" id="risk-tab">
      
      {/* COLUMN 1: INTERACTIVE CALCULATOR (SPAN 7) */}
      <div className="lg:col-span-7 flex flex-col space-y-6">
        
        {/* POSITION SIZER CARD */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <div className="flex items-center justify-between mb-6 flex-row-reverse">
            <div className="flex items-center space-x-2 space-x-reverse">
              <Percent className="h-5 w-5 text-emerald-400" />
              <h3 className="text-lg font-display font-bold text-white">محاسبه اندازه موقعیت (Position Sizing)</h3>
            </div>
            <span className="bg-emerald-500/10 text-emerald-400 text-xs px-2.5 py-0.5 rounded border border-emerald-500/20 font-mono">
              ریسک کنترل شده
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm mb-6">
            <div className="space-y-4">
              <div className="flex flex-col space-y-1">
                <label className="text-slate-300 font-medium">سرمایه کل حساب (USDT)</label>
                <input
                  type="number"
                  value={balance}
                  onChange={(e) => setBalance(Number(e.target.value))}
                  className="bg-white/5 border border-white/10 focus:border-emerald-500 rounded-lg p-2 font-mono text-left focus:outline-none text-white text-base"
                />
              </div>

              <div className="flex flex-col space-y-1">
                <label className="text-slate-300 font-medium">میزان ریسک در معامله (%)</label>
                <div className="flex space-x-2">
                  <button onClick={() => setRiskPercent(1)} className={`px-2.5 py-1 text-xs rounded border transition ${riskPercent === 1 ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-white/5 text-slate-400 border-white/10"}`}>1%</button>
                  <button onClick={() => setRiskPercent(2)} className={`px-2.5 py-1 text-xs rounded border transition ${riskPercent === 2 ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-white/5 text-slate-400 border-white/10"}`}>2%</button>
                  <button onClick={() => setRiskPercent(3)} className={`px-2.5 py-1 text-xs rounded border transition ${riskPercent === 3 ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-white/5 text-slate-400 border-white/10"}`}>3%</button>
                  <input
                    type="number"
                    step="0.1"
                    value={riskPercent}
                    onChange={(e) => setRiskPercent(Number(e.target.value))}
                    className="bg-white/5 border border-white/10 rounded-lg p-1.5 font-mono text-left w-20 focus:outline-none text-white focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex flex-col space-y-1">
                <label className="text-slate-300 font-medium">اندازه حد ضرر (Stop Loss %)</label>
                <input
                  type="number"
                  step="0.1"
                  value={stopLossPercent}
                  onChange={(e) => setStopLossPercent(Number(e.target.value))}
                  className="bg-white/5 border border-white/10 focus:border-emerald-500 rounded-lg p-2 font-mono text-left focus:outline-none text-white"
                />
              </div>

              <div className="flex flex-col space-y-1">
                <label className="text-slate-300 font-medium">اهرم معاملات (Leverage)</label>
                <input
                  type="number"
                  min="1"
                  max="125"
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                  className="bg-white/5 border border-white/10 focus:border-emerald-500 rounded-lg p-2 font-mono text-left focus:outline-none text-white"
                />
              </div>
            </div>
          </div>

          {/* SIZER RESULTS SUMMARY */}
          <div className="bg-black/50 p-5 rounded-xl border border-white/10 grid grid-cols-2 md:grid-cols-4 gap-4 text-center font-mono mb-6">
            <div>
              <span className="text-[10px] text-slate-500 block mb-1">مبلغ ریسک معامله</span>
              <span className="text-base font-bold text-rose-400">${calculation.riskUsdt.toFixed(2)}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block mb-1">اندازه کل موقعیت</span>
              <span className="text-base font-bold text-emerald-400">${calculation.positionSize.toFixed(2)}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block mb-1">مارجین (Margin)</span>
              <span className="text-base font-bold text-blue-400">${calculation.requiredMargin.toFixed(2)}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block mb-1">پیشنهاد اهرم ایمن</span>
              <span className="text-base font-bold text-amber-400">حداکثر {calculation.safeLeverageMax}x</span>
            </div>
          </div>

          {calculation.leverageWarning && (
            <div className="flex items-start space-x-2 space-x-reverse bg-rose-950/20 border border-rose-900/30 text-rose-400 p-3 rounded-lg text-xs font-sans mb-6">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>اهرم انتخابی شما ({leverage}x) از حد پیشنهادی ({calculation.safeLeverageMax}x) فراتر رفته است. با یک حرکت کوچک معکوس بازار، کل مارجین تخصیص یافته لیکوئید خواهد شد!</span>
            </div>
          )}

          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={handleSaveToGlobal}
            className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 rounded-lg text-white font-bold text-sm transition-all shadow-md cursor-pointer"
          >
            ذخیره پارامترها در تنظیمات سیستم
          </motion.button>
        </div>

        {/* MATH OF KELLY CRITERION */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <div className="flex items-center justify-between mb-4 flex-row-reverse">
            <div className="flex items-center space-x-2 space-x-reverse">
              <Gauge className="h-5 w-5 text-emerald-400" />
              <h3 className="text-lg font-display font-bold text-white">محاسبه‌گر معیار کلی (Kelly Criterion)</h3>
            </div>
            <span className="bg-emerald-500/10 text-emerald-400 text-xs px-2.5 py-0.5 rounded border border-emerald-500/20 font-mono">
              رشد نمایی سرمایه
            </span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed mb-6 font-sans">
            معیار کلی یک فرمول ریاضی است که نسبت بهینه سرمایه برای ریسک در هر معامله را جهت به حداکثر رساندن رشد سرمایه پیشنهاد می‌کند. معامله‌گران حرفه‌ای معمولاً از فرمول "هاف-کلی" (Half Kelly) برای حفظ ایمنی سبد دارایی استفاده می‌کنند.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm mb-6">
            <div className="flex flex-col space-y-2">
              <div className="flex justify-between font-sans">
                <span className="font-mono text-emerald-400 font-bold">{winRate}%</span>
                <span className="text-slate-300">نرخ برد تاریخی (Win Rate)</span>
              </div>
              <input
                type="range"
                min="30"
                max="85"
                value={winRate}
                onChange={(e) => setWinRate(Number(e.target.value))}
                className="w-full accent-indigo-500 bg-slate-800 rounded"
              />
            </div>

            <div className="flex flex-col space-y-2">
              <div className="flex justify-between font-sans">
                <span className="font-mono text-indigo-400 font-bold">{payoutRatio.toFixed(1)}:1</span>
                <span className="text-slate-300">نسبت پرداخت (میانگین سود به ضرر)</span>
              </div>
              <input
                type="range"
                min="0.5"
                max="5.0"
                step="0.1"
                value={payoutRatio}
                onChange={(e) => setPayoutRatio(Number(e.target.value))}
                className="w-full accent-indigo-500 bg-slate-800 rounded"
              />
            </div>
          </div>

          {/* KELLY RECOMMENDATIONS */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-center font-mono">
            <div className="bg-black/50 p-4 rounded-xl border border-white/10">
              <span className="text-[10px] text-slate-500 block mb-1">فرمول کلی کامل (Full Kelly)</span>
              <span className={`text-sm font-bold block ${kellyResult.percent > 0 ? "text-emerald-400" : "text-rose-400"}`}>
                {kellyResult.percent > 0 ? kellyResult.percent.toFixed(2) + "%" : "غیر ایمن"}
              </span>
            </div>
            <div className="bg-black/50 p-4 rounded-xl border border-white/10 border-emerald-500/25">
              <span className="text-[10px] text-slate-500 block mb-1">پیشنهاد هاف-کلی (Half Kelly)</span>
              <span className={`text-sm font-bold block ${kellyResult.percent > 0 ? "text-emerald-400 font-black animate-pulse" : "text-rose-400"}`}>
                {kellyResult.percent > 0 ? kellyResult.halfKelly.toFixed(2) + "%" : "غیر ایمن"}
              </span>
            </div>
            <div className="bg-black/50 p-4 rounded-xl border border-white/10">
              <span className="text-[10px] text-slate-500 block mb-1">ریسک بهینه و محافظه‌کارانه</span>
              <span className="text-sm font-bold text-emerald-400 block">
                {kellyResult.percent > 0 ? kellyResult.fractionalKelly.toFixed(2) + "%" : "0.5% - 1.0%"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* COLUMN 2: PROFESSIONAL RISK RULES & CHECKLIST (SPAN 5) */}
      <div className="lg:col-span-5 flex flex-col space-y-6 text-right">
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg flex flex-col space-y-4">
          <div className="flex items-center justify-end space-x-2 flex-row-reverse">
            <ShieldAlert className="h-5 w-5 text-amber-400" />
            <h3 className="text-lg font-display font-bold text-white">قوانین طلایی مدیریت ریسک حرفه‌ای</h3>
          </div>

          <div className="space-y-4 text-xs leading-relaxed text-slate-400 font-sans">
            <div className="bg-white/5 p-3.5 rounded-lg border border-white/10 flex items-start space-x-3 space-x-reverse">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span className="font-semibold text-slate-200 block">قانون ۱: قانون ۲٪ از کل حساب</span>
                <span>در هیچ معامله‌ای نباید بیش از ۲ درصد از دارایی کل حساب خود را به خطر بیاندازید. Stop Loss برای این منظور طراحی شده است.</span>
              </div>
            </div>

            <div className="bg-white/5 p-3.5 rounded-lg border border-white/10 flex items-start space-x-3 space-x-reverse">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span className="font-semibold text-slate-200 block">قانون ۲: تقارن ریسک به ریوارد (R:R)</span>
                <span>همواره هدف سود معامله شما باید حداقل ۱.۵ برابر فاصله حد ضرر باشد. معاملات با ریسک به ریوارد ضعیف محکوم به فنا هستند.</span>
              </div>
            </div>

            <div className="bg-white/5 p-3.5 rounded-lg border border-white/10 flex items-start space-x-3 space-x-reverse">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span className="font-semibold text-slate-200 block">قانون ۳: عدم میانگین کم کردن در ضرر</span>
                <span>هرگز به یک موقعیت زیان‌ده حجم اضافه نکنید. بازار همیشه پتانسیل حرکت طولانی‌تر در جهت مخالف ذهن شما را دارد.</span>
              </div>
            </div>

            <div className="bg-white/5 p-3.5 rounded-lg border border-white/10 flex items-start space-x-3 space-x-reverse">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span className="font-semibold text-slate-200 block">قانون ۴: حد نزول روزانه (Drawdown)</span>
                <span>اگر مجموع ضررهای شما در طول یک روز به بیش از ۵٪ کل سرمایه حساب رسید، فوراً معاملات را متوقف کرده و ترمینال را ببندید.</span>
              </div>
            </div>
          </div>
        </div>

        {/* RISK MANAGEMENT PRE-FLIGHT CHECKLIST */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <h3 className="text-base font-display font-bold text-white mb-4 flex items-center justify-end space-x-2 space-x-reverse">
            <CheckSquare className="h-5 w-5 text-emerald-400" />
            <span>چک لیست تایید معامله قبل از کلیک</span>
          </h3>

          <div className="space-y-3 text-xs text-slate-300 font-sans">
            <label className="flex items-center space-x-3 space-x-reverse cursor-pointer hover:text-white p-1 rounded transition">
              <input type="checkbox" className="rounded accent-emerald-500 bg-white/5 border-white/10" />
              <span>نماد در اسکنر پامپ DSP شناسایی شده یا نزدیک Upper Line است؟</span>
            </label>

            <label className="flex items-center space-x-3 space-x-reverse cursor-pointer hover:text-white p-1 rounded transition">
              <input type="checkbox" className="rounded accent-emerald-500 bg-white/5 border-white/10" />
              <span>مبلغ حد ضرر (Stop Loss) و حد سود (Take Profit) دقیقا محاسبه شده است؟</span>
            </label>

            <label className="flex items-center space-x-3 space-x-reverse cursor-pointer hover:text-white p-1 rounded transition">
              <input type="checkbox" className="rounded accent-emerald-500 bg-white/5 border-white/10" />
              <span>اهرم استفاده شده با نوسان قیمت سازگاری دارد؟</span>
            </label>

            <label className="flex items-center space-x-3 space-x-reverse cursor-pointer hover:text-white p-1 rounded transition">
              <input type="checkbox" className="rounded accent-emerald-500 bg-white/5 border-white/10" />
              <span>نسبت سود به زیان (R:R) بالای ۱:۱.۵ است؟</span>
            </label>

            <label className="flex items-center space-x-3 space-x-reverse cursor-pointer hover:text-white p-1 rounded transition">
              <input type="checkbox" className="rounded accent-emerald-500 bg-white/5 border-white/10" />
              <span>آیا از نظر روانی آمادگی پذیرش زیان احتمالی این معامله را دارم؟</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}