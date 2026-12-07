# Audit Repo & Daftar Gap PRD — EMURA APP (Tahap 1)

## 1. Hasil Audit Struktur Awal
- **Kondisi awal workspace**: Starter Vite + React 19 + TypeScript + Tailwind CSS v4 kosong (`src/App.tsx` hanya `<div></div>`), tanpa kode Apps Script/Express lama.
- **Tidak ada migrasi kode Apps Script**: `google.script.run`, Script Properties, dan `AUTH_PEPPER_V23` tidak dimasukkan sesuai PRD §1 dan §9.
- **Arsitektur Target**: Frontend SPA Vite/React (`dist`), API serverless via `netlify/functions/`, database & identitas via Supabase Auth + PostgreSQL + RLS.

## 2. Status Implementasi Tahap 1 vs Daftar Gap FR-ID

| Modul / FR-ID | Status Tahap 1 | Fitur Aktif (Tahap 1) | Belum Aktif (Menunggu Tahap 2–7) |
| --- | --- | --- | --- |
| Akses & Pengaturan (FR-701..705) | **Fondasi & Preview** | Halaman Login, Reset Password UI, Mode Demo 5 Peran (MASTER, OWNER, ADMIN, KEUANGAN, KASIR), Guard Rute RBAC, Matriks Izin, Skema SQL + RLS | Undangan user nyata via Supabase Auth Admin API, 2FA, eksekusi Backup/Restore staging |
| Master Data & Pembukaan (FR-100..105) | **Preview Aman** | Daftar Master Barang, Deposit, KAS, Kategori, Brand, Supplier, Satuan, Biaya, Preview Normalisasi Impor (`PRD`, `VCR`, `AXIS`) | Simpan/Edit/Soft-Delete ke PostgreSQL, Idempotent Impor Excel/CSV cutover (Tahap 2) |
| Penjualan POS (FR-200..207) | **Preview Aman** | Pencarian SKU/Barcode, Keranjang Multi-item, Kalkulator Pembayaran Campuran (Cash+QRIS+Transfer & Kembalian), Mode Belum Dibayar | RPC PostgreSQL Checkout Atomik, `idempotency_key`, Void/Reversal nota, Cetak Struk (Tahap 3) |
| Pembelian & AP (FR-300..305) | **Preview Aman** | Form Pembelian Barang 1 Supplier Multi-item, Simulasi Top Up Deposit + Biaya Bank | Posting faktur pembelian, pelunasan utang supplier, HPP moving weighted average (Tahap 4) |
| Akuntansi & Kas (FR-400..406) | **Preview Aman** | Simulasi Mutasi Internal KAS/Deposit, Biaya Usaha, Modal/Prive, Pratinjau Jurnal GL Double-Entry | Posting jurnal GL atomik `debit=credit`, tutup kas shift (Tahap 5) |
| Pelanggan & Loyalitas (FR-500..505) | **Preview Aman** | Tabel Pelanggan, Peringkat Pembayar vs Omzet Invoice terpisah, Pratinjau Ledger Poin | Earning poin otomatis saat uang diterima, penukaran reward (Tahap 6) |
| Dashboard & Laporan (FR-600..607) | **Preview Aktif (Data Demo)** | Dashboard KPI + Doughnut SVG Saldo vs Fisik, Filter Periode, Stok & Barang Terlaris 10/halaman (`10+10+3`), Laporan Kasir Harian (tanpa HPP/Laba), Laba Rugi (terblokir untuk KASIR) | Agregasi SQL terindeks live, Ekspor CSV/XLSX/Google Sheets satu arah (Tahap 6) |

## 3. Keputusan Terbuka & Langkah Tahap 2
1. Hubungkan variabel `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` pada environment staging Netlify.
2. Jalankan migrasi SQL `0001_stage1_auth_rls_core.sql` dan `0002_stage1_rls_negative_tests.sql` di Supabase Staging.
3. Konfirmasi Owner atas keputusan terbuka PRD §12: metode HPP final (`Moving Weighted Average` vs `FIFO`), aturan pembulatan poin loyalitas, dan daftar toko/kasir awal.
4. Lanjut ke **Tahap 2**: CRUD Master Data terautentikasi & Impor Saldo/Stok Pembukaan idempoten.
