import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { extractTransactions } = require("../lib/services/ai/extract.js");
const { addTransactionsSchema, extractTransactionsSchema } = require("../lib/validators.js");

const TODAY = "2026-12-31"; // Kamis
const item = (over = {}) => ({
  date: null, type: "income", amount: 500000, category: "Penjualan", description: "20 nasi kotak",
  channel: "qris", confidence: 0.95, evidence: "jual 20 kotak 500 ribu", sellerName: null, uncertainItems: [], ...over,
});
const catat = async (text, items) => {
  let request;
  const hasil = await extractTransactions({ sourceType: "manual", text }, { today: TODAY }, async (r) => ((request = r), { readable: true, transactions: items }));
  return { ...hasil, request };
};

test("kalimat tanpa tanggal berarti hari ini dan langsung siap disimpan", async () => {
  const { transactions: [tx], warnings, request } = await catat("tadi jual 20 kotak 500 ribu lewat QRIS", [item()]);
  assert.deepEqual([tx.date, tx.status, tx.amount, tx.channel, tx.sourceType], [TODAY, "confirmed", 500000, "qris", "manual"]);
  assert.equal("isDateGuessed" in tx, false);
  assert.equal("sourceId" in tx, false, "kalimat yang sama besok bukan kiriman ulang");
  assert.deepEqual(warnings, []);
  assert.match(request.systemInstruction, /Kamis/, "supaya 'Senin kemarin' bisa dihitung");
  assert.equal(addTransactionsSchema.safeParse({ transactions: [tx] }).success, true);
});

test("nominal hasil hitungan AI ditandai untuk dicek", async () => {
  const { transactions: [tx], warnings } = await catat("jual 20 kotak @25rb, tunai", [item({ evidence: "jual 20 kotak @25rb", channel: "cash" })]);
  assert.equal(tx.status, "draft");
  assert.match(warnings.join(), /hitungan/);
});

test("tanggal dan bukti yang salah tetap ditahan", async () => {
  const { transactions } = await catat("kemarin beli ayam 200rb tunai", [
    item({ date: "2027-01-05", type: "expense", amount: 200000, evidence: "beli ayam 200rb", channel: "cash" }),
    item({ date: "2026-12-30", type: "expense", amount: 200000, evidence: "beli bebek 200rb", channel: "cash" }),
    item({ date: "2026-12-30", type: "expense", amount: 200000, evidence: "beli ayam 200rb", channel: "cash" }),
  ]);
  assert.deepEqual(transactions.map((t) => t.status), ["draft", "draft", "confirmed"]);
});

test("pemasukan tidak memakai kategori pengeluaran", async () => {
  const { transactions: [tx] } = await catat("jual 20 kotak 500 ribu", [item({ category: "Operasional" })]);
  assert.equal(tx.category, "Penjualan");
});

test("utang atau rencana dijelaskan kenapa tidak dicatat", async () => {
  const { transactions, warnings } = await catat("besok mau beli beras 100rb", []);
  assert.deepEqual(transactions, []);
  assert.match(warnings.join(), /rencana/);
});

test("catatan cepat harus teks pendek", () => {
  const cek = (body) => extractTransactionsSchema.safeParse({ sourceType: "manual", ...body }).success;
  assert.equal(cek({ text: "jual 5 kotak 100rb" }), true);
  assert.equal(cek({ text: "a".repeat(1001) }), false);
  assert.equal(cek({ files: [{ mimeType: "image/png", dataBase64: "aGFp" }] }), false);
});
