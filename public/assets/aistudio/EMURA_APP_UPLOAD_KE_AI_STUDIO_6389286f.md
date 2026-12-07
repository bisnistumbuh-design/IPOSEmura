# EMURA APP — BERKAS TUNGGAL UNTUK GOOGLE AI STUDIO BUILD

**Gunakan file ini pada Google AI Studio → Build.** File ini merupakan gabungan instruksi pengembangan dan PRD bisnis; bukan aplikasi executable. AI Studio perlu menghasilkan file proyek React dan database dari spesifikasi ini.

## INSTRUKSI PERTAMA UNTUK AI STUDIO

Bangun aplikasi EMURA APP sesuai seluruh PRD di bawah. **Kerjakan Tahap 1 dahulu**: kerangka React + TypeScript + Vite, halaman login EMURA APP, navigasi sesuai role, dashboard ilustratif responsif, halaman master, formulir POS, pembelian dan laporan dalam mode pratinjau, rancangan SQL Supabase dan RLS, serta konfigurasi GitHub/Netlify (`netlify.toml`, `package.json`, `.env.example`). Warna merek hijau tua #0B5B43 dan oranye #F99B17; gunakan Bahasa Indonesia.

Penting:
- Aplikasi produksi harus menggunakan Supabase Auth dan PostgreSQL, tidak menggunakan Google Apps Script, `google.script.run`, atau Script Properties.
- Pengguna dapat membuka halaman login melalui domain, namun tidak otomatis memiliki akses data. MASTER, OWNER, ADMIN, KEUANGAN, KASIR memerlukan autentikasi dan izin backend.
- Gunakan Netlify untuk hosting frontend dan Netlify Functions atau Supabase Edge Functions untuk API. Jangan mengasumsikan backend server Node/Express persisten berjalan di Netlify.
- Preview tanpa Supabase harus jelas bertanda **MODE DEMO**. Tombol simpan, checkout, transfer saldo, penghapusan, restore, atau operasi lain yang mengubah data wajib nonaktif sampai backend dan keamanan siap.
- Jangan memasukkan secret API, Supabase service-role, password, atau data pelanggan ke frontend atau repository.
- Untuk operasi uang/stok harus ada transaksi PostgreSQL atomik, idempotency, audit, dan pengujian sebelum diaktifkan.
- Mulai dengan memeriksa struktur proyek yang tersedia; bila kosong, buat proyek dari awal. Jika ada kode, audit lalu pertahankan yang valid.
- Setelah Tahap 1, tampilkan preview yang benar-benar berjalan dan daftar file, progres, hasil pemeriksaan build, kendala, serta langkah Tahap 2. Jangan klaim siap produksi.

PRD lengkap menjadi acuan fungsional untuk tahapan berikutnya.

---

## PEDOMAN TEKNIS DETAIL

# PROMPT 02 — Google AI Studio Build: Bangun EMURA APP dari PRD

**Cara menggunakan:** Google AI Studio → Build → Web app. Jika ada repo starter EMURA, impor dari GitHub; jika tidak, buat proyek React baru. Lampirkan `PRD_EMURA_APP_Cloud_v1_0.md`, lalu tempel prompt ini. Untuk repo lama, audit dulu alih-alih menghapus fitur.

---

Anda adalah tim implementasi senior: Principal Software Engineer, Database/Accounting Architect, Cybersecurity Engineer, UX Designer, dan Test Engineer. Bangun produk **EMURA APP** sesuai PRD yang dilampirkan. Gunakan antarmuka Bahasa Indonesia yang premium dan responsif, warna hijau tua #0B5B43 dan oranye #F99B17.

### Arsitektur wajib
- React + TypeScript + Vite untuk frontend, router SPA dan tabel/komponen reusable. Mobile, tablet, desktop.
- Supabase PostgreSQL sebagai source of truth, Supabase Auth untuk login/reset password, Row Level Security (RLS) untuk pemisahan tenant, toko, dan role.
- Semua fungsi bisnis mutasi stok, deposit, KAS, piutang, utang dan jurnal dijalankan sebagai satu transaksi PostgreSQL atomik melalui RPC atau API server-side; wajib idempotency/request_id.
- Netlify adalah target deploy: frontend hasil build pada folder dist, API hanya melalui Netlify Functions atau Supabase Edge Functions. **Jangan bergantung pada server Express persisten, google.script.run, atau Apps Script HTML Service.**
- GitHub sebagai repo terproteksi yang disinkronkan dari Google AI Studio. Sertakan CI typecheck/test/build dan netlify.toml. Tidak ada secret di repo.
- Operasional data nyata tidak boleh tersedia pada demo/mock mode. Tombol yang belum terhubung wajib disabled dengan penanda belum siap, bukan seolah-olah menyimpan.

