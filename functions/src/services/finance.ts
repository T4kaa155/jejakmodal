import { shiftMonthKey } from "../dates";
import { IdeaFinance, MonthlySummary, Transaction } from "../types";


export function calculateMonthlySummaries(
  transactions: Transaction[]
): MonthlySummary[] {
  const validTxs = transactions.filter(
    (tx) => tx.status === "confirmed" && !tx.isDuplicate
  );

  const grouped = new Map<string, Transaction[]>();
  for (const tx of validTxs) {
    const list = grouped.get(tx.monthKey) ?? [];
    list.push(tx);
    grouped.set(tx.monthKey, list);
  }

  const nowIso = new Date().toISOString();
  const summaries: MonthlySummary[] = [];

  for (const [monthKey, txs] of grouped.entries()) {
    let totalIncome = 0;
    let totalExpense = 0;
    let digitalIncome = 0;

    for (const tx of txs) {
      if (tx.type === "income") {
        totalIncome += tx.amount;
        if (tx.channel === "qris" || tx.channel === "transfer") {
          digitalIncome += tx.amount;
        }
      } else if (tx.type === "expense") {
        totalExpense += tx.amount;
      }
    }

    const netProfit = totalIncome - totalExpense;
    const digitalTxRatio =
      totalIncome > 0 ? Number((digitalIncome / totalIncome).toFixed(4)) : 0;

    summaries.push({
      monthKey,
      totalIncome,
      totalExpense,
      netProfit,
      digitalIncome,
      digitalTxRatio,
      txCount: txs.length,
      updatedAt: nowIso,
    });
  }

  summaries.sort((a, b) => a.monthKey.localeCompare(b.monthKey));
  return summaries;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UNDATED_GAP_DAYS = 90;

/** File yang persis sama diupload ulang. Tanggalnya bisa terbaca beda oleh AI. */
function isSameFile(newTx: Transaction, tx: Transaction): boolean {
  return (
    newTx.sourceType !== "manual" &&
    newTx.sourceId !== undefined &&
    newTx.sourceId === tx.sourceId &&
    newTx.type === tx.type &&
    newTx.amount === tx.amount
  );
}

/** Isi yang sama di file berbeda, misal nota difoto ulang atau chat diekspor ulang. */
function isResend(newTx: Transaction, tx: Transaction): boolean {
  return (
    newTx.sourceType !== "manual" &&
    newTx.sourceType === tx.sourceType &&
    newTx.date === tx.date &&
    newTx.amount === tx.amount
  );
}

/** Apakah ada nama barang atau ukuran yang sama. "FL 280" dan "FL280" dianggap cocok. */
function hasSharedItem(a: Transaction, b: Transaction): boolean {
  const target = b.description.toLowerCase().replace(/[^a-z0-9]/g, "");
  return a.description
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => word.length >= 3 && target.includes(word));
}

/** Nota tanpa tanggal, misal nota tulis tangan dan struk dari satu pembelian. */
function isUndatedMatch(newTx: Transaction, tx: Transaction): boolean {
  if (newTx.sourceType !== "receipt_img" || tx.sourceType !== "receipt_img") {
    return false;
  }
  if (!newTx.isDateGuessed && !tx.isDateGuessed) return false;

  const dayGap = Math.abs(
    new Date(newTx.date).getTime() - new Date(tx.date).getTime()
  );
  return (
    dayGap <= MAX_UNDATED_GAP_DAYS * ONE_DAY_MS &&
    newTx.amount === tx.amount &&
    (hasSharedItem(newTx, tx) || hasSharedItem(tx, newTx))
  );
}

/** Transaksi yang sama tercatat dari dua sumber, misal chat WA dan mutasi QRIS. */
function isCrossSourceMatch(newTx: Transaction, tx: Transaction): boolean {
  if (tx.isDuplicate || tx.sourceType === newTx.sourceType) return false;

  // Cara bayar yang diketik user bisa dipercaya: tunai tidak mungkin ada di mutasi QRIS.
  const isTyped = newTx.sourceType === "manual" || tx.sourceType === "manual";
  if (isTyped && (newTx.channel === "cash") !== (tx.channel === "cash")) return false;

  const dayGap = Math.abs(
    new Date(newTx.date).getTime() - new Date(tx.date).getTime()
  );
  if (isNaN(dayGap) || dayGap > ONE_DAY_MS) return false;

  const maxAmount = Math.max(newTx.amount, tx.amount);
  return Math.abs(newTx.amount - tx.amount) <= maxAmount * 0.01;
}

