import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { suggestIdeas } = require("../lib/services/ai/idea-finder.js");
const { testIdeaSchema } = require("../lib/validators.js");

const personaSet = {
  reviewCount: 24, confidenceLevel: "low", createdAt: "2026-12-01",
  personas: [
    { id: "per_1", name: "Anak kos", share: 0.6, summary: "s", priceSensitivity: "high", likes: ["murah"], complaints: ["porsi kecil"], quotes: [{ reviewId: "rev_a", text: "porsinya kurang" }] },
    { id: "per_2", name: "Kantor", share: 0.4, summary: "s", priceSensitivity: "low", likes: [], complaints: [], quotes: [{ reviewId: "rev_b", text: "pengirimannya lama" }] },
  ],
  wishes: [{ text: "Paket hemat berlima", count: 3, reviewIds: ["rev_a", "rev_c", "rev_d"] }],
};
const reviews = [{ id: "rev_h", text: "nasi kotak 12rb masih oke", menus: ["Nasi kotak"] }];
const ide = (over = {}) => ({
  type: "promo", description: "Beli 5 gratis 1", menuName: "Nasi kotak", currentPrice: null, newPrice: null,
  reason: "Pembeli minta paket patungan.", evidenceIds: ["w1", "q1"], personaIds: ["per_1"], ...over,
});
const cari = (ideas, { spy = () => {}, history = [] } = {}) =>
  suggestIdeas(personaSet, reviews, history, async (req) => { spy(req); return { ideas }; });

test("ide membawa bukti asli dan bisa langsung dikirim ke Ruang Uji", async () => {
  const [hasil] = await cari([ide()]);
  assert.deepEqual(hasil.idea, { type: "promo", description: "Beli 5 gratis 1", menuName: "Nasi kotak" });
  assert.equal(testIdeaSchema.safeParse(hasil.idea).success, true);
  assert.deepEqual(hasil.evidence, [
    { text: "Paket hemat berlima", reviewIds: ["rev_a", "rev_c", "rev_d"], isQuote: false },
    { text: "porsinya kurang", reviewIds: ["rev_a"], isQuote: true },
  ]);
  assert.deepEqual(hasil.personas, [{ personaId: "per_1", name: "Anak kos" }]);
});

test("satu ulasan cuma tampil sekali sebagai kutipan dan dihitung satu pembeli", async () => {
  const ulasan = [{ id: "rev_a", text: "enak, porsinya kurang", menus: [] }];
  const ideGanda = ide({ evidenceIds: ["q1", "u1"], reason: "Banyak pembeli bilang kurang." });
  const [hasil] = await suggestIdeas(personaSet, ulasan, [], async () => ({ ideas: [ideGanda] }));
  assert.deepEqual(hasil.evidence, [{ text: "porsinya kurang", reviewIds: ["rev_a"], isQuote: true }]);
  assert.doesNotMatch(hasil.reason, /banyak/i);
});

test("ide tanpa bukti, ide kembar, dan ide yang pernah ada dibuang", async () => {
  const hasil = await cari(
    [ide({ evidenceIds: ["q99"] }), ide(), ide({ description: " beli 5 GRATIS 1 " }), ide({ description: "Paket berlima" }), ide({ description: "Lama" })],
    { history: [{ idea: { type: "promo", description: "lama", menuName: "Nasi kotak" }, verdict: "stop" }] }
  );
  assert.deepEqual(hasil.map((h) => h.idea.description), ["Beli 5 gratis 1", "Paket berlima"]);
  assert.equal((await cari(["a1", "b2", "c3", "d4"].map((d) => ide({ description: `Promo ${d}` })))).length, 3, "maksimal 3");
});

test("harga sekarang harus pernah disebut pembeli dan perubahannya wajar", async () => {
  const naik = (over) => ide({ type: "price_change", description: "Naikkan harga", currentPrice: 12000, newPrice: 13000, ...over });
  const [ok] = await cari([naik()]);
  assert.deepEqual([ok.idea.currentPrice, ok.idea.newPrice], [12000, 13000]);
  for (const salah of [{ currentPrice: 20000, newPrice: 21000 }, { newPrice: 18000 }, { newPrice: 12000 }, { newPrice: null }]) {
    await assert.rejects(cari([naik(salah)]), { code: "UNAVAILABLE" }, JSON.stringify(salah));
  }
  const [menu] = await cari([ide({ type: "new_menu", newPrice: 9000 })]);
  assert.equal("newPrice" in menu.idea, false, "harga menu baru diisi pemilik usaha");
});

