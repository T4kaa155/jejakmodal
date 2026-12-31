// Dua user, request bersamaan, input rusak, dan pergantian tahun.
// Butuh emulator Firebase: jalankan lewat "npm run test:emulator".
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, mock, test } from "node:test";

const opts = { skip: process.env.FIRESTORE_EMULATOR_HOST ? false : "emulator Firebase belum nyala" };
const require = createRequire(import.meta.url);
const realFetch = globalThis.fetch;
let db, server, geminiReply;
let counter = 0;

const newUser = async () => {
  const res = await realFetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=k`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `u${Date.now()}-${process.pid}-${counter++}@tes.id`, password: "rahasia1", returnSecureToken: true }),
  });
  const { idToken, localId } = await res.json();
  const api = async (path, body, headers = {}) => {
    const reply = await realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body ?? {}),
    });
    return { status: reply.status, json: await reply.json() };
  };
  return { api, idToken, ref: db.collection("users").doc(localId), uid: localId };
};
const profile = {
  ownerName: "Bu Rina", businessName: "Nasi Kotak", businessCategory: "Kuliner", startedAt: "2025-05-10",
  hasSeparateAccount: false, hasBusinessQris: false,
  legalDocs: { ktp: true, kk: true, skuOrNib: false, npwp: false },
};
const tx = (extra) => ({
  date: "2026-11-10", type: "income", amount: 50000, category: "Penjualan",
  channel: "cash", sourceType: "manual", ...extra,
});
const nota = (extra) => tx({ type: "expense", sourceType: "receipt_img", sourceId: "src_1", ...extra });

if (!opts.skip) {
  before(async () => {
    process.env.GEMINI_API_KEY = "kunci-tes";
    const { app } = require("../lib/app.js");
    db = require("firebase-admin/firestore").getFirestore();
    globalThis.fetch = async (url, init) =>
      String(url).includes("generativelanguage")
        ? Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(await geminiReply()) }] } }] })
        : realFetch(url, init);
    await new Promise((done) => (server = app.listen(0, done)));
  });
  after(() => {
    globalThis.fetch = realFetch;
    server.close();
  });
}

test("user lain tidak bisa membaca atau mengubah data, lewat API maupun langsung ke Firestore", opts, async () => {
  const [a, b] = [await newUser(), await newUser()];
  await a.api("/saveUserProfile", profile);
  const { json } = await a.api("/addTransactions", { transactions: [tx()] });
  const transactionId = json.transactions[0].id;
  await a.ref.collection("idea_tests").doc("tes1").set({ createdAt: "2026-12-01" });
  await a.ref.collection("ai_answers").doc("x").set({ answer: "{}" });

  assert.equal((await b.api("/updateTransaction", { transactionId, amount: 1 })).status, 404);
  assert.equal((await b.api("/deleteTransaction", { transactionId })).status, 404);
  assert.equal((await b.api("/confirmTransactions", { transactionIds: [transactionId] })).json.confirmedCount, 0);
  assert.equal((await b.api("/createPromo", { testId: "tes1" })).status, 404);
  assert.equal((await b.api("/compareRealSales", { testId: "tes1", startDate: "2026-11-01" })).status, 404);
  assert.equal((await b.api("/getDashboardSummary")).json.profile, null);
  await b.api("/deleteAccountData");
  assert.equal((await a.ref.collection("transactions").get()).size, 1, "hapus akun B tidak menyentuh A");

  const project = process.env.GCLOUD_PROJECT;
  const direct = (user, path, method = "GET") =>
    realFetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${project}/databases/(default)/documents/users/${a.uid}${path}`, {
      method,
      headers: { Authorization: `Bearer ${user.idToken}`, "Content-Type": "application/json" },
      ...(method === "PATCH" ? { body: JSON.stringify({ fields: {} }) } : {}),
    }).then((res) => res.status);
  for (const path of ["", `/transactions/${transactionId}`, "/idea_tests/tes1", "/readiness_scores/latest"]) {
    assert.deepEqual([await direct(a, path), await direct(b, path), await direct(a, path, "PATCH")], [200, 403, 403], path || "profil");
  }
  assert.equal(await direct(a, "/ai_answers/x"), 403);
});

