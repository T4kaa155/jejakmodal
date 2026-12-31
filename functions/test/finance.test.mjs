import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { calculateReadinessScore } = require("../lib/services/scoring.js");
const { detectDuplicateTransaction, getScoringMonths } = require("../lib/services/finance.js");
const { addTransactionsSchema, deleteTransactionSchema, userProfileSchema } = require("../lib/validators.js");

const month = (monthKey, totalIncome, extra = {}) => ({
  monthKey, totalIncome, totalExpense: totalIncome / 2, netProfit: totalIncome / 2,
  digitalIncome: 0, digitalTxRatio: 0, txCount: 1, updatedAt: "", ...extra,
});
const profile = {
  uid: "u1", ownerName: "Bu Rina", businessName: "Nasi Kotak", businessCategory: "Kuliner",
  startedAt: "2025-05-10", hasSeparateAccount: false, hasBusinessQris: false,
  legalDocs: { ktp: true, kk: true, skuOrNib: false, npwp: false },
  targetPlafond: 15000000, targetTenorMonths: 24, createdAt: "", updatedAt: "",
};
const score = (months, current) => calculateReadinessScore(profile, months, undefined, current).breakdown;
const juliDesember = [7.5, 8, 6.4, 7.2, 7.6, 7.8].map((jt, i) => month(`2026-${String(i + 7).padStart(2, "0")}`, jt * 1e6));

test("penjualan tunai yang diketik bukan duplikat pembayaran QRIS", () => {
  const catatan = (sourceType, channel) => ({ id: sourceType + channel, sourceType, channel, date: "2026-12-10", type: "income", amount: 64000, description: "", isDuplicate: false });
  const qris = catatan("qris_mutation", "qris");
  assert.equal(detectDuplicateTransaction(catatan("manual", "cash"), [qris]).isDuplicate, false);
  assert.equal(detectDuplicateTransaction(qris, [catatan("manual", "cash")]).isDuplicate, false);
  assert.equal(detectDuplicateTransaction(catatan("manual", "qris"), [qris]).isDuplicate, true);
});

test("satu penjualan kecil di awal bulan tidak menurunkan skor", () => {
  const sebelum = score(juliDesember, "2027-01");
  const sesudah = score([...juliDesember, month("2027-01", 300000)], "2027-01");
  assert.deepEqual(sesudah, sebelum);
});

test("penjualan digital bulan berjalan tetap menambah nilai jejak digital", () => {
  const sesudah = score([...juliDesember, month("2027-01", 20e6, { digitalIncome: 20e6 })], "2027-01");
  assert.equal(sesudah.digitalTrail, 10);
});

test("usaha yang baru punya data bulan berjalan tetap dapat skor", () => {
  assert.equal(score([month("2027-01", 5e6)], "2027-01").stability, 8);
});

test("bulan kosong dihitung sebagai omzet nol", () => {
  assert.equal(score([month("2026-01", 5e6), month("2026-12", 5e6)], "2027-01").stability, 6);
  const bulan = getScoringMonths([month("2026-10", 6e6), month("2026-12", 6e6)], "2027-01");
  assert.deepEqual(bulan.map((m) => [m.monthKey, m.totalIncome]), [["2026-10", 6e6], ["2026-11", 0], ["2026-12", 6e6]]);
});

