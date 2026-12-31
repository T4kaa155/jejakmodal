// Butuh emulator Firebase: jalankan lewat "npm run test:emulator".
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";

const opts = { skip: process.env.FIRESTORE_EMULATOR_HOST ? false : "emulator Firebase belum nyala" };
const require = createRequire(import.meta.url);
let db, server, uid;
let counter = 0;

const api = async (path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer ok" },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, json: await res.json() };
};
const profile = {
  ownerName: "Bu Rina", businessName: "Nasi Kotak", businessCategory: "Kuliner", startedAt: "2025-05-10",
  hasSeparateAccount: false, hasBusinessQris: false,
  legalDocs: { ktp: true, kk: true, skuOrNib: false, npwp: false },
};
const tx = (extra) => ({
  date: "2026-11-10", type: "income", amount: 50000, category: "Penjualan",
  channel: "qris", sourceType: "qris_mutation", ...extra,
});

if (!opts.skip) {
  before(async () => {
    const { app } = require("../lib/app.js");
    const { getAuth } = require("firebase-admin/auth");
    db = require("firebase-admin/firestore").getFirestore();
    getAuth().verifyIdToken = async () => ({ uid });
    await new Promise((done) => (server = app.listen(0, done)));
  });
  beforeEach(() => { uid = `u${Date.now()}-${counter++}`; });
  after(() => server.close());
}

test("nota yang dikirim ulang ditahan, lalu bisa dikonfirmasi user", opts, async () => {
  const nota = tx({ type: "expense", channel: "cash", sourceType: "receipt_img", sourceId: "src_1" });
  const first = await api("/addTransactions", { transactions: [nota] });
  const second = await api("/addTransactions", { transactions: [nota] });
  assert.equal(first.json.duplicateCount, 0);
  assert.equal(second.json.duplicateCount, 1);
  const [held] = second.json.transactions;
  assert.equal(held.status, "draft");
  assert.equal(held.duplicateOf, first.json.transactions[0].id);

  const res = await api("/updateTransaction", { transactionId: held.id, status: "confirmed" });
  assert.equal(res.json.transaction.isDuplicate, false);
  assert.equal("duplicateOf" in res.json.transaction, false);
});

test("nota tanpa tanggal ketahuan sama dengan struknya", opts, async () => {
  const nota = (extra) => tx({ type: "expense", channel: "cash", sourceType: "receipt_img", amount: 18000, description: "FL280 60x120", ...extra });
  const first = await api("/addTransactions", { transactions: [nota({ sourceId: "src_a", isDateGuessed: true, confidence: 0.5 })] });
  const [saved] = first.json.transactions;
  assert.equal(saved.isDateGuessed, true);
  const second = await api("/addTransactions", { transactions: [nota({ sourceId: "src_b", date: "2026-11-23" })] });
  assert.equal(second.json.transactions[0].duplicateOf, saved.id);

  const res = await api("/updateTransaction", { transactionId: saved.id, date: "2026-11-20" });
  assert.equal("isDateGuessed" in res.json.transaction, false, "tanggal sudah dibetulkan user");
});

test("tiga pesanan WA dan satu QRIS: cuma satu yang ditahan", opts, async () => {
  const wa = tx({ sourceType: "wa_chat_txt", channel: "transfer" });
  const res = await api("/addTransactions", { transactions: [tx(), wa, wa, wa] });
  assert.equal(res.json.duplicateCount, 1);
});

test("skor dari bulan lalu dihitung ulang saat dashboard dibuka", opts, async () => {
  await api("/saveUserProfile", profile);
  await api("/addTransactions", { transactions: [tx({ amount: 5000000 })] });
  const scores = db.collection("users").doc(uid).collection("readiness_scores");
  await scores.doc("latest").update({ totalScore: 1, calculatedAt: "2026-11-15T00:00:00.000Z" });

  const { json } = await api("/getDashboardSummary");
  assert.ok(json.latestScore.totalScore > 1);
  assert.equal((await scores.doc("latest").get()).data().totalScore, json.latestScore.totalScore);
});

