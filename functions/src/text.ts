/**
 * Emoji yang terpotong separuh ditolak Firestore dan bikin error 500, jadi diganti.
 * Biasanya muncul karena teks dipotong pas di tengah emoji.
 */
export function fixBrokenEmoji(value: string): string {
  return value.replace(/\p{Surrogate}/gu, "\ufffd");
}

/** Potong teks tanpa membelah emoji di ujungnya. */
export function cutText(value: string, maxLength: number): string {
  return value.slice(0, maxLength).replace(/[\ud800-\udbff]$/, "");
}

/** Untuk JSON.parse: semua teks di dalamnya aman disimpan. */
export function safeTextReviver(_key: string, value: unknown): unknown {
  return typeof value === "string" ? fixBrokenEmoji(value) : value;
}