test("nota yang sama dikirim tiga kali bersamaan: cuma satu yang masuk pembukuan", opts, async () => {
  const { api } = await newUser();
  const replies = await Promise.all([1, 2, 3].map(() => api("/addTransactions", { transactions: [nota()] })));
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200]);
  assert.equal(replies.reduce((sum, r) => sum + r.json.duplicateCount, 0), 2);
});

test("perubahan bersamaan tidak saling menimpa", opts, async () => {
  const { api } = await newUser();
  await api("/saveUserProfile", profile);
  const replies = await Promise.all([
    ...Array.from({ length: 10 }, (_, i) => api("/addTransactions", { transactions: [tx({ amount: 1000 + i })] })),
    api("/saveUserProfile", { ...profile, ownerName: "Bu Rina Baru" }),
    api("/simulateKur", { targetPlafond: 5_000_000, tenorMonths: 12, saveAsTarget: true }),
  ]);
  assert.ok(replies.every((r) => r.status === 200));
  const { json } = await api("/getDashboardSummary");
  assert.deepEqual([json.summaries[0].txCount, json.summaries[0].totalIncome], [10, 10045]);
  assert.deepEqual([json.profile.ownerName, json.profile.targetPlafond, json.latestScore.loanTarget.targetPlafond], ["Bu Rina Baru", 5_000_000, 5_000_000]);
});

test("transaksi asli dihapus: salinannya tidak menunjuk ke transaksi yang sudah tidak ada", opts, async () => {
  const { api, ref } = await newUser();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await api("/addTransactions", { transactions: [nota()] })).json.transactions[0].id);
  await api("/deleteTransaction", { transactionId: ids[0] });

  const left = (await ref.collection("transactions").get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const original = left.filter((t) => !t.isDuplicate);
  assert.equal(original.length, 1);
  assert.deepEqual([original[0].status, "duplicateOf" in original[0]], ["draft", false]);
  assert.equal(left.find((t) => t.isDuplicate).duplicateOf, original[0].id);
});

test("konfirmasi ribuan transaksi sekaligus, ID yang dobel dihitung sekali", opts, async () => {
  const { api, ref } = await newUser();
  const batch = db.bulkWriter();
  const ids = Array.from({ length: 1200 }, (_, i) => `t${i}`);
  for (const id of ids) batch.set(ref.collection("transactions").doc(id), { ...tx({ amount: 1000 }), monthKey: "2026-11", description: "", status: "draft", isDuplicate: false, needsReview: true });
  await batch.close();
  const { json } = await api("/confirmTransactions", { transactionIds: [...ids, "t0", "tidakada"] });
  assert.equal(json.confirmedCount, 1200);
  assert.equal((await ref.collection("monthly_summaries").doc("2026-11").get()).data().totalIncome, 1_200_000);
});

test("input rusak dibalas 400 berbahasa Indonesia, bukan 500 atau HTML", opts, async () => {
  const { api } = await newUser();
  const add = (extra) => api("/addTransactions", { transactions: [tx(extra)] });
  const replies = {
    idKhusus: await api("/updateTransaction", { transactionId: "__x__", amount: 5 }),
    testIdKhusus: await api("/createPromo", { testId: "__x__" }),
    nominalJadiNol: await add({ amount: 0.3 }),
    kategoriSpasi: await add({ category: "  " }),
    kategoriRaksasa: await add({ category: "a".repeat(1_500_000) }),
    tahunSalah: await add({ date: "0026-12-20" }),
    bukanAngka: await add({ amount: "5000" }),
    bukanObjek: await api("/addTransactions", "[]"),
    jsonRusak: await api("/addTransactions", "{"),
    encoding: await api("/addTransactions", "{}", { "Content-Encoding": "zzz" }),
    gzipRusak: await api("/addTransactions", "{}", { "Content-Encoding": "gzip" }),
  };
  for (const [name, { status, json }] of Object.entries(replies)) {
    assert.deepEqual([status, json.error.status], [400, "INVALID_ARGUMENT"], name);
    assert.doesNotMatch(json.error.message, /Invalid|expected/, name);
  }
  assert.match(replies.bukanAngka.json.error.message, /transactions\.0\.amount/);

  const many = await api("/addTransactions", { transactions: Array(200).fill(tx({ amount: -1 })) });
  assert.ok(many.json.error.message.length < 100, "pesan yang sama tidak diulang 200 kali");
});

