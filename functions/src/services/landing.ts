import { LandingData, LandingScoreFactor } from "../types";
import { getCategoryLabel, MAX_SCORE } from "./scoring";

// Angka contoh yang dikarang, bukan skor pengguna mana pun.
const EXAMPLE_FACTORS: LandingScoreFactor[] = [
  { key: "stability", label: "Stabilitas Omzet", score: 17, maxScore: MAX_SCORE.stability },
  { key: "trend", label: "Tren Usaha", score: 12, maxScore: MAX_SCORE.trend },
  { key: "digitalTrail", label: "Jejak Transaksi", score: 13, maxScore: MAX_SCORE.digitalTrail },
  { key: "separation", label: "Pemisahan Keuangan", score: 11, maxScore: MAX_SCORE.separation },
  { key: "legality", label: "Dokumen Usaha", score: 10, maxScore: MAX_SCORE.legality },
  { key: "repayment", label: "Kemampuan Bayar", score: 16, maxScore: MAX_SCORE.repayment },
];
const EXAMPLE_TOTAL = EXAMPLE_FACTORS.reduce((sum, f) => sum + f.score, 0);

/** Teks landing page. Kalau ada yang diubah, perbarui juga `updatedAt`. */
export const LANDING_DATA: LandingData = {
  brandName: "JejakModal",
  tagline: "Rapikan catatan usaha. Pahami kesiapan modal.",
  hero: {
    subtitle:
      "Bukti transaksi sering tersimpan di banyak tempat? JejakModal membantu UMKM mengumpulkan bukti, menyusun catatan keuangan, dan memahami kondisi usaha dalam satu platform.",
    primaryCtaLabel: "Mulai Sekarang",
    secondaryCtaLabel: "Lihat AI membaca nota",
    stallSignText: "JejakModal",
    floatingBadges: [
      "Modal usaha yang kuat berawal dari data yang terverifikasi.",
      "Persiapan modal dimulai dari catatan usaha yang rapi.",
    ],
  },
  problems: [
    {
      title: "Catatan belum konsisten",
      description:
        "Pemasukan dan pengeluaran sulit dilihat jika pencatatan dilakukan sesekali.",
    },
    {
      title: "Bukti Transaksi Tersebar",
      description:
        "Nota fisik, chat pesanan, dan mutasi pembayaran tersimpan terpisah.",
    },
    {
      title: "Sulit membaca kondisi usaha",
      description:
        "Tanpa rangkuman yang jelas, perkembangan usaha dan kemampuan membayar sulit diperkirakan.",
    },
  ],
  pillars: [
    {
      step: 1,
      title: "Kumpulkan",
      description:
        "Satukan bukti transaksi dari nota, file pesanan, dan mutasi pembayaran.",
    },
    {
      step: 2,
      title: "Rapikan",
      description:
        "Bantu baca informasi transaksi dan susun ke dalam catatan yang mudah ditinjau.",
    },
    {
      step: 3,
      title: "Pahami",
      description:
        "Lihat rangkuman usaha dan langkah yang bisa disiapkan berikutnya.",
    },
  ],
  steps: [
    {
      step: 1,
      title: "Kumpulkan bukti",
      description:
        "Unggah foto nota, file ekspor chat pesanan, atau mutasi pembayaran yang didukung.",
    },
    {
      step: 2,
      title: "Tinjau transaksi",
      description:
        "Periksa hasil pembacaan data. Edit atau konfirmasi informasi yang belum tepat.",
    },
    {
      step: 3,
      title: "Lihat laporan",
      description:
        "Pantau ringkasan keuangan dan perkembangan omzet berdasarkan transaksi terkonfirmasi.",
    },
    {
      step: 4,
      title: "Pahami kesiapan",
      description:
        "Pelajari indikator kesiapan modal dan rekomendasi perbaikan yang relevan.",
    },
  ],
  featuredHighlight: {
    title: "Pengumpulan Bukti Transaksi",
    description: "Simpan berbagai bukti transaksi usaha dalam satu alur yang lebih terorganisir.",
  },
  highlights: [
    {
      title: "Pencatatan Berbantuan AI",
      description:
        "Informasi tanggal, nominal, dan jenis transaksi dapat dibaca secara otomatis untuk membantu proses pencatatan. Hasilnya tetap perlu ditinjau pengguna.",
    },
    {
      title: "Laporan Usaha",
      description:
        "Lihat buku kas, ringkasan laba-rugi sederhana, dan tren omzet berdasarkan data yang tersedia.",
    },
    {
      title: "Skor Kesiapan Modal",
      description:
        "Pahami beberapa indikator kondisi usaha melalui skor yang disertai alasan dan penjelasan.",
    },
    {
      title: "Persiapan Pengajuan KUR",
      description:
        "Siapkan ringkasan usaha, checklist dokumen, dan simulasi cicilan sebagai bahan pertimbangan.",
    },
    {
      title: "Suara Pembeli",
      description:
        "AI mengelompokkan pembeli dari ulasan mereka sendiri, lalu kamu bisa bertanya ke tiap kelompok.",
    },
    {
      title: "Ruang Uji",
      description:
        "Coba ide harga, menu, atau promo ke kelompok pembeli buatan AI sebelum benar-benar dijalankan.",
    },
  ],
  faqs: [
    {
      question: "Apakah JejakModal merupakan aplikasi pinjaman?",
      answer:
        "Bukan. JejakModal membantu merapikan catatan usaha dan menyiapkan bahan pengajuan. Pengajuan dan keputusan pinjaman tetap di bank.",
    },
    {
      question: "Apakah semua transaksi langsung tercatat otomatis?",
      answer:
        "Tidak. AI membaca bukti yang kamu unggah, lalu kamu mengecek dan menyimpannya. Transaksi yang meragukan atau mirip dengan yang sudah ada ditahan sampai kamu konfirmasi.",
    },
    {
      question: "Apakah Skor Kesiapan Modal menjamin pengajuan KUR disetujui?",
      answer:
        "Tidak. Skor ini perkiraan kesiapan dari data yang kamu catat, bukan penilaian resmi bank.",
    },
    {
      question: "Apakah saya bisa mengoreksi data transaksi?",
      answer:
        "Bisa. Betulkan sebelum disimpan, atau buka halaman Transaksi untuk mengubah dan menghapusnya kapan saja.",
    },
    {
      question: "Data apa saja yang bisa digunakan?",
      answer:
        "Foto nota, ekspor chat WhatsApp (.txt), screenshot atau CSV mutasi QRIS dan bank, serta catatan yang kamu ketik sendiri.",
    },
  ],
  disclaimer: "Skor dan simulasi JejakModal bersifat estimasi, bukan penilaian resmi atau jaminan persetujuan kredit.",
  scorePreview: {
    totalScore: EXAMPLE_TOTAL,
    categoryLabel: getCategoryLabel(EXAMPLE_TOTAL),
    isLiveDemoSnapshot: false,
    targetPlafond: null,
    targetTenorMonths: null,
    factors: EXAMPLE_FACTORS,
  },
  endpoints: {
    health: "/health",
    dashboard: "/getDashboardSummary",
    simulateKur: "/simulateKur",
    deleteAccountData: "/deleteAccountData",
  },
  updatedAt: "2027-01-02T00:00:00.000Z",
};
