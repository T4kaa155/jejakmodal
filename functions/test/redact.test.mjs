import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { redactChat, redactNumbers } = require("../lib/services/ai/redact.js");
const { isQuoted } = require("../lib/services/ai/source.js");

test("nominal di mutasi tidak ikut disamarkan sebagai nomor HP", () => {
  for (const text of [
    "30/12/26 QRIS +10.500.000",
    "+50.000 1.250.000",
    "+100.850.000 1.250.000",
    "0 850.000 1.700.000",
    "Nasi 62 850.000",
  ]) assert.equal(redactNumbers(text), text);
});

test("nominal dan tanggal sesudah nomor HP tetap utuh", () => {
  assert.equal(redactNumbers("DANA 081234567890 25.000"), "DANA [NOMOR] 25.000");
  assert.equal(redactNumbers("trf 0812 3456 7890 50.000"), "trf [NOMOR] 50.000");
  assert.equal(redactNumbers("0812 3456 7890 50000"), "[NOMOR] 50000");
  assert.equal(redactNumbers("hp 08123456789\n30/12/26 50.000"), "hp [NOMOR]\n30/12/26 50.000");
});

test("berbagai tulisan nomor HP tetap disamarkan", () => {
  for (const phone of [
    "081234567890", "0812-3456-7890", "0812 345 678", "0812 34567890", "0812.3456.7890", "(0812) 3456 7890",
    "62812345678", "+6281234567890", "+62 812-3456-7890", "+62.812.345.678", "+62 (0)812 3456 7890", "+65 9123 4567", "+6591234567",
  ]) assert.equal(redactNumbers(phone), "[NOMOR]", phone);
});

test("teks panjang tidak bikin server macet", () => {
  const startedAt = Date.now();
  redactNumbers("a".repeat(200_000));
  const chat = Array.from({ length: 4000 }, (_, i) => `30/12/26 14.05 - Nama${i}: halo Nama1`).join("\n");
  assert.match(redactChat(chat).text, /halo Pembeli 2/);
  assert.equal(isQuoted(`${"[NAMA] ".repeat(8)}zzz`, "makasih ya bu dan kak semua enak ".repeat(20)), false);
  assert.ok(Date.now() - startedAt < 3000);
});

test("[NAMA] cocok dengan nama sampai 40 huruf", () => {
  assert.equal(isQuoted("[NAMA] masakannya enak kata [NAMA]", "Bu Rina masakannya enak kata Pak Budi"), true);
  assert.equal(isQuoted("enak kata [NAMA] banget", `enak kata ${"x".repeat(41)} banget`), false);
  assert.equal(isQuoted("[NAMA]", "Bu Rina"), false);
});
