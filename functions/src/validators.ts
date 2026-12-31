import { z } from "zod";
import { getTodayWib, isRealDate } from "./dates";

const pastDate = (label: string) =>
  z
    .string()
    .refine(isRealDate, `${label} harus tanggal yang benar dengan format YYYY-MM-DD`)
    .refine(
      (value) => !isRealDate(value) || value <= getTodayWib(),
      `${label} tidak boleh di masa depan`
    );

const transactionIdSchema = z
  .string()
  .min(1, "ID transaksi wajib diisi")
  .regex(/^[A-Za-z0-9_-]*$/, "ID transaksi tidak valid");

export const userProfileSchema = z.object({
  ownerName: z.string().min(2, "Nama pemilik minimal 2 karakter"),
  businessName: z.string().min(2, "Nama usaha minimal 2 karakter"),
  businessCategory: z.string().min(2, "Kategori usaha wajib diisi"),
  startedAt: pastDate("Tanggal mulai usaha"),
  hasSeparateAccount: z.boolean(),
  hasBusinessQris: z.boolean(),
  legalDocs: z.object({
    ktp: z.boolean(),
    kk: z.boolean(),
    skuOrNib: z.boolean(),
    npwp: z.boolean(),
  }),
  targetPlafond: z
    .number()
    .min(1_000_000, "Target plafon minimal Rp1.000.000")
    .max(100_000_000, "Target plafon KUR Mikro maksimal Rp100.000.000")
    .optional(),
  targetTenorMonths: z
    .number()
    .int("Target tenor harus bilangan bulat (bulan)")
    .min(3, "Target tenor minimal 3 bulan")
    .max(60, "Target tenor maksimal 60 bulan")
    .optional(),
})
.refine(
  (data) =>
    (data.targetPlafond === undefined) ===
    (data.targetTenorMonths === undefined),
  "Target plafon dan target tenor wajib diisi berpasangan."
);


export const transactionInputSchema = z.object({
  date: pastDate("Tanggal transaksi"),
  isDateGuessed: z.boolean().optional(),
  type: z.enum(["income", "expense"]),
  amount: z
    .number()
    .positive("Nominal transaksi harus lebih dari 0")
    .max(1_000_000_000, "Nominal terlalu besar, cek kembali input"),
  category: z.string().min(1, "Kategori transaksi wajib diisi"),
  description: z.string().max(300).default(""),
  channel: z.enum(["cash", "qris", "transfer"]),
  sourceType: z.enum(["receipt_img", "wa_chat_txt", "qris_mutation", "manual"]),
  sourceId: z.string().optional(),
  confidence: z.number().min(0).max(1).default(1),
  status: z.enum(["draft", "confirmed"]).default("confirmed"),
});

export const addTransactionsSchema = z.object({
  transactions: z
    .array(transactionInputSchema)
    .min(1, "Minimal harus ada 1 transaksi")
    .max(200, "Maksimal 200 transaksi per pengiriman"),
});

export const confirmTransactionsSchema = z.object({
  transactionIds: z
    .array(transactionIdSchema)
    .min(1, "Pilih minimal 1 transaksi untuk dikonfirmasi"),
});

export const simulateKurSchema = z.object({
  targetPlafond: z
    .number()
    .min(1_000_000, "Plafon minimal Rp1.000.000")
    .max(100_000_000, "Plafon KUR Mikro maksimal Rp100.000.000"),
  tenorMonths: z
    .number()
    .int("Tenor harus bilangan bulat (bulan)")
    .min(3, "Tenor minimal 3 bulan")
    .max(60, "Tenor maksimal 60 bulan"),
    bankName: z.enum(["BRI", "BNI", "Bank Mandiri"]).optional(),
    saveAsTarget: z.boolean().optional(),
});

