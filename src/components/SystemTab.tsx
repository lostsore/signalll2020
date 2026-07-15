import React, { useState } from "react";
import { 
  Network, 
  Terminal, 
  HelpCircle, 
  BookOpen, 
  Cpu, 
  Sliders,
  Send,
  Database,
  RefreshCw,
  TrendingUp,
  Layout
} from "lucide-react";
import { motion } from "motion/react";
import { SymbolInfo } from "../types";

interface SystemTabProps {
  symbols?: SymbolInfo[];
  onRemoveSymbol?: (symbol: string) => void;
  scanInterval?: number;
  onUpdateScanInterval?: (minutes: number) => void;
  candleTimeframe?: "1m" | "5m";
  onUpdateCandleTimeframe?: (tf: "1m" | "5m") => void;
}

export default function SystemTab({ 
  symbols = [], 
  onRemoveSymbol,
  scanInterval = 10,
  onUpdateScanInterval,
  candleTimeframe = "5m",
  onUpdateCandleTimeframe
}: SystemTabProps) {
  const [activeNode, setActiveNode] = useState<string>("scanner");
  const [mathLength, setMathLength] = useState<number>(150);
  const [mathDeviation, setMathDeviation] = useState<number>(2.0);

  // Telegram Live Integration States
  const [telegramToken, setTelegramToken] = useState<string>(() => localStorage.getItem("dsp_telegram_token") || "");
  const [telegramChatId, setTelegramChatId] = useState<string>(() => localStorage.getItem("dsp_telegram_chat_id") || "");
  const [testStatus, setTestStatus] = useState<{ type: "success" | "error" | ""; text: string }>({ type: "", text: "" });
  const [testing, setTesting] = useState<boolean>(false);

  const handleSaveTelegram = async () => {
    localStorage.setItem("dsp_telegram_token", telegramToken.trim());
    localStorage.setItem("dsp_telegram_chat_id", telegramChatId.trim());
    
    try {
      await fetch("/api/save-telegram-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: telegramToken.trim(), chatId: telegramChatId.trim() }),
      });
    } catch (e) {
      console.warn("Failed to update serverside Telegram config:", e);
    }

    setTestStatus({ type: "success", text: "تنظیمات تلگرام با موفقیت در این مرورگر و سرور ذخیره شد. ربات آماده کار است." });
    setTimeout(() => setTestStatus({ type: "", text: "" }), 5000);
  };

  const handleTestTelegram = async () => {
    if (!telegramToken.trim() || !telegramChatId.trim()) {
      setTestStatus({ type: "error", text: "لطفاً ابتدا توکن ربات و چت‌آیدی را وارد کنید." });
      return;
    }
    setTesting(true);
    setTestStatus({ type: "", text: "" });
    try {
      const response = await fetch("/api/send-telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "⚡ <b>ارتباط با پلتفرم DSP با موفقیت برقرار شد!</b>\n\nاین یک پیام تست برای بررسی عملکرد ربات تلگرام شماست.\n\n🤖 <i>سیستم معاملاتی DSP + GHS</i>",
          token: telegramToken.trim(),
          chatId: telegramChatId.trim(),
        }),
      });

      const data = await response.json();
      if (response.ok && data.success) {
        setTestStatus({ type: "success", text: "✅ پیام تست با موفقیت ارسال شد! لطفاً کانال یا گروه تلگرام خود را چک کنید." });
        localStorage.setItem("dsp_telegram_token", telegramToken.trim());
        localStorage.setItem("dsp_telegram_chat_id", telegramChatId.trim());
        
        // Sync configuration to backend as well
        await fetch("/api/save-telegram-config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: telegramToken.trim(), chatId: telegramChatId.trim() }),
        }).catch(() => {});
      } else {
        setTestStatus({ type: "error", text: `❌ خطا: ${data.msg || "پاسخ نامشخص"}` });
      }
    } catch (err: any) {
      setTestStatus({ type: "error", text: `❌ خطای اتصال به سرور: ${err.message}` });
    } finally {
      setTesting(false);
    }
  };

  // System Architecture node data
  const nodes = {
    frontend: {
      title: "Vite + React Dashboard",
      role: "رابط کاربری کنترل و ماشین حساب ریسک",
      tech: "React 19, Tailwind CSS, Recharts, motion",
      desc: "این وب‌اپلیکیشن مجهز به کنترل پنل تعاملی، نمودارهای آنالیز و شبیه‌ساز معاملات است. ماشین حساب اهرم و معیار کلی ریسک سرمایه را بر اساس پارامترهای فرمول ریاضی تنظیم می‌کنند.",
    },
    express: {
      title: "Express API Proxy",
      role: "دروازه امن دور زدن CORS برای صرافی",
      tech: "Node.js, Express, Native Fetch API",
      desc: "برای پیشگیری از خطای CORS در مرورگر کاربر، وب‌سرور Express به عنوان یک پروکسی معکوس عمل کرده و مستقیماً تیکرهای اسپات و فیوچرز Bitunix را دریافت و کش می‌کند.",
    },
    scanner: {
      title: "اسکنر خودکار پامپ (Pump Scanner)",
      role: "محاسبه‌گر کانال رگرسیون DSP",
      tech: "Python, NumPy, Pandas, Schedule Library",
      desc: "اسکنر پامپ در پس‌زمینه هر ساعت اجرا شده، حجم معاملاتی و ۵۰ کندل پرنوسان را فیلتر کرده، رگرسیون خطی ۱۵۰ کندلی را روی HL2 نمادها فیت می‌کند و نمادهای پرپتانسیل را شناسایی می‌نماید.",
    },
    db: {
      title: "SQLite 3 Database",
      role: "ذخیره پایدار ساختار و لاگ معاملات",
      tech: "SQLite, SQL, Python sqlite3 Wrapper",
      desc: "تمام اطلاعات نمادها، معاملات باز، جزئیات لیمیت‌ها (TP/SL) و تاریخچه‌های کامل معامله به همراه تاریخ دقیق ورود در یک دیتابیس لوکال رابطه‌ای ذخیره و پایداری آنها تضمین می‌شود.",
    },
    telegram: {
      title: "Telegram Multi-Command Bot",
      role: "دیسپچر پیام‌های تعاملی تلگرام",
      tech: "python-telegram-bot, CallbackQuery API",
      desc: "ربات به عنوان مرکز پیام‌رسان عمل کرده و منوی معاملاتی غنی و تیکر کیبوردهای شیک ارسال می‌کند. همچنین امکان ثبت فوری و بروزرسانی معاملات باز با دکمه‌های شیشه‌ای را به کاربر می‌دهد.",
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 text-right font-sans" id="system-tab">
      
      {/* COLUMN 1: INTERACTIVE ARCHITECTURE DIAGRAM (SPAN 7) */}
      <div className="lg:col-span-7 flex flex-col space-y-6">
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <div className="flex items-center justify-between mb-6 flex-row-reverse">
            <div className="flex items-center space-x-2 space-x-reverse">
              <Network className="h-5 w-5 text-emerald-400" />
              <h3 className="text-lg font-display font-bold text-white">معماری سیستم یکپارچه DSP + GHS</h3>
            </div>
            <span className="text-slate-400 text-xs">تعاملی (کلیک کنید)</span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed mb-8 font-sans">
            طرح زیر نحوه ارتباط ماژولار ربات تلگرام، اسکنر پایتون، دیتابیس رابطه‌ای SQLite و کلاینت وب‌سرویس در جریان پردازش سیگنال و مدیریت حد سود/ضرر را نمایش می‌دهد. بر روی هر گره کلیک کنید تا وظیفه آن را بررسی کنید.
          </p>

          {/* VISUAL DIAGRAM FLOW */}
          <div className="bg-black/50 p-6 rounded-xl border border-white/10 flex flex-col items-center justify-center space-y-6 min-h-[300px]">
            
            {/* TOP LINE: FRONT & BACKEND PROXIES */}
            <div className="flex flex-col md:flex-row items-center md:space-x-8 space-y-4 md:space-y-0 w-full justify-center">
              <div 
                onClick={() => setActiveNode("frontend")}
                className={`p-4 rounded-xl cursor-pointer border transition-all text-center max-w-[180px] w-full ${
                  activeNode === "frontend" ? "bg-emerald-500/10 border-emerald-500/50 glow-green" : "bg-white/5 border-white/10 hover:border-white/20"
                }`}
              >
                <Layout className="h-5 w-5 mx-auto text-emerald-400 mb-1.5" />
                <span className="text-xs font-bold block text-white">وب داشبورد React</span>
                <span className="text-[9px] text-slate-500 font-mono">Frontend Panel</span>
              </div>

              <div className="text-slate-700 text-xl hidden md:block">↔</div>

              <div 
                onClick={() => setActiveNode("express")}
                className={`p-4 rounded-xl cursor-pointer border transition-all text-center max-w-[180px] w-full ${
                  activeNode === "express" ? "bg-emerald-500/10 border-emerald-500/50 glow-green" : "bg-white/5 border-white/10 hover:border-white/20"
                }`}
              >
                <Cpu className="h-5 w-5 mx-auto text-emerald-400 mb-1.5" />
                <span className="text-xs font-bold block text-white">Express API پروکسی</span>
                <span className="text-[9px] text-slate-500 font-mono">Bypasses CORS</span>
              </div>
            </div>

            {/* DOWN CONSOLE CONNECTORS */}
            <div className="text-slate-600 text-xs">↓ (ارتباط با هماهنگ‌ساز پس‌زمینه)</div>

            {/* MAIN CORE LOGIC ROW */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 w-full">
              <div 
                onClick={() => setActiveNode("telegram")}
                className={`p-4 rounded-xl cursor-pointer border transition-all text-center ${
                  activeNode === "telegram" ? "bg-emerald-500/10 border-emerald-500/50 glow-green" : "bg-white/5 border-white/10 hover:border-white/20"
                }`}
              >
                <Send className="h-5 w-5 mx-auto text-emerald-400 mb-1.5" />
                <span className="text-xs font-bold block text-white">ربات تلگرام</span>
                <span className="text-[9px] text-slate-500 font-mono">Interactive Bot</span>
              </div>

              <div 
                onClick={() => setActiveNode("db")}
                className={`p-4 rounded-xl cursor-pointer border transition-all text-center ${
                  activeNode === "db" ? "bg-emerald-500/10 border-emerald-500/50 glow-green" : "bg-white/5 border-white/10 hover:border-white/20"
                }`}
              >
                <Database className="h-5 w-5 mx-auto text-emerald-400 mb-1.5" />
                <span className="text-xs font-bold block text-white">دیتابیس SQLite</span>
                <span className="text-[9px] text-slate-500 font-mono">Persistent DB</span>
              </div>

              <div 
                onClick={() => setActiveNode("scanner")}
                className={`p-4 rounded-xl cursor-pointer border transition-all text-center ${
                  activeNode === "scanner" ? "bg-emerald-500/10 border-emerald-500/50 glow-green" : "bg-white/5 border-white/10 hover:border-white/20"
                }`}
              >
                <RefreshCw className="h-5 w-5 mx-auto text-emerald-400 mb-1.5" />
                <span className="text-xs font-bold block text-white">اسکنر پامپ پایتون</span>
                <span className="text-[9px] text-slate-500 font-mono">DSP Algorithm Core</span>
              </div>
            </div>
          </div>

          {/* DYNAMIC NODE DETAILS EXPANSION */}
          <motion.div 
            key={activeNode}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white/5 p-5 rounded-xl border border-white/10 mt-6"
          >
            <div className="flex justify-between items-center mb-2 flex-row-reverse">
              <span className="text-sm font-bold text-white">
                {nodes[activeNode as keyof typeof nodes].title}
              </span>
              <span className="text-[10px] text-emerald-400 font-mono bg-emerald-500/10 px-2 py-0.5 rounded">
                {nodes[activeNode as keyof typeof nodes].role}
              </span>
            </div>
            <div className="text-[10px] text-slate-500 font-mono mb-3">
              Tech Stack: {nodes[activeNode as keyof typeof nodes].tech}
            </div>
            <p className="text-xs text-slate-400 leading-relaxed font-sans">
              {nodes[activeNode as keyof typeof nodes].desc}
            </p>

            {/* Telegram Bot Live Integration & Simulation Controls */}
            {activeNode === "telegram" && (
              <div className="mt-5 pt-5 border-t border-white/5 space-y-4">
                <div className="flex items-center justify-between flex-row-reverse text-xs">
                  <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    تنظیمات و تست زنده ربات تلگرام
                  </span>
                  <span className="text-[10px] text-slate-500 font-mono">Status: Connected to API</span>
                </div>

                <div className="bg-black/40 border border-white/5 rounded-xl p-4 space-y-3 text-right">
                  <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
                    جهت دریافت نوتیفیکیشن‌های آنی ورود/خروج معاملات روی تلگرام خود، اطلاعات زیر را تکمیل کرده و دکمه <b>ارسال پیام تست</b> را بزنید تا ارتباط تایید شود:
                  </p>

                  <div className="space-y-3 font-sans">
                    {/* Token Input */}
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">توکن ربات تلگرام (Telegram Bot Token)</label>
                      <input
                        type="text"
                        value={telegramToken}
                        onChange={(e) => setTelegramToken(e.target.value)}
                        placeholder="مثال: 1234567890:ABCdefGhIJKlmNoPQRsTUVwxyZ"
                        className="w-full bg-black/60 border border-white/10 hover:border-white/20 focus:border-emerald-500 text-[11px] text-slate-200 font-mono px-3 py-1.5 rounded focus:outline-none transition-colors text-left"
                      />
                    </div>

                    {/* Chat ID Input */}
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">شناسه چت یا کانال (Telegram Chat ID / Channel ID)</label>
                      <input
                        type="text"
                        value={telegramChatId}
                        onChange={(e) => setTelegramChatId(e.target.value)}
                        placeholder="مثال: 987654321 یا 100123456789-"
                        className="w-full bg-black/60 border border-white/10 hover:border-white/20 focus:border-emerald-500 text-[11px] text-slate-200 font-mono px-3 py-1.5 rounded focus:outline-none transition-colors text-left"
                      />
                    </div>

                    {/* Action Buttons */}
                    <div className="flex gap-2 justify-start pt-1.5">
                      <button
                        onClick={handleTestTelegram}
                        disabled={testing}
                        className="flex-1 bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-500/40 text-black font-bold py-1.5 px-3 rounded text-[11px] transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Send className="h-3 w-3" />
                        {testing ? "در حال ارسال تست..." : "ارسال پیام تست تلگرام"}
                      </button>

                      <button
                        onClick={handleSaveTelegram}
                        className="bg-white/10 hover:bg-white/20 text-slate-200 font-bold py-1.5 px-3 rounded text-[11px] transition-all cursor-pointer"
                      >
                        ذخیره تنظیمات
                      </button>
                    </div>

                    {/* Test result status display */}
                    {testStatus.text && (
                      <div className={`text-[10px] p-2 rounded border text-right leading-relaxed ${
                        testStatus.type === "success" 
                          ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400" 
                          : "bg-rose-500/10 border-rose-500/20 text-rose-400"
                      }`}>
                        {testStatus.text}
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-3 border-t border-white/5 space-y-2">
                  <div className="flex items-center justify-between flex-row-reverse text-xs">
                    <span className="font-semibold text-slate-300">شبیه‌ساز دستور حذف تلگرامی (/remove)</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
                    برای حذف دستی نمادها و انتقال بلافاصله آن‌ها به لیست خنک‌کاری ۱۲ ساعته، دستور <code className="text-rose-400 font-mono">/remove [Symbol]</code> را شبیه‌سازی کنید:
                  </p>

                  {symbols.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {symbols.slice(0, 12).map((coin) => (
                        <button
                          key={coin.symbol}
                          onClick={() => {
                            if (onRemoveSymbol) {
                              onRemoveSymbol(coin.symbol);
                            }
                          }}
                          className="bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 hover:border-rose-500/40 text-rose-300 py-1.5 px-2 rounded text-[10px] transition-all font-mono tracking-wider flex items-center justify-center gap-1 cursor-pointer"
                          title={`حذف دستی ${coin.symbol} و خنک‌کاری ۱۲ ساعته`}
                        >
                          <span>/remove</span>
                          <span className="font-bold">{coin.symbol.replace("USDT", "")}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500 text-center py-2">
                      هیچ نماد فعالی در لیست جهت حذف شبیه‌سازی‌شده وجود ندارد.
                    </div>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        </div>
      </div>

      {/* COLUMN 2: DSP MATHEMATICS & THEORY PLAYGROUND (SPAN 5) */}
      <div className="lg:col-span-5 flex flex-col space-y-6 text-right">
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg flex flex-col space-y-4">
          <div className="flex items-center justify-end space-x-2 space-x-reverse flex-row-reverse">
            <BookOpen className="h-5 w-5 text-emerald-400" />
            <h3 className="text-lg font-display font-bold text-white">ریاضیات رگرسیون الگوریتم DSP</h3>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed mb-4 font-sans">
            الگوریتم DSP (محاسبه انحراف و کانال رگرسیون خطی) به جای اندیکاتورهای تاخیری از برازش دقیق ریاضی روی قیمت میانی HL2 برای پیش‌بینی امواج بیش‌خرید/بیش‌فروش استفاده می‌کند.
          </p>

          <div className="space-y-4 font-mono text-[11px] bg-black/50 p-4 rounded-xl border border-white/10 text-left" dir="ltr">
            <div>
              <span className="text-slate-500">// 1. Calculation of Candle Mid Price</span>
              <div className="text-slate-200">HL2 = (High + Low) / 2</div>
            </div>

            <div>
              <span className="text-slate-500">// 2. Slope of Linear Regression (Slope - m)</span>
              <div className="text-slate-200">m = [N∑(xy) - ∑x∑y] / [N∑(x²) - (∑x)²]</div>
            </div>

            <div>
              <span className="text-slate-500">// 3. Intercept of Linear Regression (Intercept - c)</span>
              <div className="text-slate-200">c = [∑y - m∑x] / N</div>
            </div>

            <div>
              <span className="text-slate-500">// 4. Standard Deviation of Residuals</span>
              <div className="text-slate-200">σ = √[ ∑(y_actual - y_predicted)² / N ]</div>
            </div>

            <div>
              <span className="text-slate-500">// 5. DSP Upper Band</span>
              <div className="text-emerald-400 font-bold text-xs">UpperLine = [m · (N-1) + c] + Multiplier · σ</div>
            </div>
          </div>
        </div>

        {/* MATH PLAYGROUND CONTROLS */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <h3 className="text-base font-display font-bold text-white mb-4 flex items-center justify-end space-x-2 space-x-reverse">
            <Sliders className="h-5 w-5 text-emerald-400" />
            <span>شبیه‌ساز تغییر پارامترهای ریاضی</span>
          </h3>

          <div className="space-y-4 text-xs font-sans">
            <div className="flex flex-col space-y-1">
              <div className="flex justify-between font-mono">
                <span className="text-emerald-400 font-bold">{mathLength} bars</span>
                <span className="text-slate-300">طول پنجره محاسباتی (N)</span>
              </div>
              <input
                type="range"
                min="50"
                max="300"
                step="10"
                value={mathLength}
                onChange={(e) => setMathLength(Number(e.target.value))}
                className="accent-emerald-500 bg-white/10 rounded h-1.5 cursor-pointer"
              />
            </div>

            <div className="flex flex-col space-y-1">
              <div className="flex justify-between font-mono">
                <span className="text-emerald-400 font-bold">{mathDeviation.toFixed(1)}x</span>
                <span className="text-slate-300">ضریب پهنای باند کانال (Multiplier)</span>
              </div>
              <input
                type="range"
                min="1.0"
                max="3.0"
                step="0.1"
                value={mathDeviation}
                onChange={(e) => setMathDeviation(Number(e.target.value))}
                className="accent-emerald-500 bg-white/10 rounded h-1.5 cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* CANDLE TIMEFRAME SETTINGS CARD */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <h3 className="text-base font-display font-bold text-white mb-4 flex items-center justify-end space-x-2 space-x-reverse">
            <TrendingUp className="h-5 w-5 text-emerald-400" />
            <span>تایم‌فریم استخراج کندل (۱۵۰ کندل رگرسیون)</span>
          </h3>

          <p className="text-xs text-slate-400 leading-relaxed mb-4 font-sans text-right">
            تایم‌فریمی که کندل‌های ۱۵۰تایی برای محاسبه کانال رگرسیون DSP روی آن استخراج می‌شود را انتخاب کنید. تغییر این مقدار باعث پاک‌سازی کندل‌های ذخیره‌شده فعلی و دریافت مجدد آن‌ها با تایم‌فریم جدید می‌شود.
          </p>

          <div className="grid grid-cols-2 gap-2">
            {(["1m", "5m"] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => onUpdateCandleTimeframe && onUpdateCandleTimeframe(tf)}
                className={`py-2.5 rounded-lg text-xs font-mono font-bold transition-all border cursor-pointer ${
                  candleTimeframe === tf
                    ? "bg-emerald-500/20 border-emerald-500 text-emerald-300"
                    : "bg-white/5 border-white/10 hover:border-white/20 text-slate-400"
                }`}
              >
                {tf === "1m" ? "۱ دقیقه (1m)" : "۵ دقیقه (5m)"}
              </button>
            ))}
          </div>

          <div className="mt-3 text-[10px] text-slate-500 text-center font-sans">
            تایم‌فریم فعلی: <span className="text-emerald-400 font-mono font-bold">{candleTimeframe}</span> — تمام درخواست‌های کندل (اسکنر، منوی تلگرام، نمودار انتخابی) از این تایم‌فریم استفاده می‌کنند.
          </div>
        </div>

        {/* AUTO-SCAN FREQUENCY SETTING */}
        <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
          <h3 className="text-base font-display font-bold text-white mb-4 flex items-center justify-end space-x-2 space-x-reverse">
            <RefreshCw className="h-5 w-5 text-emerald-400" />
            <span>فرکانس اسکن خودکار پس‌زمینه</span>
          </h3>

          <p className="text-xs text-slate-400 leading-relaxed mb-4 font-sans text-right">
            فرکانس اجرای اسکنر پس‌زمینه و بررسی کانال‌های رگرسیون را تعیین کنید. فرکانس‌های طولانی‌تر به پایداری سیستم در برابر نرخ محدودیت صرافی کمک می‌کنند.
          </p>

          <div className="grid grid-cols-4 gap-2">
            {[5, 10, 15, 30].map((mins) => (
              <button
                key={mins}
                onClick={() => onUpdateScanInterval && onUpdateScanInterval(mins)}
                className={`py-2 rounded-lg text-xs font-mono font-bold transition-all border cursor-pointer ${
                  scanInterval === mins
                    ? "bg-emerald-500/20 border-emerald-500 text-emerald-300"
                    : "bg-white/5 border-white/10 hover:border-white/20 text-slate-400"
                }`}
              >
                {mins}m
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