test("alasan dengan angka karangan diganti, riwayat ikut dikirim", async () => {
  let sent;
  const [hasil] = await cari([ide({ reason: "Omzet bisa naik 37%." })], {
    spy: (req) => (sent = JSON.stringify(req)),
    history: [{ idea: { type: "promo", description: "Diskon Jumat 08123456789" }, verdict: "stop" }],
  });
  assert.doesNotMatch(hasil.reason, /37/);
  assert.match(sent, /Diskon Jumat/);
  assert.doesNotMatch(sent, /08123456789/);
});

test("promo yang tidak jelas dan ide yang menjanjikan jaminan dibuang", async () => {
  const hasil = await cari([
    ide({ description: "Berikan diskon khusus untuk pembanding harga" }),
    ide({ description: "Paket rapat dengan jaminan tepat waktu" }),
    ide({ description: "Diskon khusus untuk cucian 10 kg" }),
    ide({ description: "Diskon 10% tiap Jumat" }),
    ide({ description: "Gratis es teh untuk pembelian paket" }),
  ]);
  assert.deepEqual(hasil.map((h) => h.idea.description), ["Diskon 10% tiap Jumat", "Gratis es teh untuk pembelian paket"]);
});

test("penjelasan perubahan harga ditulis server, dan butuh nama menu", async () => {
  const ubah = ide({ type: "price_change", description: "Nasi kotak porsi kecil", currentPrice: 12000, newPrice: 11000 });
  const [hasil] = await cari([ubah]);
  assert.equal(hasil.idea.description, "Harga Nasi kotak turun dari Rp12.000 jadi Rp11.000");
  await assert.rejects(cari([{ ...ubah, menuName: null }]), { code: "UNAVAILABLE" });
});

test("satu ulasan tidak disebut banyak pembeli", async () => {
  const alasan = "Banyak anak kos yang minta.";
  const [satu] = await cari([ide({ reason: alasan, evidenceIds: ["q1"] })]);
  assert.notEqual(satu.reason, alasan);
  const [tiga] = await cari([ide({ reason: alasan, evidenceIds: ["w1"] })]);
  assert.equal(tiga.reason, alasan);
});

test("ide lama yang cuma diganti kata-katanya dibuang, ide di bawahnya naik", async () => {
  const lama = (description, over = {}) => ({ idea: { type: "promo", description, menuName: "Nasi kotak", ...over } });
  const history = [
    lama("Nasi kotak lauk telur", { type: "new_menu", menuName: "Nasi kotak telur" }), lama("Paket keluarga isi 4"), lama("Sediakan varian tidak pedas untuk anak"),
    lama("Harga Nasi kotak turun dari Rp12.000 jadi Rp11.000", { type: "price_change", currentPrice: 12000, newPrice: 11000 }),
  ];
  const hasil = await cari([
    ide({ type: "new_menu", description: "Menu hemat dengan lauk telur balado", sameAs: "h1" }),
    ide({ description: "Paket keluarga isi 4 plus es teh", sameAs: "h2" }),
    ide({ description: "Paket tidak pedas porsi anak" }),
    ide({ type: "price_change", currentPrice: 12000, newPrice: 11500 }),
    ide({ description: "Diskon 20 persen khusus pelajar" }),
  ], { history });
  assert.deepEqual(hasil.map((h) => h.idea.description), ["Diskon 20 persen khusus pelajar"]);
});

test("ide yang cuma mirip pembeli atau menu dasarnya tetap dianggap baru", async () => {
  const menu = (description, menuName) => ({ type: "new_menu", description, menuName });
  const promo = (description) => ({ type: "promo", description, menuName: "Nasi kotak" });
  const telur = menu("Nasi kotak telur untuk anak kos", "Nasi kotak telur");
  const cek = async (lama, baru) => (await cari([ide(baru)], { history: [{ idea: lama }] })).length;
  for (const [lama, baru] of [
    [telur, menu("Nasi kotak sambal dipisah untuk anak-anak", "Nasi kotak sambal pisah")],
    [telur, promo("Gratis es teh untuk anak kos")],
    [promo("Diskon 10% nasi kotak untuk pelajar"), promo("Diskon 10% nasi kotak untuk kantor")],
    [telur, promo("Diskon 10 persen untuk mahasiswa dengan menunjukkan kartu tanda mahasiswa")],
  ]) assert.equal(await cek(lama, baru), 1, baru.description);
  for (const [lama, baru] of [
    [menu("Sambal dipisah untuk anak-anak", "Nasi kotak anak"), menu("Nasi kotak tanpa sambal atau dengan sambal dipisah", "Nasi kotak")],
    [promo("Diskon 10% untuk pelajar"), promo("Diskon 5rb khusus pelajar")],
  ]) assert.equal(await cek(lama, baru), 0, baru.description);
});

