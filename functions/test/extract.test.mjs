import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, test } from "node:test";

const require = createRequire(import.meta.url);
const { redactChat, redactNumbers } = require("../lib/services/ai/redact.js");
const { createSourceId, extractTransactions } = require("../lib/services/ai/extract.js");
const { isRealDate } = require("../lib/dates.js");
const { generateJson } = require("../lib/services/ai/gemini.js");
const { addTransactionsSchema, extractTransactionsSchema } = require("../lib/validators.js");

const TODAY = "2026-12-31";
const CHAT = [
  "30/12/26 14.00 - Pesan dan panggilan dienkripsi secara end-to-end.",
  "30/12/26 14.05 - Sari Dewi: Bu Rina, pesan 20 kotak ya",
  "30/12/26 14.06 - Bu Rina: Siap Sari Dewi, totalnya 500rb",
  "30/12/26 14.10 - +62 812-3456-7890: aku juga, hub 081298765432 atau budi@mail.com",
  "baris lanjutan ke rekening 1234567890123",
].join("\n");

const item = (over = {}) => ({
  date: "2026-12-30",
  type: "income",
  amount: 500000,
  category: "Penjualan",
  description: "20 nasi kotak",
  channel: "transfer",
  confidence: 0.95,
  evidence: "totalnya 500rb",
  ...over,
});

const run = (items, input = { sourceType: "wa_chat_txt", text: CHAT }, readable = true) => {
  let request;
  const result = extractTransactions(
    input,
    { today: TODAY, ownerNames: ["Bu Rina"] },
    async (r) => ((request = r), { readable, transactions: items })
  );
  return result.then((value) => ({ ...value, request }));
};

test("chat disamarkan sebelum sampai ke AI", async () => {
  const { request } = await run([item()]);
  const sent = JSON.stringify(request);
  for (const secret of ["Sari", "Rina", "812", "budi@", "1234567890123", "enkripsi"]) {
    assert.ok(!sent.includes(secret), `bocor: ${secret}`);
  }
  assert.ok(sent.includes("Penjual: Siap Pembeli 1, totalnya 500rb"));
});

test("format ekspor iPhone ikut disamarkan", () => {
  const { text } = redactChat("[30/12/26 14.05.33] Sari: pesan 2\n\u200e[30/12/26, 14:06:01] ~ Budi: ok");
  assert.equal(text, "[30/12/26 14.05.33] Pembeli 1: pesan 2\n[30/12/26, 14:06:01] Pembeli 2: ok");
});

test("nominal rupiah tidak dianggap nomor HP", () => {
  for (const text of ["Rp 245.000", "1.500.000", "8000000", "total 62.800.000", "12 x 15.000"]) {
    assert.equal(redactNumbers(text), text);
  }
  for (const text of ["08123456789", "0812 3456 7890", "+62 812-3456-7890", "6281234567890", "+1 415 555 0100"]) {
    assert.equal(redactNumbers(text), "[NOMOR]");
  }
});

test("hasil langsung diterima /addTransactions dan evidence dibuang", async () => {
  const { transactions, sourceId, warnings } = await run([item()]);
  const saved = addTransactionsSchema.parse({ transactions }).transactions[0];
  assert.equal(saved.sourceId, sourceId);
  assert.equal(saved.status, "confirmed");
  assert.equal("evidence" in saved, false);
  assert.deepEqual(warnings, []);
});

test("tanggal kosong, ngawur, atau di masa depan jadi draft", async () => {
  const { transactions, warnings } = await run(
    [null, "2026-13-45", "2026-02-31", "2099-01-01"].map((date) => item({ date }))
  );
  for (const tx of transactions) {
    assert.equal(tx.date, TODAY);
    assert.equal(tx.status, "draft");
  }
  assert.match(warnings[0], /^4 transaksi tanggalnya/);
});

test("cara bayar yang tidak tertulis jadi draft, bukan langsung tunai", async () => {
  const { transactions, warnings } = await run([item({ channel: "unknown" })]);
  assert.equal(transactions[0].channel, "cash");
  assert.equal(transactions[0].status, "draft");
  assert.match(warnings[0], /^1 transaksi cara bayarnya/);
});

test("bukti yang tidak ada di chat bikin transaksi jadi draft", async () => {
  const { transactions } = await run([item({ evidence: "transfer 9 juta" })]);
  assert.equal(transactions[0].status, "draft");
});

test("transaksi tanpa nominal wajar dilewati", async () => {
  const { transactions, warnings } = await run([
    item({ amount: 0 }),
    item({ amount: -5 }),
    item({ amount: "500rb" }),
    item({ channel: "gopay" }),
  ]);
  assert.equal(transactions.length, 0);
  assert.match(warnings[0], /^4 transaksi tidak terbaca/);
});

test("lebih dari 200 transaksi dipotong dengan peringatan", async () => {
  const { transactions, warnings } = await run(Array.from({ length: 205 }, () => item()));
  assert.equal(transactions.length, 200);
  assert.match(warnings[0], /200 transaksi pertama/);
});

