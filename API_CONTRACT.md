# Kontrak API Backend — JejakModal

Dokumen acuan integrasi untuk **Frontend (Fawwaz)** dan **AI (Amir)**.

## Informasi Umum
- **Project ID:** `jejakmodal-mvp`
- **Tipe API:** Firebase Cloud Functions v2 (`onCall` / `httpsCallable`)
- **Region:** `asia-southeast2` (Jakarta)
- **Autentikasi:** Wajib login Firebase Auth (semua API menolak request tanpa token login dengan error `unauthenticated`)
- **Emulator Lokal (saat development):**
  - UI Dashboard: `http://127.0.0.1:4000`
  - Auth: `127.0.0.1:9099`
  - Functions: `127.0.0.1:5001`
  - Firestore: `127.0.0.1:8080`
- **Kode Error Umum:**
  - `unauthenticated` — user belum login
  - `invalid-argument` — input tidak lolos validasi Zod (pesan detail ada di `error.message`)
  - `not-found` — `transactionId` tidak ditemukan

---

## Bagian 1 — Untuk Frontend (Fawwaz)

### A. Akses Baca Langsung ke Firestore (Read-Only)
Aturan keamanan `firestore.rules` **mengunci semua penulisan langsung dari aplikasi** (`allow write: if false`). Semua tambah/ubah/hapus data wajib lewat Cloud Functions di bawah. Untuk **membaca** list data milik user yang sedang login, aplikasi boleh baca langsung:
- `users/{uid}` — profil usaha
- `users/{uid}/transactions` — daftar seluruh transaksi (untuk Halaman Transaksi & filter `status == "draft"`)
- `users/{uid}/monthly_summaries/{YYYY-MM}` — rekap bulanan
- `users/{uid}/readiness_scores/latest` — Skor Kesiapan Modal terbaru

### B. Daftar 7 Cloud Functions (`onCall`)

#### 1. `saveUserProfile` — Simpan/ubah profil & checklist dokumen legal
**Request:**
```json
{
  "ownerName": "Bu Rina",
  "businessName": "Nasi Kotak Bu Rina",
  "businessCategory": "Kuliner Rumahan",
  "startedAt": "2025-05-10",
  "hasSeparateAccount": false,
  "hasBusinessQris": false,
  "legalDocs": {
    "ktp": true,
    "kk": true,
    "skuOrNib": false,
    "npwp": false
  }
}
```
**Response:** `{ message, profile, latestScore }`

#### 2. `getDashboardSummary` — Data ringkasan Dashboard, Laporan, & Skor
**Request:** `{}` (kosong)
**Response:**
```json
{
  "profile": { "...": "UserProfile atau null jika belum onboarding" },
  "summaries": [
    {
      "monthKey": "2026-12",
      "totalIncome": 8300000,
      "totalExpense": 4700000,
      "netProfit": 3600000,
      "digitalIncome": 2500000,
      "digitalTxRatio": 0.3012,
      "txCount": 3,
      "updatedAt": "2026-12-29T02:53:23.944Z"
    }
  ],
  "latestScore": {
    "totalScore": 69,
    "breakdown": {
      "stability": 14,
      "trend": 15,
      "digitalTrail": 10,
      "separation": 0,
      "legality": 10,
      "repayment": 20
    },
    "categoryLabel": "Perlu Perbaikan",
    "calculatedAt": "2026-12-29T02:53:23.944Z"
  },
  "pendingReviewCount": 1
}
```
*Catatan:* `summaries` berisi maksimal 12 bulan terakhir, terurut dari bulan **terlama ke terbaru** (siap dipakai grafik).

#### 3. `addTransactions` — Tambah transaksi (manual atau hasil AI)
**Request:**
```json
{
  "transactions": [
    {
      "date": "2026-12-20",
      "type": "income",
      "amount": 500000,
      "category": "Penjualan",
      "description": "Pesanan 20 kotak",
      "channel": "qris",
      "sourceType": "manual",
      "confidence": 1,
      "status": "confirmed"
    }
  ]
}
```
**Response:** `{ message, addedCount, duplicateCount, transactions, latestScore }`
*(Jika tidak ada transaksi berstatus `confirmed` yang ditambahkan, `latestScore` bernilai `null`.)*

#### 4. `confirmTransactions` — Konfirmasi transaksi `draft` setelah dicek user
**Request:**
```json
{
  "transactionIds": ["id_tx_1", "id_tx_2"]
}
```
**Response:** `{ message, confirmedCount, summariesCount, latestScore }`
*(Otomatis mengubah `status` ke `"confirmed"`, mereset `needsReview` & `isDuplicate` jadi `false`, lalu menghitung ulang rekap bulanan dan skor.)*

