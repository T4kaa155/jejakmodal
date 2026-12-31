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
    const ulang = await api("/importReviews", { source: "gofood", files });
    assert.deepEqual([ulang.json.isReused, ulang.json.totalReviews], [true, 9], "kiriman sama tidak dibaca ulang");
    const second = await api("/importReviews", { source: "gofood", files, forceNew: true });
    assert.equal(second.json.isReused, false);
    assert.deepEqual([second.json.addedCount, second.json.skippedCount, second.json.totalReviews], [3, 9, 12]);

    const persona = (name, reviewIds) => ({ name, summary: "s", priceSensitivity: "low", likes: [], complaints: [], reviewIds, quotes: [] });
    answer = { personas: [persona("A", ["r1", "r2"]), persona("B", ["r3"])], wishes: [] };
    const built = await api("/buildPersonas");
    assert.equal(built.status, 200);
    const saved = await db.collection("users").doc(uid).collection("personas").doc("latest").get();
    assert.deepEqual({ ...saved.data(), isReused: false }, built.json);
    answer = { rusak: true };
    const sama2 = await api("/buildPersonas");
    assert.deepEqual(sama2.json, { ...built.json, isReused: true }, "createdAt tetap, jadi hasil Ruang Uji masih berlaku");
    assert.equal((await api("/buildPersonas", { forceNew: true })).status, 503);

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
    const { testId, channel, isReused, ...isi } = dibuat.json;
    assert.equal(isReused, false);
    const tersimpan = await db.collection("users").doc(uid).collection("idea_tests").doc(testId).get();
    assert.deepEqual(tersimpan.data().promos, { [channel]: isi });

    answer = { rusak: true };
    const promoSama = await api("/createPromo", { testId, channel });
    assert.deepEqual([promoSama.json.isReused, promoSama.json.promos], [true, isi.promos]);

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
    await api("/buildPersonas", { forceNew: true });
    const basi = await api("/createPromo", { testId });
    assert.match(basi.json.error.message, /diperbarui/);

    const deleted = await api("/deleteAccountData");
    assert.ok(deleted.json.deleted.aiAnswers > 0);
    assert.equal((await db.collection("users").doc(uid).collection("ai_answers").get()).size, 0);
    const { reviews: nReviews, personas: nPersonas, ideaTests } = deleted.json.deleted;
    assert.deepEqual([nReviews, nPersonas, ideaTests], [12, 1, 3]);
    assert.equal((await api("/testIdea", harga)).json.error.status, "FAILED_PRECONDITION");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("nota yang sama tidak dibaca ulang, dan jawaban gagal tidak disimpan", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  let answer, calls = 0;
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("generativelanguage")) return realFetch(url, init);
    calls++;
    return Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  };
  try {
    const nota = { sourceType: "receipt_img", files: [{ mimeType: "image/png", dataBase64: "aGFp" }] };
    answer = { readable: false, transactions: [] };
    assert.equal((await api("/extractTransactions", nota)).status, 422);
    answer = { readable: true, transactions: [{ date: "2026-12-01", type: "expense", amount: 1000, category: "Lainnya", description: "Es", channel: "cash", confidence: 0.9, evidence: "Es", sellerName: "Toko" }] };
    const baca = await api("/extractTransactions", nota);
    const lagi = await api("/extractTransactions", nota);
    assert.deepEqual([calls, baca.json.isReused, lagi.json.isReused], [2, false, true]);
    assert.deepEqual(lagi.json.transactions, baca.json.transactions);

    const saved = db.collection("users").doc(uid).collection("ai_answers");
    const [doc] = (await saved.get()).docs;
    await doc.ref.update({ expiresAt: "2026-01-01T00:00:00.000Z" });
    assert.equal((await api("/extractTransactions", nota)).json.isReused, false, "sudah kedaluwarsa");
    await saved.doc("lama").set({ answer: "{}", expiresAt: "2026-01-01T00:00:00.000Z" });
    await api("/extractTransactions", { ...nota, forceNew: true });
    assert.equal((await saved.doc("lama").get()).exists, false, "yang kedaluwarsa dibersihkan");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("error AI menyebut berapa lama harus menunggu", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) =>
    String(url).includes("generativelanguage") ? Promise.resolve(new Response("{}", { status: 503 })) : realFetch(url, init);
  try {
    const res = await api("/extractTransactions", { sourceType: "qris_mutation", text: "QRIS 50.000" });
    assert.deepEqual([res.status, res.json.error.status, res.json.error.retryAfterSeconds], [503, "UNAVAILABLE", 60]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("penasihat skor butuh profil, lalu poinnya cocok dengan dashboard", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  let calls = 0;
  const answer = { summary: "Usahamu sudah tercatat.", steps: [{ id: "business_qris", why: "Pembayaran jadi tercatat.", firstStep: "Tanya bank soal QRIS usaha." }] };
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("generativelanguage")) return realFetch(url, init);
    calls++;
    return Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  };
  try {
    assert.equal((await api("/explainScore")).json.error.status, "FAILED_PRECONDITION");
    await api("/saveUserProfile", profile);
    await api("/addTransactions", { transactions: [tx({ amount: 5000000 })] });
    const first = await api("/explainScore");
    const { latestScore } = (await api("/getDashboardSummary")).json;
    assert.deepEqual([first.status, first.json.totalScore, first.json.categoryLabel], [200, latestScore.totalScore, latestScore.categoryLabel]);
    assert.deepEqual([first.json.steps[0].id, first.json.steps[0].points, first.json.isReused], ["set_loan_target", null, false]);
    assert.equal((await api("/explainScore")).json.isReused, true);
    assert.equal(calls, 1);
    assert.equal((await api("/explainScore", { forceNew: true })).json.isReused, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("saran ide disimpan, bisa diganti, dan dibuat ulang kalau personanya baru", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  let answer, sent;
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("generativelanguage")) return realFetch(url, init);
    sent = init.body;
    return Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  };
  const saran = (description) => ({ ideas: [{ type: "promo", description, menuName: null, currentPrice: null, newPrice: null, reason: "r", evidenceIds: ["q1"], personaIds: ["per_1"] }] });
  const persona = { id: "per_1", name: "A", share: 1, summary: "s", priceSensitivity: "low", likes: [], complaints: [], quotes: [{ reviewId: "rev_a", text: "enak" }] };
  const setPersona = (createdAt) =>
    db.collection("users").doc(uid).collection("personas").doc("latest").set({ reviewCount: 10, confidenceLevel: "low", personas: [persona], wishes: [], createdAt });
  try {
    assert.equal((await api("/suggestIdeas")).json.error.status, "FAILED_PRECONDITION");
    await setPersona("2026-12-01T00:00:00.000Z");
    answer = saran("Ide satu gratis");
    const first = await api("/suggestIdeas");
    assert.deepEqual([first.status, first.json.ideas[0].idea.description, first.json.isReused], [200, "Ide satu gratis", false]);
    answer = saran("Ide dua gratis");
    const sama = await api("/suggestIdeas");
    assert.deepEqual([sama.json.ideas[0].idea.description, sama.json.isReused], ["Ide satu gratis", true]);
    const lain = await api("/suggestIdeas", { forceNew: true });
    assert.deepEqual([lain.json.ideas[0].idea.description, lain.json.isReused], ["Ide dua gratis", false]);
    assert.match(sent, /Ide satu/, "ide sebelumnya disebut supaya tidak diulang");
    assert.equal((await api("/suggestIdeas")).json.ideas[0].idea.description, "Ide dua gratis");
    answer = saran("Ide 2b gratis");
    const ketiga = await api("/suggestIdeas", { forceNew: true });
    assert.match(sent, /Ide satu/, "ide dari dua kali pencarian sebelumnya juga diingat");
    assert.equal("previousIdeas" in ketiga.json, false);
    const habis = await api("/suggestIdeas", { forceNew: true });
    assert.deepEqual([habis.status, habis.json.error.status], [400, "FAILED_PRECONDITION"]);
    assert.equal((await api("/suggestIdeas")).json.ideas.length, 1, "ide yang tampil tidak hilang");
    await setPersona("2026-12-02T00:00:00.000Z");
    answer = saran("Ide tiga gratis");
    assert.equal((await api("/suggestIdeas")).json.ideas[0].idea.description, "Ide tiga gratis");
    assert.equal((await api("/deleteAccountData")).json.deleted.ideaSuggestions, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("cerita bulan ini memakai angka yang sama dengan dashboard", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  const answer = { headline: "Bulan yang ramai", story: "Penjualanmu jalan.", nextStep: "Lanjut catat." };
  let calls = 0;
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("generativelanguage")) return realFetch(url, init);
    calls++;
    return Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  };
  try {
    assert.equal((await api("/summarizeMonth")).json.error.status, "FAILED_PRECONDITION");
    await api("/addTransactions", { transactions: [tx({ amount: 700000 }), tx({ type: "expense", amount: 200000 })] });
    const first = await api("/summarizeMonth", { monthKey: "2026-11" });
    const [bulan] = (await api("/getDashboardSummary")).json.summaries;
    assert.deepEqual([first.status, first.json.headline, first.json.isReused], [200, answer.headline, false]);
    assert.deepEqual([first.json.current.income, first.json.current.netProfit], [bulan.totalIncome, bulan.netProfit]);
    assert.equal((await api("/summarizeMonth", { monthKey: "2026-11" })).json.isReused, true);
    assert.equal(calls, 1);
    assert.equal((await api("/summarizeMonth", { monthKey: "2026-10" })).status, 400);
    assert.equal((await api("/summarizeMonth", { monthKey: "2026-13" })).json.error.status, "INVALID_ARGUMENT");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("tanya persona memakai ulasan kelompoknya", opts, async () => {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const realFetch = globalThis.fetch;
  const answer = { canAnswer: true, answer: "Enak kok.", evidence: [{ reviewId: "r1", text: "enak" }] };
  globalThis.fetch = (url, init) =>
    String(url).includes("generativelanguage")
      ? Promise.resolve(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }))
      : realFetch(url, init);
  const user = db.collection("users").doc(uid);
  const pertanyaan = { personaId: "per_1", question: "Rasanya gimana?" };
  try {
    assert.equal((await api("/askPersona", pertanyaan)).json.error.status, "FAILED_PRECONDITION");
    await user.collection("reviews").doc("rev_a").set({ id: "rev_a", text: "enak banget", menus: [], rating: 5, createdAt: "2026-12-01" });
    const persona = { id: "per_1", name: "A", share: 1, summary: "s", priceSensitivity: "low", likes: [], complaints: [], quotes: [], reviewIds: ["rev_a"] };
    await user.collection("personas").doc("latest").set({ reviewCount: 10, confidenceLevel: "low", personas: [persona], wishes: [], createdAt: "2026-12-01" });
    const res = await api("/askPersona", pertanyaan);
    assert.deepEqual([res.status, res.json.name, res.json.basis, res.json.quotes, res.json.isReused], [200, "A", "reviews", [{ reviewId: "rev_a", text: "enak" }], false]);
    assert.equal((await api("/askPersona", pertanyaan)).json.isReused, true);
    assert.equal((await api("/askPersona", { ...pertanyaan, personaId: "per_9" })).status, 404);
  } finally {
    globalThis.fetch = realFetch;
  }
});