/**
 * savedTxs: yang sudah tersimpan sebelum kiriman ini. sameRequestTxs: yang datang
 * bersamaan, jadi nominal kembar dari sumber yang sama bukan kiriman ulang.
 * Tiap transaksi cuma bisa jadi pasangan satu kali per jenis sumber.
 */
export function detectDuplicateTransaction(
  newTx: Transaction,
  savedTxs: Transaction[],
  sameRequestTxs: Transaction[] = []
): { isDuplicate: boolean; matchedTxId?: string } {
  const allTxs = [...savedTxs, ...sameRequestTxs];
  const alreadyMatched = new Set(
    allTxs
      .filter((tx) => tx.sourceType === newTx.sourceType)
      .map((tx) => tx.duplicateOf)
  );
  const isFree = (tx: Transaction) =>
    tx.type === newTx.type && !alreadyMatched.has(tx.id ?? "");

  const match =
    savedTxs.find((tx) => isSameFile(newTx, tx)) ??
    savedTxs.find((tx) => isFree(tx) && isResend(newTx, tx)) ??
    allTxs.find((tx) => isFree(tx) && isUndatedMatch(newTx, tx)) ??
    allTxs.find((tx) => isFree(tx) && isCrossSourceMatch(newTx, tx));

  return match
    ? { isDuplicate: true, matchedTxId: match.id }
    : { isDuplicate: false };
}

/**
 * Kalau transaksi aslinya dihapus, salinan pertama menggantikannya dan tetap draft
 * sampai dikonfirmasi. Salinan lain menunjuk ke pengganti itu.
 */
export function relinkDuplicates(
  deleted: Transaction,
  remaining: Transaction[]
): Transaction[] {
  const copies = remaining.filter((tx) => tx.duplicateOf === deleted.id);
  const newTarget = deleted.duplicateOf ?? copies[0]?.id;
  return copies.map((tx) => {
    if (tx.id !== newTarget) return { ...tx, duplicateOf: newTarget };
    const { duplicateOf: _removed, ...original } = tx;
    return { ...original, isDuplicate: false };
  });
}

/**
 * Bulan yang dipakai menilai omzet dan laba: maksimal 6 bulan kalender yang sudah
 * selesai. Bulan kosong di antaranya dihitung nol. Bulan berjalan belum lengkap,
 * jadi cuma dipakai kalau belum ada bulan lain.
 */
export function getScoringMonths(
  summaries: MonthlySummary[],
  currentMonthKey: string,
  monthsCount = 6
): MonthlySummary[] {
  const byMonth = new Map(summaries.map((s) => [s.monthKey, s]));
  const keys = [...byMonth.keys()].filter((key) => key <= currentMonthKey).sort();
  if (keys.length === 0) return [];

  const first = keys[0];
  if (first === currentMonthKey) return [byMonth.get(first)!];

  const newest = keys[keys.length - 1];
  const last =
    newest === currentMonthKey ? shiftMonthKey(currentMonthKey, -1) : newest;

  const months: MonthlySummary[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    const monthKey = shiftMonthKey(last, -i);
    if (monthKey < first) continue;
    months.push(
      byMonth.get(monthKey) ?? {
        monthKey,
        totalIncome: 0,
        totalExpense: 0,
        netProfit: 0,
        digitalIncome: 0,
        digitalTxRatio: 0,
        txCount: 0,
        updatedAt: "",
      }
    );
  }
  return months;
}

export function getAverageNetProfit(
  summaries: MonthlySummary[],
  monthsCount = 6
): number {
  if (summaries.length === 0) return 0;

  const recent = summaries.slice(-monthsCount);
  const totalProfit = recent.reduce((sum, item) => sum + item.netProfit, 0);
  return Math.round(totalProfit / recent.length);
}

/** Batas aman perubahan harga, dihitung dari omzet menu itu saja (belum termasuk modal). */
export function calculateIdeaFinance(
  averageNetProfit: number | null,
  currentPrice?: number,
  newPrice?: number
): IdeaFinance {
  if (currentPrice === undefined || newPrice === undefined) {
    return { averageNetProfit, maxCustomerLoss: null, note: null };
  }
  if (newPrice > currentPrice) {
    const maxCustomerLoss = Number((1 - currentPrice / newPrice).toFixed(4));
    return {
      averageNetProfit,
      maxCustomerLoss,
      note: `Omzet produk ini baru turun kalau lebih dari ${Math.round(maxCustomerLoss * 100)}% pembelinya berhenti beli.`,
    };
  }
  const extraBuyers = Math.ceil(((currentPrice - newPrice) * 100) / newPrice);
  return {
    averageNetProfit,
    maxCustomerLoss: null,
    note: `Supaya omzet produk ini nggak turun, pembelinya perlu bertambah minimal ${extraBuyers}%.`,
  };
}
