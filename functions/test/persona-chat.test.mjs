import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { askPersona } = require("../lib/services/ai/persona-chat.js");
const { askPersonaSchema } = require("../lib/validators.js");

const persona = {
  id: "per_1", name: "Anak kos", share: 0.6, summary: "Hemat", priceSensitivity: "high", likes: ["murah"], complaints: ["porsi kecil"],
  quotes: [{ reviewId: "rev_a", text: "porsinya kurang" }], reviewIds: ["rev_a", "rev_b"],
};
const reviews = [
  { id: "rev_a", text: "enak tapi porsinya kurang", rating: 4, menus: [] },
  { id: "rev_b", text: "nasi kotak 12rb masih oke", rating: 5, menus: ["Nasi kotak"] },
  { id: "rev_z", text: "pengiriman ke kantor telat", rating: 2, menus: [] },
];
const tanya = async (answer, { p = persona, question = "Kenapa jarang pesan lagi?" } = {}) => {
  let sent;
  const hasil = await askPersona(p, reviews, question, async (req) => { sent = JSON.stringify(req); return answer; });
  return { ...hasil, sent };
};
const jawab = (over = {}) => ({ canAnswer: true, answer: "Porsinya kurang buat aku.", evidence: [{ reviewId: "r1", text: "porsinya kurang" }], ...over });

test("jawaban membawa kutipan asli dari ulasan kelompoknya sendiri", async () => {
  const hasil = await tanya(jawab());
  assert.deepEqual([hasil.basis, hasil.answer], ["reviews", "Porsinya kurang buat aku."]);
  assert.deepEqual(hasil.quotes, [{ reviewId: "rev_a", text: "porsinya kurang" }]);
  assert.doesNotMatch(hasil.sent, /ke kantor telat/, "ulasan kelompok lain tidak dikirim");
});

test("kutipan karangan dibuang dan jawabannya ditandai tebakan", async () => {
  const hasil = await tanya(jawab({ evidence: [{ reviewId: "r1", text: "mahal banget" }, { reviewId: "r9", text: "x" }] }));
  assert.deepEqual([hasil.basis, hasil.quotes], ["guess", []]);
});

test("tidak ada di ulasan atau angkanya karangan: bilang belum tahu", async () => {
  for (const answer of [jawab({ canAnswer: false }), jawab({ canAnswer: false, answer: "", evidence: [] }), jawab({ answer: "80% temanku juga begitu." })]) {
    const hasil = await tanya(answer);
    assert.deepEqual([hasil.basis, hasil.quotes], ["unknown", []]);
    assert.match(hasil.answer, /belum/i);
  }
  assert.equal((await tanya(jawab({ answer: "Rp13.500 masih oke." }), { question: "Rp13.500 kemahalan?" })).basis, "reviews");
});

test("jawaban kosong padahal bisa dijawab tetap dianggap gagal", async () => {
  await assert.rejects(tanya(jawab({ answer: " " })), { code: "UNAVAILABLE" });
});

test("pertanyaan pengandaian selalu tebakan walau ada kutipannya", async () => {
  for (const question of ["Kalau harganya naik gimana?", "Misalnya ada menu baru, mau coba?", "Bila porsinya ditambah gimana?"]) {
    const hasil = await tanya(jawab(), { question });
    assert.deepEqual([hasil.basis, hasil.quotes.length], ["guess", 1], question);
  }
});

test("nomor HP di pertanyaan disamarkan, persona lama tetap bisa ditanya", async () => {
  const { reviewIds: _ids, ...lama } = persona;
  const hasil = await tanya(jawab(), { p: lama, question: "Hubungi 08123456789 ya?" });
  assert.doesNotMatch(hasil.sent, /08123456789/);
  assert.equal(hasil.basis, "reviews");
});

test("pertanyaan dan persona harus valid", () => {
  const cek = (body) => askPersonaSchema.safeParse(body).success;
  assert.deepEqual([cek({ personaId: "per_1", question: "Kenapa?" }), cek({ personaId: "per_1", question: "" }), cek({ personaId: "per_1", question: "a".repeat(301) }), cek({ question: "Kenapa?" })], [true, false, false, false]);
});
