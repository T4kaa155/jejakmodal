import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, mock, test } from "node:test";

process.env.GCLOUD_PROJECT = "tes-lokal";
process.env.GEMINI_API_KEY = "kunci-tes";
const require = createRequire(import.meta.url);
const { app } = require("../lib/app.js");
const { getAuth } = require("firebase-admin/auth");
const { DocumentReference, Firestore, Query } = require("firebase-admin/firestore");

const realFetch = globalThis.fetch;
let server;
let sentToGemini;

const post = (body, token = "ok") =>
  realFetch(`http://127.0.0.1:${server.address().port}/extractTransactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

before(async () => {
  getAuth().verifyIdToken = async () => ({ uid: "u1" });
  mock.method(DocumentReference.prototype, "get", async () => ({ data: () => ({ businessName: "Dapur Rina" }) }));
  mock.method(Query.prototype, "get", async () => { throw new Error("tanpa database"); });
  mock.method(Firestore.prototype, "runTransaction", async () => { throw new Error("tanpa database"); });
  globalThis.fetch = async (_url, init) => {
    sentToGemini = init.body;
    const answer = {
      readable: true,
      transactions: [{ date: "2026-12-01", type: "expense", amount: 245000, category: "Bahan Baku", description: "Minyak", channel: "cash", confidence: 0.7, evidence: "TOTAL 245.000", sellerName: "Nota Dapur Rina" }],
    };
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] });
  };
  await new Promise((done) => (server = app.listen(0, done)));
});
after(() => {
  globalThis.fetch = realFetch;
  server.close();
});

test("wajib login", async () => {
  assert.equal((await post({}, null)).status, 401);
});

test("nota terbaca dan ditahan sebagai draft", async () => {
  const res = await post({ sourceType: "receipt_img", files: [{ mimeType: "image/jpeg", dataBase64: "aGFp" }] });
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.transactions[0].amount, 245000);
  assert.equal(json.transactions[0].type, "income", "nama usaha di profil sama dengan penjualnya");
  assert.equal(json.transactions[0].status, "draft");
  assert.ok(sentToGemini.includes("aGFp"));
});

test("input salah dibalas 400, file kebesaran dibalas 413 dalam JSON", async () => {
  const bad = await post({ sourceType: "receipt_img" });
  assert.equal(bad.status, 400);
  const big = await post(JSON.stringify({ text: "a".repeat(3_000_000) }));
  assert.equal(big.status, 413);
  assert.equal((await big.json()).error.status, "PAYLOAD_TOO_LARGE");
});
