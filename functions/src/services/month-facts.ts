import { addDays, shiftMonthKey } from "../dates";
import { MonthFacts, MonthTotals, Transaction } from "../types";
import { formatRupiah } from "./score-plan";

/** Asumsi kami: perubahan di bawah batas ini dianggap naik turun biasa. */
const NOTABLE_CHANGE = 0.1;
const NOTABLE_CATEGORY_CHANGE = 0.3;
/** Kategori kecil tidak disorot walau persennya besar. */
const MIN_CATEGORY_SHARE = 0.1;
const MIN_RECORDS = 5;
const MAX_CATEGORIES = 5;
/** Di awal bulan datanya masih sedikit, jadi yang diceritakan bulan lalu. */
const EARLY_DAYS = 7;

const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** 2026-12-03 jadi 3 Desember 2026. */
export function formatDate(date: string): string {
  return dateFormatter.format(new Date(date));
}

const isCounted = (tx: Transaction) => tx.status === "confirmed" && !tx.isDuplicate;

function getTotals(txs: Transaction[]): MonthTotals {
  const sum = (type: Transaction["type"]) =>
    txs.filter((tx) => tx.type === type).reduce((total, tx) => total + tx.amount, 0);
  const income = sum("income");
  const expense = sum("expense");
  return { income, expense, netProfit: income - expense, txCount: txs.length };
}

function getExpenseByCategory(txs: Transaction[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { type, category, amount } of txs) {
    if (type === "expense") totals.set(category, (totals.get(category) ?? 0) + amount);
  }
  return totals;
}

/** null kalau tidak ada pembandingnya. */
function getChange(current: number, previous: number): number | null {
  // Dibulatkan supaya naik tepat 10% tidak terbaca 9,99%.
  return previous > 0 ? Number((current / previous - 1).toFixed(4)) : null;
}

export function describeChange(change: number): string {
  const percent = Math.round(Math.abs(change) * 100);
  if (percent === 0) return "hampir sama";
  return `${change > 0 ? "naik" : "turun"} ${percent}%`;
}

/** Bulan yang diceritakan kalau user tidak memilih. null kalau belum ada transaksi. */
export function pickMonth(transactions: Transaction[], today: string): string | null {
  const thisMonth = today.slice(0, 7);
  const months = new Set(
    transactions
      .filter((tx) => isCounted(tx) && tx.monthKey <= thisMonth)
      .map((tx) => tx.monthKey)
  );
  const isEarly = Number(today.slice(8)) <= EARLY_DAYS;
  const preferred = isEarly ? shiftMonthKey(thisMonth, -1) : thisMonth;
  if (months.has(preferred)) return preferred;
  return [...months].sort().pop() ?? null;
}

