# Menjalankan server di laptop

Server dan database jalan di laptop sendiri lewat emulator Firebase, jadi tidak butuh kunci Firebase dan tidak menyentuh data asli.

**Yang perlu terpasang:** Node.js 24 dan Java 21 atau lebih baru. Kalau ada Android Studio, Java bawaannya dipakai otomatis.

1. Buat file `functions/.env.local` (otomatis diabaikan git):

   ```
   GEMINI_API_KEY=
   DEMO_EMAIL=
   DEMO_PASSWORD=
   ```

2. Jalankan:

   ```
   cd functions
   npm install
   npm run lokal
   ```

   Di PowerShell, kalau `npm` ditolak, pakai `npm.cmd`.

3. API ada di `http://localhost:3001`, isi database bisa dilihat di `http://localhost:4000`. Matikan dengan Ctrl+C.

Data di emulator kosong lagi tiap server dimatikan. Kalau `DEMO_EMAIL` dan `DEMO_PASSWORD` diisi, akun demo Bu Rina dibuat ulang setiap server dinyalakan.

Untuk frontend: arahkan base URL API ke `http://localhost:3001` dan Firebase Auth ke emulator dengan `connectAuthEmulator(auth, "http://localhost:9099")`.
