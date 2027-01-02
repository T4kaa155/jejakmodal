import {
  LoanTargetInput,
  MonthlySummary,
  ReadinessScore,
  ScoreBreakdown,
  UserProfile,
} from "../types";
import { getCurrentMonthKeyWib } from "../dates";
import { getAverageNetProfit, getScoringMonths } from "./finance";
import { simulateKur } from "./kur";

export const MAX_SCORE = {
  stability: 20,
  trend: 15,
  digitalTrail: 15,
  separation: 15,
  legality: 15,
  repayment: 20,
};

export function getCategoryLabel(totalScore: number): ReadinessScore["categoryLabel"] {
  if (totalScore >= 75) return "Siap Ajukan";
  return totalScore >= 50 ? "Perlu Perbaikan" : "Belum Siap";
}

type ResolvedLoanTarget = {
  targetPlafond: number;
  targetTenorMonths: number;
  source: "input" | "profile";
};

function resolveLoanTarget(
  profile: UserProfile,
  targetInput?: LoanTargetInput
): ResolvedLoanTarget | null {
  if (
    targetInput?.targetPlafond !== undefined &&
    targetInput?.targetTenorMonths !== undefined
  ) {
    return {
      targetPlafond: targetInput.targetPlafond,
      targetTenorMonths: targetInput.targetTenorMonths,
      source: "input",
    };
  }

  if (
    profile.targetPlafond !== undefined &&
    profile.targetTenorMonths !== undefined
  ) {
    return {
      targetPlafond: profile.targetPlafond,
      targetTenorMonths: profile.targetTenorMonths,
      source: "profile",
    };
  }

  return null;
}

function scoreStability(summaries: MonthlySummary[]): number {
  const recent = summaries.slice(-6);
  if (recent.length < 2) {
    return recent.length === 1 ? 8 : 0;
  }

  // Ada bulan tanpa catatan sama sekali, jadi omzetnya belum bisa disebut stabil.
  if (recent.some((m) => m.txCount === 0)) return 6;

  let maxDropRatio = 0;
  for (let i = 1; i < recent.length; i++) {
    const prevIncome = recent[i - 1].totalIncome;
    const currIncome = recent[i].totalIncome;

    if (prevIncome > 0 && currIncome < prevIncome) {
      const dropRatio = (prevIncome - currIncome) / prevIncome;
      if (dropRatio > maxDropRatio) {
        maxDropRatio = dropRatio;
      }
    }
  }

  if (maxDropRatio <= 0.15) return MAX_SCORE.stability;
  if (maxDropRatio <= 0.30) return 14;
  return 6;
}

function scoreTrend(summaries: MonthlySummary[]): number {
  const recent = summaries.slice(-6);
  if (recent.length < 2) {
    return recent.length === 1 ? 6 : 0;
  }

  const mid = Math.floor(recent.length / 2);
  const olderSlice = recent.slice(0, mid);
  const newerSlice = recent.slice(mid);
  const avgOlder =
    olderSlice.reduce((sum, m) => sum + m.totalIncome, 0) / olderSlice.length;
  const avgNewer =
    newerSlice.reduce((sum, m) => sum + m.totalIncome, 0) / newerSlice.length;

  if (avgOlder === 0) {
    return avgNewer > 0 ? MAX_SCORE.trend : 0;
  }

  const growthRatio = (avgNewer - avgOlder) / avgOlder;
  if (growthRatio > 0.05) return MAX_SCORE.trend;
  if (growthRatio >= -0.05) return 10;
  return 4;
}

function scoreDigitalTrail(summaries: MonthlySummary[]): number {
  const recent = summaries.slice(-6);
  const totalIncome = recent.reduce((sum, m) => sum + m.totalIncome, 0);
  const totalDigital = recent.reduce((sum, m) => sum + m.digitalIncome, 0);

  if (totalIncome <= 0) return 0;

  const digitalRatio = totalDigital / totalIncome;
  if (digitalRatio >= 0.40) return MAX_SCORE.digitalTrail;
  if (digitalRatio >= 0.20) return 10;
  if (digitalRatio > 0) return 4;
  return 0;
}

function scoreSeparation(profile: UserProfile): number {
  let score = 0;
  if (profile.hasSeparateAccount) score += 8;
  if (profile.hasBusinessQris) score += 7;
  return score;
}

function getBusinessAgeMonths(startedAt: string, currentMonthKey: string): number {
  const toMonths = (date: string) =>
    Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return toMonths(currentMonthKey) - toMonths(startedAt);
}

function scoreLegality(
  profile: UserProfile,
  targetPlafond: number | null,
  currentMonthKey: string
): number {
  let score = 0;

  if (getBusinessAgeMonths(profile.startedAt, currentMonthKey) >= 6) score += 5;
  if (profile.legalDocs.ktp) score += 2;
  if (profile.legalDocs.kk) score += 1;
  if (profile.legalDocs.skuOrNib) score += 5;
  if (
    profile.legalDocs.npwp ||
    (targetPlafond !== null && targetPlafond <= 50_000_000)
  ) {
    score += 2;
  }

  return score;
}

function scoreRepayment(
  summaries: MonthlySummary[],
  target: ResolvedLoanTarget | null
): number {
  if (!target) return 0;

  const avgProfit = getAverageNetProfit(summaries, 6);
  if (avgProfit <= 0) return 0;

  const sim = simulateKur(target.targetPlafond, target.targetTenorMonths, avgProfit);
  const ratio = sim.installmentToProfitRatio;

  if (ratio <= 0.20) return MAX_SCORE.repayment;
  if (ratio <= 0.30) return 15;
  if (ratio <= 0.40) return 8;
  return 0;
}

export function calculateReadinessScore(
  profile: UserProfile,
  summaries: MonthlySummary[],
  targetInput?: LoanTargetInput,
  currentMonthKey: string = getCurrentMonthKeyWib()
): ReadinessScore {
  const months = getScoringMonths(summaries, currentMonthKey);
  const resolvedTarget = resolveLoanTarget(profile, targetInput);

  const breakdown: ScoreBreakdown = {
    stability: scoreStability(months),
    trend: scoreTrend(months),
    // Rasio, jadi bulan berjalan yang belum lengkap tetap adil untuk dihitung.
    digitalTrail: scoreDigitalTrail(summaries),
    separation: scoreSeparation(profile),
    legality: scoreLegality(
      profile,
      resolvedTarget?.targetPlafond ?? null,
      currentMonthKey
    ),
    repayment: scoreRepayment(months, resolvedTarget),
  };

  const totalScore =
    breakdown.stability +
    breakdown.trend +
    breakdown.digitalTrail +
    breakdown.separation +
    breakdown.legality +
    breakdown.repayment;

  return {
    totalScore,
    breakdown,
    categoryLabel: getCategoryLabel(totalScore),
    loanTarget: resolvedTarget,
    calculatedAt: new Date().toISOString(),
  };
}