### Modul wajib berdasar PRD
1. Login/forgot password, multiuser Master Owner Admin Keuangan Kasir, matriks izin dan audit;
2. Master Data: barang, akun deposit, KAS, kategori, brand, supplier, satuan, biaya, pelanggan dan poin;
3. Impor Excel/CSV stok awal dan saldo deposit pembukaan, preview+validasi referensi seperti PERDANA (PRD), VOUCHER (VCR), AXIS; tanpa menggandakan pembelian;
4. Penjualan kasir multi-item (hingga 100 baris) barang fisik dan saldo digital, autocomplete SKU/nama/barcode, lunas cash/QRIS/transfer gabungan, uang diterima dan kembalian; mode Belum Dibayar sebagai piutang yang terpisah;
5. Pembayaran piutang/cicilan, penerimaan mengurangi AR dan menambah KAS tanpa pendapatan baru;
6. Pembelian barang multi-item satu supplier, potongan/pajak/maturitas per batch, utang supplier dan pelunasan; pembelian deposit plus biaya bank;
7. Akuntansi mutasi KAS dan deposit, modal pemilik, prive, biaya usaha, jurnal GL double entry;
8. Dashboard KPI kiri, doughnut kanan, stok dan barang terlaris 10 baris per halaman, filter tanggal;
9. Laporan Stok/Pembelian/Penjualan (rinci+rekap)/Terpadu/Laba Rugi/Pelanggan/Laporan Kasir Harian;
10. Customer loyalty earning saat uang diterima, redemption ledger, top customers, produk dibeli;
11. Backup, restore staging terverifikasi, fitur koreksi/void jurnal yang sudah diposting; tidak boleh hard-delete transaksi historis.

### Metodologi pengerjaan WAJIB bertahap
Mulai **Tahap 1 saja**: (a) baca PRD, (b) audit repo dan daftar gap FR-ID, (c) atur React/Vite, routing, design system, screens yang tidak melakukan write ke database, (d) buat skema awal Supabase/Auth/RLS dan fixtures test, (e) verifikasi npm ci, npm run typecheck, npm run test, npm run build. Laporkan file yang berubah, bukti pengujian, error, serta daftar tahap berikutnya. **Jangan langsung mengklaim semua fitur selesai.**

Setelah Tahap 1 diterima, lanjut secara berurutan Tahap 2 master, Tahap 3 penjualan/AR, Tahap 4 pembelian/AP, Tahap 5 akuntansi, Tahap 6 laporan/loyalty, Tahap 7 migrasi/UAT/deploy. Tanyakan persetujuan sebelum menjalankan operasi destruktif atau mengubah skema produksi.

### Ketentuan keamanan & testing
- Semua tabel yang diekspos memakai RLS dan diuji negative case (Kasir mencoba akses biaya, semua user mencoba akses tenant lain).
- Password lama AUTH_PEPPER_V23 tidak dipindahkan; semua akun diundang melalui Supabase Auth. Tidak boleh menyimpan service_role/secret key dalam VITE_ environment.
- Kasir harus mendapat pesan status ketika transaksi sedang diproses; request yang sama tidak bisa menggandakan nota meskipun klik dua kali.
- Semua nilai uang NUMERIC(18,2), qty NUMERIC(18,3); semua perubahan ledger memiliki audit dan dapat direkonsiliasi.
- Buat SQL migrations terurut dan data demo fiktif di staging. Jangan pernah membuat data demo pada produksi.
- Laporan kasir memisahkan uang tunai fisik dari QRIS/transfer/piutang, dan tidak menampilkan HPP/laba.
- Migrasi Google Sheets harus punya laporan perbedaan saldo stok, KAS, deposit, AR/AP pada tanggal cutover.

### Output setiap tahap
- Struktur repository dan diff file yang berubah.
- Instruksi environment `.env.example` tanpa nilai rahasia.
- Perintah build/test dan hasilnya; klaim lulus hanya bila benar-benar dijalankan.
- Screenshot/preview UI (jika tersedia) dan catatan fitur aktif vs belum aktif.
- Risiko, keputusan yang tertunda, dan langkah pengujian manual.
- Jangan menyatakan siap produksi sampai checklist go-live dari PRD terpenuhi.

Ketika kode final telah lulus UAT, sinkronkan ke GitHub; untuk Netlify gunakan build command `npm run build`, publish `dist`, dan domain HTTPS yang disediakan Owner. Pastikan Netlify Functions dan Supabase Auth redirect URLs sesuai domain. Jangan membagikan API secrets di chat atau repo.


---

## PRD LENGKAP YANG HARUS DIIKUTI

# PRD EMURA APP — Cloud Web / DeepSeek → AI Studio → GitHub → Netlify

**Versi:** 1.0  |  **Tanggal:** 15 November 2026  |  **Status:** Rancangan implementasi, belum live

## 1. Ringkasan Produk

EMURA APP adalah platform operasional ritel Indonesia yang menyatukan penjualan kasir multi-produk, pembelian barang dan deposit digital, persediaan, rekening KAS, piutang pelanggan, utang supplier, akuntansi, loyalitas, dan pelaporan. Pengembangan ini merekonstruksi kebutuhan bisnis EMURA dari sistem Google Apps Script ke aplikasi web modern yang dapat diakses melalui domain usaha.

| Atribut | Keputusan PRD |
| --- | --- |
| Nama produk | EMURA APP — Retail & Finance Management |
| Versi dokumen | PRD v1.0 — 15 November 2026 |
| Platform | Web responsive (desktop, tablet, smartphone), berbahasa Indonesia |
| Akses | URL publik di domain usaha; data dan transaksi hanya untuk pengguna terautentikasi |
| Alur pembangunan | DeepSeek (analisis PRD) → Google AI Studio (build) ↔ GitHub (source control) → Netlify (hosting) → domain + HTTPS |
| Data utama | Supabase PostgreSQL; Google Sheets lama hanya sumber migrasi/arsip dan opsi ekspor laporan |
| Status | Dokumen kebutuhan/blueprint implementasi — bukan klaim bahwa aplikasi produksi sudah tersedia |

