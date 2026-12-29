import fs from "node:fs";

const firebaserc = JSON.parse(fs.readFileSync(".firebaserc", "utf8"));
const PROJECT_ID = firebaserc.projects.default;
const AUTH_URL = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";
const FUNC_URL = `http://127.0.0.1:5001/${PROJECT_ID}/asia-southeast2`;
const FIRESTORE_URL = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

let passed = 0;
let failed = 0;

function check(label, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`  [LULUS] ${label}`);
  } else {
    failed++;
    console.log(`  [GAGAL] ${label}${detail ? ` -> ${detail}` : ""}`);
  }
}

async function createFreshUser() {
  const email = `uji-${Date.now()}@demo.id`;
  const res = await fetch(`${AUTH_URL}/accounts:signUp?key=fake-api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: "password123",
      returnSecureToken: true,
    }),
  });
  const json = await res.json();
  if (!json.idToken) {
    throw new Error(`Gagal bikin akun uji: ${JSON.stringify(json)}`);
  }
  return { idToken: json.idToken, uid: json.localId };
}

async function callApiRaw(name, data, idToken) {
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const res = await fetch(`${FUNC_URL}/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data }),
  });
  const json = await res.json();
  return { ok: res.ok, status: res.status, json };
}

async function main() {
  console.log(`Menjalankan tes lanjutan pada project: ${PROJECT_ID}\n`);
  const { idToken, uid } = await createFreshUser();

  console.log("1. Tes Akses Tanpa Login");
  const noAuth = await callApiRaw("getDashboardSummary", {}, null);
  check(
    "API menolak akses tanpa token login (UNAUTHENTICATED)",
    !noAuth.ok && noAuth.json.error?.status === "UNAUTHENTICATED",
    JSON.stringify(noAuth.json)
  );

  console.log("\n2. Tes Validasi Input Salah (Zod)");
  const badTx = await callApiRaw(
    "addTransactions",
    {
      transactions: [
        {
          date: "29-12-2026",
          type: "income",
          amount: -50000,
          category: "Penjualan",
          description: "Tes nominal minus",
          channel: "cash",
          sourceType: "manual",
        },
      ],
    },
    idToken
  );
  check(
    "addTransactions menolak tanggal salah & nominal minus",
    !badTx.ok && badTx.json.error?.status === "INVALID_ARGUMENT",
    JSON.stringify(badTx.json)
  );

  const badKur = await callApiRaw(
    "simulateKur",
    { targetPlafond: 500000, tenorMonths: 12, bankName: "BCA" },
    idToken
  );
  check(
    "simulateKur menolak plafon < Rp1 jt & bank di luar daftar",
    !badKur.ok && badKur.json.error?.status === "INVALID_ARGUMENT",
    JSON.stringify(badKur.json)
  );

  console.log("\n3. Tes Tambah Transaksi (Confidence Rendah & Duplikat)");
  await callApiRaw(
    "saveUserProfile",
    {
      ownerName: "Tester",
      businessName: "Usaha Uji Coba",
      businessCategory: "Kuliner",
      startedAt: "2025-05-10",
      hasSeparateAccount: false,
      hasBusinessQris: false,
      legalDocs: { ktp: true, kk: true, skuOrNib: false, npwp: false },
    },
    idToken
  );

  const txRes = await callApiRaw(
    "addTransactions",
    {
      transactions: [
        {
          date: "2026-11-10",
          type: "income",
          amount: 5000000,
          category: "Penjualan",
          description: "Omzet November (satu-satunya)",
          channel: "cash",
          sourceType: "manual",
          confidence: 1,
          status: "confirmed",
        },
        {
          date: "2026-12-10",
          type: "income",
          amount: 4000000,
          category: "Penjualan",
          description: "Omzet QRIS Desember",
          channel: "qris",
          sourceType: "qris_mutation",
          confidence: 0.95,
          status: "confirmed",
        },
        {
          date: "2026-12-15",
          type: "income",
          amount: 1500000,
          category: "Penjualan",
          description: "Hasil baca WA (AI ragu)",
          channel: "transfer",
          sourceType: "wa_chat_txt",
          confidence: 0.6,
          status: "draft",
        },
        {
          date: "2026-12-20",
          type: "expense",
          amount: 2000000,
          category: "Bahan Baku",
          description: "Belanja stok Desember",
          channel: "cash",
          sourceType: "receipt_img",
          confidence: 0.95,
          status: "confirmed",
        },
      ],
    },
    idToken
  );

  const saved = txRes.json.result?.transactions ?? [];
  const novTx = saved[0];
  const draftAiTx = saved[2];
  check(
    "Transaksi confidence 0.6 otomatis ditandai needsReview = true",
    draftAiTx?.needsReview === true && draftAiTx?.status === "draft",
    JSON.stringify(draftAiTx)
  );

  const dupRes = await callApiRaw(
    "addTransactions",
    {
      transactions: [
        {
          date: "2026-12-10",
          type: "income",
          amount: 4000000,
          category: "Penjualan",
          description: "Duplikat dari WA",
          channel: "transfer",
          sourceType: "wa_chat_txt",
          confidence: 0.9,
          status: "confirmed",
        },
      ],
    },
    idToken
  );
  const dupTx = dupRes.json.result?.transactions?.[0];
  check(
    "Duplikat lintas sumber (QRIS vs WA) ditahan sebagai draft",
    dupRes.json.result?.duplicateCount === 1 && dupTx?.status === "draft",
    JSON.stringify(dupRes.json)
  );

  console.log("\n4. Tes Konfirmasi, Edit, & Hapus Transaksi");
  const confirmRes = await callApiRaw(
    "confirmTransactions",
    { transactionIds: [draftAiTx.id] },
    idToken
  );
  check(
    "confirmTransactions mengonfirmasi 1 draft",
    confirmRes.ok && confirmRes.json.result?.confirmedCount === 1,
    JSON.stringify(confirmRes.json)
  );

  let dash = (await callApiRaw("getDashboardSummary", {}, idToken)).json.result;
  let decSummary = dash.summaries.find((s) => s.monthKey === "2026-12");
  check(
    "Setelah konfirmasi, pendingReviewCount = 1 & omzet Des jadi Rp5.500.000",
    dash.pendingReviewCount === 1 && decSummary?.totalIncome === 5500000,
    `pending=${dash.pendingReviewCount}, des=${decSummary?.totalIncome}`
  );

  const editRes = await callApiRaw(
    "updateTransaction",
    { transactionId: draftAiTx.id, amount: 2500000 },
    idToken
  );
  check(
    "updateTransaction berhasil mengubah nominal jadi Rp2.500.000",
    editRes.ok && editRes.json.result?.transaction?.amount === 2500000,
    JSON.stringify(editRes.json)
  );

  dash = (await callApiRaw("getDashboardSummary", {}, idToken)).json.result;
  decSummary = dash.summaries.find((s) => s.monthKey === "2026-12");
  check(
    "Rekap omzet Des ikut ter-update jadi Rp6.500.000",
    decSummary?.totalIncome === 6500000,
    `des=${decSummary?.totalIncome}`
  );

  await callApiRaw("deleteTransaction", { transactionId: dupTx.id }, idToken);
  await callApiRaw("deleteTransaction", { transactionId: novTx.id }, idToken);
  dash = (await callApiRaw("getDashboardSummary", {}, idToken)).json.result;
  check(
    "Setelah hapus duplikat & tx Nov: pending=0 & rekap bulan Nov ikut terhapus",
    dash.pendingReviewCount === 0 &&
      dash.summaries.length === 1 &&
      dash.summaries[0].monthKey === "2026-12",
    JSON.stringify({ pending: dash.pendingReviewCount, months: dash.summaries.map((s) => s.monthKey) })
  );

  const missingDel = await callApiRaw(
    "deleteTransaction",
    { transactionId: "id-tidak-ada-123" },
    idToken
  );
  check(
    "deleteTransaction menolak ID yang tidak ditemukan (NOT_FOUND)",
    !missingDel.ok && missingDel.json.error?.status === "NOT_FOUND",
    JSON.stringify(missingDel.json)
  );

  console.log("\n5. Tes Simulasi KUR dengan Pilihan Bank");
  const kurRes = await callApiRaw(
    "simulateKur",
    { targetPlafond: 10000000, tenorMonths: 12, bankName: "BRI" },
    idToken
  );
  const kur = kurRes.json.result;
  check(
    "simulateKur mengenali KUR Super Mikro (3%) & mengembalikan bankName = BRI",
    kurRes.ok &&
      kur.productName === "KUR Super Mikro" &&
      kur.annualInterestRate === 0.03 &&
      kur.bankName === "BRI",
    JSON.stringify(kur)
  );

  console.log("\n6. Tes Firestore Rules (Anti Manipulasi Skor)");
  const hackRes = await fetch(
    `${FIRESTORE_URL}/users/${uid}/readiness_scores/latest`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        fields: { totalScore: { integerValue: "100" } },
      }),
    }
  );
  check(
    "Firestore menolak tulisan langsung client ke readiness_scores (403)",
    hackRes.status === 403,
    `status=${hackRes.status}`
  );

  console.log(`\nRINGKASAN: ${passed} lulus, ${failed} gagal.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("TERJADI ERROR:", err.message);
  process.exit(1);
});