const wibFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Tanggal WIB dalam format YYYY-MM-DD (bawaan locale en-CA). */
export function getTodayWib(now: Date = new Date()): string {
  return wibFormatter.format(now);
}

export function getCurrentMonthKeyWib(now: Date = new Date()): string {
  return getTodayWib(now).slice(0, 7);
}

export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  // Tahun seperti 0026 pasti salah ketik.
  if (value < "1900-01-01") return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  );
}

export function shiftMonthKey(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}