test("gambar tak terbaca ditolak", async () => {
  const input = { sourceType: "receipt_img", files: [{ mimeType: "image/jpeg", dataBase64: "aGFp" }] };
  await assert.rejects(run([], input, false), { code: "UNREADABLE_INPUT" });
  const { request } = await run([item()], input);
  assert.deepEqual(request.parts[0], { inlineData: { mimeType: "image/jpeg", data: "aGFp" } });
});

test("jenis nota ditentukan dari nama penjual, bukan tebakan AI", async () => {
  const input = { sourceType: "receipt_img", files: [{ mimeType: "image/jpeg", dataBase64: "aGFp" }] };
  const nota = async (sellerName, type = "income", businessName = "Dapur Rina") => {
    const { transactions, warnings } = await extractTransactions(input, { today: TODAY, businessName }, async () => ({
      readable: true, transactions: [item({ type, sellerName, channel: "cash" })],
    }));
    return [transactions[0].type, transactions[0].category, transactions[0].status, warnings.some((w) => /jenisnya/.test(w))];
  };
  assert.deepEqual(await nota("Ety Meuble"), ["expense", "Lainnya", "confirmed", false], "toko lain");
  assert.deepEqual(await nota("DAPUR RINA - Katering", "expense"), ["income", "Penjualan", "confirmed", false], "nota usaha sendiri");
  assert.deepEqual(await nota(null), ["expense", "Lainnya", "draft", true], "nama penjual tidak ada");
  assert.deepEqual(await nota("Dapur"), ["expense", "Lainnya", "draft", true], "nama cuma mirip sebagian");
  assert.deepEqual(await nota("Ety Meuble", "income", ""), ["expense", "Lainnya", "draft", true], "profil belum diisi");
  assert.deepEqual(await nota("Variety Store", "income", "Ety"), ["expense", "Lainnya", "confirmed", false], "potongan kata tidak dihitung cocok");
});

test("tanggal tebakan ditandai supaya duplikatnya bisa dicek", async () => {
  const { transactions } = await run([item({ date: null }), item()]);
  const saved = addTransactionsSchema.parse({ transactions }).transactions;
  assert.deepEqual(saved.map((t) => t.isDateGuessed), [true, undefined]);
});

test("sourceId stabil untuk isi yang sama", () => {
  const a = { sourceType: "qris_mutation", text: "abc" };
  assert.equal(createSourceId(a), createSourceId({ ...a, text: " abc\n" }));
  assert.notEqual(createSourceId(a), createSourceId({ ...a, text: "abd" }));
  assert.ok(isRealDate("2028-02-29") && !isRealDate("2026-02-29"));
});

test("input wajib salah satu dari files atau text", () => {
  const file = { mimeType: "image/png", dataBase64: "aGFp" };
  const ok = (data) => extractTransactionsSchema.safeParse({ sourceType: "receipt_img", ...data }).success;
  assert.equal(ok({ files: [file] }), true);
  assert.equal(ok({ text: "x" }), true);
  assert.equal(ok({}), false);
  assert.equal(ok({ files: [file], text: "x" }), false);
  assert.equal(ok({ files: [{ ...file, dataBase64: "data:image/png;base64,aGFp" }] }), false);
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  console.error = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status, body) => {
  globalThis.fetch = async (url, init) => {
    reply.last = { url, init };
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
};
const ask = () => generateJson({ systemInstruction: "s", parts: [{ text: "t" }], schema: {}, task: "think" });

test("panggilan Gemini: jawaban normal", async () => {
  reply(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "mikir", thought: true }, { text: '{"a":1}' }] } }] });
  assert.deepEqual(await ask(), { a: 1 });
  assert.ok(!reply.last.url.includes("kunci-tes"));
  assert.equal(JSON.parse(reply.last.init.body).store, false);
});

test("panggilan Gemini: error diterjemahkan", async () => {
  reply(429, "{}");
  await assert.rejects(ask(), { code: "RESOURCE_EXHAUSTED" });
  reply(500, "x");
  await assert.rejects(ask(), { code: "UNAVAILABLE" });
  reply(200, { promptFeedback: { blockReason: "SAFETY" } });
  await assert.rejects(ask(), { code: "UNREADABLE_INPUT" });
  reply(200, { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{" }] } }] });
  await assert.rejects(ask(), { code: "UNREADABLE_INPUT" });
  globalThis.fetch = async () => { throw new Error("putus"); };
  await assert.rejects(ask(), { code: "UNAVAILABLE" });
  delete process.env.GEMINI_API_KEY;
  await assert.rejects(ask(), { code: "UNAVAILABLE" });
});

test("nama barang yang ditulis tangan diberi peringatan, tanpa mengubah statusnya", async () => {
  const nota = { sourceType: "receipt_img", files: [{ mimeType: "image/png", dataBase64: "aGFp" }] };
  const { warnings } = await run([item({ uncertainItems: ["Meteran 5 mtr", "Meteran 5 mtr", " "] })], nota);
  assert.equal(warnings.filter((w) => w.includes('salah baca: "Meteran 5 mtr". Cocokkan')).length, 1);
  const jelas = await run([item({ uncertainItems: [] })], nota);
  assert.ok(!jelas.warnings.some((w) => w.includes("Nama barang")));
  const chat = await run([item({ uncertainItems: ["x"] })]);
  assert.deepEqual([chat.warnings, chat.transactions[0].status], [[], "confirmed"], "cuma untuk nota");
});