test("ulasan masuk sekali saja, lalu jadi persona, lalu ikut terhapus", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  let answer;
  globalThis.fetch = (url, init) =>
    String(url).includes("generativelanguage")
      ? Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }))
      : realFetch(url, init);
  try {
    const reviews = Array.from({ length: 12 }, (_, i) => ({ text: `Ulasan ${i + 1}`, rating: 5, date: null, sentiment: "positive", menus: [] }));
    const files = [{ mimeType: "image/png", dataBase64: "aGFp" }];
    answer = { readable: true, reviews: reviews.slice(0, 9) };
    const first = await api("/importReviews", { source: "gofood", files });
    assert.deepEqual([first.json.addedCount, first.json.skippedCount, first.json.totalReviews], [9, 0, 9]);

    const early = await api("/buildPersonas");
    assert.deepEqual([early.status, early.json.error.status], [400, "FAILED_PRECONDITION"]);

    answer = { readable: true, reviews };
    const second = await api("/importReviews", { source: "gofood", files });
    assert.deepEqual([second.json.addedCount, second.json.skippedCount, second.json.totalReviews], [3, 9, 12]);

    const persona = (name, reviewIds) => ({ name, summary: "s", priceSensitivity: "low", likes: [], complaints: [], reviewIds, quotes: [] });
    answer = { personas: [persona("A", ["r1", "r2"]), persona("B", ["r3"])], wishes: [] };
    const built = await api("/buildPersonas");
    assert.equal(built.status, 200);
    const saved = await db.collection("users").doc(uid).collection("personas").doc("latest").get();
    assert.deepEqual(saved.data(), built.json);

    const harga = { type: "price_change", description: "Naikin harga", currentPrice: 12000, newPrice: 14000 };
    const react = (personaId, reaction) => ({ personaId, reaction, reason: "alasan", quoteIds: [] });
    answer = { summary: "s", suggestion: "s", reactions: [react("per_1", "leave"), react("per_2", "stay")] };
    const tested = await api("/testIdea", harga);
    assert.deepEqual([tested.status, tested.json.verdict, tested.json.finance.averageNetProfit], [200, "stop", null]);
    const savedTest = await db.collection("users").doc(uid).collection("idea_tests").doc(tested.json.testId).get();
    assert.deepEqual({ ...savedTest.data(), isReused: false }, tested.json);
    answer = { ...answer, reactions: [react("per_1", "stay"), react("per_2", "stay")] };
    const promo = await api("/testIdea", { type: "promo", description: "Beli 5 gratis 1" });
    assert.equal(promo.status, 200, "ide tanpa harga tetap bisa disimpan");

    answer = { promos: [{ personaId: "per_1", caption: "Beli 5 gratis 1 di [NAMA USAHA]", reason: "r" }, { personaId: "per_2", caption: "Yuk", reason: "r" }] };
    assert.equal((await api("/createPromo", { testId: tested.json.testId })).json.error.status, "FAILED_PRECONDITION", "ide yang hasilnya stop");
    assert.equal((await api("/createPromo", { testId: "takada" })).status, 404);
    const dibuat = await api("/createPromo", { testId: promo.json.testId, channel: "instagram" });
    assert.equal(dibuat.status, 200);
    const { testId, channel, ...isi } = dibuat.json;
    const tersimpan = await db.collection("users").doc(uid).collection("idea_tests").doc(testId).get();
    assert.deepEqual(tersimpan.data().promos, { [channel]: isi });

    const mulai = "2026-11-01";
    const hari = (i) => new Date(Date.parse("2026-10-04") + i * 864e5).toISOString().slice(0, 10);
    await api("/addTransactions", { transactions: Array.from({ length: 168 }, (_, i) => tx({ date: hari(Math.floor(i / 3)), sourceType: "manual" })) });
    assert.equal((await api("/compareRealSales", { testId: "takada", startDate: mulai })).status, 404);
    const nyata = await api("/compareRealSales", { testId, startDate: mulai });
    assert.deepEqual([nyata.status, nyata.json.outcome, nyata.json.after.salesCount], [200, "as_predicted", 84]);
    answer = { summary: "s", suggestion: "s", reactions: [react("per_1", "stay"), react("per_2", "stay")] };
    const lagi = await api("/testIdea", { type: "promo", description: "Beli 10 gratis 2" });
    assert.equal(lagi.json.realResultsUsed, 1);
    answer = { rusak: true };
    const sama = await api("/testIdea", { type: "promo", description: "beli 10 gratis 2" });
    assert.deepEqual([sama.status, sama.json.testId, sama.json.isReused, lagi.json.isReused], [200, lagi.json.testId, true, false]);
    await api("/addTransactions", { transactions: [tx({ date: hari(40), amount: 900000, sourceType: "manual" })] });
    const segar = await api("/testIdea", { type: "promo", description: "beli 10 gratis 2" });
    assert.equal(segar.json.isReused, true);
    assert.notEqual(segar.json.finance.averageNetProfit, lagi.json.finance.averageNetProfit, "laba dihitung ulang");
    const baru = await api("/testIdea", { type: "promo", description: "beli 10 gratis 2", forceNew: true });
    assert.equal(baru.status, 503, "forceNew bertanya lagi ke AI");

    answer = { personas: [persona("A", ["r1", "r2"]), persona("B", ["r3"])], wishes: [] };
    await api("/buildPersonas");
    const basi = await api("/createPromo", { testId });
    assert.match(basi.json.error.message, /diperbarui/);

    const deleted = await api("/deleteAccountData");
    const { reviews: nReviews, personas: nPersonas, ideaTests } = deleted.json.deleted;
    assert.deepEqual([nReviews, nPersonas, ideaTests], [12, 1, 3]);
    assert.equal((await api("/testIdea", harga)).json.error.status, "FAILED_PRECONDITION");
  } finally {
    globalThis.fetch = realFetch;
  }
});
