export interface RedactOptions {
  /** Nama pemilik atau usaha, supaya AI tahu mana pesan dari penjual. */
  ownerNames?: string[];
}

export interface RedactResult {
  text: string;
  senderCount: number;
}

// Format ekspor WhatsApp:
//   Android: 30/12/26 14.05 - Nama: pesan
//   iPhone:  [30/12/26 14.05.33] Nama: pesan
const WA_LINE =
  /^[\u200e\u200f\ufeff]*(\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[AP]M)?\]?)(\s*-\s*|\s+)([^:]{1,80}):\s?(.*)$/iu;
const WA_SYSTEM_LINE =
  /^[\u200e\u200f\ufeff]*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[AP]M)?\s+-\s+/iu;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?<!\d)(?:\+\s?\d{1,3}|62|0)[\s().-]*8\d(?:[\s().-]*\d){6,11}(?!\d)/g;
const INTL_PHONE = /\+\d(?:[\s().-]*\d){7,14}(?!\d)/g;
// Nomor rekening, NIK, atau ID pembayaran. Nominal transaksi maksimal 10 digit.
const LONG_NUMBER = /(?<!\d)\d{11,}(?!\d)/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeName(value: string): string {
  return value.replace(/[\u200e\u200f\ufeff~]/g, "").trim().toLowerCase();
}

/** Hapus email, nomor HP, dan nomor panjang (rekening, NIK) dari teks bebas. */
export function redactNumbers(text: string): string {
  return text
    .replace(EMAIL, "[EMAIL]")
    .replace(PHONE, "[NOMOR]")
    .replace(INTL_PHONE, "[NOMOR]")
    .replace(LONG_NUMBER, "[NOMOR]");
}

/**
 * Samarkan ekspor chat WhatsApp sebelum dikirim ke AI: nama pengirim jadi
 * "Penjual" atau "Pembeli 1", sebutan namanya di isi chat ikut diganti.
 *
 * Batasannya: nama orang yang bukan pengirim chat (misalnya "titipan Bu Ani")
 * tidak bisa dikenali dari pola, jadi masih bisa lolos.
 */
export function redactChat(
  rawText: string,
  options: RedactOptions = {}
): RedactResult {
  const owners = new Set(
    (options.ownerNames ?? []).map(normalizeName).filter(Boolean)
  );
  const aliases = new Map<string, string>();
  let buyerCount = 0;

  const parsed = rawText.split(/\r?\n/).map((line) => {
    const match = WA_LINE.exec(line);
    if (!match) {
      // Baris sistem (enkripsi, "X keluar", dst.) memuat nama tapi tidak ada transaksi.
      return WA_SYSTEM_LINE.test(line) ? null : { prefix: "", body: line };
    }

    const name = normalizeName(match[3]);
    let alias = aliases.get(name);
    if (!alias) {
      alias = owners.has(name) ? "Penjual" : `Pembeli ${++buyerCount}`;
      aliases.set(name, alias);
    }
    return { prefix: `${match[1]}${match[2]}${alias}: `, body: match[4] };
  });

  // Nama panjang dulu, supaya "Sari Dewi" tidak terpotong oleh "Sari".
  const names = [...aliases.entries()]
    .filter(([name]) => name.length >= 3 && /\p{L}/u.test(name))
    .sort((a, b) => b[0].length - a[0].length);

  const lines: string[] = [];
  for (const line of parsed) {
    if (!line) continue;
    let body = line.body;
    for (const [name, alias] of names) {
      body = body.replace(
        new RegExp(`(?<![\\p{L}\\d])${escapeRegExp(name)}(?![\\p{L}\\d])`, "giu"),
        alias
      );
    }
    lines.push(line.prefix + redactNumbers(body));
  }

  return { text: lines.join("\n"), senderCount: aliases.size };
}