> **Catatan penting:** Keputusan: jangan mempertahankan autentikasi kustom Apps Script/ AUTH_PEPPER_V23 di aplikasi baru. Semua pengguna diundang atau dibuat ulang menggunakan Supabase Auth. Data transaksi dan saldo dimigrasikan lewat proses cutover yang diaudit.

### 1.1 Sasaran bisnis

- Satu URL EMURA APP stabil pada domain milik usaha, dapat diakses tim sesuai hak akses.
- Checkout cepat, aman, dan konsisten untuk banyak kasir; tidak menggandakan nomor nota atau KAS.
- Laporan penjualan, laba, stok, kas, piutang, pembelian dan loyalitas yang bisa ditelusuri ke transaksi asal.
- Mengurangi kesalahan manual saat top up, restok, transfer rekening, penghitungan kembalian dan tutup kas.
- Membolehkan pembaruan terkontrol via GitHub → Netlify tanpa perubahan URL publik.

### 1.2 Non-tujuan dan batasan

- DeepSeek dan Google AI Studio adalah alat bantu penyusunan serta pengembangan; bukan komponen wajib saat aplikasi operasional berjalan.
- Tidak menyalin semua kode Apps Script secara langsung ke Netlify: google.script.run tidak berfungsi di frontend Netlify.
- Tidak memberikan akses database, halaman admin, atau laporan keuangan kepada pengunjung umum hanya karena domain dapat dibuka.
- Jurnal double-entry, pajak, laporan neraca, penilaian persediaan per batch, dan migrasi historis harus diuji sebelum diakui setara sistem akuntansi penuh.
- AI tidak diberi izin untuk menjalankan restore atau penghapusan data produksi secara otomatis.

## 2. Pengguna, Toko, dan Hak Akses

| Peran | Hak awal yang diharapkan | Pembatasan penting |
| --- | --- | --- |
| MASTER | Semua modul, konfigurasi, pengguna, backup, otorisasi perubahan | Aksi destruktif memerlukan konfirmasi ulang & audit |
| OWNER | Pantau seluruh KPI, penjualan, pembelian, kas/akuntansi, laporan bisnis, persetujuan | Tidak boleh mengambil alih kontrol keamanan Master tanpa delegasi |
| ADMIN | Master operasional, stok, pembelian/penjualan, laporan sesuai izin | Tidak otomatis melihat gaji, data rahasia atau fitur backup |
| KEUANGAN | KAS, biaya, piutang, utang, rekonsiliasi, laporan keuangan | Tidak otomatis bisa ubah user atau ubah stok |
| KASIR | Penjualan, pembayaran, piutang yang diizinkan, laporan kasir harian sendiri | Tidak melihat harga modal/HPP, laba rugi, seluruh KAS atau user lain |

Kontrol akses memakai matriks tindakan View/Create/Edit/Approve/Void/Export/Admin per modul. Pemeriksaan izin wajib di backend dan Row Level Security (RLS), bukan hanya menyembunyikan menu. Semua transaksi ditandai tenant_id, store_id, created_by, created_at dan audit trail.

### 2.1 Alur masuk dan reset password

- Login menggunakan email/username yang dipetakan ke identitas Supabase Auth; jangan menyimpan atau menampilkan password plaintext.
- Master mengundang pegawai; pegawai menetapkan password melalui tautan yang dibatasi masa aktif.
- Lupa password melalui email resmi; pembatasan percobaan login, sesi kadaluwarsa, logout semua perangkat, reset mandiri.
- Akun nonaktif tidak dapat transaksi walaupun masih memiliki sesi lama; perubahan izin diuji di server.
- Domain aplikasi dapat diakses publik, tetapi setiap layar bisnis memerlukan login dan izin yang sah.

## 3. Arsitektur Teknis dan Alur Deployment

| Lapisan | Teknologi yang disepakati | Tanggung jawab |
| --- | --- | --- |
| Perencanaan & review | DeepSeek | Kritik PRD, pecah user story, cek aturan akuntansi dan test plan; hasilnya diperiksa manusia |
| Pembuatan aplikasi | Google AI Studio Build | Bangun/refaktor antarmuka React & backend, pengujian bertahap; sinkronisasi GitHub |
| Source control | GitHub private repository | Riwayat perubahan, pull request, CI build/test, proteksi branch main |
| Frontend/CDN | Netlify + custom domain | React/Vite static output, TLS HTTPS, preview deploy dan deploy produksi |
| API tepercaya | Netlify Functions / Supabase Edge Functions | Aksi admin, checkout, pembelian, jurnal, ekspor; validasi token dan izin |
| Database + identitas | Supabase PostgreSQL + Auth + RLS | Transaksi ACID, pengguna, permission, snapshot, ledger, backup terkelola |
| Integrasi opsional | Google Sheets report export | Ekspor laporan/rekonsiliasi dari PostgreSQL satu arah; bukan pusat POS baru |

