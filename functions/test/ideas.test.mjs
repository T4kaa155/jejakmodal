import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { findPrices, findReusableTest, testIdea } = require("../lib/services/ai/ideas.js");
const { calculateIdeaFinance } = require("../lib/services/finance.js");
const { testIdeaSchema } = require("../lib/validators.js");

const persona = (id, name, share) => ({
  id, name, share, summary: "s", priceSensitivity: "high", likes: [], complaints: [],
  quotes: [{ reviewId: `rev_${id}a`, text: `kutipan pertama ${name}` }, { reviewId: `rev_${id}b`, text: `kutipan kedua ${name}` }],
});
const set = (...shares) => ({
  reviewCount: 24, confidenceLevel: "low", wishes: [], createdAt: "",
  personas: shares.map((share, i) => persona(`per_${i + 1}`, `Kelompok ${i + 1}`, share)),
});
const harga = { type: "price_change", description: "Naikin harga nasi kotak", menuName: "Nasi kotak", currentPrice: 12000, newPrice: 14000 };
const reaksi = (personaId, reaction, quoteIds = []) => ({ personaId, reaction, reason: "alasan", quoteIds });
const uji = (personas, reactions, idea = harga, spy = () => {}, reviews = []) =>
  testIdea(idea, personas, reviews, async (req) => { spy(req); return { summary: "ringkas", suggestion: "saran", reactions }; });

test("keputusan dihitung dari porsi kelompok yang pindah atau ragu", async () => {
  const promo = { type: "promo", description: "Beli 5 gratis 1" };
  const verdict = async (...reactions) => (await uji(set(0.6, 0.4), reactions.map((r, i) => reaksi(`per_${i + 1}`, r)), promo)).verdict;
  assert.equal(await verdict("stay", "stay"), "go");
  assert.equal(await verdict("stay", "unsure"), "go");
  assert.equal(await verdict("stay", "leave"), "revise");
  assert.equal(await verdict("leave", "stay"), "stop");
});

test("harga naik tidak disebut jalan kalau omzetnya bisa turun", async () => {
  const tidakPeka = (...shares) => { const s = set(...shares); s.personas.forEach((p) => { p.priceSensitivity = "low"; }); return s; };
  const verdict = async (newPrice, leave) =>
    (await uji(tidakPeka(1 - leave, leave), [reaksi("per_1", "stay"), reaksi("per_2", "leave")], { ...harga, newPrice })).verdict;
  assert.equal(await verdict(14000, 0.14), "go");
  assert.equal(await verdict(14000, 0.15), "revise", "batas omzetnya 14%");
  assert.equal(await verdict(12500, 0.05), "revise", "batas omzetnya 4%");
  assert.equal(await verdict(18000, 0.25), "revise", "batasnya tetap maksimal 20%");
});

test("kenaikan besar punya reaksi minimal sesuai kepekaan harga", async () => {
  const personas = set(0.4, 0.3, 0.3);
  ["high", "medium", "low"].forEach((level, i) => { personas.personas[i].priceSensitivity = level; });
  const hasil = (newPrice, reaction = "stay") =>
    uji(personas, ["per_1", "per_2", "per_3"].map((id) => reaksi(id, reaction, ["q1", "q3", "q5"])), { ...harga, newPrice });
  const jenis = async (...args) => (await hasil(...args)).reactions.map((r) => r.reaction);
  assert.deepEqual(await jenis(14000), ["stay", "stay", "stay"], "17%");
  assert.deepEqual(await jenis(15000), ["unsure", "stay", "stay"], "25%");
  assert.deepEqual(await jenis(18000), ["leave", "unsure", "stay"], "50%");
  assert.deepEqual(await jenis(24000), ["leave", "leave", "leave"], "100%");
  const empatPuluh = await uji(personas, ["per_1", "per_2", "per_3"].map((id) => reaksi(id, "stay")), { ...harga, currentPrice: 10000, newPrice: 14000 });
  assert.equal(empatPuluh.reactions[1].reaction, "unsure", "tepat 40%");
  assert.deepEqual(await jenis(14000, "leave"), ["leave", "leave", "leave"], "tebakan AI yang lebih berat tidak diubah");

  const dobel = await hasil(24000);
  assert.deepEqual([dobel.verdict, dobel.riskShare], ["stop", 1]);
  assert.match(dobel.reactions[0].reason, /100%/);
  assert.deepEqual([dobel.reactions[0].isAdjusted, dobel.reactions[0].quotes], [true, []]);
  assert.match(dobel.summary, /naik 100%.*pindah: Kelompok 1, Kelompok 2, Kelompok 3/, "ringkasan ikut reaksi akhir");
  const kecil = await hasil(14000);
  assert.equal(kecil.summary, "ringkas");
  assert.deepEqual([kecil.riskShare, kecil.reactions[0].isAdjusted], [0, false]);
});

