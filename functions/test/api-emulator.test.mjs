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