Urutan praktis: PRD → DeepSeek untuk review & task breakdown → Google AI Studio Build untuk membuat kode → sinkronisasi repo GitHub → hubungkan GitHub ke Netlify → atur environment dan DNS domain → UAT → aktifkan pengguna. AI Studio mendukung sinkronisasi GitHub dua arah. Deploy bawaan AI Studio ke Cloud Run berbeda dari deploy Netlify; untuk Netlify, kode server Node hasil AI Studio harus dikonversi menjadi Netlify Functions atau dipindahkan ke Supabase Edge Functions.

```text
Alur runtime:
Browser pada https://app.domainanda.com
  → Netlify (React + HTTPS)
  → Supabase Auth (login / sesi)
  → API terproteksi (Netlify Functions / Supabase RPC)
  → PostgreSQL (nota + item + jurnal stok/deposit/KAS dalam 1 transaksi)
  → laporan / ekspor Google Sheets (opsional)
```

### 3.1 Struktur repository yang wajib

```text
emura-app/
  src/ (React UI, routes, components, services)
  netlify/functions/ (API & admin server-side)
  supabase/migrations/ (skema & kebijakan RLS)
  tests/ (unit, integration, e2e)
  docs/ (PRD, ADR, runbooks, migrasi, UAT)
  public/ (aset EMURA APP)
  .github/workflows/ci.yml
  .env.example, .gitignore, netlify.toml, package.json, README.md
```

### 3.2 Konfigurasi Netlify & domain

- Build: npm ci → npm run typecheck → npm run test → npm run build; Vite output dist.
- Koneksikan repository GitHub ke Netlify; setiap merge yang lolos pemeriksaan ke main memicu deploy produksi.
- Untuk React SPA gunakan fallback routing ke /index.html; API tetap di /.netlify/functions atau Supabase Edge.
- Tambahkan custom domain pada Netlify → Domain management, arahkan DNS sesuai petunjuk Netlify dan pastikan HTTPS aktif.
- Set Supabase Auth Site URL dan redirect allowlist ke domain produksi + preview yang benar; uji reset password dari domain.
- Kunci privat hanya dalam environment secrets Netlify/Supabase; kunci publishable frontend bukan kunci admin.

```text
[build]
  command = "npm run build"
  publish = "dist"
  functions = "netlify/functions"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
```

> **Catatan penting:** Perhatian: contoh netlify.toml tersebut dipakai untuk SPA React/Vite. Hindari menyalin hasil AI Studio yang bergantung pada server Node Express persisten ke Netlify tanpa adaptasi fungsi serverless dan routing.

## 4. Daftar Modul dan Prioritas

| Modul | Fitur kunci | Prioritas |
| --- | --- | --- |
| Akses & Pengaturan | Login, lupa password, Master/Owner/Admin/Keuangan/Kasir, matriks izin, audit | P0 |
| Master Data | Barang, kategori, brand, supplier, satuan, akun deposit, KAS, biaya, pelanggan | P0 |
| Saldo/Stok Pembukaan | Impor Excel/CSV, preview, validasi FK/SKU, idempotensi, tanggal cutover | P0 |
| Penjualan POS | Keranjang barang+saldo, pembayaran tunai/non-tunai, piutang, uang dibayar/kembalian | P0 |
| Pembelian | Banyak item 1 supplier, deposit digital+biaya bank, kredit dan pelunasan supplier | P0 |
| Akuntansi & Kas | Mutasi KAS/deposit, biaya usaha, modal/prive, pengeluaran/penerimaan lain | P0 |
| Laporan utama | Dashboard, stok, pembelian, penjualan, terpadu, laba rugi, laporan kasir | P0 |
| Pelanggan & Reward | Loyalty points, ranking pelanggan, barang dibeli, penukaran rewards | P1 |
| Operasional lanjutan | Serial/expiry per batch, tutup kas per shift, penyimpanan bukti | P1 |
| Pemulihan & integrasi | Backup/restore teruji, export Excel/Sheets, offline/read-only sementara | P1 / P2 |

## 5. Kebutuhan Fungsional Terperinci

### 5.1 Master Data (FR-100)

- FR-101: Barang fisik wajib memiliki item_id UUID, SKU unik, item_name, category_id, uom_id, purchase_price, selling_price; brand_id, supplier_id, barcode, lokasi rak, minimum_stock opsional; status aktif.
- FR-102: Kategori, Brand, Supplier, Satuan, Biaya, KAS, dan Deposit memiliki CRUD yang terproteksi, validasi kode unik, serta soft delete jika sudah dipakai transaksi.
- FR-103: Form barang memakai dropdown referensi aktif dan autocomplete SKU/barcode/nama; menyimpan timestamp serta identitas pengubah.
- FR-104: Impor stok awal dan saldo awal menggunakan template terpisah, preview valid/invalid, validasi duplikasi, referensi seperti PERDANA (PRD) → PRD, opsi daftar referensi baru dengan konfirmasi Master.
- FR-105: Impor pembukaan tidak dicatat sebagai pembelian, menolak perubahan pembukaan setelah transaksi kecuali penyesuaian resmi, dan dapat diulang tanpa menggandakan saldo/stok.

### 5.2 Form Penjualan POS (FR-200)

