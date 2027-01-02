import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, mock, test } from "node:test";

process.env.GCLOUD_PROJECT = "tes-lokal";
const require = createRequire(import.meta.url);
const { app } = require("../lib/app.js");
const { MAX_SCORE } = require("../lib/services/scoring.js");
const { DocumentReference, Firestore, Query } = require("firebase-admin/firestore");

let server;
let databaseCalls = 0;
const get = (path) => fetch(`http://127.0.0.1:${server.address().port}${path}`);

before(async () => {
  const countCall = async () => {
    databaseCalls++;
    throw new Error("tanpa database");
  };
  mock.method(DocumentReference.prototype, "get", countCall);
  mock.method(Query.prototype, "get", countCall);
  mock.method(Firestore.prototype, "runTransaction", countCall);
  await new Promise((done) => (server = app.listen(0, done)));
});
after(() => server.close());

test("data landing page terbuka tanpa login dan tidak menyentuh database", async () => {
  const res = await get("/public/landing");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /public/);
  assert.equal(databaseCalls, 0);
  assert.equal((await get("/api/public/landing")).status, 200);
});

test("bentuknya sama dengan tipe LandingData di frontend", async () => {
  const data = await (await get("/public/landing")).json();
  assert.deepEqual(Object.keys(data).sort(), [
    "brandName", "disclaimer", "endpoints", "faqs", "featuredHighlight", "hero", "highlights",
    "pillars", "problems", "scorePreview", "steps", "tagline", "updatedAt",
  ]);
  for (const item of [...data.problems, ...data.pillars, ...data.steps, data.featuredHighlight, ...data.highlights]) {
    assert.ok(item.title && item.description);
  }
  assert.ok(data.faqs.every((f) => f.question && f.answer));
  for (const list of [data.pillars, data.steps]) {
    assert.deepEqual(list.map((item) => item.step), list.map((_, i) => i + 1));
  }
  assert.equal(new Date(data.updatedAt).toISOString(), data.updatedAt);
});

test("contoh skor memakai bobot dan kategori yang sama dengan skor asli", async () => {
  const { scorePreview } = await (await get("/public/landing")).json();
  assert.equal(scorePreview.isLiveDemoSnapshot, false);
  assert.deepEqual(
    Object.fromEntries(scorePreview.factors.map((f) => [f.key, f.maxScore])),
    MAX_SCORE
  );
  assert.ok(scorePreview.factors.every((f) => f.score >= 0 && f.score <= f.maxScore));
  assert.equal(scorePreview.totalScore, scorePreview.factors.reduce((sum, f) => sum + f.score, 0));
  assert.equal(scorePreview.categoryLabel, "Siap Ajukan");
});

test("alamat endpoint yang disebut memang ada", async () => {
  const { endpoints } = await (await get("/public/landing")).json();
  for (const path of Object.values(endpoints)) {
    const isGet = [endpoints.health, endpoints.dashboard].includes(path);
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: isGet ? "GET" : "POST" });
    assert.notEqual(res.status, 404, path);
  }
});