test("hasil diberi tanda kalau kelompok yang ragu bisa mengubah keputusan", async () => {
  const promo = { type: "promo", description: "Beli 5 gratis 1" };
  const cek = async (idea, shares, ...reactions) => {
    const hasil = await uji(set(...shares), reactions.map((r, i) => reaksi(`per_${i + 1}`, r)), idea);
    return [hasil.verdict, hasil.isBorderline, hasil.warnings.join()];
  };
  const [verdict, tipis, kalimat] = await cek(harga, [0.38, 0.31, 0.31], "leave", "stay", "unsure");
  assert.deepEqual([verdict, tipis], ["stop", true], "0,535 jadi 0,38 kalau kelompok 3 tetap beli");
  assert.match(kalimat, /"Kelompok 3"/);
  assert.doesNotMatch(kalimat, /Kelompok [12]/);
  assert.deepEqual((await cek(promo, [0.38, 0.62], "unsure", "stay")).slice(0, 2), ["go", true], "jadi revise kalau pindah");
  assert.deepEqual(await cek(promo, [0.1, 0.9], "unsure", "stay"), ["go", false, ""], "terlalu kecil untuk mengubah");
  assert.deepEqual(await cek(promo, [0.38, 0.62], "leave", "stay"), ["revise", false, ""], "tidak ada yang ragu");
  assert.deepEqual(await cek(promo, [0.7, 0.3], "leave", "unsure"), ["stop", false, ""]);
  const naik25 = { ...harga, newPrice: 15000 };
  assert.deepEqual((await cek(naik25, [0.35, 0.65], "stay", "leave")).slice(0, 2), ["stop", false], "aturan server minimal ragu, jadi tidak bisa tetap beli");
});

test("ide yang sama memakai hasil tersimpan selama datanya belum berubah", () => {
  const dibuat = (createdAt, over = {}) => ({ testId: createdAt, idea: harga, createdAt, ...over });
  const cari = (idea, tests, personaAt = "2026-12-01") => findReusableTest(idea, tests, personaAt)?.testId;
  const lama = dibuat("2026-12-02");
  assert.equal(cari({ ...harga, description: " naikin HARGA nasi  kotak " }, [lama]), "2026-12-02");
  assert.equal(cari(harga, [dibuat("2026-12-05"), lama]), "2026-12-05", "yang terbaru");
  for (const beda of [{ newPrice: 15000 }, { description: "Lain" }, { menuName: undefined }, { type: "promo" }]) {
    assert.equal(cari({ ...harga, ...beda }, [lama]), undefined, JSON.stringify(beda));
  }
  assert.equal(cari(harga, [lama], "2026-12-03"), undefined, "persona sudah dibuat ulang");
  const nyata = dibuat("2026-11-30", { idea: { type: "promo", description: "x" }, realResult: { createdAt: "2026-12-04" } });
  assert.equal(cari(harga, [lama, nyata]), undefined, "ada hasil Uji Nyata baru");
});

test("hasil Uji Nyata yang jelas ikut dipakai AI untuk mengoreksi tebakan", async () => {
  const pernah = (outcome, salesChange) => ({ idea: harga, realResult: { outcome, salesChange, predictedChange: -0.45 } });
  const kirim = async (pastTests) => {
    let request;
    const hasil = await testIdea(harga, set(1), [], async (r) => ((request = JSON.stringify(r)), { summary: "s", suggestion: "s", reactions: [reaksi("per_1", "stay")] }), pastTests);
    return [hasil.realResultsUsed, request.includes("hasilNyata"), request.includes("-5%")];
  };
  assert.deepEqual(await kirim([pernah("better", -0.05), pernah("unclear", -0.05), pernah("not_enough_data", null), { idea: harga }]), [1, true, true]);
  assert.deepEqual(await kirim([pernah("unclear", -0.05)]), [0, false, false]);
});

test("harga turun tidak langsung disebut jalan karena butuh pembeli tambahan", async () => {
  const { verdict } = await uji(set(1), [reaksi("per_1", "stay")], { ...harga, newPrice: 10000 });
  assert.equal(verdict, "revise");
});

test("kutipan reaksi selalu milik kelompoknya sendiri", async () => {
  const { reactions } = await uji(set(0.6, 0.4), [reaksi("per_2", "stay", ["q1", "q4"]), reaksi("per_1", "leave", ["q99"])]);
  assert.deepEqual(reactions.map((r) => [r.personaId, r.name, r.share]), [["per_1", "Kelompok 1", 0.6], ["per_2", "Kelompok 2", 0.4]]);
  assert.deepEqual(reactions[0].quotes, [], "tanpa bukti dari AI, jangan diisi kutipan lain");
  assert.deepEqual(reactions[1].quotes, [{ reviewId: "rev_per_2b", text: "kutipan kedua Kelompok 2" }]);
});