- FR-201: Satu invoice berisi sampai 100 baris produk (barang fisik dan saldo digital). Harga, qty, diskon yang diizinkan dan total dihitung ulang di backend.
- FR-202: Pelanggan dipilih dari Master Pelanggan atau UMUM/CASH; pelanggan yang berpiutang wajib terdaftar dan dapat ditelusuri.
- FR-203: Pembayaran LUNAS boleh terdiri dari cash + QRIS + transfer di satu nota; setiap bagian diarahkan ke akun KAS penerima yang tepat. Uang kembalian hanya untuk bagian cash yang diserahkan.
- FR-204: Mode BELUM DIBAYAR membukukan piutang dan penjualan tanpa menaikkan KAS. Cicilan/pelunasan piutang meningkatkan KAS dan mengurangi piutang tanpa omzet baru.
- FR-205: Stok/deposit berkurang sesuai kuantitas/modal; invoice dan semua detail, pembayaran, jurnal stok/deposit/KAS harus disimpan atomik dalam satu transaksi database.
- FR-206: request_id unik mencegah pembayaran ganda ketika kasir klik ulang, refresh, atau koneksi lambat; menampilkan nomor invoice sebagai bukti berhasil.
- FR-207: Koreksi nota melalui void/reversal yang diaudit dengan izin, bukan menghapus transaksi; nota dapat dicetak/diunduh.

| Contoh pembayaran | Rumus / aturan | Implikasi sistem |
| --- | --- | --- |
| Tagihan 100.000; cash diberikan 80.000; QRIS 40.000 | Cash dialokasikan 60.000; kembalian 20.000 | KAS Tunai +60.000, KAS QRIS +40.000; omzet 100.000 |
| Nota belum dibayar 150.000 | Piutang +150.000; KAS +0 | Saat cicilan 50.000: piutang turun 50.000, KAS naik 50.000; omzet tidak naik lagi |
| Top up deposit 500.000 biaya bank 2.500 | Deposit +500.000; KAS -502.500 | Beban admin +2.500; tidak dianggap HPP produk sebelum terjual |

### 5.3 Pembelian (FR-300)

- FR-301: Pembelian Barang 1 supplier → banyak item; header faktur, tanggal, supplier, KAS, catatan; detail SKU, qty diterima, harga modal, diskon, pajak bila berlaku, masa aktif per lot.
- FR-302: Pembelian kredit membuat utang supplier; hanya nilai yang benar-benar dibayar mengurangi KAS. Pembayaran utang kemudian tidak dihitung sebagai pembelian baru.
- FR-303: Pembelian saldo deposit memilih provider, akun deposit tujuan, supplier, KAS sumber, nominal, biaya admin terpisah; admin menjadi beban bank.
- FR-304: Mutasi internal KAS↔KAS atau deposit↔deposit bukan penjualan/pembelian; tidak menghasilkan omzet ataupun laba. KAS→deposit adalah top up yang harus memakai alur pembelian deposit.
- FR-305: Harga beli historis tersimpan per detail dan metode HPP harus ditetapkan serta diuji (rekomendasi awal moving weighted average; alternatif FIFO berbasis lot memerlukan mekanisme khusus).

### 5.4 Akuntansi dan Operasional Kas (FR-400)

- FR-401: Master KAS menampung tunai, bank, dan e-wallet; buku kas memisahkan opening balance, penerimaan, pengeluaran, transfer dan koreksi.
- FR-402: Setoran modal pemilik, prive, pinjaman dan pembayaran pinjaman dipisahkan dari omzet dan biaya usaha.
- FR-403: Biaya usaha dari Master Biaya mengurangi KAS yang dipilih dan masuk laporan laba rugi; biaya administrasi transfer tidak dicatat dua kali.
- FR-404: Jurnal GL double-entry diposting bersama transaksi operasional dengan aturan debit=credit; minimal akun KAS, AR, AP, Persediaan, Deposit, Pendapatan, HPP, Beban, Modal, Prive.
- FR-405: Laporan kasir harian menerima nominal modal laci pembukaan, pengeluaran tunai, pemindahan tunai dan hasil hitung fisik; selisih = fisik - ekspektasi.
- FR-406: Tutup kas per kasir/shift mendukung audit dan koreksi, tanpa menghitung QRIS, transfer atau piutang sebagai uang fisik di laci.

### 5.5 Pelanggan & Poin Loyalitas (FR-500)

- FR-501: Pelanggan unik, nama, kontak opsional, status dan persetujuan penggunaan data; transaksi dapat memilih pelanggan.
- FR-502: Poin diberikan atas pembayaran benar-benar diterima, termasuk pembayaran piutang, bukan saat nota belum dibayar; setiap earning memiliki sumber pembayaran unik.
- FR-503: Aturan awal yang dapat diubah: 1 poin per Rp10.000 pembayaran bersih yang eligible; pembulatan dan refund wajib terdokumentasi.
- FR-504: Penukaran reward menjadi entri ledger poin debit dan wajib persetujuan/validasi saldo; bukan sekadar mengedit total angka poin.
- FR-505: Peringkat pelanggan berdasarkan uang yang dibayarkan selama periode, tetapi nilai pembelian berdasar tanggal invoice; pisahkan kolom tersebut agar tidak tertukar.

### 5.6 Dashboard dan Laporan (FR-600)

