import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createPromo, findComplaintMentions, findUnknownClaims } = require("../lib/services/ai/promo.js");
const { createPromoSchema } = require("../lib/validators.js");

const persona = (id, name) => ({
  id, name, share: 0.5, summary: "s", priceSensitivity: "high", likes: ["porsi banyak"], complaints: [`keluhan ${name}`, "ongkir"], quotes: [],
});
const personaSet = {
  reviewCount: 24, confidenceLevel: "low", wishes: [], createdAt: "2026-12-31T01:00:00.000Z",
  personas: [persona("per_1", "Anak kos"), persona("per_2", "Kantoran"), persona("per_3", "Keluarga")],
};
const reaksi = (personaId, reaction) => ({ personaId, name: "x", share: 0.3, reaction, reason: "r", quotes: [], isAdjusted: false });
const ideaTest = {
  testId: "t1", verdict: "go", createdAt: "2026-12-31T02:00:00.000Z",
  idea: { type: "promo", description: "Beli 5 nasi kotak gratis 1", menuName: "Nasi kotak" },
  reactions: [reaksi("per_1", "stay"), reaksi("per_2", "unsure"), reaksi("per_3", "leave")],
};
const buat = (captions, over = {}, businessName = "Dapur Rina") => {
  let request;
  const promos = Object.entries(captions).map(([personaId, caption]) => ({ personaId, caption, reason: "alasan" }));
  return createPromo({ ...ideaTest, ...over }, personaSet, { channel: "whatsapp", businessName }, async (r) => ((request = r), { promos }))
    .then((result) => ({ ...result, request: JSON.stringify(request) }));
};

test("satu caption per persona, kecuali yang diperkirakan pindah", async () => {
  const { promos, request } = await buat({ per_1: "Beli 5 gratis 1 di [NAMA USAHA]!", per_2: "Pesan 5, dapat 6." });
  assert.deepEqual(promos.map((p) => [p.personaId, p.name]), [["per_1", "Anak kos"], ["per_2", "Kantoran"]]);
  assert.equal(promos[0].caption, "Beli 5 gratis 1 di Dapur Rina!");
  assert.ok(!request.includes("Dapur Rina"), "nama usaha tidak dikirim ke AI");
  assert.ok(!request.includes("per_3"));
  const tanpaProfil = await buat({ per_1: "Pesan di [NAMA USAHA]", per_2: "a" }, {}, "");
  assert.equal(tanpaProfil.promos[0].caption, "Pesan di kami");
});

test("nama usaha selalu ada, dan keluhan semua kelompok dikirim sebagai larangan", async () => {
  const { promos } = await buat({ per_1: "Yuk pesan!", per_2: "Pesan di [NAMA USAHA]" });
  assert.deepEqual(promos.map((p) => p.caption), ["Yuk pesan!\n\nDapur Rina", "Pesan di Dapur Rina"]);
  const { request } = await buat({ per_1: "a", per_2: "b" });
  const { jangan_diklaim } = JSON.parse(/<data>\n(.*)\n<\/data>/s.exec(JSON.parse(request).parts[0].text)[1]);
  assert.deepEqual(jangan_diklaim, ["keluhan Anak kos", "ongkir", "keluhan Kantoran", "keluhan Keluarga"]);
});

test("caption yang tidak menyebut harganya naik atau turun diberi peringatan", async () => {
  const naik = { type: "price_change", description: "Ganti harga nasi kotak", currentPrice: 25000, newPrice: 26000 };
  const turun = { ...naik, newPrice: 24000 };
  const cek = async (caption, idea = naik) => (await buat({ per_1: caption, per_2: caption }, { idea })).warnings.length;
  assert.equal(await cek("Harga baru Rp24.000", turun), 1);
  assert.equal(await cek("Harga turun dari Rp25.000 jadi Rp24.000", turun), 0);
  assert.equal(await cek("Nasi kotak sekarang jadi Rp26.000"), 1);
  assert.equal(await cek("Harga nasi kotak naik dari Rp25.000 jadi Rp26.000"), 0);
});

