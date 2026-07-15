import React, { useState } from "react";
import { 
  XSquare, 
  RefreshCw, 
  TrendingUp, 
  TrendingDown, 
  Clock, 
  CheckCircle, 
  XCircle, 
  Download,
  AlertCircle,
  HelpCircle,
  ExternalLink,
  Trash2
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Trade } from "../types";

interface TradesTabProps {
  activeTrades: Trade[];
  completedTrades: Trade[];
  currentPrices: Record<string, number>;
  onCloseTrade: (id: string, exitPrice: number) => void;
  onDeleteTrade: (id: string) => void;
  onUpdateTradeReg: (id: string, reg: "up" | "down" | "") => void;
  onUpdateTradeFields: (id: string, fields: Partial<Trade>) => void;
  onUpdateTradeTpSl: (id: string, tpPercent: number, slPercent: number) => void;
  onForceTriggerTrade: (id: string, type: "win" | "loss") => void;
  onViewSymbol?: (symbol: string) => void;
  onDeleteCompletedTrade?: (id: string) => void;
}

export default function TradesTab({
  activeTrades,
  completedTrades,
  currentPrices,
  onCloseTrade,
  onDeleteTrade,
  onUpdateTradeReg,
  onUpdateTradeFields,
  onUpdateTradeTpSl,
  onForceTriggerTrade,
  onViewSymbol,
  onDeleteCompletedTrade,
}: TradesTabProps) {
  const [exporting, setExporting] = useState<boolean>(false);

  // Calculate live PNL of a trade
  const calculateLivePnl = (trade: Trade) => {
    const currentPrice = currentPrices[trade.symbol] || trade.entryPrice;
    
    let pnlPercent = 0;
    if (trade.tradeType === "long") {
      pnlPercent = ((currentPrice - trade.entryPrice) / trade.entryPrice) * 100;
    } else {
      pnlPercent = ((trade.entryPrice - currentPrice) / trade.entryPrice) * 100;
    }

    // Use the actual trade's positionSize if available, otherwise fall back to 1000 for legacy trades
    const positionSize = trade.positionSize || 1000;
    const pnlUsdt = (positionSize * pnlPercent) / 100;

    return {
      pnlPercent,
      pnlUsdt,
      currentPrice,
    };
  };

  const handleExportCSV = () => {
    setExporting(true);
    setTimeout(() => {
      const headers = ["ردیف", "نماد", "تاریخ ورود", "روز", "ساعت ورود", "قیمت ورود", "نوع معامله", "نوع سیگنال", "روند", "TP%", "SL%", "قیمت خروج", "نتیجه", "حجم معامله", "سود/ضرر %", "سود/ضرر دلاری"];
      
      const rows = completedTrades.map((t, idx) => {
        const pnlUsdt = t.positionSize ? t.positionSize * (t.profitPercent || 0) / 100 : (1000 * (t.profitPercent || 0) / 100);
        let sigType = "سیگنال";
        if (t.candleType === "break") sigType = "بریک";
        else if (t.candleType === "orderblock") sigType = "اوردربلاک";

        return [
          idx + 1,
          t.symbol,
          t.entryDate,
          t.dayOfWeek,
          t.entryTime,
          t.entryPrice,
          t.tradeType === "long" ? "لانگ" : "شورت",
          sigType,
          t.reg === "up" ? "صعودی" : t.reg === "down" ? "نزولی" : "نامشخص",
          t.tpPercent,
          t.slPercent,
          t.exitPrice || "—",
          t.status === "WIN" ? "برد" : "باخت",
          t.positionSize ? t.positionSize.toFixed(1) : "1000",
          t.profitPercent !== undefined && t.profitPercent !== null ? t.profitPercent.toFixed(2) + "%" : "—",
          pnlUsdt.toFixed(2) + "$",
        ];
      });

      const csvContent = "data:text/csv;charset=utf-8,\uFEFF" 
        + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
      
      const encodedUri = encodeURI(csvContent);
      const link = document.createElement("a");
      link.setAttribute("href", encodedUri);
      link.setAttribute("download", `dsp_trades_export_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setExporting(false);
    }, 800);
  };

  return (
    <div className="space-y-8" id="trades-tab">
      
      {/* ACTIVE TRADES MONITOR */}
      <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center space-x-2">
            <RefreshCw className="h-5 w-5 text-emerald-400 animate-spin-slow" />
            <h3 className="text-lg font-display font-bold text-white">معاملات فعال و نظارت P&L</h3>
          </div>
          <span className="bg-black/50 text-slate-400 text-xs px-2.5 py-1 rounded-full border border-white/10 font-mono">
            {activeTrades.length} معامله باز
          </span>
        </div>

        {activeTrades.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] font-sans text-slate-300">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 uppercase tracking-wider font-semibold text-[10px]">
                  <th className="py-2 px-1.5">نماد</th>
                  <th className="py-2 px-1.5">جهت</th>
                  <th className="py-2 px-1.5">حجم / اهرم (Size)</th>
                  <th className="py-2 px-1.5">ساعت ورود</th>
                  <th className="py-2 px-1.5">قیمت ورود</th>
                  <th className="py-2 px-1.5">قیمت فعلی</th>
                  <th className="py-2 px-1.5">حد سود (TP)</th>
                  <th className="py-2 px-1.5">حد ضرر (SL)</th>
                  <th className="py-2 px-1.5 text-center">نوع سیگنال</th>
                  <th className="py-2 px-1.5 text-center">روند تکمیل</th>
                  <th className="py-2 px-1.5 text-right">سود / زیان PNL</th>
                  <th className="py-2 px-1.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono">
                <AnimatePresence>
                  {activeTrades.map((trade) => {
                    const { pnlPercent, pnlUsdt, currentPrice } = calculateLivePnl(trade);
                    const isWin = pnlPercent >= 0;
                    const hasTrend = trade.reg !== "";

                    return (
                      <motion.tr
                        key={trade.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, x: -50 }}
                        transition={{ duration: 0.2 }}
                        className="hover:bg-white/5"
                      >
                        <td className="py-2 px-1.5 font-display font-semibold text-white whitespace-nowrap text-[11px]">
                          <a
                            href={`https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX:${trade.symbol}.P`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-emerald-400 hover:underline transition-colors flex items-center space-x-1 space-x-reverse cursor-pointer text-left group w-fit"
                            title="مشاهده نمودار در TradingView"
                          >
                            <span>{trade.symbol}.P</span>
                            <ExternalLink className="h-2.5 w-2.5 text-slate-500 group-hover:text-emerald-400 opacity-60 group-hover:opacity-100 transition-opacity" />
                          </a>
                        </td>
                        <td className="py-2 px-1.5 whitespace-nowrap">
                          {trade.tradeType === "long" ? (
                            <span className="text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded font-bold border border-emerald-500/20 flex items-center w-fit space-x-0.5 text-[10px]">
                              <TrendingUp className="h-2.5 w-2.5 shrink-0" />
                              <span>Long</span>
                            </span>
                          ) : (
                            <span className="text-rose-400 bg-rose-500/10 px-1.5 py-0.5 rounded font-bold border border-rose-500/20 flex items-center w-fit space-x-0.5 text-[10px]">
                              <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                              <span>Short</span>
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-1.5 text-slate-300 font-sans text-[10px] whitespace-nowrap">
                          <span className="block font-semibold text-slate-200">
                            ${(trade.positionSize || 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                          </span>
                          <span className="text-[9px] text-slate-500 font-mono block">
                            اهرم: {trade.leverage || 10}x
                          </span>
                        </td>
                        <td className="py-2 px-1.5 text-slate-400 font-sans whitespace-nowrap text-[10px]">
                          {trade.entryTime}
                        </td>
                        <td className="py-2 px-1.5 text-slate-300 whitespace-nowrap text-[10px]">
                          ${trade.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}
                        </td>
                        <td className="py-2 px-1.5 text-amber-400 whitespace-nowrap text-[10px]">
                          ${currentPrice.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}
                        </td>
                        <td className="py-2 px-1.5 text-emerald-400/90 font-medium whitespace-nowrap text-[10px]">
                          <div className="flex items-center gap-1">
                            <input
                              key={`tp-${trade.id}-${trade.tpPercent}`}
                              type="number"
                              step="0.1"
                              min="0.1"
                              defaultValue={trade.tpPercent}
                              title="ویرایش درصد حد سود (TP%) این معامله - مستقل از بقیه معاملات"
                              onKeyDown={(e) => {
                                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                              }}
                              onBlur={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val) && val > 0 && val !== trade.tpPercent) {
                                  onUpdateTradeTpSl(trade.id, val, trade.slPercent);
                                } else {
                                  e.target.value = String(trade.tpPercent);
                                }
                              }}
                              className="w-11 bg-black/60 border border-emerald-500/25 hover:border-emerald-500/50 rounded px-1 py-0.5 text-emerald-300 text-[10px] text-center focus:outline-none focus:border-emerald-500 transition-colors"
                            />
                            <span className="text-[9px]">%</span>
                          </div>
                          <span className="text-[9px] text-slate-500 block mt-0.5">
                            ${trade.tpPrice.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}
                          </span>
                        </td>
                        <td className="py-2 px-1.5 text-rose-400/90 font-medium whitespace-nowrap text-[10px]">
                          <div className="flex items-center gap-1">
                            <input
                              key={`sl-${trade.id}-${trade.slPercent}`}
                              type="number"
                              step="0.1"
                              min="0.1"
                              defaultValue={trade.slPercent}
                              title="ویرایش درصد حد ضرر (SL%) این معامله - حجم پوزیشن هم متناسب با آن دوباره محاسبه می‌شود تا ریسک دلاری ثابت بماند"
                              onKeyDown={(e) => {
                                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                              }}
                              onBlur={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val) && val > 0 && val !== trade.slPercent) {
                                  onUpdateTradeTpSl(trade.id, trade.tpPercent, val);
                                } else {
                                  e.target.value = String(trade.slPercent);
                                }
                              }}
                              className="w-11 bg-black/60 border border-rose-500/25 hover:border-rose-500/50 rounded px-1 py-0.5 text-rose-300 text-[10px] text-center focus:outline-none focus:border-rose-500 transition-colors"
                            />
                            <span className="text-[9px]">%</span>
                          </div>
                          <span className="text-[9px] text-slate-500 block mt-0.5">
                            ${trade.slPrice.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}
                          </span>
                        </td>
                        
                        {/* Interactive Candle Type (Signal Type) Selector */}
                        <td className="py-2 px-1.5 text-center font-sans whitespace-nowrap">
                          <select
                            value={trade.candleType || "signal"}
                            onChange={(e) => onUpdateTradeFields(trade.id, { candleType: e.target.value as "signal" | "break" | "orderblock" })}
                            className="bg-black/60 border border-white/15 hover:border-white/30 text-[10px] rounded px-1.5 py-0.5 text-slate-200 text-center font-sans focus:outline-none focus:border-emerald-500 transition-colors cursor-pointer"
                          >
                            <option value="signal">سیگنال</option>
                            <option value="break">بریک</option>
                            <option value="orderblock">اوردربلاک</option>
                          </select>
                        </td>

                        {/* Interactive Regression Trend (روند) Selector */}
                        <td className="py-2 px-1.5 text-center font-sans whitespace-nowrap">
                          <select
                            value={trade.reg}
                            onChange={(e) => onUpdateTradeFields(trade.id, { reg: e.target.value as "up" | "down" | "" })}
                            className={`border text-[10px] rounded px-1.5 py-0.5 text-center font-sans focus:outline-none transition-colors cursor-pointer ${
                              trade.reg === "up" 
                                ? "bg-emerald-950/40 text-emerald-400 border-emerald-500/30" 
                                : trade.reg === "down"
                                ? "bg-rose-950/40 text-rose-400 border-rose-500/30"
                                : "bg-black/60 text-amber-400 border-amber-500/30"
                            }`}
                          >
                            <option value="" className="text-slate-400 bg-[#0f0f0f]">روند؟</option>
                            <option value="up" className="text-emerald-400 bg-[#0f0f0f]">صعودی</option>
                            <option value="down" className="text-rose-400 bg-[#0f0f0f]">نزولی</option>
                          </select>
                        </td>

                        {/* Real-time fluctuating PNL */}
                        <td className="py-2 px-1.5 text-right whitespace-nowrap text-[11px]">
                          <span className={`font-bold ${isWin ? "text-emerald-400" : "text-rose-400"}`}>
                            {isWin ? "+" : ""}
                            {pnlPercent.toFixed(2)}%
                          </span>
                          <span className="text-[9px] text-slate-500 block">
                            {isWin ? "+" : ""}${pnlUsdt.toFixed(2)}
                          </span>
                        </td>

                        {/* Simulation close actions */}
                        <td className="py-2 px-1.5 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center space-x-1 space-x-reverse">
                            {/* Close manually */}
                            <button
                              onClick={() => onCloseTrade(trade.id, currentPrice)}
                              title="بستن دستی"
                              className="p-1 text-slate-400 hover:text-white bg-black/50 border border-white/10 hover:border-white/20 rounded transition cursor-pointer"
                            >
                              <XSquare className="h-3.5 w-3.5" />
                            </button>
                            
                            {/* Force win / loss simulation trigger */}
                            <button
                              onClick={() => onForceTriggerTrade(trade.id, "win")}
                              title="شبیه‌سازی برخورد به TP"
                              className="px-1 py-0.5 bg-black/50 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20 text-[8px] rounded font-bold transition cursor-pointer"
                            >
                              TP
                            </button>
                            <button
                              onClick={() => onForceTriggerTrade(trade.id, "loss")}
                              title="شبیه‌سازی برخورد به SL"
                              className="px-1 py-0.5 bg-black/50 border border-rose-500/30 text-rose-400 hover:bg-rose-500/20 text-[8px] rounded font-bold transition cursor-pointer"
                            >
                              SL
                            </button>
                            
                            {/* Delete */}
                            <button
                              onClick={() => onDeleteTrade(trade.id)}
                              title="حذف فوری"
                              className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded transition cursor-pointer"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </motion.tr>
                    );
                  })}
                </AnimatePresence>
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-12 text-center text-slate-500 flex flex-col items-center justify-center space-y-2">
            <Clock className="h-8 w-8 text-slate-700" />
            <p className="text-sm">هیچ معامله فعالی در حال حاضر ثبت نشده است.</p>
            <p className="text-xs text-slate-600">برای ثبت معامله، به بخش اسکنر نمادها رفته و خرید لانگ یا شورت را انتخاب کنید.</p>
          </div>
        )}
      </div>

      {/* COMPLETED TRADES HISTORY LOG */}
      <div className="glass-card p-6 rounded-xl border border-white/10 shadow-lg">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center space-x-2">
            <CheckCircle className="h-5 w-5 text-emerald-400" />
            <h3 className="text-lg font-display font-bold text-white">تاریخچه معاملات و ثبت در اکسل (DSP Log)</h3>
          </div>
          
          {completedTrades.length > 0 && (
            <button
              onClick={handleExportCSV}
              disabled={exporting}
              className="flex items-center space-x-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-all shadow-sm cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exporting ? "در حال ایجاد خروجی..." : "خروجی اکسل (CSV)"}</span>
            </button>
          )}
        </div>

        {completedTrades.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] font-sans text-slate-300">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 uppercase tracking-wider font-semibold text-[10px]">
                  <th className="py-2 px-1.5 text-center">ردیف</th>
                  <th className="py-2 px-1.5">نماد</th>
                  <th className="py-2 px-1.5">تاریخ ورود</th>
                  <th className="py-2 px-1.5 text-center">روز</th>
                  <th className="py-2 px-1.5 text-center">جهت</th>
                  <th className="py-2 px-1.5">قیمت ورود</th>
                  <th className="py-2 px-1.5">قیمت خروج</th>
                  <th className="py-2 px-1.5 text-center">نوع سیگنال</th>
                  <th className="py-2 px-1.5 text-center">روند</th>
                  <th className="py-2 px-1.5 text-center">نتیجه</th>
                  <th className="py-2 px-1.5 text-right">سود / زیان %</th>
                  <th className="py-2 px-1.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono">
                {completedTrades.map((trade, idx) => {
                  const isWin = trade.status === "WIN";
                  return (
                    <tr key={trade.id} className="hover:bg-white/5 text-[11px]">
                      <td className="py-2 px-1.5 text-slate-500 font-bold text-center">{idx + 1}</td>
                      <td className="py-2 px-1.5 font-display font-semibold text-white whitespace-nowrap">
                        <a
                          href={`https://www.tradingview.com/chart/3ttFrJSX/?symbol=BITUNIX:${trade.symbol}.P`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-emerald-400 hover:underline transition-colors flex items-center space-x-1 space-x-reverse cursor-pointer text-left group w-fit"
                          title="مشاهده نمودار در TradingView"
                        >
                          <span>{trade.symbol}.P</span>
                          <ExternalLink className="h-2.5 w-2.5 text-slate-500 group-hover:text-emerald-400 opacity-60 group-hover:opacity-100 transition-opacity" />
                        </a>
                      </td>
                      <td className="py-2 px-1.5 text-slate-400 font-sans whitespace-nowrap text-[10px]">
                        {trade.entryDate} <span className="text-[9px] block font-mono text-slate-500">{trade.entryTime}</span>
                      </td>
                      <td className="py-2 px-1.5 font-sans text-slate-400 text-center whitespace-nowrap text-[10px]">{trade.dayOfWeek}</td>
                      <td className="py-2 px-1.5 text-center whitespace-nowrap">
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                          trade.tradeType === "long" ? "text-emerald-400 bg-emerald-500/10 border border-emerald-500/20" : "text-rose-400 bg-rose-500/10 border border-rose-500/20"
                        }`}>
                          {trade.tradeType.toUpperCase()}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-slate-300 whitespace-nowrap text-[10px]">${trade.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}</td>
                      <td className="py-2 px-1.5 text-amber-500 whitespace-nowrap text-[10px]">${trade.exitPrice?.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 }) || "—"}</td>
                      <td className="py-2 px-1.5 text-center font-sans whitespace-nowrap text-[10px]">
                        <span className="text-slate-400 bg-black/50 px-1.5 py-0.5 rounded border border-white/10 text-[9px]">
                          {trade.candleType === "signal" ? "سیگنال" : trade.candleType === "break" ? "بریک" : "اوردربلاک"}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-center font-sans whitespace-nowrap text-[10px]">
                        <span className={`text-[9px] px-1.5 py-0.5 rounded ${trade.reg === "up" ? "text-emerald-400 bg-emerald-500/10 border border-emerald-500/20" : trade.reg === "down" ? "text-rose-400 bg-rose-500/10 border border-rose-500/20" : "text-slate-500"}`}>
                          {trade.reg === "up" ? "صعودی" : trade.reg === "down" ? "نزولی" : "—"}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-center whitespace-nowrap">
                        <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold ${
                          isWin ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-rose-500/10 text-rose-400 border border-rose-500/20"
                        }`}>
                          {isWin ? "WIN ✅" : "LOSS ❌"}
                        </span>
                      </td>
                      <td className={`py-2 px-1.5 text-right font-bold whitespace-nowrap text-[11px] ${isWin ? "text-emerald-400" : "text-rose-400"}`}>
                        <span className="block">{isWin ? "+" : ""}{trade.profitPercent?.toFixed(2)}%</span>
                        <span className="text-[9px] text-slate-500 font-mono block">
                          {isWin ? "+" : ""}${( (trade.positionSize || 1000) * (trade.profitPercent || 0) / 100 ).toFixed(2)}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-center whitespace-nowrap">
                        <button
                          onClick={() => onDeleteCompletedTrade?.(trade.id)}
                          title="حذف معامله از آرشیو و لیست پایش"
                          className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded transition cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-slate-500 font-sans">
            هنوز هیچ معامله بسته‌شده‌ای ثبت نشده است. معاملات تکمیل شده در این بخش ذخیره می‌شوند.
          </div>
        )}
      </div>
    </div>
  );
}