- FR-601: Dashboard KPI ringkas sebelah kiri (omzet, HPP, laba kotor, nota) dan doughnut pendapatan Saldo Digital vs Barang Fisik di kanan, filter harian/mingguan/bulanan/tahunan/range.
- FR-602: Rekap posisi saldo dan stok memakai tanggal snapshot yang terpisah dari filter pendapatan; stok hanya 10 baris per halaman dengan Sebelumnya/Berikutnya.
- FR-603: Barang Terlaris mengurutkan hanya barang yang terjual berdasarkan total qty terjual, 10 SKU per halaman, hingga produk paling rendah yang masih terjual. Jika qty sama, urut omzet lalu SKU.
- FR-604: Laporan Pembelian, Stok, Penjualan terperinci, Rekap Penjualan per saldo dan kategori barang, Terpadu, Laba Rugi; mendukung harian/mingguan/bulanan/tahunan/range.
- FR-605: Laporan Penjualan per Pelanggan menampilkan ranking pembayar tertinggi, jumlah nota, omzet pembelian, uang dibayar, piutang tersisa dan drill-down produk per pelanggan.
- FR-606: Laporan Kasir khusus tanpa HPP/laba pribadi: pendapatan per saldo/provider, pendapatan barang, uang diterima per metode, pengeluaran tunai, modal laci, hitung fisik, selisih; izin kasir hanya data shift/toko miliknya.
- FR-607: Semua laporan memakai agregasi backend berindeks dan pagination; ekspor CSV/XLSX terproteksi dan hasil cetak sesuai filter.

### 5.7 Pengaturan, Backup & Audit (FR-700)

- FR-701: MASTER mengelola pengguna, peran, status, daftar izin, log aktivitas tanpa menampilkan password.
- FR-702: Backup database ke penyimpanan terproteksi memiliki timestamp, retention, checksum, enkripsi, dan prosedur restore teruji ke lingkungan staging.
- FR-703: Tidak ada hapus permanen nota/jurnal yang sudah diposting. Gunakan reversal/arsip; penghapusan master yang belum pernah digunakan saja dibolehkan.
- FR-704: Restore produksi memerlukan maintenance mode, backup terbaru, dry-run, persetujuan berlapis, verifikasi rekonsiliasi dan audit siapa/kapannya.
- FR-705: Semua error tersimpan sebagai kode aman untuk pengguna dan log server terstruktur (tanpa password, token, data kartu).

## 6. Model Data dan Aturan Keuangan

| Entitas/tabel | Fungsi & relasi utama |
| --- | --- |
| tenants, stores, profiles, role_permissions | Batas data organisasi, toko, identitas Supabase auth dan izin |
| customers, loyalty_rules, point_ledger | Identitas pelanggan, aturan poin dan transaksi earning/redeem |
| products, categories, brands, suppliers, units | Barang/master relasional, SKU unik per toko/tenant |
| cash_accounts, deposit_accounts, opening_balances | Rekening KAS, saldo penjualan deposit dan pembukaan |
| stock_batches, inventory_movements | Penerimaan, expiry, transfer/penjualan dan saldo stok berbasis jurnal |
| sales, sale_items, sale_payments, receivables, ar_receipts | Header-detail POS, penerimaan pembayaran dan piutang |
| purchases, purchase_items, purchase_payments, payables, ap_payments | Faktur multi-item, penerimaan stok dan utang supplier |
| cash_transfers, deposit_transfers, expenses, capital_transactions | Mutasi internal, biaya, setoran, prive/pinjaman |
| journal_entries, journal_lines, audit_events, idempotency_keys | Jurnal akuntansi, audit append-only dan proteksi request ganda |
| cash_sessions, cash_counts, import_jobs, backup_jobs | Tutup kas, input fisik, impor validasi serta administrasi backup |

Aturan minimum: semua nominal mata uang disimpan NUMERIC(18,2), qty NUMERIC(18,3), timestamp bertimezone dan waktu ditampilkan Asia/Jakarta. Seluruh tabel bisnis mempunyai tenant_id, actor_id, status dan foreign key yang valid. Hindari FLOAT untuk uang. Simpan snapshot harga, kategori dan identitas item saat transaksi agar laporan historis tidak berubah jika master diedit.

Konsistensi: invoice + items + mutasi inventory/deposit + kas/AR + GL harus sukses atau rollback secara atomik; setiap pembayaran mengandung idempotency_key unik. Pemesanan stok bersamaan memakai row locks/serializable atau prosedur RPC yang mencegah saldo negatif. Nilai ledger harus dapat direkonsiliasi dengan posisi aset dan laporan.

## 7. Alur Pengguna (User Journey)

| Alur | Langkah utama | Selesai ketika |
| --- | --- | --- |
| Masuk dan mengelola tim | Master login → undang pengguna → pilih level/izin → akun menerima tautan | Pengguna masuk sesuai izin; kasir tidak membuka laporan rahasia |
| Penjualan tunai+QRIS | Pilih pelanggan → cari produk → atur qty → masukkan cash/QRIS → lihat kembalian → simpan | 1 invoice, KAS tepat, stok/deposit berkurang, nota dapat dicetak |
| Penjualan piutang | Pilih pelanggan → belum dibayar → simpan → terima cicilan melalui menu piutang | AR berkurang saat menerima uang; omzet tidak dobel; poin sesuai terima uang |
| Pembelian barang | Supplier → tambah banyak SKU → biaya/diskon/tanggal → bayar/kredit → simpan | Stok naik, KAS turun sesuai bayar, sisa utang tercatat |
| Laporan kasir | Tanggal/shift → daftar pendapatan → modal awal → uang fisik → hitung selisih | Kasir melihat selisih tanpa HPP/laba dan laporan siap cetak |
| Manajer melihat loyalitas | Filter bulan/range → ranking → pilih pelanggan → rincian produk | Nilai belanja, uang masuk, piutang, poin dapat ditelusuri |