test("emoji yang terpotong separuh tetap bisa disimpan", opts, async () => {
  const { api } = await newUser();
  const saved = await api("/addTransactions", { transactions: [tx({ description: "Enak \ud83d" })] });
  assert.equal(saved.status, 200);

  const text = `${"a".repeat(999)}😀`;
  geminiReply = () => ({ readable: true, reviews: [{ text, rating: 5, date: null, sentiment: "positive", menus: [] }] });
  const imported = await api("/importReviews", { source: "gofood", files: [{ mimeType: "image/png", dataBase64: "aGFp" }] });
  assert.deepEqual([imported.status, imported.json.reviews[0].text.length], [200, 999]);
});

test("persona dibuat ulang selagi ide diuji: hasil ujinya dianggap basi", opts, async () => {
  const { api, ref } = await newUser();
  const persona = (id) => ({ id, name: id, share: 0.5, summary: "s", priceSensitivity: "low", likes: [], complaints: [], quotes: [] });
  const set = (createdAt) => ref.collection("personas").doc("latest").set({ reviewCount: 10, confidenceLevel: "low", personas: [persona("per_1"), persona("per_2")], wishes: [], createdAt });
  await set("2026-12-01T00:00:00.000Z");
  geminiReply = async () => {
    await new Promise((done) => setTimeout(done, 5));
    await set(new Date().toISOString());
    await new Promise((done) => setTimeout(done, 5));
    return { summary: "s", suggestion: "s", reactions: ["per_1", "per_2"].map((personaId) => ({ personaId, reaction: "stay", reason: "r", quoteIds: [] })) };
  };
  const { json } = await api("/testIdea", { type: "promo", description: "Beli 5 gratis 1" });
  const promo = await api("/createPromo", { testId: json.testId });
  assert.deepEqual([promo.status, promo.json.error.status], [400, "FAILED_PRECONDITION"]);
});

test("lewat tengah malam tahun baru WIB: tanggal, skor, dan riwayat pindah tahun", opts, async () => {
  const { api, idToken } = await newUser();
  const { getAuth } = require("firebase-admin/auth");
  const { uid } = await getAuth().verifyIdToken(idToken);
  const verify = mock.method(getAuth(), "verifyIdToken", async () => ({ uid }));
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-31T16:59:00Z") });
  try {
    await api("/saveUserProfile", { ...profile, startedAt: "2026-07-01" });
    const early = await api("/addTransactions", { transactions: [tx({ date: "2027-01-01" })] });
    assert.equal(early.status, 400, "di WIB masih 31 Desember");
    await api("/addTransactions", { transactions: [tx({ date: "2026-11-05", amount: 1_000_000 }), tx({ date: "2026-12-05", amount: 3_000_000 })] });
    const before = (await api("/getDashboardSummary")).json;
    assert.equal(before.latestScore.breakdown.legality, 3, "usaha belum 6 bulan");

    mock.timers.setTime(Date.parse("2026-12-31T17:01:00Z"));
    const after = (await api("/getDashboardSummary")).json;
    assert.equal(after.latestScore.breakdown.legality, 8, "usaha sudah 6 bulan menurut WIB");
    assert.deepEqual([before.latestScore.breakdown.trend, after.latestScore.breakdown.trend], [6, 15], "Desember baru ikut dinilai setelah selesai");
    assert.deepEqual(after.scoreHistory.map((s) => s.monthKey), ["2026-12", "2027-01"]);
    assert.equal((await api("/simulateKur", { targetPlafond: 5_000_000, tenorMonths: 12 })).json.averageNetProfit, 2_000_000);
    assert.equal((await api("/addTransactions", { transactions: [tx({ date: "2027-01-01" })] })).status, 200);
  } finally {
    mock.timers.reset();
    verify.mock.restore();
  }
});
