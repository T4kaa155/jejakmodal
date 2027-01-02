# Kontrak API Backend — JejakModal (Live Vercel)

Dokumen acuan integrasi untuk **Frontend (Fawwaz)** dan **AI (Amir)**.

## Informasi Umum
- **Base URL (Production):** `https://jejakmodal-backend-wq7h-alpha.vercel.app` *(semua endpoint juga tersedia dengan awalan `/api/`, misal `/api/health`)*. Server ini bisa masih memakai versi lama, jadi selama pengembangan pakai server lokal `http://localhost:3001` (lihat [CARA_JALAN_LOKAL.md](CARA_JALAN_LOKAL.md))
- **Project Firebase:** `jejakmodal-mvp` (Auth & Firestore online, paket Spark)
- **Format Data:** `application/json` (`Content-Type: application/json`)
- **CORS:** Aktif untuk semua origin (siap dipakai web maupun mobile)
- **Autentikasi:** Wajib login lewat **Firebase Authentication**, lalu kirim ID Token di header pada setiap request (kecuali `/health` dan `/public/landing`):
  ```http
  Authorization: Bearer FIREBASE_ID_TOKEN
  ```
- **Format & Kode Error Standar:**
  ```json
  {
    "error": {
      "status": "KODE_ERROR",
      "message": "Penjelasan error"
    }
  }
  ```
  - `401` (`UNAUTHENTICATED`) — header token tidak ada, tidak valid, atau kedaluwarsa
  - `400` (`INVALID_ARGUMENT`) — input tidak lolos validasi atau JSON body rusak. Kalau tipe kolomnya salah, `message` menyebut nama kolomnya, misal `transactions.0.amount`
  - `400` (`FAILED_PRECONDITION`) — langkah sebelumnya belum dilakukan, misal belum ada persona
  - `413` (`PAYLOAD_TOO_LARGE`) — body lebih dari 2 MB
  - `422` (`UNREADABLE_INPUT`) — foto atau teksnya tidak bisa dibaca AI
  - `404` (`NOT_FOUND`) — `transactionId` atau `testId` tidak ditemukan atau endpoint salah
  - `500` (`INTERNAL`) — kesalahan internal server
  - `429` (`RESOURCE_EXHAUSTED`) — kuota AI habis, cuma dari endpoint yang memakai AI
  - `503` (`UNAVAILABLE`) — layanan AI sedang sibuk atau jawabannya rusak
- Error `429` dan `503` bisa membawa `error.retryAfterSeconds` (juga di header `Retry-After`). Tampilkan `message`, lalu matikan tombol "Coba lagi" selama itu. Untuk kuota harian nilainya bisa berjam-jam, jadi jangan dibuat hitung mundur dan jangan mencoba ulang otomatis. Kalau kolom ini tidak ada, user boleh langsung mencoba lagi.

### Cek Status Server (Tanpa Login)
- **`GET /health`** (atau **`GET /`**)
  ```json
  {
    "status": "ok",
    "service": "JejakModal Backend API",
    "timestamp": "2026-12-29T04:44:00.000Z"
  }
  ```

### Isi Landing Page (Tanpa Login) *(Endpoint ke-19, 2 Jan 2027)*
- **`GET /public/landing`** mengirim teks landing page dan contoh skor. Bentuknya sama dengan tipe `LandingData` di `functions/src/types.ts`.
  ```json
  {
    "brandName": "JejakModal",
    "tagline": "Rapikan catatan usaha. Pahami kesiapan modal.",
    "hero": { "subtitle": "…", "primaryCtaLabel": "Mulai Sekarang", "secondaryCtaLabel": "…", "stallSignText": "JejakModal", "floatingBadges": ["…", "…"] },
    "problems": [{ "title": "…", "description": "…" }],
    "pillars": [{ "step": 1, "title": "Kumpulkan", "description": "…" }],
    "steps": [{ "step": 1, "title": "Kumpulkan bukti", "description": "…" }],
    "featuredHighlight": { "title": "…", "description": "…" },
    "highlights": [{ "title": "…", "description": "…" }],
    "faqs": [{ "question": "…", "answer": "…" }],
    "disclaimer": "…",
    "scorePreview": {
      "totalScore": 79, "categoryLabel": "Siap Ajukan", "isLiveDemoSnapshot": false,
      "targetPlafond": null, "targetTenorMonths": null,
      "factors": [{ "key": "stability", "label": "Stabilitas Omzet", "score": 17, "maxScore": 20 }]
    },
    "endpoints": { "health": "/health", "dashboard": "/getDashboardSummary", "simulateKur": "/simulateKur", "deleteAccountData": "/deleteAccountData" },
    "updatedAt": "2027-01-02T00:00:00.000Z"
  }
  ```
- Isinya tetap, ditulis di `functions/src/services/landing.ts`, dan **tidak pernah membaca data pengguna**. Skornya angka contoh, jadi `isLiveDemoSnapshot` selalu `false`.
- `featuredHighlight` adalah fitur pertama dan `highlights` fitur lainnya. Jumlah `problems` (3), `steps` (4), dan `highlights` (6) mengikuti gambar di landing page. Kalau jumlahnya diubah, frontend memakai teks bawaannya sendiri untuk bagian itu.

---

## Bagian 1 — Untuk Frontend (Fawwaz)

### A. Akses Baca Langsung ke Firestore (Read-Only)
Aturan keamanan `firestore.rules` **mengunci semua penulisan langsung dari aplikasi** (`allow write: if false`). Semua tambah, ubah, dan hapus data wajib melalui REST API Vercel di bawah. Untuk **membaca** data milik user yang sedang login, aplikasi tetap boleh membaca langsung dari Firestore SDK:
- `users/{uid}` — profil usaha
- `users/{uid}/transactions` — daftar transaksi (untuk Halaman Transaksi & filter `status == "draft"`)
- `users/{uid}/monthly_summaries/{YYYY-MM}` — rekap bulanan
- `users/{uid}/readiness_scores/latest` — Skor Kesiapan Modal terbaru

