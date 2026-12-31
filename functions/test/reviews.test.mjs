import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";

const require = createRequire(import.meta.url);
const { extractReviews } = require("../lib/services/ai/reviews.js");
const { buildPersonas } = require("../lib/services/ai/personas.js");
const { generateJson } = require("../lib/services/ai/gemini.js");
const { importReviewsSchema } = require("../lib/validators.js");

const TODAY = "2026-12-31";
const image = { source: "gofood", files: [{ mimeType: "image/png", dataBase64: "aGFp" }] };
const review = (extra) => ({ text: "Enak sih, tapi kalau naik lagi mending masak sendiri", rating: 4, date: "2026-12-18", sentiment: "mixed", menus: ["Nasi kotak"], ...extra });
const read = (input, reviews, spy = () => {}) =>
  extractReviews(input, { today: TODAY }, async (req) => { spy(req); return { readable: true, reviews }; });

test("ulasan terbaca, yang tidak kelihatan diisi null", async () => {
  const { reviews } = await read(image, [review(), review({ text: "Mantap", rating: 9, date: "2027-05-01", sentiment: "happy" })]);
  assert.equal(reviews[0].rating, 4);
  assert.match(reviews[0].id, /^rev_[0-9a-f]{16}$/);
  assert.deepEqual([reviews[1].rating, reviews[1].date, reviews[1].sentiment], [null, null, "mixed"]);
});

test("ulasan yang sama selalu dapat ID yang sama", async () => {
  const [a] = (await read(image, [review()])).reviews;
  const [b] = (await read(image, [review({ text: "enak sih,  tapi kalau naik lagi mending masak sendiri" })])).reviews;
  const [c] = (await read({ ...image, source: "grabfood" }, [review()])).reviews;
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, c.id);
});

test("nama dan nomor di chat WA dibuang sebelum dikirim, kutipan karangan dilewati", async () => {
  let sent;
  const text = "30/12/26 14.05 - Sari Dewi: ayamnya enak, hubungi 081234567890";
  const { reviews, warnings } = await read(
    { source: "wa_chat", text },
    [review({ text: "ayamnya enak" }), review({ text: "tidak pernah ditulis" })],
    (req) => { sent = JSON.stringify(req.parts); }
  );
  assert.ok(!sent.includes("Sari") && !sent.includes("0812"));
  assert.deepEqual(reviews.map((r) => r.text), ["ayamnya enak"]);
  assert.match(warnings[0], /^1 ulasan/);
});

test("ulasan yang menyebut pembeli lain tetap masuk", async () => {
  const { reviews } = await read(
    { source: "wa_chat", text: "30/12/26 14.05 - Budi: sama kayak Rani, kurang pedas\n30/12/26 14.06 - Rani: iya" },
    [review({ text: "sama kayak [NAMA], kurang pedas" }), review({ text: "[NAMA] karangan" })]
  );
  assert.deepEqual(reviews.map((r) => r.text), ["sama kayak [NAMA], kurang pedas"]);
});

test("nomor HP di hasil baca screenshot ikut disamarkan", async () => {
  const { reviews } = await read(image, [review({ text: "WA aja 081234567890" })]);
  assert.equal(reviews[0].text, "WA aja [NOMOR]");
});

test("importReviews: isi salah satu files atau text", () => {
  assert.equal(importReviewsSchema.safeParse(image).success, true);
  assert.equal(importReviewsSchema.safeParse({ source: "gofood" }).success, false);
  assert.equal(importReviewsSchema.safeParse({ source: "tiktok", text: "a" }).success, false);
});

const stored = Array.from({ length: 12 }, (_, i) => ({
  id: `rev_${i + 1}`, source: "gofood", text: `Ulasan nomor ${i + 1}, sambalnya enak`, rating: 5, date: null, sentiment: "positive", menus: [], createdAt: "",
}));
const persona = (name, reviewIds, extra) => ({ name, summary: "s", priceSensitivity: "high", likes: ["sambal"], complaints: [], reviewIds, quotes: [], ...extra });
const build = (answer, spy = () => {}) => buildPersonas(stored, async (req) => { spy(req); return answer; });

test("share dihitung dari ulasan, bukan dari AI, dan jumlahnya 1", async () => {
  const result = await build({
    personas: [persona("Kecil", ["r1", "r2", "r99"]), persona("Besar", ["r2", "r3", "r4", "r5", "r6"]), persona("Kosong", ["r77"])],
    wishes: [],
  });
  assert.deepEqual(result.personas.map((p) => [p.id, p.name, p.share]), [["per_1", "Besar", 0.67], ["per_2", "Kecil", 0.33]]);
  assert.equal(result.reviewCount, 12);
  assert.equal(result.confidenceLevel, "low");
});

