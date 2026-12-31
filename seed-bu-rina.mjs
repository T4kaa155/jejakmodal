const [rawBaseUrl, webApiKey, demoEmail, demoPassword] = process.argv.slice(2);

if (!rawBaseUrl || !webApiKey || !demoEmail || !demoPassword) {
  console.error(
    "Cara pakai:\n  node seed-bu-rina.mjs https://NAMA-PROJECT.vercel.app WEB_API_KEY demo@jejakmodal.id PasswordDemo123!"
  );
  process.exit(1);
}

const BASE_URL = rawBaseUrl.replace(/\/+$/, "");
// Kalau emulator Firebase nyala, akun demo dibuat di emulator, bukan di Firebase asli.
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const AUTH_URL = AUTH_EMULATOR
  ? `http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1`
  : "https://identitytoolkit.googleapis.com/v1";

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

async function signInOrSignUpDemoUser() {
  const loginRes = await fetch(
    `${AUTH_URL}/accounts:signInWithPassword?key=${webApiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: demoEmail,
        password: demoPassword,
        returnSecureToken: true,
      }),
    }
  );
  const loginJson = await parseJsonSafe(loginRes);
  if (loginJson.idToken) {
    return { idToken: loginJson.idToken, uid: loginJson.localId };
  }

  const signUpRes = await fetch(`${AUTH_URL}/accounts:signUp?key=${webApiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: demoEmail,
      password: demoPassword,
      returnSecureToken: true,
    }),
  });
  const signUpJson = await parseJsonSafe(signUpRes);
  if (signUpJson.idToken) {
    return { idToken: signUpJson.idToken, uid: signUpJson.localId };
  }

  throw new Error(
    `Gagal login/daftar akun demo (${loginJson.error?.message ?? "unknown"} / ${
      signUpJson.error?.message ?? "unknown"
    }). Cek kembali email/password.`
  );
}

