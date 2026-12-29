import { MonthlySummary, Transaction } from "../types";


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

export function detectDuplicateTransaction(
  newTx: Transaction,
  existingTxs: Transaction[]
): { isDuplicate: boolean; matchedTxId?: string } {
  const newTime = new Date(newTx.date).getTime();
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  for (const tx of existingTxs) {
    if (tx.isDuplicate) continue;
    if (tx.type !== newTx.type) continue;
    if (tx.sourceType === newTx.sourceType) continue;
    
    const existingTime = new Date(tx.date).getTime();
    if (isNaN(newTime) || isNaN(existingTime)) continue;
    if (Math.abs(newTime - existingTime) > ONE_DAY_MS) continue;

    const maxAmount = Math.max(newTx.amount, tx.amount);
    const diff = Math.abs(newTx.amount - tx.amount);
    if (maxAmount > 0 && diff <= maxAmount * 0.01) {
      return { isDuplicate: true, matchedTxId: tx.id };
    }
  }

  return { isDuplicate: false };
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