test("kutipan karangan diganti kutipan ulasan asli", async () => {
  const result = await build({
    personas: [
      persona("A", ["r1"], { quotes: [{ reviewId: "r1", text: "karangan AI" }] }),
      persona("B", ["r2"], { quotes: [{ reviewId: "r2", text: "sambalnya enak" }] }),
    ],
    wishes: [],
  });
  const quotes = Object.fromEntries(result.personas.map((p) => [p.name, p.quotes]));
  assert.deepEqual(quotes.A, [{ reviewId: "rev_1", text: stored[0].text }]);
  assert.deepEqual(quotes.B, [{ reviewId: "rev_2", text: "sambalnya enak" }]);
});

test("jumlah permintaan dihitung dari ulasan yang benar-benar ada", async () => {
  const result = await build({
    personas: [persona("A", ["r1"]), persona("B", ["r2"])],
    wishes: [{ text: "Ngarang", reviewIds: ["r50"] }, { text: "Paket hemat", reviewIds: ["r1", "r1", "r3"] }],
  });
  assert.deepEqual(result.wishes, [{ text: "Paket hemat", count: 2, reviewIds: ["rev_1", "rev_3"] }]);
});

test("kurang dari 2 kelompok dianggap gagal, bukan disimpan", async () => {
  await assert.rejects(build({ personas: [persona("A", ["r1"])], wishes: [] }), { code: "UNAVAILABLE" });
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** steps: jawaban per model, urut panggilan. Mengembalikan hasil dan model yang dipanggil. */
async function callGemini(steps, task = "think") {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const models = [];
  let body;
  globalThis.fetch = async (url, init) => {
    models.push(/models\/([^:]+):/.exec(url)[1]);
    body = JSON.parse(init.body);
    return steps[models.length - 1](init.signal);
  };
  const result = await generateJson({ systemInstruction: "a", parts: [], schema: {}, task }).catch((e) => e.code);
  return { result, models, body };
}
const answer = (text) => () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
const status = (code) => () => new Response("{}", { status: code });
const hang = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
const UTAMA = "gemini-3.5-flash-lite";
const CADANGAN = "gemini-3.8-flash";

test("model utama yang sehat tidak memanggil cadangan", async () => {
  const { result, models, body } = await callGemini([answer('{"a":1}')]);
  assert.deepEqual([result, models], [{ a: 1 }, [UTAMA]]);
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");
});

test("menyalin nota atau ulasan memakai mode berpikir singkat", async () => {
  const { body } = await callGemini([answer("{}")], "read");
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "LOW");
});

test("model utama gagal atau kuotanya habis: cadangan langsung dipakai", async () => {
  for (const code of [503, 429]) {
    const { result, models } = await callGemini([status(code), answer('{"b":1}')]);
    assert.deepEqual([result, models], [{ b: 1 }, [UTAMA, CADANGAN]]);
  }
  assert.equal((await callGemini([status(429), status(429)])).result, "RESOURCE_EXHAUSTED");
  assert.deepEqual((await callGemini([status(403), answer("{}")])).models, [UTAMA], "kunci ditolak tidak diulang");
  assert.deepEqual((await callGemini([status(400), answer("{}")])).models, [UTAMA, CADANGAN], "bisa jadi cuma model utama yang menolak");
});

test("log kuota menyebut batas mana yang kena", async () => {
  const lines = [];
  const realError = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const body = { error: { message: "x".repeat(900), details: [{ violations: [{ quotaId: "RequestsPerDay-FreeTier", quotaValue: "20" }] }] } };
    await callGemini([() => Response.json(body, { status: 429 }), answer("{}")]);
  } finally {
    console.error = realError;
  }
  assert.match(lines[0], /RequestsPerDay-FreeTier.*20/);
});

test("model utama macet: cadangan menyusul setelah 12 detik", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = callGemini([hang, answer('{"b":1}')]);
  await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(12_000);
  const { result, models } = await pending;
  assert.deepEqual([result, models], [{ b: 1 }, [UTAMA, CADANGAN]]);
});

test("dua-duanya macet: menyerah setelah 55 detik", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = callGemini([hang, hang]);
  await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(12_000);
  await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(43_000);
  assert.equal((await pending).result, "UNAVAILABLE");
});