test("besar perubahan harga ikut dikirim ke AI", async () => {
  const kirim = async (newPrice) => {
    let sent;
    await uji(set(1), [reaksi("per_1", "stay")], { ...harga, newPrice }, (req) => { sent = JSON.stringify(req.parts); });
    return sent;
  };
  assert.match(await kirim(14000), /naik 17%/);
  assert.match(await kirim(24000), /naik 100%/);
  assert.match(await kirim(9000), /turun 25%/);
});

test("harga di teks ulasan dikenali", () => {
  assert.deepEqual(findPrices("dulu 25rb, sekarang Rp 27.500 atau 30 ribu, 15k, 1,5jt, 22500"), [25000, 27500, 30000, 15000, 1500000, 22500]);
  assert.deepEqual(findPrices("pesan 20 kotak jam 12.30 sejak 2026"), []);
});

test("harga lama yang beda dari ulasan diberi peringatan tanpa menunggu AI", async () => {
  const review = (id, text, menus = []) => ({ id, text, menus });
  let sent;
  const peringatan = async (reviews, idea = harga) =>
    (await uji(set(1), [reaksi("per_1", "stay")], idea, (req) => { sent = JSON.stringify(req.parts); }, reviews)).warnings;

  const ulasan = [review("a", "nasi kotaknya 25rb kemahalan"), review("b", "enak"), review("c", "ongkirnya 12rb")];
  const [pesan] = await peringatan(ulasan);
  assert.match(pesan, /Rp25\.000.*Rp12\.000/);
  assert.ok(sent.includes("kemahalan") && !sent.includes('"enak"'), "cuma ulasan yang menyebut harga");

  assert.equal((await peringatan([review("a", "25rb kemahalan", ["Nasi Kotak Ayam"])])).length, 1, "menu dari hasil baca AI");
  assert.equal((await peringatan([review("a", "bisa yang 25rb aja?")])).length, 1, "menu tidak disebut");
  assert.deepEqual(await peringatan(ulasan, { ...harga, currentPrice: 24000, newPrice: 26000 }), [], "beda tipis");
  assert.deepEqual(await peringatan([review("b", "enak")]), []);
});

test("aturan tidak tersentuh hanya untuk promo dan menu baru", async () => {
  const aturan = async (idea) => {
    let sent;
    await uji(set(1), [reaksi("per_1", "stay")], idea, (req) => { sent = req.systemInstruction; });
    return sent;
  };
  assert.match(await aturan({ type: "promo", description: "Khusus kantor" }), /tidak menyentuh/);
  assert.doesNotMatch(await aturan(harga), /tidak menyentuh/);
});

test("ada kelompok yang tidak dijawab AI: gagal, bukan ditebak", async () => {
  await assert.rejects(uji(set(0.6, 0.4), [reaksi("per_1", "stay")]), { code: "UNAVAILABLE" });
});

test("nomor HP di ide disamarkan sebelum dikirim", async () => {
  let sent;
  await uji(set(1), [reaksi("per_1", "stay")], { type: "promo", description: "Promo, WA 081234567890" }, (req) => { sent = JSON.stringify(req); });
  assert.ok(!sent.includes("0812"));
});

test("hitungan uang: harga naik, harga turun, dan tanpa harga", () => {
  const naik = calculateIdeaFinance(3550000, 12000, 14000);
  assert.equal(naik.maxCustomerLoss, 0.1429);
  assert.match(naik.note, /lebih dari 14%/);
  assert.match(calculateIdeaFinance(null, 11000, 10000).note, /minimal 10%/);
  const turun = calculateIdeaFinance(3550000, 14000, 12000);
  assert.equal(turun.maxCustomerLoss, null);
  assert.match(turun.note, /minimal 17%/);
  assert.deepEqual(calculateIdeaFinance(null), { averageNetProfit: null, maxCustomerLoss: null, note: null });
});

test("harga wajib untuk price_change dan harus berubah", () => {
  const ok = (data) => testIdeaSchema.safeParse(data).success;
  assert.equal(ok(harga), true);
  assert.equal(ok({ type: "promo", description: "Beli 5 gratis 1" }), true);
  assert.equal(ok({ ...harga, newPrice: undefined }), false);
  assert.equal(ok({ ...harga, newPrice: 12000 }), false);
  assert.equal(ok({ type: "promo", description: "Diskon", newPrice: 10000 }), false);
});
