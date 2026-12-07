import type { DemoUser, EmuraRole } from '../types/emura';

export const AUTHORIZED_FIRST_MASTER_EMAIL = 'bisnistumbuh@gmail.com';

export interface SupabaseAuthUserLike {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
}

export interface ProfileRowLike {
  id: string;
  tenant_id: string;
  store_id?: string | null;
  full_name: string;
  username: string;
  role: EmuraRole;
  is_active: boolean;
  tenant_name?: string;
  store_name?: string;
}

export interface BootstrapPreconditionInput {
  bootstrapEnabledFlag: boolean;
  bootstrapLockedInDb: boolean;
  existingMasterCount: number;
  targetEmail: string;
  authUser: SupabaseAuthUserLike | null;
}

const VALID_ROLES: EmuraRole[] = ['MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'];

function isEmuraRole(value: unknown): value is EmuraRole {
  return typeof value === 'string' && VALID_ROLES.includes(value as EmuraRole);
}

/**
 * Menyelesaikan profil pengguna terautentikasi secara ketat:
 * - Role HANYA dibaca dari tabel terproteksi `public.profiles` dan `app_metadata`.
 * - `user_metadata` (yang dapat diubah pengguna dari frontend) DIABAIKAN sepenuhnya.
 * - Akun nonaktif atau profil yang belum terhubung ke `auth.users.id` ditolak.
 */
export function resolveAuthenticatedUserProfile(params: {
  authUser: SupabaseAuthUserLike | null;
  profileRow: ProfileRowLike | null;
}): { ok: true; user: DemoUser } | { ok: false; reason: string } {
  const { authUser, profileRow } = params;

  if (!authUser || !authUser.id) {
    return { ok: false, reason: 'Sesi Supabase Auth tidak ditemukan.' };
  }

  if (!profileRow || profileRow.id !== authUser.id) {
    return {
      ok: false,
      reason: 'Profil pegawai belum terhubung ke akun Supabase Auth. Hubungi Master Sistem.',
    };
  }

  if (!profileRow.is_active) {
    return {
      ok: false,
      reason: 'Akun Anda berstatus nonaktif. Akses ditolak.',
    };
  }

  if (!isEmuraRole(profileRow.role)) {
    return {
      ok: false,
      reason: 'Role pengguna tidak valid di tabel profil.',
    };
  }

  // Jika app_metadata.emura_role tersedia, wajib cocok dengan profiles.role (bukan user_metadata!)
  const appMetaRole = authUser.app_metadata?.emura_role;
  if (appMetaRole !== undefined && appMetaRole !== null && appMetaRole !== profileRow.role) {
    return {
      ok: false,
      reason: 'Ketidaksesuaian role antara tabel profil dan app_metadata. Hubungi Master Sistem.',
    };
  }

  return {
    ok: true,
    user: {
      id: profileRow.id,
      fullName: profileRow.full_name,
      email: authUser.email ?? '',
      username: profileRow.username,
      role: profileRow.role,
      storeName: profileRow.store_name ?? 'EMURA Pusat Jakarta',
      tenantName: profileRow.tenant_name ?? 'PT Emura Ritel Nusantara',
      tenantId: profileRow.tenant_id,
      storeId: profileRow.store_id ?? undefined,
    },
  };
}

/**
 * Validasi pra-syarat proses bootstrap satu kali server-side untuk Master pertama.
 * Tidak pernah membuat akun baru atau password default.
 */
export function validateBootstrapPreconditions(
  input: BootstrapPreconditionInput
): { ok: true; email: string; authUserId: string } | { ok: false; reason: string } {
  if (!input.bootstrapEnabledFlag) {
    return {
      ok: false,
      reason: 'Bootstrap dinonaktifkan (BOOTSTRAP_ENABLED !== "true").',
    };
  }

  if (input.bootstrapLockedInDb) {
    return {
      ok: false,
      reason: 'Bootstrap sudah selesai dan terkunci di database (system_bootstrap_state).',
    };
  }

  if (input.existingMasterCount > 0) {
    return {
      ok: false,
      reason: 'Sudah ada pengguna dengan role MASTER. Bootstrap satu kali ditolak.',
    };
  }

  const normalizedTarget = input.targetEmail.trim().toLowerCase();
  if (normalizedTarget !== AUTHORIZED_FIRST_MASTER_EMAIL) {
    return {
      ok: false,
      reason: `Bootstrap awal hanya diizinkan untuk ${AUTHORIZED_FIRST_MASTER_EMAIL}.`,
    };
  }

  if (!input.authUser || !input.authUser.id) {
    return {
      ok: false,
      reason: `Akun ${AUTHORIZED_FIRST_MASTER_EMAIL} belum dibuat di Supabase Authentication. Tidak ada password default yang dibuat otomatis.`,
    };
  }

  if ((input.authUser.email ?? '').trim().toLowerCase() !== AUTHORIZED_FIRST_MASTER_EMAIL) {
    return {
      ok: false,
      reason: 'Email auth.users tidak cocok dengan pemilik proyek.',
    };
  }

  return {
    ok: true,
    email: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUserId: input.authUser.id,
  };
}

/**
 * Menerjemahkan error PostgREST / PostgreSQL menjadi pesan operasional Bahasa Indonesia yang jelas.
 */
export function formatProfileLoadError(rawMessage: string, errorCode?: string): string {
  const normalized = rawMessage.toLowerCase();
  if (
    errorCode === 'PGRST205' ||
    normalized.includes('schema cache') ||
    normalized.includes('could not find the table') ||
    normalized.includes('does not exist')
  ) {
    return (
      'Tabel public.profiles belum tersedia di schema cache Supabase. ' +
      'Jalankan migrasi 0001 dan 0003 (atau supabase/EMURA_BOOTSTRAP_ONE_CLICK.sql) di Supabase SQL Editor ' +
      'yang menyertakan NOTIFY pgrst, \'reload schema\', lalu muat ulang halaman dan coba masuk kembali.'
    );
  }
  return `Gagal memuat profil dari database: ${rawMessage}`;
}
