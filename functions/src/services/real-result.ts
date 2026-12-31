import { addDays } from "../dates";
import { Idea, IdeaTest, RealResult, SalesPeriod, Transaction } from "../types";

const MAX_WEEKS = 4;
const MIN_MENU_SALES = 10;
/** Di bawah ini, catatannya kemungkinan total harian, jadi tidak menggambarkan jumlah pembeli. */
const MIN_SALES_PER_DAY = 2;
/** Rentang naik turun lebih lebar dari ini (sekitar 1,5 kali lipat) belum bisa disimpulkan. */
const MAX_MARGIN = Math.log(1.5);
/** Tebakan turun kurang dari ini dianggap sama dengan "tidak berubah". */
const MIN_PREDICTED_LOSS = 0.1;

type Sale = Pick<Transaction, "date" | "amount" | "description">;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

function mentionsMenu(sale: Sale, idea: Idea): boolean {
  const words = (idea.menuName ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const description = sale.description.toLowerCase();
  return words.length > 0 && words.every((word) => description.includes(word));
}

function describeChange(change: number): string {
  const percent = Math.round(Math.abs(change) * 100);
  if (percent === 0) return "tetap";
  return `${change > 0 ? "naik" : "turun"} ${percent}%`;
}

const round = (value: number) => Number(value.toFixed(4));

/**
 * Bandingkan jumlah penjualan sebelum dan sesudah ide dijalankan dengan tebakan Ruang Uji.
 * Panjang kedua periode sama dan selalu minggu penuh, supaya hari ramainya seimbang.
 */
export function compareRealSales(
  test: Pick<IdeaTest, "idea" | "riskShare">,
  transactions: Transaction[],
  startDate: string,
  today: string
): Omit<RealResult, "createdAt"> {
  const { idea, riskShare } = test;
  // Hari ini belum selesai, jadi tidak ikut dihitung.
  const weeks = Math.min(MAX_WEEKS, Math.floor(daysBetween(startDate, today) / 7));
  const days = Math.max(weeks, 1) * 7;
  const periods = {
    before: { from: addDays(startDate, -days), to: addDays(startDate, -1) },
    after: { from: startDate, to: addDays(startDate, days - 1) },
  };
  const isIn = (sale: Sale, { from, to }: { from: string; to: string }) =>
    sale.date >= from && sale.date <= to;

  const income = transactions.filter((tx) => tx.type === "income" && !tx.isDuplicate);
  const confirmed = income.filter((tx) => tx.status === "confirmed");
  const soldBefore = confirmed.filter((tx) => isIn(tx, periods.before));
  const soldAfter = confirmed.filter((tx) => isIn(tx, periods.after));

  const menuBefore = soldBefore.filter((tx) => mentionsMenu(tx, idea));
  const useMenu = idea.type !== "new_menu" && menuBefore.length >= MIN_MENU_SALES;
  const salesBefore = useMenu ? menuBefore : soldBefore;
  const salesAfter = useMenu
    ? soldAfter.filter((tx) => mentionsMenu(tx, idea))
    : soldAfter;

  const warnings: string[] = [];
  if (idea.menuName && !useMenu && idea.type !== "new_menu") {
    warnings.push(
      "Nama produknya jarang tertulis di catatan, jadi yang dibandingkan seluruh penjualan."
    );
  }
  const draftCount = income.filter(
    (tx) =>
      tx.status === "draft" &&
      (isIn(tx, periods.before) || isIn(tx, periods.after))
  ).length;
  if (draftCount > 0) {
    warnings.push(
      `${draftCount} transaksi di periode ini belum dikonfirmasi, jadi belum ikut dihitung.`
    );
  }

  const toPeriod = (
    period: { from: string; to: string },
    sales: Sale[]
  ): SalesPeriod => ({
    ...period,
    salesCount: sales.length,
    revenue: sales.reduce((sum, sale) => sum + sale.amount, 0),
  });
  const base = {
    startDate,
    scope: useMenu ? ("menu" as const) : ("all" as const),
    before: toPeriod(periods.before, salesBefore),
    after: toPeriod(periods.after, salesAfter),
    predictedChange: riskShare === 0 ? 0 : -riskShare,
    warnings,
  };
  const nextCheckDate =
    weeks < MAX_WEEKS ? addDays(startDate, (weeks + 1) * 7) : null;
  const notEnough = (summary: string) => ({
    ...base,
    outcome: "not_enough_data" as const,
    salesChange: null,
    salesChangeRange: null,
    summary,
    nextCheckDate,
  });

  if (weeks < 1) {
    return notEnough("Idenya belum jalan seminggu penuh, jadi hasilnya belum bisa dinilai.");
  }
  for (const sold of [soldBefore, soldAfter]) {
    const activeDays = new Set(sold.map((sale) => sale.date)).size;
    if (activeDays < days / 2) {
      return notEnough(
        "Banyak hari tanpa catatan penjualan, jadi belum bisa dibandingkan. Lengkapi catatannya dulu."
      );
    }
    if (sold.length / activeDays < MIN_SALES_PER_DAY) {
      return notEnough(
        "Penjualannya terlalu sedikit atau dicatat sebagai total per hari, jadi perubahan jumlah pembeli tidak kelihatan."
      );
    }
  }

  // Rentang wajar dari jumlah penjualan (Poisson, sekitar 95%). 0,5 supaya aman saat nol.
  const countBefore = salesBefore.length + 0.5;
  const countAfter = salesAfter.length + 0.5;
  const margin = 2 * Math.sqrt(1 / countBefore + 1 / countAfter);
  const ratio = countAfter / countBefore;
  const low = ratio * Math.exp(-margin);
  const high = ratio * Math.exp(margin);
  const predictedRatio = 1 - riskShare;
  const cannotTell =
    margin > MAX_MARGIN ||
    (riskShare >= MIN_PREDICTED_LOSS && low <= 1 && high >= 1);

  let outcome: RealResult["outcome"];
  if (predictedRatio < low) outcome = "better";
  else if (predictedRatio > high) outcome = "worse";
  else outcome = cannotTell ? "unclear" : "as_predicted";

  const salesChange = round(salesAfter.length / salesBefore.length - 1);
  const revenueChange = base.after.revenue / base.before.revenue - 1;
  const endings = {
    better: "Hasilnya lebih baik dari tebakan.",
    worse: "Hasilnya lebih buruk dari tebakan.",
    as_predicted: "Hasilnya sejalan dengan tebakan.",
    unclear: "Datanya belum cukup untuk memastikan tebakannya benar atau salah.",
  };
  return {
    ...base,
    outcome,
    salesChange,
    salesChangeRange: { low: round(low - 1), high: round(high - 1) },
    summary: `Jumlah penjualan ${describeChange(salesChange)}, sedangkan tebakannya ${describeChange(base.predictedChange)}. ${endings[outcome]} Omzetnya ${describeChange(revenueChange)}.`,
    nextCheckDate,
  };
}
