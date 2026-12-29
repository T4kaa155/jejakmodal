import fs from "node:fs";

const firebaserc = JSON.parse(fs.readFileSync(".firebaserc", "utf8"));
const PROJECT_ID = firebaserc.projects.default;
const AUTH_URL = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";
const FUNC_URL = `http://127.0.0.1:5001/${PROJECT_ID}/asia-southeast2`;

async function getDemoToken() {
  const creds = {
    email: "burina@demo.id",
    password: "password123",
    returnSecureToken: true,
  };

  let res = await fetch(`${AUTH_URL}/accounts:signUp?key=fake-api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(creds),
  });
  let json = await res.json();

  if (json.error?.message === "EMAIL_EXISTS") {
    res = await fetch(
      `${AUTH_URL}/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(creds),
      }
    );
    json = await res.json();
  }

  if (!json.idToken) {
    throw new Error(`Gagal login Auth Emulator: ${JSON.stringify(json)}`);
  }
  return json.idToken;
}

async function callApi(name, data, idToken) {
  const res = await fetch(`${FUNC_URL}/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ data }),
  });

  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(`Error di API ${name}: ${JSON.stringify(json)}`);
  }
  return json.result;
}

async function main() {
  console.log(`Project ID terdeteksi: ${PROJECT_ID}`);
  const idToken = await getDemoToken();
  console.log("1. Login dummy Bu Rina berhasil!\n");

  const profileRes = await callApi(
    "saveUserProfile",
    {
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
    },
    idToken
  );
  console.log("2. Profil tersimpan:", profileRes.message);

  const transactions = [
    { date: "2026-07-05", type: "income", amount: 5500000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-07-10", type: "income", amount: 2500000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.95, status: "confirmed" },
    { date: "2026-07-08", type: "expense", amount: 4500000, category: "Bahan Baku", description: "Belanja beras & lauk", channel: "cash", sourceType: "receipt_img", confidence: 0.92, status: "confirmed" },

    { date: "2026-08-05", type: "income", amount: 6500000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-08-10", type: "income", amount: 2500000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.95, status: "confirmed" },
    { date: "2026-08-08", type: "expense", amount: 5000000, category: "Bahan Baku", description: "Belanja bahan & gas", channel: "cash", sourceType: "receipt_img", confidence: 0.93, status: "confirmed" },
    { date: "2026-09-05", type: "income", amount: 5200000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-09-10", type: "income", amount: 2000000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.95, status: "confirmed" },
    { date: "2026-09-08", type: "expense", amount: 4000000, category: "Bahan Baku", description: "Belanja bahan baku", channel: "cash", sourceType: "receipt_img", confidence: 0.9, status: "confirmed" },
    { date: "2026-10-05", type: "income", amount: 6000000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-10-10", type: "income", amount: 2500000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.96, status: "confirmed" },
    { date: "2026-10-08", type: "expense", amount: 4700000, category: "Bahan Baku", description: "Belanja bahan baku", channel: "cash", sourceType: "receipt_img", confidence: 0.91, status: "confirmed" },
    { date: "2026-11-05", type: "income", amount: 6500000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-11-10", type: "income", amount: 2500000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.97, status: "confirmed" },
    { date: "2026-11-08", type: "expense", amount: 4800000, category: "Bahan Baku", description: "Belanja bahan & kemasan", channel: "cash", sourceType: "receipt_img", confidence: 0.94, status: "confirmed" },
    { date: "2026-12-05", type: "income", amount: 5800000, category: "Penjualan", description: "Pesanan nasi kotak tunai", channel: "cash", sourceType: "manual", confidence: 1, status: "confirmed" },
    { date: "2026-12-10", type: "income", amount: 2500000, category: "Penjualan", description: "Pembayaran QRIS", channel: "qris", sourceType: "qris_mutation", confidence: 0.96, status: "confirmed" },
    { date: "2026-12-08", type: "expense", amount: 4700000, category: "Bahan Baku", description: "Belanja bahan baku", channel: "cash", sourceType: "receipt_img", confidence: 0.92, status: "confirmed" },
    { date: "2026-12-20", type: "income", amount: 500000, category: "Penjualan", description: "Pesanan 20 kotak via WA", channel: "transfer", sourceType: "wa_chat_txt", confidence: 0.9, status: "confirmed" },
    { date: "2026-12-20", type: "income", amount: 500000, category: "Penjualan", description: "Bayar QRIS 20 kotak", channel: "qris", sourceType: "qris_mutation", confidence: 0.98, status: "confirmed" },
  ];

  const txRes = await callApi("addTransactions", { transactions }, idToken);
  console.log("3. Hasil tambah transaksi:", txRes.message);

  const dashboard = await callApi("getDashboardSummary", {}, idToken);
  console.log("\n4. Skor Kesiapan Modal:");
  console.log(JSON.stringify(dashboard.latestScore, null, 2));
  console.log(`   Transaksi menunggu review (draft): ${dashboard.pendingReviewCount}`);
  console.log(`   Jumlah bulan di rekap: ${dashboard.summaries.length}`);

  const kurAman = await callApi(
    "simulateKur",
    { targetPlafond: 15000000, tenorMonths: 24 },
    idToken
  );
  console.log("\n5. Simulasi KUR Rp15 juta (24 bulan):");
  console.log(JSON.stringify(kurAman, null, 2));

  const kurBerat = await callApi(
    "simulateKur",
    { targetPlafond: 80000000, tenorMonths: 12 },
    idToken
  );
  console.log("\n6. Simulasi KUR Rp80 juta (12 bulan):");
  console.log(JSON.stringify(kurBerat, null, 2));
}

main().catch((err) => {
  console.error("TERJADI ERROR:", err.message);
  process.exit(1);
});