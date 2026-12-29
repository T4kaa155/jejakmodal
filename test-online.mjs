const [rawBaseUrl, webApiKey] = process.argv.slice(2);

if (!rawBaseUrl || !webApiKey) {
  console.error(
    "Cara pakai:\n  node test-online.mjs https://NAMA-PROJECT.vercel.app WEB_API_KEY"
  );
  process.exit(1);
}

const BASE_URL = rawBaseUrl.replace(/\/+$/, "");
const AUTH_URL = "https://identitytoolkit.googleapis.com/v1";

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

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

async function createOnlineUser() {
  const email = `uji-online-${Date.now()}@jejakmodal-test.id`;
  const res = await fetch(`${AUTH_URL}/accounts:signUp?key=${webApiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: "PasswordAman123!",
      returnSecureToken: true,
    }),
  });
  const json = await parseJsonSafe(res);
  if (!json.idToken) {
    throw new Error(`Gagal daftar akun uji online: ${JSON.stringify(json)}`);
  }
  return { idToken: json.idToken, uid: json.localId };
}

async function deleteOnlineUser(idToken) {
  await fetch(`${AUTH_URL}/accounts:delete?key=${webApiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken }),
  });
}

async function apiRequest(method, path, body, idToken) {
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const json = await parseJsonSafe(res);
  return { ok: res.ok, status: res.status, json };
}

async function main() {
  console.log(`Menguji server online: ${BASE_URL}\n`);

  console.log("1. Tes Server Hidup");
  const health = await apiRequest("GET", "/health", null, null);
  check(
    "GET /health merespons 200 status ok",
    health.ok && health.json.status === "ok",
    JSON.stringify(health)
  );

  console.log("\n2. Tes Keamanan Tanpa Login");
  const noAuth = await apiRequest("GET", "/getDashboardSummary", null, null);
  check(
    "GET /getDashboardSummary menolak tanpa token (401 UNAUTHENTICATED)",
    noAuth.status === 401 && noAuth.json.error?.status === "UNAUTHENTICATED",
    JSON.stringify(noAuth)
  );

  const { idToken, uid } = await createOnlineUser();
  const createdTxIds = [];

  try {
    console.log("\n3. Tes Validasi Zod Online");
    const badTx = await apiRequest(
      "POST",
      "/addTransactions",
      {
        transactions: [
          {
            date: "29-12-2026",
            type: "income",
            amount: -1000,
            category: "Penjualan",
            channel: "cash",
            sourceType: "manual",
          },
        ],
      },
      idToken
    );
    check(
      "POST /addTransactions menolak input salah (400 INVALID_ARGUMENT)",
      badTx.status === 400 && badTx.json.error?.status === "INVALID_ARGUMENT",
      JSON.stringify(badTx)
    );

    console.log("\n4. Tes Simpan Profil, Transaksi, & Duplikat (Firestore Online)");
    const prof = await apiRequest(
      "POST",
      "/saveUserProfile",
      {
        ownerName: "User Uji Live",
        businessName: "Usaha Uji Live",
        businessCategory: "Kuliner",
        startedAt: "2025-05-10",
        hasSeparateAccount: true,
        hasBusinessQris: true,
        legalDocs: { ktp: true, kk: true, skuOrNib: true, npwp: false },
      },
      idToken
    );
    check(
      "POST /saveUserProfile menyimpan profil & menghitung skor",
      prof.ok && prof.json.latestScore?.totalScore !== undefined,
      JSON.stringify(prof)
    );

    const txRes = await apiRequest(
      "POST",
      "/addTransactions",
      {
        transactions: [
          {
            date: "2026-12-10",
            type: "income",
            amount: 4000000,
            category: "Penjualan",
            description: "Omzet QRIS",
            channel: "qris",
            sourceType: "qris_mutation",
            confidence: 0.95,
            status: "confirmed",
          },
          {
            date: "2026-12-10",
            type: "income",
            amount: 4000000,
            category: "Penjualan",
            description: "Duplikat chat WA",
            channel: "transfer",
            sourceType: "wa_chat_txt",
            confidence: 0.9,
            status: "confirmed",
          },
        ],
      },
      idToken
    );
    for (const tx of txRes.json.transactions ?? []) {
      if (tx.id) createdTxIds.push(tx.id);
    }
    check(
      "POST /addTransactions menyimpan 2 tx & menahan 1 duplikat sebagai draft",
      txRes.ok &&
        txRes.json.addedCount === 2 &&
        txRes.json.duplicateCount === 1,
      JSON.stringify(txRes)
    );

    const dash = await apiRequest("GET", "/getDashboardSummary", null, idToken);
    check(
      "GET /getDashboardSummary mengembalikan omzet Rp4.000.000 & 1 pending",
      dash.ok &&
        dash.json.summaries?.[0]?.totalIncome === 4000000 &&
        dash.json.pendingReviewCount === 1,
      JSON.stringify(dash)
    );

    console.log("\n5. Tes Simulasi KUR Online");
    const kur = await apiRequest(
      "POST",
      "/simulateKur",
      { targetPlafond: 10000000, tenorMonths: 12, bankName: "BRI" },
      idToken
    );
    check(
      "POST /simulateKur mengenali KUR Super Mikro (3%) & bankName BRI",
      kur.ok &&
        kur.json.productName === "KUR Super Mikro" &&
        kur.json.annualInterestRate === 0.03 &&
        kur.json.bankName === "BRI",
      JSON.stringify(kur)
    );

    for (const id of createdTxIds) {
      await apiRequest("POST", "/deleteTransaction", { transactionId: id }, idToken);
    }
  } finally {
    await deleteOnlineUser(idToken);
    console.log(
      `\n[INFO] Akun uji Auth sudah dihapus otomatis. (Opsional: hapus dokumen users/${uid} di Firestore Console agar bersih.)`
    );
  }

  console.log(`\nRINGKASAN ONLINE: ${passed} lulus, ${failed} gagal.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("TERJADI ERROR:", err.message);
  process.exit(1);
});