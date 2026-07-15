import React, { useMemo } from "react";
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  Tooltip, 
  ResponsiveContainer, 
  LineChart, 
  Line, 
  CartesianGrid 
} from "recharts";
import { 
  Award, 
  TrendingUp, 
  Activity, 
  Calendar, 
  Smile, 
  Frown,
  TrendingDown,
  Percent
} from "lucide-react";
import { Trade } from "../types";

interface StatsTabProps {
  completedTrades: Trade[];
  accountBalance: number;
}

export default function StatsTab({ completedTrades, accountBalance }: StatsTabProps) {
  
  // Calculate analytics
  const stats = useMemo(() => {
    const total = completedTrades.length;
    if (total === 0) {
      return {
        total: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        grossProfit: 0,
        grossLoss: 0,
        profitFactor: 0,
        avgWin: 0,
        avgLoss: 0,
        netProfit: 0,
        netProfitPercent: 0,
      };
    }

    const wins = completedTrades.filter((t) => t.status === "WIN");
    const losses = completedTrades.filter((t) => t.status === "LOSS");
    const winRate = (wins.length / total) * 100;

    // Simulate standard position sizes of $1,000 for realistic USDT gains/losses
    let grossProfit = 0;
    let grossLoss = 0;

    wins.forEach((w) => {
      grossProfit += (1000 * (w.profitPercent || 4)) / 100;
    });

    losses.forEach((l) => {
      grossLoss += Math.abs((1000 * (l.profitPercent || -2)) / 100);
    });

    const netProfit = grossProfit - grossLoss;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit;

    const avgWin = wins.length > 0 ? grossProfit / wins.length : 0;
    const avgLoss = losses.length > 0 ? grossLoss / losses.length : 0;

    return {
      total,
      wins: wins.length,
      losses: losses.length,
      winRate,
      grossProfit,
      grossLoss,
      netProfit,
      profitFactor,
      avgWin,
      avgLoss,
    };
  }, [completedTrades]);

  // Breakdown of wins and losses by Day of the Week
  const dayOfWeekData = useMemo(() => {
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    
    const countMap = days.reduce((map, day) => {
      map[day] = { name: day, Wins: 0, Losses: 0 };
      return map;
    }, {} as Record<string, { name: string; Wins: number; Losses: number }>);

    completedTrades.forEach((t) => {
      const day = t.dayOfWeek || "Monday";
      if (countMap[day]) {
        if (t.status === "WIN") {
          countMap[day].Wins += 1;
        } else {
          countMap[day].Losses += 1;
        }
      }
    });

    // Translate English names to Persian for elegant visual display
    const persianDaysMap: Record<string, string> = {
      Monday: "دوشنبه",
      Tuesday: "سه‌شنبه",
      Wednesday: "چهارشنبه",
      Thursday: "پنج‌شنبه",
      Friday: "جمعه",
      Saturday: "شنبه",
      Sunday: "یکشنبه",
    };

    return days.map((day) => ({
      name: persianDaysMap[day] || day,
      Wins: countMap[day].Wins,
      Losses: countMap[day].Losses,
    }));
  }, [completedTrades]);

  // Equity Growth Curve Line Plot
  const equityCurveData = useMemo(() => {
    let baseBalance = accountBalance - stats.netProfit;
    const points = [{ index: 0, Balance: Number(baseBalance.toFixed(2)) }];

    // Reversing completed trades to plot chronologically (oldest first)
    const chronologicalTrades = [...completedTrades].reverse();

    chronologicalTrades.forEach((t, idx) => {
      const gainLossUsdt = (1000 * (t.profitPercent || 0)) / 100;
      baseBalance += gainLossUsdt;
      points.push({
        index: idx + 1,
        Balance: Number(baseBalance.toFixed(2)),
      });
    });

    return points;
  }, [completedTrades, accountBalance, stats]);

  return (
    <div className="space-y-8 text-right" id="stats-tab">
      
      {/* SUMMARY PERFORMANCE METRIC CARDS */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        
        {/* WIN RATE */}
        <div className="glass-card p-5 rounded-xl border border-white/10 shadow-md flex items-center justify-between flex-row-reverse">
          <div className="p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/20 text-emerald-400">
            <Percent className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block mb-1">نرخ برد (Win Rate)</span>
            <span className="text-xl font-bold font-mono text-emerald-400">
              {stats.winRate.toFixed(1)}%
            </span>
            <span className="text-[10px] text-slate-500 block font-sans">
              {stats.wins} برد / {stats.losses} باخت
            </span>
          </div>
        </div>

        {/* PROFIT FACTOR */}
        <div className="glass-card p-5 rounded-xl border border-white/10 shadow-md flex items-center justify-between flex-row-reverse">
          <div className="p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/20 text-emerald-400">
            <Award className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block mb-1">فاکتور سود (Profit Factor)</span>
            <span className={`text-xl font-bold font-mono ${stats.profitFactor >= 1.5 ? "text-emerald-400" : "text-amber-400"}`}>
              {stats.profitFactor.toFixed(2)}
            </span>
            <span className="text-[10px] text-slate-500 block font-sans">
              سود ناخالص / زیان ناخالص
            </span>
          </div>
        </div>

        {/* NET PROFIT */}
        <div className="glass-card p-5 rounded-xl border border-white/10 shadow-md flex items-center justify-between flex-row-reverse">
          <div className="p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/20 text-emerald-400">
            <TrendingUp className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block mb-1">سود خالص (P&L)</span>
            <span className={`text-xl font-bold font-mono ${stats.netProfit >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
              {stats.netProfit >= 0 ? "+" : ""}${stats.netProfit.toFixed(2)}
            </span>
            <span className="text-[10px] text-slate-500 block font-sans">
              سرمایه شبیه‌سازی شده
            </span>
          </div>
        </div>

        {/* AVERAGE WIN VS LOSS */}
        <div className="glass-card p-5 rounded-xl border border-white/10 shadow-md flex items-center justify-between flex-row-reverse">
          <div className="p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/20 text-emerald-400">
            <Activity className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block mb-1">میانگین برد به باخت</span>
            <span className="text-xl font-bold font-mono text-slate-100">
              ${stats.avgWin.toFixed(0)} : ${stats.avgLoss.toFixed(0)}
            </span>
            <span className="text-[10px] text-slate-500 block font-sans">
              نسبت: {stats.avgLoss > 0 ? (stats.avgWin / stats.avgLoss).toFixed(1) : stats.avgWin > 0 ? "Infinite" : "0"}
            </span>
          </div>
        </div>
      </div>

      {/* CHARTS CONTAINER */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        {/* EQUITY GROWTH CURVE (SPAN 7) */}
        <div className="lg:col-span-7 glass-card p-6 rounded-xl border border-white/10 shadow-lg flex flex-col space-y-4">
          <h3 className="text-base font-display font-bold text-white flex items-center space-x-2 space-x-reverse justify-start">
            <TrendingUp className="h-5 w-5 text-emerald-400" />
            <span>منحنی رشد دارایی (Equity Curve)</span>
          </h3>

          <div className="h-[280px] w-full bg-black/50 p-2 rounded-lg border border-white/10">
            {equityCurveData.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={equityCurveData} margin={{ top: 15, right: 15, left: 15, bottom: 5 }}>
                  <CartesianGrid stroke="rgba(255, 255, 255, 0.05)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="index" stroke="#94a3b8" fontSize={9} label={{ value: "تعداد معاملات", fill: "#94a3b8", position: "insideBottom", offset: -2 }} />
                  <YAxis stroke="#94a3b8" fontSize={9} domain={['auto', 'auto']} orientation="right" />
                  <Tooltip 
                    contentStyle={{ backgroundColor: "#0a0a0a", borderColor: "rgba(255, 255, 255, 0.1)", color: "#f1f5f9" }}
                    itemStyle={{ fontSize: "12px" }}
                  />
                  <Line type="monotone" dataKey="Balance" stroke="#10b981" strokeWidth={2.5} activeDot={{ r: 6 }} dot={true} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full w-full flex items-center justify-center text-slate-500 text-sm">
                نمودار رشد سرمایه با ثبت و اتمام اولین معامله فعال می‌شود.
              </div>
            )}
          </div>
        </div>

        {/* DAY OF THE WEEK WIN ANALYSIS (SPAN 5) */}
        <div className="lg:col-span-5 glass-card p-6 rounded-xl border border-white/10 shadow-lg flex flex-col space-y-4">
          <h3 className="text-base font-display font-bold text-white flex items-center space-x-2 space-x-reverse justify-start">
            <Calendar className="h-5 w-5 text-emerald-400" />
            <span>آنالیز عملکرد معاملاتی به تفکیک روز هفته</span>
          </h3>

          <div className="h-[280px] w-full bg-black/50 p-2 rounded-lg border border-white/10">
            {completedTrades.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dayOfWeekData} margin={{ top: 15, right: 10, left: 10, bottom: 5 }}>
                  <CartesianGrid stroke="rgba(255, 255, 255, 0.05)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={9} />
                  <YAxis stroke="#94a3b8" fontSize={9} allowDecimals={false} orientation="right" />
                  <Tooltip 
                    contentStyle={{ backgroundColor: "#0a0a0a", borderColor: "rgba(255, 255, 255, 0.1)", color: "#f1f5f9" }}
                    itemStyle={{ fontSize: "12px" }}
                  />
                  <Bar dataKey="Wins" name="بردها" fill="#10b981" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="Losses" name="باخت‌ها" fill="#ef4444" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full w-full flex items-center justify-center text-slate-500 text-sm">
                اطلاعات به تفکیک روز هفته با ثبت اولین معامله بارگذاری می‌شود.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}