export const updateTransactionSchema = z
  .object({
    transactionId: transactionIdSchema,
    date: pastDate("Tanggal transaksi").optional(),
    type: z.enum(["income", "expense"]).optional(),
    amount: z
      .number()
      .positive("Nominal transaksi harus lebih dari 0")
      .max(1_000_000_000, "Nominal terlalu besar, cek kembali input")
      .optional(),
    category: z.string().min(1, "Kategori transaksi wajib diisi").optional(),
    description: z.string().max(300).optional(),
    channel: z.enum(["cash", "qris", "transfer"]).optional(),
    status: z.enum(["draft", "confirmed"]).optional(),
  })
  .refine(
    (data) =>
      data.date !== undefined ||
      data.type !== undefined ||
      data.amount !== undefined ||
      data.category !== undefined ||
      data.description !== undefined ||
      data.channel !== undefined ||
      data.status !== undefined,
    "Minimal harus ada satu kolom transaksi yang diubah."
  );

export const deleteTransactionSchema = z.object({
  transactionId: transactionIdSchema,
});

export const deleteAccountDataSchema = z.object({
  deleteAuthUser: z.boolean().optional(),
});

/** true: tanya AI lagi, jangan pakai jawaban tersimpan. */
const forceNewSchema = z.boolean().default(false);

export const buildPersonasSchema = z.object({ forceNew: forceNewSchema });

const aiSourceShape = {
  forceNew: forceNewSchema,
  files: z
    .array(
      z.object({
        mimeType: z.enum(
          ["image/jpeg", "image/png", "image/webp"],
          "Format gambar harus JPEG, PNG, atau WebP"
        ),
        dataBase64: z.base64("Isi gambar harus base64 tanpa awalan data:").min(1),
      })
    )
    .min(1, "Minimal kirim 1 gambar")
    .max(5, "Maksimal 5 gambar per kiriman")
    .optional(),
  text: z
    .string()
    .trim()
    .min(1, "Teks tidak boleh kosong")
    .max(200_000, "Teks terlalu panjang, kirim periode yang lebih pendek")
    .optional(),
};

const hasOneSource = (data: { files?: unknown; text?: unknown }) =>
  (data.files === undefined) !== (data.text === undefined);
const ONE_SOURCE_MESSAGE = "Kirim salah satu: files atau text.";

export const extractTransactionsSchema = z
  .object({
    sourceType: z.enum(["receipt_img", "wa_chat_txt", "qris_mutation"]),
    ...aiSourceShape,
  })
  .refine(hasOneSource, ONE_SOURCE_MESSAGE);

export const importReviewsSchema = z
  .object({
    source: z.enum(["gofood", "grabfood", "shopeefood", "wa_chat", "manual"]),
    ...aiSourceShape,
  })
  .refine(hasOneSource, ONE_SOURCE_MESSAGE);

const priceSchema = z
  .number()
  .positive("Harga harus lebih dari 0")
  .max(1_000_000_000, "Harga terlalu besar, cek kembali input");

export const testIdeaSchema = z
  .object({
    type: z.enum(["price_change", "new_menu", "promo"]),
    description: z
      .string()
      .trim()
      .min(3, "Ceritakan idenya minimal 3 huruf")
      .max(500, "Penjelasan ide maksimal 500 huruf"),
    menuName: z.string().trim().min(1).max(100).optional(),
    currentPrice: priceSchema.optional(),
    newPrice: priceSchema.optional(),
    forceNew: forceNewSchema,
  })
  .refine(
    (data) => data.type !== "price_change" || data.newPrice !== undefined,
    "currentPrice dan newPrice wajib diisi untuk perubahan harga."
  )
  .refine(
    (data) =>
      data.type === "new_menu" ||
      (data.currentPrice === undefined) === (data.newPrice === undefined),
    "currentPrice dan newPrice harus diisi berpasangan."
  )
  .refine(
    (data) =>
      data.newPrice === undefined || data.currentPrice !== data.newPrice,
    "Harga baru harus beda dari harga lama."
  );

const testIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/, "testId tidak valid");

export const compareRealSalesSchema = z.object({
  testId: testIdSchema,
  startDate: pastDate("Tanggal mulai"),
});

export const createPromoSchema = z.object({
  testId: testIdSchema,
  channel: z.enum(["whatsapp", "instagram"]).default("whatsapp"),
  forceNew: forceNewSchema,
});
