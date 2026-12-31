// Butuh emulator Firebase: jalankan lewat "npm run test:emulator".
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const opts = { skip: process.env.FIRESTORE_EMULATOR_HOST ? false : "emulator Firebase belum nyala" };
const require = createRequire(import.meta.url);

const withGemini = async (reply, run) => {
  const realFetch = globalThis.fetch;
  Object.assign(process.env, { GEMINI_API_KEY: "kunci-tes", AI_DAILY_LIMIT: "3", GEMINI_BACKUP_MODEL: "gemini-3.5-flash-lite" });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("generativelanguage")) return realFetch(url, init);
    calls++;
    await new Promise((done) => setTimeout(done, 20));
    return reply();
  };
  try {
    return await run(() => calls);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.AI_DAILY_LIMIT;
    delete process.env.GEMINI_BACKUP_MODEL;
  }
};
const ok = () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"a":1}' }] } }] });
const request = (text) => ({ systemInstruction: "s", parts: [{ text }], schema: {}, task: "read" });
const ai = (uid) => require("../lib/services/ai/user-ai.js").createUserAi(uid);
const uid = (name) => `${name}${Date.now()}-${process.pid}`;

test("jatah harian habis dibalas 429, dan tidak mengganggu user lain", opts, () =>
  withGemini(ok, async (getCalls) => {
    const boros = uid("boros");
    const results = await Promise.allSettled(["a", "b", "c", "d", "e"].map((text) => ai(boros)(request(text))));
    const rejected = results.filter((r) => r.status === "rejected").map((r) => r.reason);
    assert.deepEqual([getCalls(), rejected.length, rejected[0].code], [3, 2, "RESOURCE_EXHAUSTED"], "bersamaan pun tetap 3");
    assert.match(rejected[0].message, /3 kali hari ini/);
    assert.ok(rejected[0].retryAfterSeconds > 0 && rejected[0].retryAfterSeconds <= 86_400);
    assert.deepEqual(await ai(uid("lain"))(request("a")), { a: 1 });
  }));

test("tombol ditekan dua kali cuma memanggil Gemini sekali", opts, () =>
  withGemini(ok, async (getCalls) => {
    const user = uid("dobel");
    await Promise.all([ai(user)(request("a")), ai(user)(request("a"))]);
    assert.equal(getCalls(), 1);
    await ai(user)(request("a"));
    assert.equal(getCalls(), 2, "sesudah selesai boleh bertanya lagi");
  }));

test("Gemini yang gangguan tidak mengurangi jatah", opts, async () => {
  const user = uid("gagal");
  await withGemini(() => new Response("{}", { status: 503 }), async () => {
    for (let i = 0; i < 4; i++) await assert.rejects(ai(user)(request("a")), { code: "UNAVAILABLE" });
  });
  await withGemini(ok, () => ai(user)(request("a")));
});
