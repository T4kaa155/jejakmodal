import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { planScoreActions } = require("../lib/services/score-plan.js");
const { adviseScore } = require("../lib/services/ai/score-advice.js");
const { hasUnknownNumbers } = require("../lib/services/ai/numbers.js");

const MONTH = "2026-12";
const profile = (over = {}) => ({
  uid: "u", ownerName: "Bu Rina", businessName: "Dapur Rina", businessCategory: "Kuliner", startedAt: "2025-05-10",
  hasSeparateAccount: false, hasBusinessQris: false, legalDocs: { ktp: true, kk: true, skuOrNib: false, npwp: false },
  targetPlafond: 15000000, targetTenorMonths: 24, createdAt: "", updatedAt: "", ...over,
});
const bulan = (monthKey, totalIncome, totalExpense, digitalIncome = 0) => ({
  monthKey, totalIncome, totalExpense, netProfit: totalIncome - totalExpense, digitalIncome,
  digitalTxRatio: digitalIncome / totalIncome, txCount: 10, updatedAt: "",
});
const stabil = ["2026-08", "2026-09", "2026-10", "2026-11"].map((m) => bulan(m, 8000000, 4000000, 800000));
const rencana = (p, s = stabil) => planScoreActions(p, s, MONTH);
const poin = (plan) => Object.fromEntries(plan.actions.map((a) => [a.id, a.points]));

test("poin tiap langkah dihitung dari rumus skor", () => {
  const plan = rencana(profile());
  assert.deepEqual(poin(plan), { separate_account: 8, business_qris: 7, business_license: 5, digital_sales: 6, grow_sales: null });
  assert.equal(plan.score.totalScore, 20 + 10 + 4 + 0 + 10 + 20);
  assert.equal(plan.potentialScore, 90, "tanpa langkah yang poinnya belum pasti");
  assert.deepEqual(plan.nextCategory, { label: "Siap Ajukan", pointsNeeded: 11 });
});

test("data belum lengkap: langkahnya mencatat transaksi dan mengisi target", () => {
  const plan = rencana(profile({ targetPlafond: undefined, targetTenorMonths: undefined }), []);
  const semua = poin(plan);
  assert.equal(semua.record_transactions, null);
  assert.equal(semua.set_loan_target, null);
  assert.equal("digital_sales" in semua, false);
  assert.equal("grow_sales" in semua, false);
  assert.deepEqual(plan.actions.slice(0, 2).map((a) => a.id), ["record_transactions", "set_loan_target"], "yang bikin skor belum bisa dihitung didahulukan");
});

test("NPWP tidak disarankan kalau target yang diturunkan sudah tidak membutuhkannya", () => {
  const aman = { ...profile({ targetPlafond: 90000000 }) };
  const kecil = stabil.map((m) => ({ ...m, totalExpense: 7000000, netProfit: 1000000 }));
  const plan = rencana(aman, kecil);
  assert.ok("lower_plafond" in poin(plan));
  assert.equal("tax_number" in poin(plan), false);
});

test("bulan bolong dan cicilan berat punya langkah sendiri", () => {
  const bolong = rencana(profile(), [stabil[0], stabil[1], stabil[3]]);
  assert.ok("fill_missing_months" in poin(bolong));
  const berat = rencana(profile({ targetPlafond: 90000000 }), stabil);
  const turun = berat.actions.find((a) => a.id === "lower_plafond");
  assert.ok(turun.points > 0);
  assert.match(turun.title, /Rp\d/);
});

test("skor penuh tidak punya langkah lagi", () => {
  const naik = [6, 7, 8, 9].map((n, i) => bulan(`2026-${String(8 + i).padStart(2, "0")}`, n * 1000000, 2000000, n * 500000));
  const plan = rencana(profile({ hasSeparateAccount: true, hasBusinessQris: true, legalDocs: { ktp: true, kk: true, skuOrNib: true, npwp: true } }), naik);
  assert.deepEqual([plan.score.totalScore, plan.actions, plan.nextCategory], [100, [], null]);
});

const jawab = (over = {}) => ({
  summary: "Omzetmu stabil, tapi usahanya belum punya rekening sendiri.",
  steps: [
    { id: "business_license", why: "Bank butuh bukti usahamu resmi.", firstStep: "Siapkan KTP, lalu daftar NIB di oss.go.id." },
    { id: "separate_account", why: "Uang usaha jadi gampang dibuktikan.", firstStep: "Buka 1 rekening khusus usaha minggu ini." },
  ],
  ...over,
});
const nasihat = (answer, spy = () => {}, plan = rencana(profile())) =>
  adviseScore(plan, "Kuliner 08123456789", async (req) => { spy(req); return answer; });

