# Runbook Bootstrap Aman MASTER Pertama (`bisnistumbuh@gmail.com`)

## Prinsip Keamanan
- Tidak ada pembuatan password default. Akun `bisnistumbuh@gmail.com` harus dibuat terlebih dahulu melalui dashboard **Supabase Authentication**.
- Role `MASTER` disimpan di tabel terproteksi `public.profiles` dan `auth.users.raw_app_meta_data` (`app_metadata`), **bukan** `user_metadata`.
- Trigger PostgreSQL `enforce_profile_role_security` dan kebijakan RLS memblokir pengguna frontend menetapkan role `MASTER` sendiri.

## Langkah Eksekusi Satu Kali (Pemilik Proyek)
1. Pastikan akun `bisnistumbuh@gmail.com` sudah terdaftar dan aktif di **Supabase → Authentication → Users**.
2. **Cara Tercepat (Supabase SQL Editor)**: Salin dan jalankan isi file `supabase/EMURA_BOOTSTRAP_ONE_CLICK.sql` di **Supabase → SQL Editor → Run**. File ini otomatis membuat seluruh tabel + RLS, menjalankan bootstrap satu kali untuk `bisnistumbuh@gmail.com`, menonaktifkan fungsi bootstrap, dan menjalankan `NOTIFY pgrst, 'reload schema';`.
   *(Alternatif CLI)*: Jalankan `0001_stage1_auth_rls_core.sql` dan `0003_master_bootstrap_and_permissions.sql` secara berurutan, lalu jalankan skrip server-side:
   ```bash
   SUPABASE_URL="https://<project-ref>.supabase.co" \
   SUPABASE_SERVICE_ROLE_KEY="<service-role-secret>" \
   BOOTSTRAP_ENABLED="true" \
   npx tsx scripts/bootstrap-master.ts
   ```
4. Verifikasi login menggunakan `bisnistumbuh@gmail.com` pada halaman `/login` aplikasi EMURA APP dan pastikan akses penuh MASTER tersedia pada:
   - Dashboard (`/dashboard`)
   - Penjualan POS (`/pos`)
   - Pembelian (`/pembelian`)
   - Akuntansi & Kas (`/akuntansi`)
   - Master Data (`/master`)
   - Laporan & Laba Rugi (`/laporan`)
   - Pengaturan & Audit (`/pengaturan`)
5. **Nonaktifkan & hapus mekanisme bootstrap setelah sukses**:
   - Jalankan `supabase/migrations/0004_disable_master_bootstrap.sql` di Supabase untuk menghapus fungsi `bootstrap_first_master_user` dan mengunci `system_bootstrap_state`.
   - Set `BOOTSTRAP_ENABLED="false"`, bersihkan `SUPABASE_SERVICE_ROLE_KEY` dari shell lokal, dan hapus `scripts/bootstrap-master.ts`.
