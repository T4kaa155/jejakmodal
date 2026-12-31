import { MonthlySummary, ReadinessScore, ScoreBreakdown, UserProfile } from "../types";
import { getAverageNetProfit, getScoringMonths } from "./finance";
import { simulateKur } from "./kur";
import { calculateReadinessScore, MAX_SCORE } from "./scoring";

const MIN_PLAFOND = 1_000_000;
const DIGITAL_LEVELS = [0.2, 0.4];
const CATEGORY_LIMITS = [
  { label: "Perlu Perbaikan", min: 50 },
  { label: "Siap Ajukan", min: 75 },
] as const;

export interface ScoreAction {
  id: string;
  title: string;
  /** null kalau tambahannya belum bisa dihitung. */
  points: number | null;
  /** Penjelasan bawaan, dipakai kalau tulisan AI tidak lolos pemeriksaan. */
  why: string;
  firstStep: string;
}

export interface ScorePlan {
  score: ReadinessScore;
  /** Skor kalau semua langkah yang poinnya pasti sudah dilakukan. */
  potentialScore: number;
  nextCategory: { label: ReadinessScore["categoryLabel"]; pointsNeeded: number } | null;
  actions: ScoreAction[];
  facts: Record<string, string>;
}

export function formatRupiah(amount: number): string {
  return `${amount < 0 ? "-" : ""}Rp${Math.abs(Math.round(amount)).toLocaleString("id-ID")}`;
}

function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** Tanpa ini sebagian skor belum bisa dihitung, jadi selalu didahulukan. */
const FIRST_ACTIONS: ScoreAction["id"][] = ["record_transactions", "set_loan_target"];

/** Langkah yang bisa menaikkan skor. Poinnya selisih dari rumus skor yang sama. */
export function planScoreActions(
  profile: UserProfile,
  summaries: MonthlySummary[],
  currentMonthKey: string
): ScorePlan {
  const calculate = (changed: UserProfile) =>
    calculateReadinessScore(changed, summaries, undefined, currentMonthKey);
  const score = calculate(profile);
  const { breakdown } = score;
  const months = getScoringMonths(summaries, currentMonthKey);
  const averageProfit = getAverageNetProfit(months, 6);
  const actions: ScoreAction[] = [];
  let improved = profile;

  const addProfileAction = (
    change: (current: UserProfile) => UserProfile,
    action: Omit<ScoreAction, "points">
  ) => {
    const points = calculate(change(profile)).totalScore - score.totalScore;
    const isStillUseful =
      calculate(change(improved)).totalScore > calculate(improved).totalScore;
    if (points <= 0 || !isStillUseful) return;
    actions.push({ ...action, points });
    improved = change(improved);
  };
  const addDocuments = (
    documents: Partial<UserProfile["legalDocs"]>,
    action: Omit<ScoreAction, "points">
  ) =>
    addProfileAction(
      (p) => ({ ...p, legalDocs: { ...p.legalDocs, ...documents } }),
      action
    );

  if (summaries.length === 0) {
    actions.push({
      id: "record_transactions",
      title: "Catat transaksi usahamu",
      points: null,
      why: "Skor omzet dan laba baru bisa dihitung setelah ada transaksi yang tercatat.",
      firstStep: "Foto nota atau masukkan chat pesanan terakhir, lalu cek hasilnya.",
    });
  }
  if (!profile.hasSeparateAccount) {
    addProfileAction(
      (p) => ({ ...p, hasSeparateAccount: true }),
      {
        id: "separate_account",
        title: "Pisahkan rekening usaha dan pribadi",
        why: "Uang usaha yang tercampur uang pribadi susah dibuktikan ke bank.",
        firstStep: "Buka satu rekening yang cuma dipakai untuk usaha.",
      }
    );
  }
  if (!profile.hasBusinessQris) {
    addProfileAction(
      (p) => ({ ...p, hasBusinessQris: true }),
      {
        id: "business_qris",
        title: "Pakai QRIS atas nama usaha",
        why: "Pembayaran lewat QRIS usaha otomatis meninggalkan bukti penjualan.",
        firstStep: "Tanyakan pendaftaran QRIS usaha ke bank tempat rekening usahamu.",
      }
    );
  }
  if (!profile.legalDocs.skuOrNib) {
    addDocuments(
      { skuOrNib: true },
      {
        id: "business_license",
        title: "Urus NIB atau surat keterangan usaha",
        why: "Dokumen ini menunjukkan usahamu benar-benar ada dan terdaftar.",
        firstStep: "Siapkan KTP, lalu daftar NIB di oss.go.id.",
      }
    );
  }
  if (!profile.legalDocs.ktp || !profile.legalDocs.kk) {
    addDocuments(
      { ktp: true, kk: true },
      {
        id: "identity_documents",
        title: "Lengkapi KTP dan KK",
        why: "KTP dan KK dipakai untuk mencocokkan identitas pemilik usaha.",
        firstStep: "Siapkan KTP dan KK yang datanya masih sesuai.",
      }
    );
  }
  const { targetPlafond, targetTenorMonths } = profile;
  if (targetPlafond === undefined || targetTenorMonths === undefined) {
    actions.push({
      id: "set_loan_target",
      title: "Isi target pinjaman",
      points: null,
      why: "Kemampuan bayar cicilan baru bisa dinilai kalau target pinjamannya sudah ada.",
      firstStep: "Coba simulasi KUR, lalu simpan jumlah dan lama pinjaman yang cocok.",
    });
  } else if (averageProfit > 0) {
    const { maxSafePlafond } = simulateKur(targetPlafond, targetTenorMonths, averageProfit);
    if (maxSafePlafond >= MIN_PLAFOND && maxSafePlafond < targetPlafond) {
      addProfileAction(
        (p) => ({ ...p, targetPlafond: maxSafePlafond }),
        {
          id: "lower_plafond",
          title: `Turunkan target pinjaman ke ${formatRupiah(maxSafePlafond)}`,
          why: "Cicilan target sekarang terlalu berat dibanding laba bersih usahamu.",
          firstStep: "Buka simulasi KUR, lalu bandingkan cicilannya sebelum mengganti target.",
        }
      );
    }
  }

  // Setelah target pinjaman, karena target yang lebih kecil bisa membuat NPWP tidak dibutuhkan.
  if (!profile.legalDocs.npwp) {
    addDocuments(
      { npwp: true },
      {
        id: "tax_number",
        title: "Urus NPWP",
        why: "NPWP dihitung di skor kalau target pinjamanmu di atas Rp50.000.000 atau belum diisi.",
        firstStep: "Tanyakan pendaftaran NPWP ke kantor pajak terdekat.",
      }
    );
  }

  const recent = summaries.slice(-6);
  const income = recent.reduce((sum, m) => sum + m.totalIncome, 0);
  const digital = recent.reduce((sum, m) => sum + m.digitalIncome, 0);
  const digitalRatio = income > 0 ? digital / income : 0;
  const nextLevel = DIGITAL_LEVELS.find((level) => digitalRatio < level);
  let digitalPoints = 0;
  if (income > 0 && nextLevel !== undefined) {
    digitalPoints = (nextLevel === 0.2 ? 10 : MAX_SCORE.digitalTrail) - breakdown.digitalTrail;
    actions.push({
      id: "digital_sales",
      title: `Naikkan pembayaran QRIS dan transfer jadi ${formatPercent(nextLevel)} dari omzet`,
      points: digitalPoints,
      why: `Pembayaran digital sekarang ${formatPercent(digitalRatio)} dari omzet, padahal ini bukti penjualan yang paling gampang dicek.`,
      firstStep: "Tawarkan QRIS atau transfer lebih dulu setiap ada pesanan.",
    });
  }

  if (months.some((m) => m.txCount === 0)) {
    actions.push({
      id: "fill_missing_months",
      title: "Lengkapi bulan yang belum ada catatannya",
      points: null,
      why: "Bulan tanpa catatan dihitung nol, jadi omzetmu kelihatan tidak stabil.",
      firstStep: "Cari nota atau chat pesanan dari bulan yang kosong, lalu masukkan.",
    });
  }
  if (months.length >= 2 && breakdown.trend < MAX_SCORE.trend) {
    actions.push({
      id: "grow_sales",
      title: "Naikkan omzet pelan-pelan",
      points: null,
      why: "Omzet beberapa bulan terakhir belum kelihatan naik.",
      firstStep: "Uji satu ide promo atau menu di Ruang Uji sebelum dijalankan.",
    });
  }

  const isFirst = ({ id }: ScoreAction) => (FIRST_ACTIONS.includes(id) ? 1 : 0);
  actions.sort((a, b) => isFirst(b) - isFirst(a) || (b.points ?? 0) - (a.points ?? 0));
  const next = CATEGORY_LIMITS.find(({ min }) => score.totalScore < min);

  return {
    score,
    potentialScore: Math.min(100, calculate(improved).totalScore + digitalPoints),
    nextCategory: next
      ? { label: next.label, pointsNeeded: next.min - score.totalScore }
      : null,
    actions,
    facts: describeFacts(profile, months, breakdown, averageProfit, digitalRatio),
  };
}