#### 5. `updateTransaction` — Edit detail satu transaksi
Kirim `transactionId` + minimal 1 kolom yang ingin diubah (`date`, `type`, `amount`, `category`, `description`, `channel`, atau `status`):
```json
{
  "transactionId": "id_tx_1",
  "amount": 750000,
  "category": "Penjualan",
  "status": "confirmed"
}
```
**Response:** `{ message, transaction, summariesCount, latestScore }`

#### 6. `deleteTransaction` — Hapus satu transaksi (misal duplikat WA vs QRIS)
**Request:**
```json
{
  "transactionId": "id_tx_1"
}
```
**Response:** `{ message, deletedId, summariesCount, latestScore }`
*(Rekap bulan yang menjadi kosong otomatis ikut dibersihkan.)*

#### 7. `simulateKur` — Simulasi cicilan KUR berdasarkan rata-rata laba bersih 6 bulan
**Request:**
```json
{
  "targetPlafond": 15000000,
  "tenorMonths": 24,
  "bankName": "BRI"
}
```
*Aturan input:* `targetPlafond` Rp1.000.000 – Rp100.000.000 | `tenorMonths` 3 – 60 (bilangan bulat) | `bankName` opsional (`"BRI"`, `"BNI"`, atau `"Bank Mandiri"`).

**Response:**
```json
{
  "targetPlafond": 15000000,
  "tenorMonths": 24,
  "bankName": "BRI",
  "productName": "KUR Mikro",
  "annualInterestRate": 0.06,
  "monthlyInstallment": 664809,
  "averageNetProfit": 3800000,
  "installmentToProfitRatio": 0.1749,
  "isSafe": true,
  "maxSafePlafond": 25700000,
  "recommendation": "Aman diajukan lewat KUR Mikro. Estimasi cicilan Rp664.809/bulan (17% dari laba bersih, di bawah batas aman 30%)."
}
```

### C. Bobot Maksimal `ScoreBreakdown` (untuk Tampilan Grafik Skor)
- `stability`: maks **20**
- `trend`: maks **15**
- `digitalTrail`: maks **15**
- `separation`: maks **15**
- `legality`: maks **15**
- `repayment`: maks **20**
- **Kategori (`categoryLabel`):** `0–49` = `"Belum Siap"` | `50–74` = `"Perlu Perbaikan"` | `75–100` = `"Siap Ajukan"`

---

## Bagian 2 — Untuk AI Developer (Amir)

Output hasil ekstraksi Gemini (nota, chat WA, mutasi QRIS) dikirim ke API **`addTransactions`** dengan format array `transactions` (1–200 item per kirim):

| Field | Tipe | Wajib | Aturan / Nilai yang Diterima |
|---|---|---|---|
| `date` | `string` | Ya | Format ketat `"YYYY-MM-DD"` |
| `type` | `string` | Ya | `"income"` atau `"expense"` |
| `amount` | `number` | Ya | Rupiah, angka positif (tanpa `"Rp"` atau titik), maks `1000000000` |
| `category` | `string` | Ya | Misal `"Penjualan"`, `"Bahan Baku"`, `"Operasional"` |
| `description` | `string` | Tidak | Maks 300 karakter |
| `channel` | `string` | Ya | `"cash"`, `"qris"`, atau `"transfer"` |
| `sourceType` | `string` | Ya | `"receipt_img"` (nota), `"wa_chat_txt"` (chat WA), `"qris_mutation"` (mutasi QRIS), atau `"manual"` |
| `sourceId` | `string` | Tidak | ID file bukti jika ada |
| `confidence` | `number` | Tidak | Skor keyakinan AI `0` sampai `1` (default `1`) |
| `status` | `string` | Tidak | `"draft"` atau `"confirmed"` |

### Aturan Penting untuk Hasil AI
1. **Jika hasil ekstraksi kurang yakin (`confidence` di bawah `0.85`):** kirim dengan **`status: "draft"`** supaya tidak langsung masuk omzet sebelum dicek user. Backend juga akan otomatis memberi penanda `needsReview: true`.
2. **Deteksi Duplikat Otomatis:** Backend mengecek transaksi dari **`sourceType` berbeda** dengan tanggal berselisih maksimal 1 hari dan nominal berselisih maksimal 1%. Jika terindikasi ganda, backend otomatis menahannya sebagai `status: "draft"`, `isDuplicate: true`, dan `needsReview: true`.
3. **Skor & Kalkulasi:** AI **tidak perlu** menghitung total omzet, laba, skor kesiapan modal, atau cicilan KUR — semua dihitung deterministik oleh backend setelah transaksi dikonfirmasi.