import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";

const require = createRequire(import.meta.url);
const { generateJson } = require("../lib/services/ai/gemini.js");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** steps: jawaban per model, urut panggilan. Mengembalikan hasil dan model yang dipanggil. */
async function callGemini(steps, task = "think") {
  process.env.GEMINI_API_KEY = "kunci-tes";
  const models = [];
  let body, error;
  globalThis.fetch = async (url, init) => {
    models.push(/models\/([^:]+):/.exec(url)[1]);
    body = JSON.parse(init.body);
    return steps[models.length - 1](init.signal);
  };
  const result = await generateJson({ systemInstruction: "a", parts: [], schema: {}, task }).catch((e) => ((error = e), e.code));
  return { result, models, body, error };
}
const answer = (text) => () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
const status = (code) => () => new Response("{}", { status: code });
const hang = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
const UTAMA = "gemini-3.5-flash-lite";
const CADANGAN = "gemini-3.1-flash-lite";
const TERAKHIR = "gemini-3.8-flash";
const tunggu = (done) => setImmediate(done);

test("model utama yang sehat tidak memanggil cadangan", async () => {
  const { result, models, body } = await callGemini([answer('{"a":1}')]);
  assert.deepEqual([result, models], [{ a: 1 }, [UTAMA]]);
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");
});

test("model utama diganti: model bawaan ikut jadi cadangan", async () => {
  process.env.GEMINI_MODEL = CADANGAN;
  try {
    const { models } = await callGemini([status(503), status(503), answer("{}")]);
    assert.deepEqual(models, [CADANGAN, UTAMA, TERAKHIR]);
  } finally {
    delete process.env.GEMINI_MODEL;
  }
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
  assert.deepEqual((await callGemini([status(503), status(503), answer("{}")])).models, [UTAMA, CADANGAN, TERAKHIR]);
  assert.equal((await callGemini([status(429), status(429), status(429)])).result, "RESOURCE_EXHAUSTED");
  assert.deepEqual((await callGemini([status(403), answer("{}")])).models, [UTAMA], "kunci ditolak tidak diulang");
  assert.deepEqual((await callGemini([status(400), answer("{}")])).models, [UTAMA, CADANGAN], "bisa jadi cuma model utama yang menolak");
});

test("log kuota menyebut batas mana yang kena", async () => {
  const lines = [];
  const realError = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  process.env.GEMINI_MODEL = "model-log";
  try {
    const body = { error: { message: "x".repeat(900), details: [{ violations: [{ quotaId: "RequestsPerDay-FreeTier", quotaValue: "20" }] }] } };
    await callGemini([() => Response.json(body, { status: 429 }), answer("{}")]);
  } finally {
    console.error = realError;
    delete process.env.GEMINI_MODEL;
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

test("semuanya macet: cadangan menyusul tiap 12 detik, menyerah setelah 55 detik", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = callGemini([hang, hang, hang]);
  for (const ms of [12_000, 12_000, 31_000]) {
    await new Promise(tunggu);
    t.mock.timers.tick(ms);
  }
  const { result, models } = await pending;
  assert.deepEqual([result, models], ["UNAVAILABLE", [UTAMA, CADANGAN, TERAKHIR]]);
});

const kuota = (quotaId, retryDelay) => () =>
  Response.json({ error: { details: [{ violations: [{ quotaId }] }, ...(retryDelay ? [{ retryDelay }] : [])] } }, { status: 429 });
const HARIAN = "GenerateRequestsPerDayPerProjectPerModel-FreeTier";
const MENITAN = "GenerateRequestsPerMinutePerProjectPerModel-FreeTier";
/** Tiap tes memakai nama model sendiri, karena server mengingat model yang kuotanya habis. */
async function denganModel(names, run) {
  [process.env.GEMINI_MODEL, process.env.GEMINI_BACKUP_MODEL] = [names[0], names.slice(1).join(",")];
  try {
    await run();
  } finally {
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_BACKUP_MODEL;
  }
}

test("model yang kuotanya habis dilewati, lalu dipakai lagi setelah pulih", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T10:00:00Z") });
  await denganModel(["a1", "a2"], async () => {
    assert.deepEqual((await callGemini([kuota(MENITAN, "30s"), answer("{}")])).models, ["a1", "a2"]);
    assert.deepEqual((await callGemini([answer("{}")])).models, ["a2"], "a1 masih habis");
    t.mock.timers.tick(31_000);
    assert.deepEqual((await callGemini([answer("{}")])).models, ["a1"], "a1 sudah pulih");
  });
});

test("semua kuota habis: tidak memanggil Gemini lagi dan menyebut kapan bisa dicoba", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T10:00:00Z") });
  await denganModel(["b1", "b2"], async () => {
    const harian = await callGemini([kuota(HARIAN, "5s"), kuota(HARIAN, "5s")]);
    assert.equal(harian.result, "RESOURCE_EXHAUSTED");
    assert.equal(harian.error.retryAfterSeconds, 22 * 3600, "tengah malam waktu Pasifik, jam 15.00 WIB besok");
    assert.match(harian.error.message, /besok jam 15\.00 WIB/);
    const lagi = await callGemini([]);
    assert.deepEqual([lagi.result, lagi.models, lagi.error.retryAfterSeconds], ["RESOURCE_EXHAUSTED", [], 22 * 3600]);
  });
});

test("waktu tunggu mengikuti model yang paling cepat bisa dipakai", async () => {
  await denganModel(["c1", "c2"], async () => {
    const sibuk = await callGemini([kuota(HARIAN), status(503)]);
    assert.deepEqual([sibuk.result, sibuk.error.retryAfterSeconds], ["UNAVAILABLE", 60]);
  });
  await denganModel(["d1", "d2"], async () => {
    const menitan = await callGemini([kuota(HARIAN), kuota(MENITAN, "12.4s")]);
    assert.deepEqual([menitan.result, menitan.error.retryAfterSeconds], ["RESOURCE_EXHAUSTED", 13]);
    assert.match(menitan.error.message, /13 detik/);
  });
});