function describeFacts(
  profile: UserProfile,
  months: MonthlySummary[],
  breakdown: ScoreBreakdown,
  averageProfit: number,
  digitalRatio: number
): Record<string, string> {
  const part = (key: keyof ScoreBreakdown) => `${breakdown[key]} dari ${MAX_SCORE[key]}`;
  const { targetPlafond, targetTenorMonths, legalDocs } = profile;
  const missingDocuments = [
    legalDocs.ktp ? "" : "KTP",
    legalDocs.kk ? "" : "KK",
    legalDocs.skuOrNib ? "" : "NIB atau surat keterangan usaha",
    legalDocs.npwp ? "" : "NPWP",
  ].filter(Boolean);
  const facts: Record<string, string> = {
    kestabilanOmzet: part("stability"),
    trenOmzet: part("trend"),
    jejakPembayaranDigital: part("digitalTrail"),
    pemisahanUangUsaha: part("separation"),
    legalitas: part("legality"),
    kemampuanBayarCicilan: part("repayment"),
    omzetPerBulan:
      months.map((m) => `${m.monthKey}: ${formatRupiah(m.totalIncome)}`).join(", ") ||
      "belum ada",
    rataRataLabaBersih: months.length > 0 ? formatRupiah(averageProfit) : "belum ada",
    porsiPembayaranDigital: formatPercent(digitalRatio),
    dokumenYangBelumAda: missingDocuments.join(", ") || "tidak ada",
  };
  if (targetPlafond !== undefined && targetTenorMonths !== undefined) {
    const kur = simulateKur(targetPlafond, targetTenorMonths, averageProfit);
    facts.targetPinjaman = `${formatRupiah(targetPlafond)} selama ${targetTenorMonths} bulan`;
    facts.perkiraanCicilan = `${formatRupiah(kur.monthlyInstallment)} per bulan`;
    if (averageProfit > 0) {
      facts.cicilanDibandingLaba = formatPercent(kur.installmentToProfitRatio);
    }
  }
  return facts;
}
