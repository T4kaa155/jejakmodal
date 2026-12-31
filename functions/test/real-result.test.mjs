import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { compareRealSales } = require("../lib/services/real-result.js");
const { addDays } = require("../lib/dates.js");
const { compareRealSalesSchema } = require("../lib/validators.js");

const START = "2026-11-01";
const idea = { type: "price_change", description: "Naikin harga", menuName: "Nasi kotak", currentPrice: 12000, newPrice: 14000 };
/** perHari penjualan tiap hari, mulai dari tanggal `from`. */
const jual = (from, days, perHari, extra = {}) =>
  Array.from({ length: days * perHari }, (_, i) => ({
    date: addDays(from, Math.floor(i / perHari)), type: "income", amount: 12000, description: "2 nasi kotak ayam",
    status: "confirmed", isDuplicate: false, sourceType: "qris_mutation", ...extra,
  }));
const banding = (sebelum, sesudah, { riskShare = 0.4, today = "2026-11-29", ide = idea, lain = [] } = {}) =>
  compareRealSales({ idea: ide, riskShare }, [...sebelum, ...sesudah, ...lain], START, today);
const sebelum = (n, extra) => jual("2026-10-04", 28, n, extra);
const sesudah = (n, extra) => jual(START, 28, n, extra);

test("periode sebelum dan sesudah sama panjang, dalam minggu penuh", () => {
  const hasil = banding(sebelum(5), sesudah(5));
  assert.deepEqual([hasil.before.from, hasil.before.to, hasil.after.from, hasil.after.to], ["2026-10-04", "2026-10-31", "2026-11-01", "2026-11-28"]);
  assert.deepEqual([hasil.before.salesCount, hasil.after.revenue], [140, 1680000]);
  assert.equal(banding(sebelum(5), sesudah(5), { today: "2026-11-20" }).after.to, "2026-11-14", "hari ini dan minggu yang belum penuh tidak ikut");
});

test("tebakan dinilai dari jumlah penjualan asli", () => {
  const outcome = (a, b, riskShare) => banding(sebelum(a), sesudah(b), { riskShare }).outcome;
  assert.equal(outcome(5, 3, 0.4), "as_predicted");
  assert.equal(outcome(5, 5, 0.4), "better");
  assert.equal(outcome(5, 2, 0.1), "worse");
  assert.equal(outcome(5, 5, 0), "as_predicted");
  const hasil = banding(sebelum(5), sesudah(3));
  assert.deepEqual([hasil.salesChange, hasil.predictedChange], [-0.4, -0.4]);
  assert.match(hasil.summary, /turun 40%/);
  assert.match(banding(sebelum(5), sesudah(5, { amount: 14000 })).summary, /penjualan tetap.*Omzetnya naik 17%/);
});

test("data sedikit tidak dipaksa jadi kesimpulan", () => {
  assert.equal(banding(sebelum(2), sesudah(2, {}).slice(0, 48), { riskShare: 0.1 }).outcome, "unclear");
  const cepat = banding(sebelum(5), [], { today: "2026-11-05" });
  assert.deepEqual([cepat.outcome, cepat.nextCheckDate, cepat.salesChange], ["not_enough_data", "2026-11-08", null]);
  assert.equal(banding([], sesudah(5)).outcome, "not_enough_data");
  const harian = banding(sebelum(1), sesudah(1));
  assert.equal(harian.outcome, "not_enough_data");
  assert.match(harian.summary, /per hari/);
  assert.equal(banding(jual("2026-10-04", 10, 6), sesudah(5)).outcome, "not_enough_data", "banyak hari tidak dicatat");
});

test("cuma penjualan terkonfirmasi yang dihitung, dan draft diberi peringatan", () => {
  const lain = [
    ...sesudah(1, { type: "expense" }), ...sesudah(1, { isDuplicate: true }), ...sesudah(1, { status: "draft" }),
  ];
  const hasil = banding(sebelum(5), sesudah(5), { lain });
  assert.equal(hasil.after.salesCount, 140);
  assert.match(hasil.warnings.join(), /28 transaksi/);
});

test("pakai penjualan menu itu kalau namanya sering dicatat", () => {
  const lain = [...sebelum(5, { description: "Es teh" }), ...sesudah(5, { description: "Es teh" })];
  const menu = banding(sebelum(5), sesudah(3), { lain });
  assert.deepEqual([menu.scope, menu.salesChange], ["menu", -0.4]);
  const semua = banding(sebelum(5, { description: "" }), sesudah(5, { description: "" }));
  assert.equal(semua.scope, "all");
  assert.match(semua.warnings.join(), /seluruh penjualan/);
  const menuBaru = banding(sebelum(5), sesudah(5), { ide: { type: "new_menu", description: "Es kopi", menuName: "Es kopi" } });
  assert.deepEqual([menuBaru.scope, menuBaru.warnings], ["all", []]);
});

test("input Uji Nyata divalidasi", () => {
  const ok = (data) => compareRealSalesSchema.safeParse(data).success;
  assert.equal(ok({ testId: "abc", startDate: "2026-11-01" }), true);
  assert.deepEqual([ok({ testId: "abc" }), ok({ testId: "abc", startDate: "2099-01-01" }), ok({ testId: "a/b", startDate: START })], [false, false, false]);
});