### B. Daftar 7 Endpoint REST API

#### 1. `POST /saveUserProfile` — Simpan/ubah profil & checklist dokumen legal
**Body:**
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
**Response `200`:** `{ message, profile, latestScore }`

#### 2. `GET /getDashboardSummary` — Data Dashboard, Laporan, & Skor *(juga mendukung `POST`)*
**Body:** Tidak perlu (kosong).
**Response `200`:**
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
    "loanTarget": { "targetPlafond": 15000000, "targetTenorMonths": 24, "source": "profile" },
    "calculatedAt": "2026-12-29T02:53:23.944Z"
  },
  "scoreHistory": [{ "monthKey": "2026-12", "totalScore": 69, "...": "kolom lain sama dengan latestScore" }],
  "pendingReviewCount": 1
}
```
*Catatan:* `summaries` berisi maksimal 12 bulan terakhir, terurut dari bulan **terlama ke terbaru** (siap langsung dipakai grafik).

#### 3. `POST /addTransactions` — Tambah transaksi (manual atau hasil AI)
**Body:**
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
**Response `200`:** `{ message, addedCount, duplicateCount, lowConfidenceCount, transactions, latestScore }`
*(Jika tidak ada transaksi berstatus `confirmed` yang ditambahkan, `latestScore` bernilai `null`.)*

#### 4. `POST /confirmTransactions` — Konfirmasi transaksi `draft` setelah dicek user
**Body:**
```json
{
  "transactionIds": ["id_tx_1", "id_tx_2"]
}
```
**Response `200`:** `{ message, confirmedCount, summariesCount, latestScore }`
*(Otomatis mengubah `status` ke `"confirmed"`, mereset `needsReview` & `isDuplicate` ke `false`, lalu menghitung ulang rekap bulanan dan skor.)*

#### 5. `POST /updateTransaction` — Edit detail satu transaksi
Kirim `transactionId` + minimal 1 kolom yang diubah (`date`, `type`, `amount`, `category`, `description`, `channel`, atau `status`):
```json
{
  "transactionId": "id_tx_1",
  "amount": 750000,
  "category": "Penjualan",
  "status": "confirmed"
}
```
**Response `200`:** `{ message, transaction, summariesCount, latestScore }`

#### 6. `POST /deleteTransaction` — Hapus satu transaksi (misal duplikat WA vs QRIS)
**Body:**
```json
{
  "transactionId": "id_tx_1"
}
```
**Response `200`:** `{ message, deletedId, summariesCount, latestScore }`
*(Rekap bulan yang menjadi kosong otomatis ikut dibersihkan.)*

#### 7. `POST /simulateKur` — Simulasi cicilan KUR (basis rata-rata laba bersih 6 bulan)
**Body:**
```json
{
  "targetPlafond": 15000000,
  "tenorMonths": 24,
  "bankName": "BRI"
}
```
*Aturan input:* `targetPlafond` Rp1.000.000 – Rp100.000.000 | `tenorMonths` 3 – 60 (bilangan bulat) | `bankName` opsional (`"BRI"`, `"BNI"`, atau `"Bank Mandiri"`).

**Response `200`:**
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

### C. Bobot Maksimal `ScoreBreakdown`
- `stability`: maks **20**
- `trend`: maks **15**
- `digitalTrail`: maks **15**
- `separation`: maks **15**
- `legality`: maks **15**
- `repayment`: maks **20**
- **Kategori (`categoryLabel`):** `0–49` = `"Belum Siap"` | `50–74` = `"Perlu Perbaikan"` | `75–100` = `"Siap Ajukan"`

### D. Contoh Panggilan Cepat (`fetch`)
```javascript
const idToken = await firebaseUser.getIdToken();
const res = await fetch(
  "http://localhost:3001/getDashboardSummary",
  {
    method: "GET",
    headers: { Authorization: `Bearer ${idToken}` },
  }
);
const data = await res.json();
```

---

## Bagian 2 — Untuk AI Developer (Amir)

Output ekstraksi Gemini (nota, chat WA, mutasi QRIS) dikirim lewat **`POST /addTransactions`** dengan array `transactions` (1–200 item per kirim):

| Field | Tipe | Wajib | Aturan / Nilai yang Diterima |
|---|---|---|---|
| `date` | `string` | Ya | Format ketat `"YYYY-MM-DD"` |
| `isDateGuessed` | `boolean` | Tidak | `true` kalau tanggal tidak tertulis di nota dan diisi hari ini. Kirim balik apa adanya, dan hapus kalau user sudah mengubah tanggalnya |
| `type` | `string` | Ya | `"income"` atau `"expense"` |
| `amount` | `number` | Ya | Rupiah, minimal 1 (tanpa `"Rp"` atau titik), maks `1000000000` |
| `category` | `string` | Ya | Misal `"Penjualan"`, `"Bahan Baku"`, `"Operasional"`. Maks 100 karakter |
| `description` | `string` | Tidak | Maks 300 karakter |
| `channel` | `string` | Ya | `"cash"`, `"qris"`, atau `"transfer"` |
| `sourceType` | `string` | Ya | `"receipt_img"` (nota), `"wa_chat_txt"` (chat WA), `"qris_mutation"` (mutasi QRIS), atau `"manual"` |
| `sourceId` | `string` | Tidak | ID file bukti jika ada, maks 200 karakter |
| `confidence` | `number` | Tidak | Skor keyakinan AI `0` sampai `1` (default `1`) |
| `status` | `string` | Tidak | `"draft"` atau `"confirmed"` |

### Aturan Penting untuk Hasil AI
1. **Confidence di bawah `0.85`:** kirim dengan **`status: "draft"`** agar tidak langsung masuk omzet sebelum dicek user. Backend otomatis memberi tanda `needsReview: true`.
2. **Deteksi Duplikat Otomatis:** Backend mengecek transaksi dari **`sourceType` berbeda** dengan selisih tanggal maksimal 1 hari dan selisih nominal maksimal 1%, juga nota, chat, atau mutasi yang dikirim ulang (lihat pembaruan 31 Des di bawah). Jika terindikasi ganda, otomatis ditahan sebagai `status: "draft"`, `isDuplicate: true`, dan `needsReview: true`.
3. **Skor & Kalkulasi:** AI **tidak perlu** menghitung omzet, laba, skor kesiapan modal, atau cicilan KUR — semuanya dihitung deterministik oleh backend.

## Pembaruan Final (Freeze MVP — 30 Des 2026)
- **`POST /saveUserProfile`**: menerima field opsional berpasangan `targetPlafond` (`1000000–100000000`) dan `targetTenorMonths` (`3–60`). Jika tidak dikirim saat edit profil, target lama tetap dipertahankan.
- **`POST /addTransactions`**: transaksi dengan `confidence < 0.85` otomatis dipaksa `status: "draft"` dan `needsReview: true` di server (menambah `lowConfidenceCount` di response).
- **`GET /getDashboardSummary`**: response kini menyertakan `scoreHistory` (array snapshot bulanan `readiness_scores/{YYYY-MM}`, urut lama ke baru, maks 12 bulan) untuk grafik progres skor.
- **`POST /simulateKur`**: menerima flag opsional `saveAsTarget: true` untuk menyimpan plafon & tenor ke profil user sekaligus mengembalikan `latestScore` terbaru (`loanTarget` berisi `{ targetPlafond, targetTenorMonths, source }` atau `null` jika belum diisi).
- **`POST /deleteAccountData`** *(Endpoint ke-8)*: menghapus seluruh data user di Firestore. Kirim `{ "deleteAuthUser": true }` jika ingin sekaligus menghapus akun Firebase Auth. Response: `{ message, deleted }`, dengan `deleted` berisi jumlah yang terhapus per jenis data.

## Pembaruan Perhitungan (31 Des 2026)
Bentuk request dan response tetap sama, kecuali satu kolom baru `duplicateOf`.
- **Skor dan simulasi KUR** memakai maksimal 6 bulan yang **sudah selesai**. Bulan berjalan tidak ikut nilai stabilitas, tren, dan kemampuan bayar, tapi tetap ikut `digitalTrail`. Kalau baru ada data bulan berjalan, bulan itu yang dipakai. Bulan kosong di antara dua bulan yang ada datanya dihitung nol.
- **`latestScore`** dihitung ulang saat `/getDashboardSummary` pertama kali dibuka di bulan baru. Jadi ambil skor dari endpoint ini, jangan langsung dari Firestore.
- **Duplikat** kini juga mengecek nota, chat WA, dan mutasi yang dikirim ulang: file sama (`sourceId` sama), atau `sourceType`, tanggal, tipe, dan nominalnya sama dengan yang sudah tersimpan. Satu transaksi hanya bisa jadi pasangan satu kali per jenis sumber. Input `"manual"` tidak dibandingkan dengan sesama `"manual"`, dan catatan manual tunai tidak dianggap sama dengan pembayaran QRIS atau transfer.
- **`duplicateOf`** (opsional) di transaksi yang ditahan berisi ID transaksi yang diduga sama, supaya user bisa membandingkan. Hilang setelah dikonfirmasi.
- **Tanggal** transaksi dan `startedAt` harus benar-benar ada dan tidak boleh di masa depan (WIB). Kalau tidak, dibalas `400`, dan untuk `/addTransactions` seluruh kiriman ditolak.
- **Satu versi API:** `index.ts` kini memakai kode yang sama dengan `app.ts`. Fungsi callable lama sudah tidak ada.
- **Tes:** `npm test` tanpa emulator, atau `npm run test:emulator` dengan emulator Firebase.

## Pembaruan Ketahanan (1 Jan 2027)
Nama dan bentuk kolom tidak berubah.
- **Perubahan bersamaan aman:** simpan, ubah, konfirmasi, dan hapus dihitung dalam satu transaksi database. Kalau dibalas error, tidak ada yang tersimpan separuh, jadi boleh dicoba lagi.
- **Transaksi asli dihapus:** salinan yang ditahan tidak lagi menunjuk ke ID yang sudah tidak ada. Salinan pertama jadi `isDuplicate: false` tapi tetap `"draft"` sampai dikonfirmasi, dan salinan lain menunjuk ke transaksi itu.
- **Batas baru:** `ownerName`, `businessName`, `businessCategory`, dan `category` maksimal 100 karakter dan tidak boleh cuma spasi. `transactionIds` maksimal 5000. Tanggal minimal tahun 1900.
- **`confirmedCount`** menghitung ID yang dikirim dua kali sebagai satu.
- **`createdAt` di `/testIdea`** adalah waktu pengujian dimulai.

## Fitur AI: Baca Transaksi (31 Des 2026)

### `POST /extractTransactions` *(Endpoint ke-9)*
Membaca nota, chat WA, atau mutasi QRIS jadi daftar transaksi. **Transaksinya belum disimpan**: tampilkan hasilnya ke user untuk dicek, lalu kirim `transactions` ke `POST /addTransactions`.

**Body:** `sourceType` (`"receipt_img"`, `"wa_chat_txt"`, atau `"qris_mutation"`) dan salah satu dari:
- `files`: 1 sampai 5 gambar `{ "mimeType": "image/jpeg", "dataBase64": "..." }` (JPEG, PNG, atau WebP, tanpa awalan `data:`). Seluruh body maksimal 2 MB, jadi kecilkan foto dulu.
- `text`: isi ekspor chat WA atau mutasi, maksimal 200.000 karakter.

**Response `200`:** `{ sourceId, transactions, warnings, isReused }`. Isi `transactions` sama dengan format `/addTransactions`, ditambah `evidence` (potongan teks asli, otomatis diabaikan saat disimpan). `warnings` berisi kalimat yang perlu ditampilkan ke user.

**Catat pakai kalimat (1 Jan 2027):** `sourceType: "manual"` dengan `text` maksimal 1.000 huruf, misal `"tadi jual 20 kotak 500 ribu lewat QRIS, terus beli ayam 200rb tunai"`. Tidak bisa pakai `files`.
- Pakai hasilnya untuk mengisi form, lalu simpan lewat `/addTransactions` setelah user setuju. Satu kalimat bisa jadi beberapa transaksi.
- Kalau waktunya tidak disebut, tanggalnya hari ini.
- Kalau nominalnya hasil hitungan AI (misal 20 kotak x 25rb) atau cara bayarnya tidak disebut, transaksinya jadi draft dan ada peringatannya.
- Utang yang belum dibayar, rencana, dan catatan tanpa nominal tidak dicatat. Kalau `transactions` kosong, tampilkan `warnings` dan sembunyikan tombol simpan.
- Transfer masuk dianggap penjualan. Kalau itu pinjaman atau uang pribadi, user perlu membatalkannya.
- Transaksinya tidak punya `sourceId`, supaya kalimat yang sama di hari lain tidak dianggap kiriman ulang. Matikan tombol simpan setelah ditekan, karena catatan manual yang terkirim dua kali tidak ketahuan otomatis.

**Jenis nota:** untuk `receipt_img`, server membandingkan nama toko di nota dengan `businessName` di profil. Kalau sama jadi `"income"`, selain itu `"expense"`. Kalau nama tokonya tidak terbaca atau profil belum diisi, tetap `"expense"` tapi jadi draft dan ada peringatannya.

**Nama barang di nota:** kalau ditulis tangan atau kurang jelas, `warnings` menyebut nama barang yang perlu dicocokkan user dengan notanya. Total dan statusnya tidak terpengaruh.

**Nota tanpa tanggal:** ditandai `isDateGuessed: true`. Saat disimpan, nota ini dicocokkan dengan nota lain dari nominal dan nama barangnya, dengan jarak tanggal maksimal 90 hari. Kalau cocok, ditahan sebagai duplikat walaupun tanggalnya beda.

**Error tambahan:** `413 PAYLOAD_TOO_LARGE`, `422 UNREADABLE_INPUT`, `429 RESOURCE_EXHAUSTED`, `503 UNAVAILABLE`.

**Hemat kuota AI:** `/extractTransactions`, `/importReviews`, `/buildPersonas`, dan `/createPromo` memakai jawaban AI yang tersimpan kalau kirimannya persis sama. Balasannya membawa `isReused: true`. Kirim `forceNew: true` untuk tombol seperti "Baca ulang" atau "Buat lagi". Jawaban untuk nota, chat, mutasi, dan ulasan berlaku di hari yang sama, sedangkan persona dan promo 30 hari. Kalau `/buildPersonas` memakai jawaban tersimpan dan hasilnya sama dengan persona sekarang, `createdAt` tidak berubah, jadi hasil Ruang Uji tetap berlaku. `/testIdea` punya aturan sendiri, lihat bagiannya.

**Batas per user:** tiap user bisa meminta jawaban baru dari AI maksimal 100 kali per hari (WIB), dihitung dari semua fitur AI. Lewat dari itu dibalas `429 RESOURCE_EXHAUSTED` dengan `retryAfterSeconds` sampai tengah malam. Jawaban tersimpan dan panggilan yang gagal karena Gemini sedang gangguan tidak dihitung. Batasnya bisa diubah lewat environment variable `AI_DAILY_LIMIT`.

Yang disimpan adalah jawaban AI, bukan foto atau chat aslinya. Tempatnya di `users/{uid}/ai_answers`, tidak bisa dibaca dari aplikasi, dan ikut terhapus oleh `/deleteAccountData`. Yang sudah kedaluwarsa dihapus saat ada jawaban baru yang disimpan.

**Privasi:** di chat WA, nama pengirim dan nomor HP disamarkan di server sebelum dikirim ke Gemini. Yang belum bisa disamarkan otomatis: nama orang lain yang disebut di isi chat, nama di mutasi, dan tulisan di gambar.

**Environment Variables di Vercel:** `GEMINI_API_KEY` (wajib) dan `GEMINI_MODEL` (opsional, default `gemini-3.5-flash-lite`).

**Tes:** `cd functions && npm test` (memakai jawaban Gemini tiruan, tidak butuh API key).

## Fitur AI: Ulasan jadi Persona (31 Des 2026)

### `POST /importReviews` *(Endpoint ke-10)*
Membaca screenshot ulasan atau chat WA, lalu **menyimpan** ulasannya tanpa nama pembeli.

**Body:** `source` (`"gofood"`, `"grabfood"`, `"shopeefood"`, `"wa_chat"`, atau `"manual"`) dan salah satu dari `files` atau `text`, dengan aturan yang sama seperti `/extractTransactions`.

**Response `200`:**
```json
{
  "addedCount": 1,
  "skippedCount": 0,
  "totalReviews": 24,
  "reviews": [
    {
      "id": "rev_9f2c1a7b03de4512",
      "source": "gofood",
      "text": "Enak sih, tapi kalau naik lagi mending masak sendiri",
      "rating": 4,
      "date": "2026-12-18",
      "sentiment": "mixed",
      "menus": ["Nasi kotak ayam"],
      "createdAt": "2026-12-31T12:00:00.000Z"
    }
  ],
  "warnings": [],
  "isReused": false
}
```
- `reviews` hanya berisi ulasan baru. `skippedCount` adalah ulasan yang sudah pernah masuk (sumber, tulisan, rating, dan tanggalnya sama).
- `rating` dan `date` bernilai `null` kalau tidak kelihatan. `sentiment`: `"positive"`, `"mixed"`, atau `"negative"`.

### `POST /buildPersonas` *(Endpoint ke-11)*
Mengelompokkan ulasan tersimpan (maksimal 300 terbaru) jadi 2 sampai 5 kelompok pembeli. Body `{}` atau `{ "forceNew": true }`. Hasilnya menimpa versi lama di `users/{uid}/personas/latest`, yang boleh dibaca langsung dari Firestore. Kalau ulasan kurang dari 10, dibalas `400 FAILED_PRECONDITION`.

**Response `200`:**
```json
{
  "reviewCount": 24,
  "confidenceLevel": "low",
  "personas": [
    {
      "id": "per_1",
      "name": "Anak kos hemat",
      "share": 0.55,
      "summary": "Pesan porsi satuan dan paling peka sama harga.",
      "priceSensitivity": "high",
      "likes": ["porsi banyak"],
      "complaints": ["ongkir"],
      "quotes": [{ "reviewId": "rev_9f2c1a7b03de4512", "text": "kalau naik lagi mending masak sendiri" }],
      "reviewIds": ["rev_9f2c1a7b03de4512"]
    }
  ],
  "wishes": [{ "text": "Paket hemat tanpa minum", "count": 1, "reviewIds": ["rev_9f2c1a7b03de4512"] }],
  "createdAt": "2026-12-31T12:00:00.000Z",
  "isReused": false
}
```
- Contoh di atas cuma menampilkan satu persona. `share` dihitung server dari jumlah ulasan, dan totalnya selalu 1.
- `quotes` selalu ada dan sudah dicek ke ulasan asli.
- `confidenceLevel`: `"low"` di bawah 30 ulasan, `"medium"` di bawah 100, selebihnya `"high"`.

**Lainnya:** `/deleteAccountData` ikut menghapus `reviews` dan `personas`. `firestore.rules` berubah, jadi perlu di-deploy ulang ke Firebase. Semua fitur AI memakai `GEMINI_MODEL`. Kalau gagal atau belum menjawab dalam 12 detik, model berikutnya di `GEMINI_BACKUP_MODEL` ikut dipanggil dan jawaban tercepat yang dipakai. Isinya daftar model dipisah koma, default `gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash` (model yang sudah jadi model utama tidak dipanggil dua kali). Model yang kuotanya habis dilewati dulu, lalu dipakai lagi setelah pulih. Total tunggu maksimal 55 detik.

## Fitur AI: Ruang Uji (31 Des 2026)

### `POST /testIdea` *(Endpoint ke-12)*
Menguji satu ide ke semua persona. Butuh persona dari `/buildPersonas`. Kalau belum ada, dibalas `400 FAILED_PRECONDITION`.

**Body:**
```json
{
  "type": "price_change",
  "description": "Naikin harga nasi kotak ayam",
  "menuName": "Nasi kotak ayam",
  "currentPrice": 12000,
  "newPrice": 14000
}
```
- `type`: `"price_change"`, `"new_menu"`, atau `"promo"`. `menuName` opsional.
- `currentPrice` dan `newPrice` wajib untuk `price_change`. Untuk `promo` opsional tapi harus berpasangan. Untuk `new_menu` cukup `newPrice`.
- `forceNew` opsional, default `false`. Isi `true` untuk tombol "Uji ulang".

**Response `200`:**
```json
{
  "testId": "k3Jd8sLq0aZx",
  "idea": { "type": "price_change", "description": "Naikin harga nasi kotak ayam", "menuName": "Nasi kotak ayam", "currentPrice": 12000, "newPrice": 14000 },
  "verdict": "revise",
  "isBorderline": false,
  "riskShare": 0.45,
  "summary": "Anak kos kemungkinan pindah, pekerja kantoran nggak masalah.",
  "reactions": [
    {
      "personaId": "per_2",
      "name": "Anak kos hemat",
      "share": 0.45,
      "reaction": "leave",
      "reason": "Selisih 2 ribu kerasa buat yang pesan tiap hari.",
      "quotes": [{ "reviewId": "rev_9f2c1a7b03de4512", "text": "kalau naik lagi mending masak sendiri" }],
      "isAdjusted": false
    }
  ],
  "finance": {
    "averageNetProfit": 3550000,
    "maxCustomerLoss": 0.1429,
    "note": "Omzet produk ini baru turun kalau lebih dari 14% pembelinya berhenti beli."
  },
  "suggestion": "Naik 1.000 dulu, lalu bikin paket kantoran.",
  "confidenceLevel": "low",
  "warnings": [],
  "realResultsUsed": 0,
  "createdAt": "2026-12-31T12:00:00.000Z",
  "isReused": false
}
```
- **Ide yang sama memakai hasil tersimpan**, tanpa bertanya lagi ke AI (`isReused: true`, `testId` dan `createdAt` tetap yang lama). Ini berlaku kalau jenis, tulisan, menu, dan harganya sama, besar kecil huruf tidak berpengaruh. Hasil lama tidak dipakai kalau persona dibuat ulang, ada hasil `/compareRealSales` yang lebih baru, atau `forceNew` bernilai `true`. `finance` selalu dihitung ulang. Hasil lama bisa membawa kolom `promos` kalau promonya sudah dibuat.
- `isBorderline` bernilai `true` kalau keputusannya bisa berubah saat satu kelompok yang ragu ternyata tetap beli atau malah pindah. Nama kelompoknya ditulis di `warnings`. Tampilkan sebagai "belum pasti". Hasil yang tidak ditandai tetap bisa berubah kalau diuji ulang, karena AI bisa menjawab beda.
- Contoh di atas cuma menampilkan satu reaksi. Aslinya ada satu untuk tiap persona.
- `reaction`: `"stay"` (hampir semua tetap beli), `"unsure"` (sebagian berkurang atau datanya kurang), atau `"leave"` (kebanyakan pindah).
- Untuk harga naik, server memberi reaksi minimal sesuai `priceSensitivity` persona: `"high"` minimal ragu mulai naik 25% dan pindah mulai 50%, `"medium"` 40% dan 75%, `"low"` 60% dan 100%. Angka ini **asumsi kami**, bukan hasil data. Kalau aturan ini mengubah tebakan AI, `isAdjusted` bernilai `true`.
- `quotes` di sini bisa kosong kalau tidak ada ulasan yang langsung mendukung alasannya. Tampilkan sebagai tebakan tanpa bukti ulasan.
- `warnings` berisi kalimat yang perlu ditampilkan, misalnya kalau harga yang diisi beda dari harga yang disebut di ulasan.
- `riskShare` dihitung server: jumlah porsi kelompok yang pindah ditambah setengah porsi yang ragu. Tampilkan di sebelah `verdict`, karena hasil di dekat batas gampang berubah. `verdict`: sampai 20% hasilnya `"go"`, sampai 50% `"revise"`, di atas itu `"stop"`. Untuk harga naik, batas `"go"` ikut `maxCustomerLoss` kalau lebih kecil dari 20%, jadi hasilnya tidak pernah `"go"` saat omzet menunya diperkirakan turun. Harga turun paling bagus `"revise"`, karena omzetnya baru aman kalau pembelinya bertambah. Porsi kelompok berasal dari ulasan dan dianggap mewakili pembeli.
- `averageNetProfit` bernilai `null` kalau belum ada transaksi. `maxCustomerLoss` cuma ada untuk kenaikan harga, dan `note` bernilai `null` kalau tidak ada dua harga untuk dibandingkan. Hitungannya dari omzet, belum termasuk modal bahan.
- Layar hasil wajib menulis bahwa ini **perkiraan arah, bukan angka pasti**.
- Riwayatnya tersimpan di `users/{uid}/idea_tests`, boleh dibaca langsung dari Firestore, dan ikut terhapus oleh `/deleteAccountData`. `firestore.rules` perlu di-deploy ulang.

## Fitur AI: Pembuat Promo (31 Des 2026)

### `POST /createPromo` *(Endpoint ke-13)*
Menulis satu caption untuk tiap persona dari ide yang sudah diuji di Ruang Uji.

**Body:** `testId` dari `/testIdea`, dan `channel` (`"whatsapp"` atau `"instagram"`, default `"whatsapp"`).

**Response `200`:**
```json
{
  "testId": "k3Jd8sLq0aZx",
  "channel": "whatsapp",
  "promos": [
    {
      "personaId": "per_1",
      "name": "Anak kos hemat",
      "caption": "Lagi rame-rame di kos? Beli 5 nasi kotak di Dapur Rina, gratis 1!",
      "reason": "Kelompok ini suka patungan dan porsi banyak.",
      "needsCheck": []
    }
  ],
  "warnings": [],
  "createdAt": "2026-12-31T12:00:00.000Z",
  "isReused": false
}
```
- Kelompok yang reaksinya `"leave"` tidak dibuatkan caption.
- `needsCheck` berisi angka atau janji di caption yang tidak ada di ide, misal `["20%", "ongkir"]`. Tandai caption itu dan minta user mengeceknya sebelum disalin. Pengecekan janjinya cuma untuk kata yang umum, seperti gratis, diskon, halal, dijamin, dan tepat waktu. Janji yang ditulis dengan kata lain bisa lolos, jadi user tetap perlu membaca captionnya.
- `needsCheck` juga berisi kata di caption yang menyinggung hal yang pernah dikeluhkan pembeli, misal `"kemasannya"` kalau ada keluhan kotak penyok. Pengecekannya dari kecocokan kata, jadi bisa ada yang lolos atau kelebihan menandai. Captionnya sendiri tidak diubah.
- Hasilnya tersimpan di dokumen ide yang sama (`users/{uid}/idea_tests/{testId}`, kolom `promos.whatsapp` atau `promos.instagram`) dan menimpa versi sebelumnya. Aplikasi ini tidak mengirim promonya, user yang menyalin sendiri.
- Nama usaha tidak dikirim ke Gemini. Server yang memasangnya ke caption.
- **Error:** `404 NOT_FOUND` kalau `testId` tidak ada. `400 FAILED_PRECONDITION` kalau hasil idenya `"stop"`, atau persona sudah dibuat ulang sejak ide diuji.

## Uji Nyata (31 Des 2026)

### `POST /compareRealSales` *(Endpoint ke-14)*
Membandingkan tebakan Ruang Uji dengan penjualan yang tercatat, setelah idenya benar-benar dijalankan. Tidak memakai AI.

**Body:** `testId` dari `/testIdea`, dan `startDate` (tanggal ide mulai dijalankan, `YYYY-MM-DD`).

**Response `200`:**
```json
{
  "testId": "k3Jd8sLq0aZx",
  "startDate": "2026-11-01",
  "outcome": "better",
  "scope": "menu",
  "before": { "from": "2026-10-04", "to": "2026-10-31", "salesCount": 140, "revenue": 1680000 },
  "after": { "from": "2026-11-01", "to": "2026-11-28", "salesCount": 133, "revenue": 1862000 },
  "predictedChange": -0.45,
  "salesChange": -0.05,
  "salesChangeRange": { "low": -0.2539, "high": 0.21 },
  "summary": "Jumlah penjualan turun 5%, sedangkan tebakannya turun 45%. Hasilnya lebih baik dari tebakan. Omzetnya naik 11%.",
  "nextCheckDate": null,
  "warnings": [],
  "createdAt": "2026-12-31T12:00:00.000Z"
}
```
- `outcome`: `"as_predicted"`, `"better"`, `"worse"`, `"unclear"` (datanya belum cukup untuk memastikan), atau `"not_enough_data"` (`salesChange` dan `salesChangeRange` bernilai `null`).
- Yang dibandingkan 1 sampai 4 minggu penuh sebelum dan sesudah `startDate`. Hari ini tidak ikut. `nextCheckDate` adalah tanggal saat datanya bertambah seminggu lagi, atau `null` kalau sudah 4 minggu. Boleh dipanggil berkali-kali, hasil terakhir menimpa yang lama.
- Yang dihitung cuma pemasukan yang sudah dikonfirmasi. **Satu transaksi dianggap satu pembelian**, jadi catatan total per hari dibalas `"not_enough_data"`.
- `scope`: `"menu"` kalau nama menunya cukup sering tertulis di catatan, selain itu `"all"`.
- `salesChangeRange` adalah rentang wajar, karena jumlah penjualan memang naik turun sendiri. Tampilkan bersama `salesChange`.
- Layar hasil perlu menulis bahwa hari libur, cuaca, dan promo lain juga bisa memengaruhi penjualan. Jadi ini **bukan bukti pasti**.
- Hasilnya tersimpan di kolom `realResult` pada dokumen ide yang sama.

**Pengaruhnya ke `/testIdea`:** maksimal 3 hasil terbaru yang jelas (`as_predicted`, `better`, atau `worse`) ikut dikirim ke AI untuk mengoreksi tebakan berikutnya. Jumlahnya ada di kolom baru `realResultsUsed`. Kalau lebih dari 0, tulis di layar bahwa tebakannya sudah dikoreksi dengan hasil asli, karena alasan dari AI belum tentu menyebutnya.

## Fitur AI: Penasihat Skor (1 Jan 2027)

### `POST /explainScore` *(Endpoint ke-15)*
Menjelaskan Skor Kesiapan Modal dan langkah untuk menaikkannya. **Skor dan poinnya dihitung server**, sedangkan AI menulis penjelasannya. Kalau belum ada transaksi, penjelasannya memakai teks bawaan tanpa memanggil AI. Butuh profil usaha. Kalau belum ada, dibalas `400 FAILED_PRECONDITION`.

**Body:** `{}` atau `{ "forceNew": true }`.

**Response `200`:**
```json
{
  "totalScore": 64,
  "categoryLabel": "Perlu Perbaikan",
  "nextCategory": { "label": "Siap Ajukan", "pointsNeeded": 11 },
  "potentialScore": 90,
  "summary": "Omzetmu sudah stabil. Yang paling menahan skormu adalah uang usaha yang masih tercampur.",
  "steps": [
    {
      "id": "separate_account",
      "title": "Pisahkan rekening usaha dan pribadi",
      "points": 8,
      "why": "Uang usaha yang tercampur uang pribadi susah dibuktikan ke bank.",
      "firstStep": "Buka satu rekening yang cuma dipakai untuk usaha."
    }
  ],
  "isReused": false
}
```
- Contoh di atas cuma menampilkan satu langkah. `steps` sudah urut dari yang sebaiknya dikerjakan dulu, dan kosong kalau tidak ada yang perlu diperbaiki.
- `points` adalah tambahan skor kalau langkah itu saja yang dilakukan, atau `null` kalau belum bisa dihitung. Jangan dijumlahkan di layar, karena beberapa langkah saling memengaruhi. Pakai `potentialScore`, yaitu skor kalau semua langkah yang ada poinnya sudah dilakukan.
- Kalau ada langkah `record_transactions` atau `set_loan_target`, sembunyikan `potentialScore`. Angkanya belum menghitung bagian yang datanya kosong, jadi terlihat terlalu kecil.
- `nextCategory` bernilai `null` kalau sudah "Siap Ajukan".
- Isi `id`: `record_transactions`, `separate_account`, `business_qris`, `business_license`, `identity_documents`, `tax_number`, `set_loan_target`, `lower_plafond`, `digital_sales`, `fill_missing_months`, `grow_sales`. Bisa dipakai untuk mengarahkan tombol, misal `set_loan_target` ke simulasi KUR dan `grow_sales` ke Ruang Uji.
- Kalau AI menyebut angka yang tidak ada di data atau menjanjikan pinjaman cair, kalimat itu diganti penjelasan bawaan dari server.
- Tulis di layar bahwa skor ini **perkiraan kesiapan, bukan persetujuan bank**. Profil baru diubah setelah langkahnya benar-benar dilakukan.
- Nama pemilik dan nama usaha tidak dikirim ke Gemini. Penjelasannya tersimpan 30 hari dan otomatis dibuat baru kalau datanya berubah.

## Fitur AI: Pencari Ide (1 Jan 2027)

### `POST /suggestIdeas` *(Endpoint ke-16)*
Mengusulkan 1 sampai 3 ide menu, harga, atau promo dari ulasan pembeli. Butuh persona dari `/buildPersonas`. Kalau belum ada, dibalas `400 FAILED_PRECONDITION`.

**Body:** `{}`, atau `{ "forceNew": true }` untuk tombol "Cari ide lain". 20 ide terakhir dari pencarian dan 20 ide terakhir di Ruang Uji tidak diusulkan lagi, termasuk yang intinya sama dengan kata berbeda. Karena itu hasilnya bisa kurang dari 3. Kalau tidak ada ide baru sama sekali, dibalas `400 FAILED_PRECONDITION` dengan pesan untuk ditampilkan, dan ide yang sedang tampil tetap tersimpan.

**Response `200`:**
```json
{
  "ideas": [
    {
      "idea": {
        "type": "promo",
        "description": "Paket 5 nasi kotak untuk patungan",
        "menuName": "Nasi kotak"
      },
      "reason": "Beberapa pembeli minta paket yang bisa dibagi bareng teman.",
      "evidence": [
        { "text": "Paket hemat berlima", "reviewIds": ["rev_1a", "rev_2b"], "isQuote": false },
        { "text": "porsinya pas buat rame-rame", "reviewIds": ["rev_3c"], "isQuote": true }
      ],
      "personas": [{ "personaId": "per_1", "name": "Anak kos hemat" }]
    }
  ],
  "personasCreatedAt": "2026-12-31T12:00:00.000Z",
  "createdAt": "2027-01-01T03:00:00.000Z",
  "isReused": false
}
```
- **`idea` bisa langsung dikirim ke `/testIdea`** untuk tombol "Uji ide ini". `menuName`, `currentPrice`, dan `newPrice` hanya ada kalau terisi.
- `evidence` selalu berisi minimal satu bukti dari ulasan asli. `isQuote: true` berarti kutipan persis, jadi boleh diberi tanda petik. `isQuote: false` berarti permintaan yang dirangkum AI dari beberapa ulasan.
- `personas` bisa kosong.
- Harga cuma muncul di `price_change`, dan `currentPrice` selalu angka yang pernah disebut pembeli. **Minta user memastikan harganya masih benar** sebelum diuji, karena bisa saja itu harga menu lain. Penjelasannya ditulis server, misal "Harga Nasi kotak turun dari Rp12.000 jadi Rp11.000". Saran perubahannya maksimal 25% (asumsi kami).
- Ini usulan untuk diuji, bukan jaminan laku.
- Hasilnya tersimpan di `users/{uid}/idea_suggestions/latest` (bisa dibaca langsung), dan dibuat baru kalau personanya dibuat ulang.

## Fitur AI: Cerita Bulan Ini (1 Jan 2027)

### `POST /summarizeMonth` *(Endpoint ke-17)*
Menceritakan kondisi uang usaha satu bulan untuk dashboard. **Angka dan sorotannya dihitung server**, sedangkan AI menulis `headline`, `story`, dan `nextStep`.

**Body:** `{}`, `{ "monthKey": "2026-11" }`, atau ditambah `"forceNew": true`. Tanpa `monthKey`, yang dipakai bulan ini, atau bulan lalu kalau masih tanggal 1 sampai 7. Kalau bulan itu kosong, dipakai bulan terakhir yang ada transaksinya. Kalau belum ada transaksi yang sudah dicek, dibalas `400 FAILED_PRECONDITION`.

**Response `200`:**
```json
{
  "monthKey": "2026-11",
  "isPartial": false,
  "isEarly": false,
  "period": { "from": "2026-11-01", "to": "2026-11-30" },
  "comparedTo": { "from": "2026-10-01", "to": "2026-10-31" },
  "current": { "income": 6600000, "expense": 3000000, "netProfit": 3600000, "txCount": 7 },
  "previous": { "income": 6000000, "expense": 2000000, "netProfit": 4000000, "txCount": 7 },
  "expenseCategories": [{ "category": "Bahan baku", "amount": 3000000, "change": 0.5 }],
  "highlights": [
    { "id": "expense_faster", "tone": "warning", "text": "Pengeluaran naik 50%, sedangkan pemasukan naik 10% dari bulan sebelumnya." }
  ],
  "headline": "Omzet naik, tapi belanja naik lebih cepat",
  "story": "Pemasukanmu Rp6.600.000, naik 10%. Tapi pengeluaran naik 50%, terutama bahan baku.",
  "nextStep": "Cek lagi harga bahan baku yang paling sering kamu beli.",
  "isReused": false
}
```
- Kalau `isPartial: true`, bulannya belum selesai dan pembandingnya tanggal yang sama di bulan sebelumnya. Tampilkan "sampai tanggal" dari `period.to`.
- `comparedTo` dan `previous` bernilai `null` kalau bulan sebelumnya kosong. `change` juga `null` kalau kategorinya tidak ada di bulan sebelumnya.
- `tone`: `"good"`, `"warning"`, atau `"info"`, untuk warna. Contoh di atas cuma menampilkan satu sorotan. `highlights` bisa kosong.
- Kalau `isEarly: true`, bulannya baru berjalan paling lama 7 hari. Jangan tampilkan persen naik turunnya.
- Isi `id`: `few_records`, `early_month`, `loss`, `back_to_profit`, `income_down`, `expense_faster`, `category_up`, `income_up`, `pending`. `pending` bisa diarahkan ke halaman cek transaksi.
- Batas perubahan yang disorot (10% untuk total, 30% untuk satu kategori) dan minimal 5 transaksi adalah asumsi kami.
- Kalau AI menyebut angka yang tidak ada di data, kalimat itu diganti kalimat bawaan dari server.
- Yang dikirim ke Gemini cuma total, nama kategori, dan jenis usaha. Isi catatan transaksi tidak dikirim.

## Fitur AI: Tanya Persona (1 Jan 2027)

### `POST /askPersona` *(Endpoint ke-18)*
Pemilik usaha bertanya ke satu persona, dan AI menjawab sebagai kelompok pembeli itu dari ulasannya. Tiap pertanyaan berdiri sendiri, jadi jawaban sebelumnya tidak diingat.

**Body:** `personaId` dari `/buildPersonas`, `question` (3 sampai 300 huruf), dan opsional `forceNew`. Dibalas `400 FAILED_PRECONDITION` kalau belum ada persona, dan `404 NOT_FOUND` kalau `personaId` tidak ada.

**Response `200`:**
```json
{
  "personaId": "per_1",
  "name": "Anak kos hemat",
  "question": "Kenapa jarang pesan lagi?",
  "answer": "Rasanya enak, tapi porsinya kurang buat aku.",
  "basis": "reviews",
  "quotes": [{ "reviewId": "rev_9f2c1a7b03de4512", "text": "porsinya kurang" }],
  "isReused": false
}
```
- `basis`: `"reviews"` kalau ada kutipan asli yang mendukung, `"guess"` kalau cuma tebakan (beri label "tebakan" di layar), atau `"unknown"` kalau ulasannya tidak membahas itu.
- Pertanyaan pengandaian seperti "kalau harganya naik gimana?" selalu `"guess"`, dan `quotes` tetap bisa terisi.
- **Tulis di layar bahwa ini AI yang meniru pembeli, bukan pembeli asli.**
- Untuk pertanyaan soal perubahan harga atau promo, arahkan ke Ruang Uji, karena di sana risikonya dihitung.
- `/buildPersonas` sekarang juga menyimpan `reviewIds` di tiap persona. Persona lama tetap bisa ditanya, tapi cuma memakai kutipannya. Buat ulang persona supaya semua ulasannya dipakai.
- Saran tombol pertanyaan cepat: "Apa yang bikin kamu balik lagi?", "Apa yang paling bikin kesal?", "Menu apa yang kamu tunggu?"
