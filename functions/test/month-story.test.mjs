import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { compareMonth, pickMonth } = require("../lib/services/month-facts.js");
const { tellMonthStory } = require("../lib/services/ai/month-story.js");

const tx = (date, type, amount, over = {}) => ({
  date, monthKey: date.slice(0, 7), type, amount, category: type === "income" ? "Penjualan" : "Bahan baku",
  description: "", channel: "cash", sourceType: "manual", confidence: 1, needsReview: false, isDuplicate: false,
  status: "confirmed", createdAt: "", ...over,
});
const ulang = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const oktNov = [
  ...ulang(6, (i) => tx(`2026-10-0${i + 1}`, "income", 1000000)),
  tx("2026-10-10", "expense", 2000000),
  ...ulang(6, (i) => tx(`2026-11-0${i + 1}`, "income", 1100000)),
  tx("2026-11-10", "expense", 3000000),
];
const ids = (facts) => facts.highlights.map((h) => h.id);

test("bulan penuh dibandingkan dengan bulan sebelumnya", () => {
  const f = compareMonth(oktNov, "2026-11", "2026-12-20");
  assert.deepEqual(f.period, { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(f.comparedTo, { from: "2026-10-01", to: "2026-10-31" });
  assert.equal(f.isPartial, false);
  assert.deepEqual(f.current, { income: 6600000, expense: 3000000, netProfit: 3600000, txCount: 7 });
  assert.deepEqual(f.previous, { income: 6000000, expense: 2000000, netProfit: 4000000, txCount: 7 });
  assert.deepEqual(ids(f), ["expense_faster", "category_up", "income_up"]);
  assert.match(f.highlights[1].text, /Bahan baku.*50%/);
});

test("bulan berjalan dibandingkan dengan tanggal yang sama", () => {
  const f = compareMonth(oktNov, "2026-11", "2026-11-05");
  assert.deepEqual([f.isPartial, f.period.to, f.comparedTo.to], [true, "2026-11-05", "2026-10-05"]);
  assert.deepEqual([f.current.income, f.previous.income], [5500000, 5000000]);
  const maret = compareMonth([tx("2026-03-30", "income", 1), tx("2026-02-28", "income", 1)], "2026-03", "2026-03-30");
  assert.equal(maret.comparedTo.to, "2026-02-28");
});

test("rugi, omzet turun, dan catatan yang belum dicek muncul sebagai peringatan", () => {
  const f = compareMonth([
    ...oktNov.filter((t) => t.monthKey === "2026-10"),
    ...ulang(5, (i) => tx(`2026-11-0${i + 1}`, "income", 200000)),
    tx("2026-11-10", "expense", 1500000),
    tx("2026-11-11", "income", 9000000, { status: "draft" }),
  ], "2026-11", "2026-12-20");
  assert.equal(f.current.income, 1000000, "draft tidak dihitung");
  assert.deepEqual(ids(f), ["loss", "income_down", "pending"]);
});

test("bulan berjalan: awal bulan tidak disimpulkan, setelahnya disebut tanggal yang sama", () => {
  const des = (n) => ulang(n, () => tx("2026-12-01", "income", 100000));
  const awal = compareMonth([...oktNov, ...des(6)], "2026-12", "2026-12-03");
  assert.deepEqual(ids(awal), ["early_month"]);
  const tengah = compareMonth([...oktNov, ...des(6)], "2026-12", "2026-12-15");
  assert.match(tengah.highlights.find((h) => h.id === "income_down").text, /tanggal yang sama/);
});

test("biaya yang naik lebih pelan dari pemasukan bukan peringatan, balik untung disorot", () => {
  const f = compareMonth([
    ...ulang(6, (i) => tx(`2026-10-0${i + 1}`, "income", 500000)), tx("2026-10-10", "expense", 4000000),
    ...ulang(6, (i) => tx(`2026-11-0${i + 1}`, "income", 1100000)), tx("2026-11-10", "expense", 5400000),
  ], "2026-11", "2026-12-20");
  assert.deepEqual(ids(f), ["back_to_profit", "income_up"]);
  assert.match(f.highlights[0].text, /rugi Rp1\.000\.000.*laba Rp1\.200\.000/);
});

test("AI menerima tanggal yang ditulis lengkap, tanpa pembanding di awal bulan", async () => {
  let sent;
  await tellMonthStory(compareMonth([...oktNov, ...ulang(6, () => tx("2026-12-01", "income", 1000))], "2026-12", "2026-12-03"), "Kuliner",
    async (req) => { sent = req.parts[0].text; return { headline: "a", story: "b", nextStep: "c" }; });
  assert.match(sent, /3 Desember 2026/);
  assert.doesNotMatch(sent, /2026-12|turun \d|pembanding|perubahan/);
});

test("tanpa pembanding atau catatan sedikit tidak dipaksa menyimpulkan", () => {
  const f = compareMonth([tx("2026-11-01", "income", 100000)], "2026-11", "2026-12-20");
  assert.deepEqual([f.previous, f.comparedTo], [null, null]);
  assert.deepEqual(ids(f), ["few_records"]);
  const sedikit = compareMonth([tx("2026-10-01", "income", 900000), tx("2026-11-01", "income", 100000)], "2026-11", "2026-12-20");
  assert.deepEqual(ids(sedikit), ["few_records"], "satu transaksi bukan omzet turun");
});

test("awal bulan memakai bulan lalu, kecuali datanya kosong", () => {
  assert.equal(pickMonth(oktNov, "2026-12-03"), "2026-11");
  assert.equal(pickMonth([...oktNov, tx("2026-12-01", "income", 1)], "2026-12-20"), "2026-12");
  assert.equal(pickMonth([tx("2026-12-01", "income", 1)], "2026-12-03"), "2026-12");
  assert.equal(pickMonth(oktNov, "2026-12-20"), "2026-11");
  assert.equal(pickMonth([tx("2026-11-01", "income", 1, { status: "draft" })], "2026-12-20"), null);
});

test("tulisan AI dipakai kalau angkanya benar, diganti kalau karangan", async () => {
  const facts = compareMonth(oktNov, "2026-11", "2026-12-20");
  let sent;
  let aturan;
  await tellMonthStory(facts, "Kuliner", async (req) => { aturan = req.systemInstruction; return { headline: "a", story: "b", nextStep: "c" }; });
  assert.doesNotMatch(aturan, /tanggal yang sama/, "bulan yang selesai dibandingkan penuh");
  const cerita = (answer) => tellMonthStory(facts, "Kuliner", async (req) => { sent = JSON.stringify(req); return answer; });
  const bagus = { headline: "Omzet naik, tapi belanja naik lebih cepat", story: "Omzetmu Rp6.600.000, naik 10%.", nextStep: "Cek harga bahan baku." };
  assert.deepEqual(await cerita(bagus), bagus);
  assert.match(sent, /Rp6\.600\.000/);
  const ngawur = await cerita({ ...bagus, story: "Omzetmu Rp9.900.000.", nextStep: "Hemat 35% belanja." });
  assert.equal(ngawur.headline, bagus.headline);
  assert.match(ngawur.story, /Rp6\.600\.000/);
  assert.doesNotMatch(ngawur.nextStep, /35/);
  await assert.rejects(cerita({ headline: "" }), { code: "UNAVAILABLE" });
});