test("jendela skor maksimal 6 bulan kalender dan melewati pergantian tahun", () => {
  const bulan = getScoringMonths([month("2020-01", 1e6), month("2027-02", 1e6)], "2027-03");
  assert.deepEqual(bulan.map((m) => m.monthKey), ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
});

const tx = (extra) => ({
  id: "a", date: "2026-12-10", monthKey: "2026-12", type: "income", amount: 50000, category: "Penjualan",
  description: "", channel: "qris", sourceType: "qris_mutation", confidence: 1, needsReview: false,
  isDuplicate: false, status: "confirmed", createdAt: "", ...extra,
});
const wa = (id, extra) => tx({ id, sourceType: "wa_chat_txt", channel: "transfer", ...extra });

/** Meniru /addTransactions: tiap kiriman dibandingkan dengan yang sudah tersimpan. */
function kirim(saved, batch) {
  const sameRequest = [];
  for (const item of batch) {
    const { isDuplicate, matchedTxId } = detectDuplicateTransaction(item, saved, sameRequest);
    sameRequest.push({ ...item, isDuplicate, ...(matchedTxId ? { duplicateOf: matchedTxId } : {}) });
  }
  saved.push(...sameRequest);
  return sameRequest.map((t) => t.isDuplicate);
}

test("nota yang sama diupload dua kali ditahan sebagai duplikat", () => {
  const nota = (id, extra) => tx({ id, type: "expense", sourceType: "receipt_img", sourceId: "src_1", ...extra });
  const saved = [];
  assert.deepEqual(kirim(saved, [nota("n1")]), [false]);
  assert.deepEqual(kirim(saved, [nota("n2")]), [true]);
  assert.deepEqual(kirim(saved, [nota("n3", { sourceId: "src_2" })]), [true], "foto ulang, tanggal dan nominal sama");
  assert.deepEqual(kirim(saved, [nota("n4", { date: "2026-12-30" })]), [true], "file sama, tanggal terbaca beda");
  assert.deepEqual(kirim(saved, [nota("n5", { sourceId: "src_3", date: "2026-12-11" })]), [false], "nota hari lain");
});

test("nota dengan tanggal tebakan dicocokkan dari nominal dan barang", () => {
  const nota = (id, extra) => tx({ id, type: "expense", amount: 18000, sourceType: "receipt_img", sourceId: id, ...extra });
  const tebakan = (id, extra) => nota(id, { date: "2026-12-31", isDateGuessed: true, description: "FL 280 60x120 1x", ...extra });
  const struk = (id, extra) => nota(id, { date: "2026-11-23", description: "FL280 ukuran 60X120", ...extra });
  assert.deepEqual([kirim([tebakan("a")], [struk("b")]), kirim([struk("a")], [tebakan("b")])], [[true], [true]]);
  assert.deepEqual(kirim([], [tebakan("a"), struk("b")]), [false, true], "difoto bareng");
  const beda = [{ description: "Kertas HVS" }, { amount: 20000 }, { date: "2026-06-01" }, { type: "income" }];
  for (const extra of beda) assert.deepEqual(kirim([tebakan("a")], [struk("b", extra)]), [false], JSON.stringify(extra));
  assert.deepEqual(kirim([tebakan("a", { isDateGuessed: undefined })], [struk("b")]), [false], "tanggalnya sama-sama jelas");
});

test("satu QRIS hanya menahan satu dari tiga pesanan WA bernominal sama", () => {
  const saved = [tx({ id: "q1" })];
  assert.deepEqual(kirim(saved, [wa("w1"), wa("w2"), wa("w3")]), [true, false, false]);
  assert.deepEqual(kirim(saved, [tx({ id: "q2", date: "2026-12-10" })]), [true], "mutasi yang sama dikirim ulang");
});

test("ekspor chat yang diulang hanya meloloskan pesanan baru", () => {
  const saved = [];
  assert.deepEqual(kirim(saved, [wa("w1"), wa("w2")]), [false, false], "dua pesanan dalam satu chat bukan duplikat");
  assert.deepEqual(kirim(saved, [wa("w3"), wa("w4"), wa("w5")]), [true, true, false]);
});

test("chat yang sudah ditahan karena QRIS tetap ketahuan kalau dikirim ulang", () => {
  const saved = [tx({ id: "q1" })];
  assert.deepEqual(kirim(saved, [wa("w1")]), [true]);
  assert.deepEqual(kirim(saved, [wa("w2")]), [true]);
});

test("dua input manual yang sama tidak dianggap duplikat", () => {
  const saved = [tx({ id: "m1", sourceType: "manual" })];
  assert.deepEqual(kirim(saved, [tx({ id: "m2", sourceType: "manual" })]), [false]);
});

const cekTanggal = (date) =>
  addTransactionsSchema.safeParse({
    transactions: [{ date, type: "income", amount: 1, category: "Penjualan", channel: "cash", sourceType: "manual" }],
  }).success;

test("tanggal ngawur dan tanggal di masa depan ditolak", () => {
  assert.equal(cekTanggal("2026-12-01"), true);
  for (const date of ["2026-13-45", "2026-02-31", "2099-01-01"]) assert.equal(cekTanggal(date), false, date);
  const profil = (startedAt) => userProfileSchema.safeParse({ ...profile, startedAt }).success;
  assert.equal(profil("2025-05-10"), true);
  assert.equal(profil("2025-02-30"), false);
});

test("ID transaksi berisi garis miring ditolak, bukan bikin server error", () => {
  assert.equal(deleteTransactionSchema.safeParse({ transactionId: "a/b" }).success, false);
  assert.equal(deleteTransactionSchema.safeParse({ transactionId: "AbC123xyz" }).success, true);
});