test("jawaban AI yang kurang satu persona ditolak", async () => {
  await assert.rejects(buat({ per_1: "a" }), { code: "UNAVAILABLE" });
});

test("angka dan janji yang tidak ada di ide ditandai", () => {
  const promo = ideaTest.idea;
  const harga = { type: "price_change", description: "Turunin harga nasi kotak", currentPrice: 15000, newPrice: 12000 };
  assert.deepEqual(findUnknownClaims("Beli 5 nasi kotak gratis 1!", promo), []);
  assert.deepEqual(findUnknownClaims("Beli 5 gratis 2, diskon 20% cuma Rp10.000", promo), ["2", "20%", "Rp10.000", "diskon"]);
  assert.deepEqual(findUnknownClaims("Dari Rp15.000 jadi 12rb, hemat 20% atau Rp3.000", harga), []);
  assert.deepEqual(findUnknownClaims("Gratis ongkir, halal, dan terlaris", harga), ["gratis", "ongkir", "halal", "terlaris"]);
  assert.deepEqual(findUnknownClaims("Dijamin sampai tepat waktu, pasti selalu siap antar", promo), ["dijamin", "pasti", "selalu", "tepat waktu", "antar"]);
  assert.deepEqual(findUnknownClaims("Memastikan pilihan antara dua lauk", promo), [], "cuma kata utuh");
  assert.deepEqual(findUnknownClaims("Beli 5 gratis 1 hari ini", promo), ["hari ini"]);
});

test("caption yang perlu dicek dan ide yang belum aman diberi peringatan", async () => {
  const isi = { per_1: "Diskon 50%!", per_2: "Beli 5 gratis 1" };
  const { promos, warnings } = await buat(isi, { verdict: "revise" });
  assert.deepEqual(promos.map((p) => p.needsCheck), [["50%", "diskon"], []]);
  assert.equal(warnings.length, 2);
  assert.deepEqual((await buat({ per_1: "a", per_2: "b" })).warnings, []);
});

test("input promo divalidasi", () => {
  const ok = (data) => createPromoSchema.safeParse(data).success;
  assert.equal(ok({ testId: "abc" }), true);
  assert.equal(createPromoSchema.parse({ testId: "abc" }).channel, "whatsapp");
  assert.deepEqual([ok({}), ok({ testId: "a/b" }), ok({ testId: "a", channel: "tiktok" })], [false, false, false]);
});

test("caption yang menyinggung keluhan pembeli ditandai", async () => {
  const idea = { type: "promo", description: "Beli 5 nasi kotak gratis 1", menuName: "Nasi kotak ayam" };
  const cek = (caption, ...complaints) => findComplaintMentions(caption, idea, complaints);
  assert.deepEqual(cek("Pesan nasi kotak, kemasannya rapi!", "kotaknya penyok"), ["kemasannya"]);
  assert.deepEqual(cek("Siap antar tepat waktu", "kadang telat"), ["antar", "tepat"]);
  assert.deepEqual(cek("Sambalnya mantap", "sambal kurang pedas"), ["sambalnya"]);
  assert.deepEqual(cek("Nasi kotak ayam enak buat acara keluarga", "nasi agak keras", "harga naik", "ongkir"), []);
  assert.deepEqual(cek("Turun dari harga lama Rp15.000", "antarnya lama"), []);

  assert.deepEqual(cek("Enak dan pas buat rapat atau seminar, bagi semua", "Kotak penyok dan kuah bocor", "Porsi pas atau kurang, bagi semua"), []);
  assert.deepEqual(cek("Cocok untuk anak-anak dan anak kos", "Kepedasan untuk anak"), []);
  assert.deepEqual(cek("Nasi kotak dengan kotaknya yang rapi", "Kotak penyok"), ["kotaknya"]);
  assert.deepEqual(cek("Dusnya kuat, box rapi", "dus penyok"), ["dusnya", "box"]);

  const { promos, warnings } = await buat({ per_1: "Ongkir murah", per_2: "Yuk pesan" });
  assert.deepEqual([promos[0].needsCheck, promos[1].needsCheck], [["ongkir"], []]);
  assert.ok(warnings.some((w) => /dikeluhkan/.test(w)));
});