test("kata dasar menu diambil dari menu usahanya sendiri, bukan cuma nasi kotak", async () => {
  const menu = (menuName, description = `Tambah ${menuName}`) => ({ type: "new_menu", description, menuName });
  const kopi = ["Kopi susu", "Kopi hitam", "Es kopi susu", "Roti bakar"];
  const laundry = ["Cuci kiloan", "Cuci sepatu", "Cuci selimut"];
  const cek = async (menus, lama, baru) => {
    const ulasan = menus.map((name) => ({ id: "rev_x", text: "enak", menus: [name] }));
    return (await suggestIdeas(personaSet, ulasan, [{ idea: lama }], async () => ({ ideas: [ide(baru)] }))).length;
  };
  assert.equal(await cek(kopi, menu("Kopi susu gula aren"), menu("Kopi susu pandan")), 1);
  assert.equal(await cek(laundry, menu("Cuci sepatu"), menu("Cuci karpet")), 1);
  assert.equal(await cek(laundry, menu("Cuci boneka", "Layanan cuci boneka"), menu("Cuci sepatu putih", "Layanan cuci sepatu putih")), 1);
  assert.equal(await cek(kopi, menu("Kopi susu gula aren"), menu("Es kopi gula aren", "Kopi dengan gula aren")), 0);
  assert.equal(await cek(laundry, menu("Gratis pewangi", "Pewangi untuk pencucian boneka"), menu("Pencucian")), 1, "satu kata yang sama belum cukup");
  assert.equal(await cek(["Bakso urat"], menu("Bakso urat keju"), menu("Bakso urat mercon")), 1, "satu menu saja");
});

test("ide yang ditandai AI sama dengan ide lama dibuang walau katanya beda", async () => {
  const history = [{ idea: { type: "promo", description: "Gratis es teh", menuName: "Nasi kotak" } }];
  const hasil = await cari([ide({ description: "Bonus minuman dingin", sameAs: "h1" }), ide({ description: "Paket berlima", sameAs: "h9" })], { history });
  assert.deepEqual(hasil.map((h) => h.idea.description), ["Paket berlima"]);
});

test("kalau semuanya pengulangan, AI ditanya sekali lagi dengan ide yang ditolak", async () => {
  const history = [{ idea: { type: "promo", description: "Beli 5 gratis 1" } }];
  const sent = [];
  const hasil = await suggestIdeas(personaSet, reviews, history, async (req) => {
    sent.push(req.parts[0].text);
    return { ideas: [sent.length === 1 ? ide({ description: "Bonus minuman dingin", sameAs: "h1" }) : ide({ description: "Paket berlima" })] };
  });
  assert.deepEqual([sent.length, hasil[0].idea.description], [2, "Paket berlima"]);
  assert.match(sent[1], /Bonus minuman dingin/);
});

test("ulasan utuh bisa jadi bukti", async () => {
  const [hasil] = await cari([ide({ evidenceIds: ["u1"] })]);
  assert.deepEqual(hasil.evidence, [{ text: "nasi kotak 12rb masih oke", reviewIds: ["rev_h"], isQuote: true }]);
});

test("semua idenya sudah pernah diusulkan: hasilnya kosong, bukan dipaksakan", async () => {
  const history = [{ idea: { type: "promo", description: "Beli 5 gratis 1", menuName: "Nasi kotak" } }];
  assert.deepEqual(await cari([ide()], { history }), []);
});

test("menu baru harus punya nama menu", async () => {
  await assert.rejects(cari([ide({ type: "new_menu", description: "Opsi invoice resmi", menuName: null })]), { code: "UNAVAILABLE" });
});

test("tanpa satu pun ide yang lolos dianggap gagal", async () => {
  await assert.rejects(cari([]), { code: "UNAVAILABLE" });
});