/** Bulan berjalan dibandingkan dengan tanggal yang sama di bulan sebelumnya. */
export function compareMonth(
  transactions: Transaction[],
  monthKey: string,
  today: string
): MonthFacts {
  const getLastDate = (key: string) => addDays(`${shiftMonthKey(key, 1)}-01`, -1);
  const isPartial = monthKey === today.slice(0, 7) && today < getLastDate(monthKey);
  const period = {
    from: `${monthKey}-01`,
    to: isPartial ? today : getLastDate(monthKey),
  };
  const previousKey = shiftMonthKey(monthKey, -1);
  const sameDay = `${previousKey}-${today.slice(8)}`;
  const previousEnd = getLastDate(previousKey);
  const previousPeriod = {
    from: `${previousKey}-01`,
    to: isPartial && sameDay < previousEnd ? sameDay : previousEnd,
  };

  const getCounted = ({ from, to }: { from: string; to: string }) =>
    transactions.filter((tx) => isCounted(tx) && tx.date >= from && tx.date <= to);
  const currentTxs = getCounted(period);
  const previousTxs = getCounted(previousPeriod);
  const current = getTotals(currentTxs);
  const previous = previousTxs.length > 0 ? getTotals(previousTxs) : null;

  const previousCategories = getExpenseByCategory(previousTxs);
  const expenseCategories = [...getExpenseByCategory(currentTxs)]
    .map(([category, amount]) => ({
      category,
      amount,
      change: getChange(amount, previousCategories.get(category) ?? 0),
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, MAX_CATEGORIES);

  const highlights: MonthFacts["highlights"] = [];
  const hasEnough = current.txCount >= MIN_RECORDS;
  const isEarly = isPartial && Number(today.slice(8)) <= EARLY_DAYS;
  const comparison = isPartial
    ? "dibanding tanggal yang sama bulan sebelumnya"
    : "dari bulan sebelumnya";
  if (!hasEnough) {
    highlights.push({
      id: "few_records",
      tone: "info",
      text: `Baru ada ${current.txCount} transaksi, jadi belum bisa disimpulkan.`,
    });
  } else {
    if (current.netProfit < 0) {
      highlights.push({
        id: "loss",
        tone: "warning",
        text: `Rugi ${formatRupiah(-current.netProfit)}, karena pengeluaran lebih besar dari pemasukan.`,
      });
    }
    if (isEarly) {
      highlights.push({
        id: "early_month",
        tone: "info",
        text: "Bulannya baru mulai, jadi naik turunnya belum bisa disimpulkan.",
      });
    } else if (previous && previous.txCount >= MIN_RECORDS) {
      if (previous.netProfit < 0 && current.netProfit > 0) {
        highlights.push({
          id: "back_to_profit",
          tone: "good",
          text: `Sebelumnya rugi ${formatRupiah(-previous.netProfit)}, sekarang sudah laba ${formatRupiah(current.netProfit)}.`,
        });
      }
      const incomeChange = getChange(current.income, previous.income);
      const expenseChange = getChange(current.expense, previous.expense);
      if (incomeChange !== null && incomeChange <= -NOTABLE_CHANGE) {
        highlights.push({
          id: "income_down",
          tone: "warning",
          text: `Pemasukan ${describeChange(incomeChange)} ${comparison}.`,
        });
      }
      if (
        incomeChange !== null &&
        expenseChange !== null &&
        expenseChange >= NOTABLE_CHANGE &&
        expenseChange - incomeChange >= NOTABLE_CHANGE
      ) {
        highlights.push({
          id: "expense_faster",
          tone: "warning",
          text: `Pengeluaran ${describeChange(expenseChange)}, sedangkan pemasukan ${describeChange(incomeChange)} ${comparison}.`,
        });
      }
      const rising = expenseCategories.find(
        ({ amount, change }) =>
          change !== null &&
          change >= NOTABLE_CATEGORY_CHANGE &&
          change - (incomeChange ?? 0) >= NOTABLE_CHANGE &&
          amount >= current.expense * MIN_CATEGORY_SHARE
      );
      if (rising) {
        highlights.push({
          id: "category_up",
          tone: "warning",
          text: `Pengeluaran ${rising.category} ${describeChange(rising.change!)} jadi ${formatRupiah(rising.amount)}.`,
        });
      }
      if (incomeChange !== null && incomeChange >= NOTABLE_CHANGE) {
        highlights.push({
          id: "income_up",
          tone: "good",
          text: `Pemasukan ${describeChange(incomeChange)} ${comparison}.`,
        });
      }
    }
  }

  const pendingCount = transactions.filter(
    (tx) => tx.status === "draft" && tx.date >= period.from && tx.date <= period.to
  ).length;
  if (pendingCount > 0) {
    highlights.push({
      id: "pending",
      tone: "info",
      text: `Ada ${pendingCount} transaksi yang belum dicek, jadi belum ikut dihitung.`,
    });
  }

  return {
    monthKey,
    isPartial,
    isEarly,
    period,
    comparedTo: previous ? previousPeriod : null,
    current,
    previous,
    expenseCategories,
    highlights,
  };
}