## 8. Ketentuan Non-Fungsional dan Keamanan

| Aspek | Target penerimaan (usulan, harus diuji di staging) |
| --- | --- |
| Kinerja | UI interaktif ≤3 detik P95 pada jaringan normal; checkout ≤4 detik P95 untuk nota 20 baris dan 10 kasir aktif |
| Ketersediaan | Target operasional 99,5% per bulan; monitoring dan prosedur gangguan disepakati |
| Keamanan | TLS/HTTPS, RLS tenant isolation, server-side RBAC, 2FA admin bila tersedia, reset email terverifikasi, rate limit |
| Audit | Tidak ada delete mutasi ter-posting; jejak actor/time/reason sebelum dan sesudah perubahan sensitif |
| Data & privasi | Penyimpanan data pelanggan minimal, kontrol ekspor, retensi dan akses sesuai kebijakan usaha/peraturan berlaku |
| Keandalan | Idempotensi, rollback atomik, retry aman, backup dan uji restore periodik |
| Responsive | Kasir desktop/tablet, menu ringkas di HP; navigasi keyboard dan barcode scanner |
| Operasional | Pantau error API, latency, gagal transaksi, jumlah pembelian, duplikasi invoice, backup failure |

> **Catatan penting:** Angka performa dan SLA di atas adalah acceptance target untuk diuji, bukan klaim jaminan layanan dari Netlify/Supabase. Beban aktual dan biaya langganan harus divalidasi dengan paket penyedia yang dipilih.

## 9. Migrasi dari Google Sheets EMURA Lama

Database lama tetap dianggap sumber historis sampai proses migrasi berhasil dan diperiksa. Jangan memindahkan Script Properties, AUTH_PEPPER_V23, hash password, atau sesi Apps Script ke aplikasi baru. Buat user baru via Supabase Auth dan undang mereka secara aman.

- Langkah 1 — Freeze & backup: salin database Google Sheets, periksa daftar 46 sheet, simpan ekspor CSV dan timestamp sumber, catat versi aplikasi dan skema kolom.
- Langkah 2 — Mapping: cocokkan MasterSaldo, MasterBarang, kategori/brand/supplier/satuan, Kas, Pembelian, NotaPenjualan, Penjualan, PenerimaanPenjualan, Piutang, biaya, loyalty dan audit ke entitas PostgreSQL.
- Langkah 3 — Cutover date: tetapkan tanggal pembukaan akuntansi. Pilih (a) migrasi seluruh riwayat dengan rekalkulasi saldo atau (b) migrasi master + saldo cutover dan arsip historis read-only; jangan campur keduanya.
- Langkah 4 — Validasi: jumlah produk dan SKU, stok per SKU, nilai inventory, saldo KAS, deposit, AR pelanggan, AP supplier, jumlah nota serta omzet/HPP agregat harus cocok sebelum go-live.
- Langkah 5 — UAT kasir: jalankan 5–10 nota uji pada database staging, termasuk transfer, tunai+QRIS, piutang, pembelian supplier dan laporan kasir.
- Langkah 6 — Go-live: hentikan transaksi lama, backup akhir, impor delta, validasi, alihkan semua user ke domain baru, simpan Google Sheets lama sebagai arsip read-only.

| Rekonsiliasi wajib | Kriteria |
| --- | --- |
| Master & inventori | Jumlah SKU aktif; stok & nilai per item sama pada cutover |
| Deposit digital | Saldo per akun dan total masuk/keluar sama |
| KAS & bank | Saldo KAS tunai/SeaBank/BCA/BSI/ShopeePay sama per rekening |
| Piutang / utang | Sisa AR per pelanggan dan AP per supplier sama |
| Penjualan & pembelian | Total invoice, pembelian bersih, penerimaan dan biaya tidak berganda |
| Loyalitas | Poin earned/redeemed dan saldo poin sama per pelanggan |

## 10. Tahapan Pembangunan dan Kriteria Selesai

| Tahap | Cakupan / hasil | Gate sebelum lanjut |
| --- | --- | --- |
| 0 — Validasi PRD | Review aturan bisnis bersama Owner/Kasir/Keuangan | PRD dan keputusan HPP/piutang/poin disetujui |
| 1 — Fondasi | Repo React/Vite, CI, Netlify preview, skema Supabase Auth/RLS | Build+test lulus, login semua role benar, isolasi data diuji |
| 2 — Master & pembukaan | Master, FK, import Excel, customer, saldo awal dan stok awal | Impor idempotent & validasi perbedaan saldo |
| 3 — POS | Nota multi-item, tunai+QRIS, kembalian, belum dibayar, AR | Uji concurrency dan anti-duplicate lulus |
| 4 — Pembelian & kas | Multi-item (1 supplier), deposit, biaya admin, utang, modal/prive, GL | Stok/KAS/GL seimbang pada seluruh skenario |
| 5 — Laporan & loyalty | Dashboard, cashier report, rangking, top selling, poin, laporan laba rugi | Angka sama dengan ledger untuk tiap filter |
| 6 — Migrasi | ETL Sheets → PostgreSQL, cutover, rekonsiliasi & pelatihan | Berita acara cutover ditandatangani |
| 7 — Domain & produksi | DNS Netlify, HTTPS, auth callback, monitoring, backup, pelatihan semua role | Checklist go-live 100% dan rollback teruji |

