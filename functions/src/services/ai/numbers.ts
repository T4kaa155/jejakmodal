/** Angka kecil biasa dipakai untuk "2 langkah" atau "3 bulan", jadi tidak perlu ada di data. */
const MAX_PLAIN_NUMBER = 12;
/** "Rp3,6 juta" boleh dipakai untuk Rp3.550.000. */
const ROUNDING_TOLERANCE = 0.02;
const SCALES: Record<string, number> = {
  ribu: 1e3,
  rb: 1e3,
  juta: 1e6,
  jt: 1e6,
  miliar: 1e9,
};
const NUMBER = /(rp\s?)?(\d+(?:[.,]\d+)*)(\s?(?:%|persen|poin|ribu|rb|juta|jt|miliar))?/giu;

/** 3.550.000 jadi 3550000, dan 3,55 jadi 3.55. */
function toNumber(digits: string): number {
  return Number(digits.replace(/\.(?=\d{3}(?!\d))/g, "").replace(",", "."));
}

function findNumbers(text: string) {
  return [...text.matchAll(NUMBER)].map(([, currency, digits, rawUnit]) => {
    const unit = (rawUnit ?? "").trim().toLowerCase().replace("persen", "%");
    const scale = SCALES[unit];
    return {
      key: digits.replace(/[.,]/g, ""),
      unit,
      isPlain: !currency && !unit,
      isScaled: scale !== undefined,
      rupiah: currency || scale ? toNumber(digits) * (scale ?? 1) : null,
    };
  });
}

/**
 * Apakah tulisan AI menyebut angka yang tidak ada di data. Yang dicek cuma angkanya,
 * bukan apakah angka itu dipakai untuk hal yang benar.
 */
export function hasUnknownNumbers(text: string, data: unknown): boolean {
  const known = findNumbers(JSON.stringify(data));
  const keys = new Set(["100", ...known.map(({ key }) => key)]);
  const withUnit = new Set(known.map(({ key, unit }) => key + unit));
  const isKnownAmount = (amount: number) =>
    known.some(
      ({ rupiah }) =>
        rupiah && Math.abs(amount / rupiah - 1) <= ROUNDING_TOLERANCE
    );

  return findNumbers(text).some(({ key, unit, isPlain, isScaled, rupiah }) => {
    if (isPlain) return !keys.has(key) && Number(key) > MAX_PLAIN_NUMBER;
    if (isScaled) return !isKnownAmount(rupiah ?? 0);
    return unit ? !withUnit.has(key + unit) : !keys.has(key);
  });
}
