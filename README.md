# JejakModal Backend

API untuk JejakModal: mencatat transaksi UMKM, menghitung skor kesiapan modal, dan menguji ide usaha ke persona pembeli dari ulasan asli.

- Format request dan response: [API_CONTRACT.md](API_CONTRACT.md)
- Cara menjalankan di laptop: [CARA_JALAN_LOKAL.md](CARA_JALAN_LOKAL.md)

## Isi `functions/src`

| Lokasi | Isinya |
|---|---|
| `app.ts` | Merakit server Express |
| `routes/profile.ts` | Profil usaha dan hapus data akun |
| `routes/transactions.ts` | Baca nota, chat WA, dan QRIS, lalu simpan dan ubah transaksi |
| `routes/finance.ts` | Dashboard, skor, dan simulasi KUR |
| `routes/customers.ts` | Ulasan, persona, Ruang Uji, pembuat promo, dan Uji Nyata |
| `routes/landing.ts` | Isi landing page, tanpa login |
| `services/` | Perhitungan uang dan skor, tanpa akses database |
| `services/ai/` | Semua yang memakai Gemini |
| `store.ts` | Baca dan tulis Firestore yang dipakai banyak endpoint |
| `middleware.ts`, `errors.ts` | Cek login, validasi input, dan format error |
| `validators.ts`, `types.ts` | Aturan input dan bentuk data |

Endpoint baru ditulis di `routes/`, aturan inputnya di `validators.ts`, dan perhitungannya di `services/`.

## Tes

Dari folder `functions`: `npm test`, atau `npm run test:emulator` supaya tes yang butuh Firebase ikut jalan.
