const [rawBaseUrl, webApiKey] = process.argv.slice(2);

if (!rawBaseUrl || !webApiKey) {
  console.error(
    "Cara pakai:\n  node test-online.mjs https://NAMA-PROJECT.vercel.app WEB_API_KEY"
  );
  process.exit(1);
}

const BASE_URL = rawBaseUrl.replace(/\/+$/, "");
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const AUTH_URL = AUTH_EMULATOR
  ? `http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1`
  : "https://identitytoolkit.googleapis.com/v1";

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

  console.log("1. Tes Server Hidup & Keamanan");
  const health = await apiRequest("GET", "/health", null, null);
  check(
    "GET /health merespons 200 status ok",
    health.ok && health.json.status === "ok",
    JSON.stringify(health)
  );

  const noAuth = await apiRequest("GET", "/getDashboardSummary", null, null);
  check(
    "GET /getDashboardSummary menolak tanpa token (401 UNAUTHENTICATED)",
    noAuth.status === 401 && noAuth.json.error?.status === "UNAUTHENTICATED",
    JSON.stringify(noAuth)
  );

  const { idToken } = await createOnlineUser();
  let authAlreadyDeleted = false;

  try {
    console.log("\n2. Tes Validasi Zod");
    const badTx = await apiRequest(
      "POST",
      "/addTransactions",
      {
        transactions: [
          {
            date: "30-12-2026",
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

    console.log("\n3. Tes Profil Tanpa Target Default Statis");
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
      "POST /saveUserProfile tanpa target -> loanTarget null & repayment 0",
      prof.ok &&
        prof.json.latestScore?.loanTarget === null &&
        prof.json.latestScore?.breakdown?.repayment === 0,
      JSON.stringify(prof)
    );

    console.log("\n4. Tes Duplikat & Paksa Draft Confidence < 0.85");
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
          {
            date: "2026-12-12",
            type: "expense",
            amount: 500000,
            category: "Bahan Baku",
            description: "Nota agak buram",
            channel: "cash",
            sourceType: "receipt_img",
            confidence: 0.72,
            status: "confirmed",
          },
        ],
      },
      idToken
    );
    const lowConfTx = (txRes.json.transactions ?? []).find(
      (tx) => tx.sourceType === "receipt_img"
    );
    check(
      "POST /addTransactions menahan 1 duplikat & 1 confidence rendah sebagai draft",
      txRes.ok &&
        txRes.json.addedCount === 3 &&
        txRes.json.duplicateCount === 1 &&
        txRes.json.lowConfidenceCount === 1 &&
        lowConfTx?.status === "draft" &&
        lowConfTx?.needsReview === true,
      JSON.stringify(txRes)
    );

    console.log("\n5. Tes Dashboard & Riwayat Skor");
    const dash = await apiRequest("GET", "/getDashboardSummary", null, idToken);
    check(
      "GET /getDashboardSummary -> omzet Rp4 jt, 2 pending, & scoreHistory ada",
      dash.ok &&
        dash.json.summaries?.[0]?.totalIncome === 4000000 &&
        dash.json.pendingReviewCount === 2 &&
        Array.isArray(dash.json.scoreHistory) &&
        dash.json.scoreHistory.length >= 1,
      JSON.stringify(dash)
    );

    console.log("\n6. Tes Edit Transaksi & Simulasi KUR (saveAsTarget)");
    const upd = await apiRequest(
      "POST",
      "/updateTransaction",
      {
        transactionId: lowConfTx?.id,
        amount: 600000,
        status: "confirmed",
      },
      idToken
    );
    check(
      "POST /updateTransaction mengonfirmasi & mengubah nominal ke Rp600.000",
      upd.ok &&
        upd.json.transaction?.amount === 600000 &&
        upd.json.transaction?.status === "confirmed",
      JSON.stringify(upd)
    );

    const kur = await apiRequest(
      "POST",
      "/simulateKur",
      {
        targetPlafond: 10000000,
        tenorMonths: 12,
        bankName: "BRI",
        saveAsTarget: true,
      },
      idToken
    );
    check(
      "POST /simulateKur saveAsTarget menyimpan target & repayment > 0",
      kur.ok &&
        kur.json.productName === "KUR Super Mikro" &&
        kur.json.annualInterestRate === 0.03 &&
        kur.json.savedAsTarget === true &&
        kur.json.latestScore?.loanTarget?.targetPlafond === 10000000 &&
        kur.json.latestScore?.breakdown?.repayment > 0,
      JSON.stringify(kur)
    );

    console.log("\n7. Tes Hapus Total Data & Akun");
    const delAll = await apiRequest(
      "POST",
      "/deleteAccountData",
      { deleteAuthUser: true },
      idToken
    );
    authAlreadyDeleted = Boolean(delAll.ok && delAll.json.deleted?.authUser);
    check(
      "POST /deleteAccountData menghapus profil, 3 tx, & akun Auth",
      delAll.ok &&
        delAll.json.deleted?.profile === true &&
        delAll.json.deleted?.transactions === 3 &&
        authAlreadyDeleted,
      JSON.stringify(delAll)
    );
  } finally {
    if (!authAlreadyDeleted) {
      await deleteOnlineUser(idToken);
    }
  }

  console.log(`\nRINGKASAN ONLINE: ${passed} lulus, ${failed} gagal.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("TERJADI ERROR:", err.message);
  process.exit(1);
});