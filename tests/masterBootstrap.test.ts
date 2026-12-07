import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTHORIZED_FIRST_MASTER_EMAIL,
  formatProfileLoadError,
  resolveAuthenticatedUserProfile,
  validateBootstrapPreconditions,
} from '../src/utils/authProfile';
import { hasModuleAccess, canPerformAction, canViewProfitLossReport } from '../src/utils/rbac';

test('Keamanan Role: user_metadata.role=MASTER diabaikan jika profiles.role adalah KASIR', () => {
  const res = resolveAuthenticatedUserProfile({
    authUser: {
      id: 'uid-kasir-1',
      email: 'kasir@emura.id',
      app_metadata: { emura_role: 'KASIR' },
      user_metadata: { role: 'MASTER' }, // Upaya eskalasi mandiri dari frontend
    },
    profileRow: {
      id: 'uid-kasir-1',
      tenant_id: 'tenant-1',
      store_id: 'store-1',
      full_name: 'Fajar Hidayat',
      username: 'kasir.fajar',
      role: 'KASIR',
      is_active: true,
    },
  });

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.user.role, 'KASIR');
  }
});

test('Keamanan Role: akun nonaktif atau mismatch app_metadata ditolak', () => {
  const inactiveRes = resolveAuthenticatedUserProfile({
    authUser: { id: 'uid-1', email: 'test@emura.id', app_metadata: { emura_role: 'MASTER' } },
    profileRow: {
      id: 'uid-1',
      tenant_id: 't-1',
      full_name: 'Nonaktif',
      username: 'old',
      role: 'MASTER',
      is_active: false,
    },
  });
  assert.equal(inactiveRes.ok, false);

  const mismatchRes = resolveAuthenticatedUserProfile({
    authUser: { id: 'uid-2', email: 'test@emura.id', app_metadata: { emura_role: 'KASIR' } },
    profileRow: {
      id: 'uid-2',
      tenant_id: 't-1',
      full_name: 'Mismatch',
      username: 'm',
      role: 'MASTER',
      is_active: true,
    },
  });
  assert.equal(mismatchRes.ok, false);
});

test('Bootstrap MASTER: menolak jika dinonaktifkan, sudah terkunci, sudah ada MASTER, atau akun belum ada di Auth', () => {
  const disabled = validateBootstrapPreconditions({
    bootstrapEnabledFlag: false,
    bootstrapLockedInDb: false,
    existingMasterCount: 0,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: { id: 'uid-master', email: AUTHORIZED_FIRST_MASTER_EMAIL },
  });
  assert.equal(disabled.ok, false);

  const locked = validateBootstrapPreconditions({
    bootstrapEnabledFlag: true,
    bootstrapLockedInDb: true,
    existingMasterCount: 0,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: { id: 'uid-master', email: AUTHORIZED_FIRST_MASTER_EMAIL },
  });
  assert.equal(locked.ok, false);

  const alreadyExists = validateBootstrapPreconditions({
    bootstrapEnabledFlag: true,
    bootstrapLockedInDb: false,
    existingMasterCount: 1,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: { id: 'uid-master', email: AUTHORIZED_FIRST_MASTER_EMAIL },
  });
  assert.equal(alreadyExists.ok, false);

  const missingAuthUser = validateBootstrapPreconditions({
    bootstrapEnabledFlag: true,
    bootstrapLockedInDb: false,
    existingMasterCount: 0,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: null,
  });
  assert.equal(missingAuthUser.ok, false);

  const wrongEmail = validateBootstrapPreconditions({
    bootstrapEnabledFlag: true,
    bootstrapLockedInDb: false,
    existingMasterCount: 0,
    targetEmail: 'attacker@gmail.com',
    authUser: { id: 'uid-att', email: 'attacker@gmail.com' },
  });
  assert.equal(wrongEmail.ok, false);
});

test('Bootstrap MASTER: lolos ketika bisnistumbuh@gmail.com sudah ada di Auth dan terkunci aman', () => {
  const valid = validateBootstrapPreconditions({
    bootstrapEnabledFlag: true,
    bootstrapLockedInDb: false,
    existingMasterCount: 0,
    targetEmail: AUTHORIZED_FIRST_MASTER_EMAIL,
    authUser: { id: 'uid-owner-01', email: AUTHORIZED_FIRST_MASTER_EMAIL },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.email, 'bisnistumbuh@gmail.com');
    assert.equal(valid.authUserId, 'uid-owner-01');
  }
});

test('Akses Penuh MASTER: dapat mengakses seluruh 7 modul utama dan aksi admin', () => {
  const modules = [
    'dashboard',
    'pos',
    'pembelian',
    'akuntansi',
    'master',
    'laporan',
    'pelanggan',
    'pengaturan',
  ] as const;

  for (const mod of modules) {
    assert.equal(hasModuleAccess('MASTER', mod), true);
  }
  assert.equal(canViewProfitLossReport('MASTER'), true);
  assert.equal(canPerformAction('MASTER', 'pengaturan', 'ADMIN'), true);
  assert.equal(canPerformAction('MASTER', 'pos', 'VOID'), true);
});

test('Error Schema Cache: formatProfileLoadError menerjemahkan PGRST205 menjadi panduan migrasi SQL + reload schema', () => {
  const msg = formatProfileLoadError(
    "Could not find the table 'public.profiles' in the schema cache",
    'PGRST205'
  );
  assert.ok(msg.includes('public.profiles'));
  assert.ok(msg.includes("NOTIFY pgrst, 'reload schema'"));
});
