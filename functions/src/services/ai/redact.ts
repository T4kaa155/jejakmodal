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

// Panjangnya dibatasi, karena teks panjang tanpa spasi bikin regex-nya macet.
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/g;
// Nomor HP Indonesia: 08123456789, 0812-3456-7890, +62 812 3456 7890. Kelompok angka
// yang berupa nominal (misal " 50.000" sesudah nomor) tidak ikut.
const PHONE =
  /(?<!\d)(?:\+?62[ ().-]{0,3}(?:0\)?[ .-]?)?|\(?0)8(?:\d{7,11}|\d{1,3}\)?(?:[ -]{1,3}\d{3,8}(?![.,]\d{3}(?!\d))|\.\d{3,8}){1,3})(?!\d)/g;
const MIN_PHONE_DIGITS = 10;
const MAX_PHONE_DIGITS = 14;
// Nomor luar negeri. Uang masuk di mutasi (+10.500.000) bukan nomor HP.
const INTL_PHONE =
  /\+(?!(?!62[ .]?8)\d{1,3}(?:[.,]\d{3}){1,2}(?:[.,]\d{2})?(?![.,]?\d))(?:\d{10,15}|\d{1,3}[ ().-]{1,3}\d(?:[ ().-]{0,2}\d){5,12})(?!\d)/g;
// Nomor rekening, NIK, atau ID pembayaran. Nominal transaksi maksimal 10 digit.
const LONG_NUMBER = /(?<!\d)\d{11,}(?!\d)/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeName(value: string): string {
  return value.replace(/[\u200e\u200f\ufeff~]/g, "").trim().toLowerCase();
}

/** Kelompok angka di belakang yang kepanjangan untuk nomor HP dikembalikan. */
function hidePhone(match: string): string {
  const countDigits = (value: string) => value.replace(/\D/g, "").length;
  let phone = match;
  while (countDigits(phone) > MAX_PHONE_DIGITS) {
    const shorter = phone.replace(/[ .-]+\d+$/, "");
    if (shorter === phone) break;
    phone = shorter;
  }
  if (countDigits(phone) < MIN_PHONE_DIGITS) return match;
  return `[NOMOR]${match.slice(phone.length)}`;
}

/** Hapus email, nomor HP, dan nomor panjang (rekening, NIK) dari teks bebas. */
export function redactNumbers(text: string): string {
  return text
    .replace(EMAIL, "[EMAIL]")
    .replace(PHONE, hidePhone)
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

  // Satu regex untuk semua nama, supaya chat grup yang ramai tetap cepat.
  const anyName =
    names.length > 0
      ? new RegExp(
          `(?<![\\p{L}\\d])(?:${names.map(([name]) => escapeRegExp(name)).join("|")})(?![\\p{L}\\d])`,
          "giu"
        )
      : null;

  const lines: string[] = [];
  for (const line of parsed) {
    if (!line) continue;
    const body = anyName
      ? line.body.replace(anyName, (name) => aliases.get(name.toLowerCase()) ?? "[NAMA]")
      : line.body;
    lines.push(line.prefix + redactNumbers(body));
  }

  return { text: lines.join("\n"), senderCount: aliases.size };
}