test("urutan dan poin dari server, tulisan dari AI, langkah yang terlewat tetap muncul", async () => {
  let sent;
  const hasil = await nasihat(jawab(), (req) => (sent = JSON.stringify(req)));
  assert.deepEqual(hasil.steps.map((s) => s.id), ["separate_account", "business_qris", "digital_sales", "business_license", "grow_sales"]);
  assert.deepEqual(hasil.steps.slice(0, 2).map((s) => s.points), [8, 7]);
  assert.equal(hasil.steps[0].firstStep, "Buka 1 rekening khusus usaha minggu ini.");
  assert.ok(hasil.steps.every((s) => s.title && s.why && s.firstStep));
  assert.equal(hasil.summary, jawab().summary);
  assert.ok(!sent.includes("08123456789") && !sent.includes("Dapur Rina") && !sent.includes("Bu Rina"));
});

test("angka karangan dan janji cair diganti penjelasan bawaan", async () => {
  const hasil = await nasihat(jawab({
    summary: "Skormu bisa naik 40 poin.",
    steps: [
      { id: "separate_account", why: "Pinjamanmu pasti disetujui.", firstStep: "Buka rekening." },
      { id: "business_qris", why: "Omzet naik 35%.", firstStep: "Daftar QRIS." },
      { id: "ngarang", why: "x", firstStep: "x" },
      { id: "business_qris", why: "dobel", firstStep: "dobel" },
    ],
  }));
  assert.doesNotMatch(hasil.summary, /40/);
  assert.match(hasil.summary, /64/);
  assert.doesNotMatch(JSON.stringify(hasil.steps), /pasti|35%|ngarang|dobel/);
  assert.equal(hasil.steps.length, 5);
});

test("janji pinjaman dalam berbagai bentuk diganti", async () => {
  for (const janji of ["Pinjamanmu akan disetujui bank.", "Bank akan menyetujui pinjamanmu.", "Pengajuanmu bakal lolos.", "Dijamin langsung cair.", "Bank mau meminjamkan uang ke kamu.", "Peluangmu disetujui jadi besar sekali."]) {
    assert.notEqual((await nasihat(jawab({ summary: janji }))).summary, janji, janji);
  }
  const aman = "Bank lebih gampang menilai usahamu.";
  assert.equal((await nasihat(jawab({ summary: aman }))).summary, aman);
});

test("belum ada transaksi: penjelasan bawaan tanpa memanggil AI", async () => {
  const hasil = await adviseScore(rencana(profile(), []), "Kuliner", () => assert.fail("tidak perlu AI"));
  assert.match(hasil.summary, /transaksi/);
  assert.equal(hasil.steps[0].id, "record_transactions");
});

test("langkah di dalam aplikasi memakai petunjuk bawaan", async () => {
  const hasil = await nasihat(jawab({ steps: [{ id: "grow_sales", why: "Omzetmu datar.", firstStep: "Tulis di buku." }] }));
  const naik = hasil.steps.find((s) => s.id === "grow_sales");
  assert.equal(naik.why, "Omzetmu datar.");
  assert.match(naik.firstStep, /Ruang Uji/);
});

test("tanpa langkah tersisa AI tetap boleh merangkum, jawaban rusak ditolak", async () => {
  await assert.rejects(nasihat({ steps: [] }), { code: "UNAVAILABLE" });
});

test("angka di tulisan AI dicocokkan dengan datanya", () => {
  const data = { laba: "Rp3.550.000", porsi: "10%", skor: 64 };
  for (const aman of ["Labamu Rp3.550.000.", "Baru 10% lewat QRIS", "Skormu 64 dari 100", "Kerjakan 2 langkah ini", "Dalam 3 bulan", "Labamu Rp3,55 juta", "Labamu sekitar 3,6 juta", "Rp3.550 ribu"]) {
    assert.equal(hasUnknownNumbers(aman, data), false, aman);
  }
  for (const salah of ["Labamu Rp4.000.000", "naik 5 poin", "naik 7%", "sekitar 3 juta", "Rp4 juta", "Rp3,55 miliar", "jadi 85", "Rp 5 ribu"]) {
    assert.equal(hasUnknownNumbers(salah, data), true, salah);
  }
});
