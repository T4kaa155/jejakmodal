import { KurBankName, KurSimulationResult } from "../types";

const MAX_SUPER_MIKRO = 10_000_000; // Rp10 juta (bunga 3%/tahun)
const MAX_MIKRO = 100_000_000;      // Rp100 juta (bunga 6%/tahun)
const SAFE_PROFIT_RATIO = 0.30;     // Batas aman cicilan: 30% dari laba bersih


export function calculateMonthlyInstallment(
  principal: number,
  annualRate: number,
  tenorMonths: number
): number {
  if (principal <= 0 || tenorMonths <= 0) return 0;

  const monthlyRate = annualRate / 12;
  if (monthlyRate === 0) {
    return Math.round(principal / tenorMonths);
  }

  const factor = Math.pow(1 + monthlyRate, tenorMonths);
  const installment = (principal * monthlyRate * factor) / (factor - 1);
  return Math.round(installment);
}

function calculateMaxPrincipal(
  maxMonthlyInstallment: number,
  annualRate: number,
  tenorMonths: number
): number {
  if (maxMonthlyInstallment <= 0 || tenorMonths <= 0) return 0;

  const monthlyRate = annualRate / 12;
  if (monthlyRate === 0) {
    return Math.floor(maxMonthlyInstallment * tenorMonths);
  }

  const factor = Math.pow(1 + monthlyRate, tenorMonths);
  const principal =
    (maxMonthlyInstallment * (factor - 1)) / (monthlyRate * factor);
  return Math.floor(principal);
}

function getKurProduct(targetPlafond: number): {
  productName: KurSimulationResult["productName"];
  annualInterestRate: number;
} {
  if (targetPlafond <= MAX_SUPER_MIKRO) {
    return { productName: "KUR Super Mikro", annualInterestRate: 0.03 };
  }
  if (targetPlafond <= MAX_MIKRO) {
    return { productName: "KUR Mikro", annualInterestRate: 0.06 };
  }
  return { productName: "Di atas batas KUR Mikro", annualInterestRate: 0.06 };
}

function formatRupiah(amount: number): string {
  return "Rp" + Math.round(amount).toLocaleString("id-ID");
}

export function simulateKur(
  targetPlafond: number,
  tenorMonths: number,
  averageNetProfit: number,
  bankName?: KurBankName
): KurSimulationResult {
  const { productName, annualInterestRate } = getKurProduct(targetPlafond);

  const monthlyInstallment = calculateMonthlyInstallment(
    targetPlafond,
    annualInterestRate,
    tenorMonths
  );

  const maxSafeInstallment =
    averageNetProfit > 0 ? averageNetProfit * SAFE_PROFIT_RATIO : 0;

  let maxSafePlafond = 0;
  if (maxSafeInstallment > 0) {
    const maxAt3Percent = calculateMaxPrincipal(
      maxSafeInstallment,
      0.03,
      tenorMonths
    );

    if (maxAt3Percent <= MAX_SUPER_MIKRO) {
      maxSafePlafond = maxAt3Percent;
    } else {
      const maxAt6Percent = calculateMaxPrincipal(
        maxSafeInstallment,
        0.06,
        tenorMonths
      );
      maxSafePlafond = Math.max(
        MAX_SUPER_MIKRO,
        Math.min(MAX_MIKRO, maxAt6Percent)
      );
    }

    if (maxSafePlafond >= 100_000) {
      maxSafePlafond = Math.floor(maxSafePlafond / 100_000) * 100_000;
    }
  }

  const installmentToProfitRatio =
    averageNetProfit > 0
      ? Number((monthlyInstallment / averageNetProfit).toFixed(4))
      : 1;

  const isSafe =
    averageNetProfit > 0 &&
    installmentToProfitRatio <= SAFE_PROFIT_RATIO &&
    targetPlafond <= MAX_MIKRO;

  let recommendation = "";
  if (averageNetProfit <= 0) {
    recommendation =
      "Laba bersih usaha belum positif. Sebaiknya belum mengajukan pinjaman dulu dan fokus menstabilkan arus kas.";
  } else if (targetPlafond > MAX_MIKRO) {
    recommendation = `Plafon ${formatRupiah(targetPlafond)} melebihi batas KUR Mikro (Rp100 juta). Pertimbangkan KUR Kecil atau turunkan plafon maksimal ${formatRupiah(maxSafePlafond)}.`;
  } else if (isSafe) {
    const ratioPercent = Math.round(installmentToProfitRatio * 100);
    recommendation = `Aman diajukan lewat ${productName}. Estimasi cicilan ${formatRupiah(monthlyInstallment)}/bulan (${ratioPercent}% dari laba bersih, di bawah batas aman 30%).`;
  } else {
    recommendation = `Cicilan ${formatRupiah(monthlyInstallment)}/bulan terlalu berat (melebihi 30% laba bersih). Pertimbangkan perpanjang tenor atau turunkan plafon ke kisaran ${formatRupiah(maxSafePlafond)}.`;
  }

  return {
    targetPlafond,
    tenorMonths,
    ...(bankName ? {bankName} : {}),
    productName,
    annualInterestRate,
    monthlyInstallment,
    averageNetProfit,
    installmentToProfitRatio,
    isSafe,
    maxSafePlafond,
    recommendation,
  };
}