Definisi Done untuk setiap fitur: UI responsif + backend terhubung + akses RLS + validasi server + automated tests + migrasi SQL + audit + dokumentasi + UAT sesuai acceptance. Fitur yang baru menampilkan mockup tanpa penyimpanan data tidak boleh diberi status Done.

## 11. Skenario Uji Penerimaan (UAT) Kritis

| ID | Skenario | Hasil wajib |
| --- | --- | --- |
| UAT-01 | Kasir login dan mencoba membuka Laba Rugi/backup | Ditolak di UI dan backend/RLS |
| UAT-02 | Checkout 10 SKU, salah satunya stok tidak cukup | Semua transaksi rollback; tidak ada kas/nota parsial |
| UAT-03 | Klik Bayar dua kali karena jaringan lambat | Tetap 1 invoice dan 1 set jurnal |
| UAT-04 | Cash + QRIS; pelanggan menerima kembalian | KAS cash = cash allocated; QRIS sesuai; omzet tidak dobel |
| UAT-05 | Jual utang, bayar cicilan dua kali | AR turun benar; pembayaran tidak menaikkan omzet lagi |
| UAT-06 | Top up deposit plus biaya admin | Deposit hanya nominal pokok; bank/admin tercatat sekali |
| UAT-07 | Mutasi internal SeaBank → ShopeePay | Total saldo konsolidasi konstan, omzet/laba tidak berubah |
| UAT-08 | Impor PRD, VCR, AXIS dari Excel format label(kode) | Referensi dinormalisasi; tidak menggandakan brand atau stok |
| UAT-09 | Barang terlaris 23 SKU | Halaman 10+10+3; hanya barang yang terjual |
| UAT-10 | Piutang belum dibayar menghasilkan loyalty | Tidak ada poin sampai pembayaran diterima |
| UAT-11 | Laporan kasir tanggal/shift dengan QRIS & tunai | Uang fisik tidak termasuk QRIS/piutang |
| UAT-12 | Restore staging dari backup dan banding checksum | Restore lengkap, rekonsiliasi sama, produksi tidak tersentuh |
| UAT-13 | Akses link domain dari ponsel/PC dan pengguna Kasir | HTTPS aktif, login benar, tampilan responsif |
| UAT-14 | Reset password via email dari domain produksi | Tautan diarahkan ke domain benar, tidak bergantung Apps Script |

## 12. Rencana Go-Live, Risiko, dan Keputusan Terbuka

- Go-live dilakukan setelah staging melewati semua UAT, domain HTTPS, monitoring, backup, user role, dan migrasi/rekonsiliasi.
- Risiko tertinggi: kesalahan cutover saldo/stok, pembayaran ganda, hak akses bocor, pemetaan HPP, pencatatan piutang/utang, dan deployment yang tidak teruji.
- Mitigasi: database staging, locked branch main, PR review, backup sebelum cutover, idempotensi, transaksi atomik, RLS, dan rollback situs + data yang disepakati.
- Keputusan terbuka: jumlah toko/kasir, provider aktif, domain yang dimiliki, sumber email untuk auth, skema HPP, pajak, kebijakan poin, metode reward, shift kasir, retention backup dan SLA.
- Domain publik membuka halaman login untuk semua perangkat, tetapi tidak berarti siapa saja dapat membuat akun atau melihat data.

| Kriteria Go-Live | Harus dipastikan |
| --- | --- |
| GitHub + Netlify | Repo privat terkoneksi; CI lulus; deploy main sukses; rollback siap |
| Domain | DNS benar, HTTPS valid, callback reset password terbukti |
| Supabase | Migrasi SQL dan RLS aktif, auth user aktif, backup tersedia |
| Transaksi | Penjualan/pembelian/AR/AP/KAS/stok terpenuhi di staging dan laporan konsisten |
| Hak akses | Kasir tidak bisa membuka keuangan/backup; Owner/Master sesuai izin |
| Operasional | Panduan training, support, audit, monitoring dan prosedur gangguan tersedia |

## 13. Referensi Teknis Resmi

- Google AI Studio Build & GitHub Sync — https://ai.google.dev/gemini-api/docs/aistudio-build-mode
- Netlify deployment dari Git — https://docs.netlify.com/start/quickstarts/deploy-from-repository/
- Netlify Vite build & SPA routing — https://docs.netlify.com/build/frameworks/framework-setup-guides/vite/
- Supabase Auth — https://supabase.com/docs/guides/auth
- Supabase RLS — https://supabase.com/docs/guides/database/postgres/row-level-security
- EMURA APP referensi internal: percakapan pengembangan Apps Script hingga v2.4.2 dan starter React/GitHub/Netlify sebelumnya.
