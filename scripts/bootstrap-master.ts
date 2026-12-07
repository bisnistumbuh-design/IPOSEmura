/**
 * EMURA APP — Skrip Admin Server-Side Satu Kali: Bootstrap MASTER Pertama
 *
 * CARA PAKAI OLEH PEMILIK PROYEK (Jangan jalankan dari browser/frontend):
 *   SUPABASE_URL="https://xxx.supabase.co" \
 *   SUPABASE_SERVICE_ROLE_KEY="..." \
 *   BOOTSTRAP_ENABLED="true" \
 *   npx tsx scripts/bootstrap-master.ts
 *
 * KEAMANAN:
 * - Tidak pernah membuat password default.
 * - Mengambil user `bisnistumbuh@gmail.com` yang SUDAH ada di Supabase Auth.
 * - Menyimpan role `MASTER` di `public.profiles` dan `app_metadata` (bukan `user_metadata`).
 * - Mengunci `system_bootstrap_state` setelah sukses.
 * - Setelah berhasil dan diverifikasi, jalankan `0004_disable_master_bootstrap.sql` serta hapus/nonaktifkan skrip ini.
 */

import { createClient } from '@supabase/supabase-js';
import {
  AUTHORIZED_FIRST_MASTER_EMAIL,
  validateBootstrapPreconditions,
} from '../src/utils/authProfile';

async function main() {
  const supabaseUrl = process.env.SUPABASE_URL?.trim() ?? '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  const bootstrapEnabled = process.env.BOOTSTRAP_ENABLED === 'true';

  if (!bootstrapEnabled) {
    console.error('DIBATALKAN: Set BOOTSTRAP_ENABLED="true" secara eksplisit untuk eksekusi satu kali.');
    process.exit(1);
  }

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('DIBATALKAN: SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib tersedia di environment server.');
    process.exit(1);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Cek status lock bootstrap di database
  const { data: lockRow, error: lockErr } = await supabaseAdmin
    .from('system_bootstrap_state')
    .select('is_completed, disabled_at')
    .eq('lock_key', 'FIRST_MASTER')
    .maybeSingle();

  if (lockErr) {
    console.error('Gagal memeriksa system_bootstrap_state:', lockErr.message);
    process.exit(1);
  }

  // 2. Cek apakah sudah ada MASTER aktif di public.profiles
  const { count: existingMasterCount, error: masterCountErr } = await supabaseAdmin
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'MASTER');

  if (masterCountErr) {
    console.error('Gagal memeriksa tabel profiles:', masterCountErr.message);
    process.exit(1);
  }

  // 3. Cari akun yang SUDAH terdaftar di Supabase Auth (tanpa membuat password)
  const { data: usersPage, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });

  if (listErr) {
    console.error('Gagal membaca auth.users:', listErr.message);
    process.exit(1);
  }

  const targetAuthUser =
    usersPage.users.find(
      (u) => (u.email ?? '').trim().toLowerCase() === AUTHORIZED_FIRST_MASTER_EMAIL
    ) ?? null;

  const check = validateBootstrapPreconditions({
    bootstrapEnabledFlag: bootstrapEnabled,
    bootstrapLockedInDb: Boolean(lockRow?.is_completed || lockRow?.disabled_at),
    existingMasterCount: existingMasterCount ?? 0,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: targetAuthUser,
  });

  if (!check.ok) {
    console.error('BOOTSTRAP DITOLAK:', check.reason);
    process.exit(1);
  }

  // 4. Jalankan RPC atomik server-side (menghubungkan auth.users.id -> profiles + app_metadata + permissions + lock)
  const { data: rpcResult, error: rpcError } = await supabaseAdmin.rpc(
    'bootstrap_first_master_user',
    {
      p_email: AUTHORIZED_FIRST_MASTER_EMAIL,
      p_tenant_name: 'PT Emura Ritel Nusantara',
      p_store_name: 'EMURA Pusat Jakarta',
    }
  );

  if (rpcError) {
    console.error('Eksekusi bootstrap_first_master_user gagal:', rpcError.message);
    process.exit(1);
  }

  // 5. Sinkronisasi eksplisit via Supabase Auth Admin API (app_metadata, BUKAN user_metadata)
  const { error: metaErr } = await supabaseAdmin.auth.admin.updateUserById(check.authUserId, {
    app_metadata: {
      emura_role: 'MASTER',
      tenant_id: rpcResult?.tenant_id ?? null,
      store_id: rpcResult?.store_id ?? null,
    },
  });

  if (metaErr) {
    console.error('Gagal memperbarui app_metadata Auth:', metaErr.message);
    process.exit(1);
  }

  console.log('BOOTSTRAP MASTER BERHASIL:', JSON.stringify(rpcResult));
  console.log('LANGKAH WAJIB SELANJUTNYA:');
  console.log('1. Verifikasi login bisnistumbuh@gmail.com pada domain aplikasi.');
  console.log('2. Jalankan migrasi supabase/migrations/0004_disable_master_bootstrap.sql.');
  console.log('3. Set BOOTSTRAP_ENABLED="false" dan hapus file scripts/bootstrap-master.ts.');
}

main().catch((err) => {
  console.error('Kesalahan tak terduga saat bootstrap:', err);
  process.exit(1);
});