async function apiRequest(method, path, body, idToken) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const json = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(`${method} ${path} gagal (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

const BU_RINA_PROFILE = {
  ownerName: "Bu Rina",
  businessName: "Nasi Kotak Bu Rina",
  businessCategory: "Kuliner Rumahan",
  startedAt: "2025-05-10",
  hasSeparateAccount: false,
  hasBusinessQris: false,
  legalDocs: {
    ktp: true,
    kk: true,
    skuOrNib: false,
    npwp: false,
  },
  targetPlafond: 15000000,
  targetTenorMonths: 24,
};

const BU_RINA_TRANSACTIONS = [
  // Juli 2026 (omzet 7,5 jt | digital 1,0 jt | belanja 3,9 jt)
  { date: "2026-07-08", type: "income", amount: 6500000, category: "Penjualan", description: "Pesanan nasi kotak harian Juli", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-07-15", type: "income", amount: 1000000, category: "Penjualan", description: "Pesanan arisan RT (transfer)", channel: "transfer", sourceType: "qris_mutation", confidence: 0.96, status: "confirmed" },
  { date: "2026-07-20", type: "expense", amount: 3900000, category: "Bahan Baku", description: "Belanja beras, ayam, dan kotak kemasan", channel: "cash", sourceType: "receipt_img", confidence: 0.93, status: "confirmed" },

  // Agustus 2026 (omzet 8,0 jt | digital 1,2 jt | belanja 4,2 jt)
  { date: "2026-08-09", type: "income", amount: 6800000, category: "Penjualan", description: "Pesanan nasi kotak Agustus", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-08-16", type: "income", amount: 1200000, category: "Penjualan", description: "Pesanan acara 17-an (QRIS)", channel: "qris", sourceType: "qris_mutation", confidence: 0.97, status: "confirmed" },
  { date: "2026-08-21", type: "expense", amount: 4200000, category: "Bahan Baku", description: "Belanja bahan dapur dan gas", channel: "cash", sourceType: "receipt_img", confidence: 0.91, status: "confirmed" },

  // September 2026 (omzet 6,4 jt -> turun 20% dari Agt | digital 1,0 jt | belanja 3,5 jt)
  { date: "2026-09-07", type: "income", amount: 5400000, category: "Penjualan", description: "Pesanan nasi kotak September", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-09-14", type: "income", amount: 1000000, category: "Penjualan", description: "Pesanan rapat sekolah (transfer)", channel: "transfer", sourceType: "qris_mutation", confidence: 0.95, status: "confirmed" },
  { date: "2026-09-22", type: "expense", amount: 3500000, category: "Bahan Baku", description: "Belanja lauk dan bumbu September", channel: "cash", sourceType: "receipt_img", confidence: 0.92, status: "confirmed" },

  // Oktober 2026 (omzet 7,2 jt | digital 1,2 jt | belanja 3,8 jt)
  { date: "2026-10-08", type: "income", amount: 6000000, category: "Penjualan", description: "Pesanan nasi kotak Oktober", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-10-17", type: "income", amount: 1200000, category: "Penjualan", description: "Pesanan pengajian (QRIS)", channel: "qris", sourceType: "qris_mutation", confidence: 0.96, status: "confirmed" },
  { date: "2026-10-23", type: "expense", amount: 3800000, category: "Bahan Baku", description: "Belanja pasar dan kemasan Oktober", channel: "cash", sourceType: "receipt_img", confidence: 0.94, status: "confirmed" },

  // November 2026 (omzet 7,6 jt | digital 1,2 jt | belanja 3,9 jt)
  { date: "2026-11-09", type: "income", amount: 6400000, category: "Penjualan", description: "Pesanan nasi kotak November", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-11-16", type: "income", amount: 1200000, category: "Penjualan", description: "Pesanan kantor kecamatan (transfer)", channel: "transfer", sourceType: "qris_mutation", confidence: 0.95, status: "confirmed" },
  { date: "2026-11-24", type: "expense", amount: 3900000, category: "Bahan Baku", description: "Belanja bahan baku November", channel: "cash", sourceType: "receipt_img", confidence: 0.9, status: "confirmed" },

  // Desember 2026 (omzet 7,8 jt | digital 1,3 jt | belanja 4,0 jt)
  { date: "2026-12-08", type: "income", amount: 6500000, category: "Penjualan", description: "Pesanan nasi kotak Desember", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
  { date: "2026-12-18", type: "income", amount: 1300000, category: "Penjualan", description: "Pesanan akhir tahun kantor (QRIS)", channel: "qris", sourceType: "qris_mutation", confidence: 0.98, status: "confirmed" },
  { date: "2026-12-21", type: "expense", amount: 4000000, category: "Bahan Baku", description: "Belanja bahan baku dan kemasan Desember", channel: "cash", sourceType: "receipt_img", confidence: 0.93, status: "confirmed" },

  // 2 item untuk demo layar Konfirmasi Review (tidak ikut dihitung omzet sebelum disetujui)
  { date: "2026-12-18", type: "income", amount: 1300000, category: "Penjualan", description: "Chat WA pesanan akhir tahun kantor", channel: "transfer", sourceType: "wa_chat_txt", confidence: 0.92, status: "confirmed" },
  { date: "2026-12-22", type: "expense", amount: 245000, category: "Operasional", description: "Nota minyak goreng tulisan tangan (agak buram)", channel: "cash", sourceType: "receipt_img", confidence: 0.72, status: "confirmed" },
];

async function main() {
  console.log(`Menyiapkan akun demo Bu Rina (${demoEmail})...`);
  const { idToken, uid } = await signInOrSignUpDemoUser();

  await apiRequest("POST", "/deleteAccountData", { deleteAuthUser: false }, idToken);
  await apiRequest("POST", "/saveUserProfile", BU_RINA_PROFILE, idToken);
  const txResult = await apiRequest(
    "POST",
    "/addTransactions",
    { transactions: BU_RINA_TRANSACTIONS },
    idToken
  );

  const dashboard = await apiRequest("GET", "/getDashboardSummary", null, idToken);
  const kur = await apiRequest(
    "POST",
    "/simulateKur",
    { targetPlafond: 15000000, tenorMonths: 24, bankName: "BRI" },
    idToken
  );

  console.log("\n=== AKUN DEMO BU RINA SIAP ===");
  console.log("UID:", uid);
  console.log("Transaksi:", txResult.message);
  console.log("Pending Review:", dashboard.pendingReviewCount);
  console.log("Skor Kesiapan:", dashboard.latestScore);
  console.log("Simulasi KUR:", kur);
}

main().catch((err) => {
  console.error("GAGAL SEED DEMO:", err.message);
  process.exit(1);
});