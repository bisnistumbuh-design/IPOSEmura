import type {
  EmuraRole,
  ModuleId,
  PermissionAction,
  UserPermissionOverride,
} from '../types/emura';

export interface RoleSummary {
  role: EmuraRole;
  label: string;
  description: string;
  restrictionNote: string;
}

export interface AccessChecklistItem {
  key: ModuleId | 'laporan_sensitif';
  label: string;
  description: string;
  isModule: boolean;
  moduleId?: ModuleId;
}

export const ACCESS_CHECKLIST_ITEMS: AccessChecklistItem[] = [
  {
    key: 'dashboard',
    label: 'Dashboard Ringkasan',
    description: 'Melihat KPI penjualan dan ringkasan toko.',
    isModule: true,
    moduleId: 'dashboard',
  },
  {
    key: 'pos',
    label: 'Kasir POS',
    description: 'Melayani penjualan barang & saldo digital di kasir.',
    isModule: true,
    moduleId: 'pos',
  },
  {
    key: 'penjualan',
    label: 'Daftar Penjualan (POS)',
    description: 'Melihat daftar penjualan Harian, Bulanan & Range serta hapus transaksi terintegrasi (hapus khusus Master/Owner/Admin).',
    isModule: true,
    moduleId: 'penjualan',
  },
  {
    key: 'pembelian',
    label: 'Pembelian Barang',
    description: 'Input faktur pembelian barang fisik (Gudang/Toko), riwayat faktur & utang supplier.',
    isModule: true,
    moduleId: 'pembelian',
  },
  {
    key: 'mutasi',
    label: 'Mutasi Stok (Gudang → Toko)',
    description: 'Pemindahan stok barang fisik dari Gudang ke Toko beserta draft, edit & pembatalan aman.',
    isModule: true,
    moduleId: 'mutasi',
  },
  {
    key: 'stok_opname',
    label: 'Stok Opname (Gudang & Toko)',
    description: 'Pemeriksaan stok fisik vs sistem, pengajuan selisih, persetujuan & penyesuaian GL.',
    isModule: true,
    moduleId: 'stok_opname',
  },
  {
    key: 'saldo_digital',
    label: 'Saldo Digital & Transfer',
    description: 'Pembelian / Top Up saldo deposit dari KAS serta transfer antar saldo digital.',
    isModule: true,
    moduleId: 'saldo_digital',
  },
  {
    key: 'master',
    label: 'Master Data & Impor Massal',
    description: 'Kelola barang, deposit, kas, supplier, diskon, dan impor Excel/CSV.',
    isModule: true,
    moduleId: 'master',
  },
  {
    key: 'akuntansi',
    label: 'Akuntansi, Biaya Custom & Utang',
    description: 'Jurnal umum, bayar utang supplier, top up deposit, dan biaya custom.',
    isModule: true,
    moduleId: 'akuntansi',
  },
  {
    key: 'laporan',
    label: 'Laporan Kasir & Stok',
    description: 'Laporan transaksi kasir dan pantauan stok Gudang/Toko.',
    isModule: true,
    moduleId: 'laporan',
  },
  {
    key: 'rekap_harian',
    label: 'Rekap Pendapatan Harian',
    description: 'Rekap total penjualan saldo terjual per saldo, tunai fisik per jenis, pengeluaran KAS & balance laci kasir.',
    isModule: true,
    moduleId: 'rekap_harian',
  },
  {
    key: 'kekurangan_kasir',
    label: 'Laporan Kekurangan Kasir',
    description: 'Rekap selisih kekurangan/kelebihan kasir per nama, bulanan & range tanggal (kecuali Kasir & Gudang).',
    isModule: true,
    moduleId: 'kekurangan_kasir',
  },
  {
    key: 'laporan_sensitif',
    label: 'Laporan Keuangan Sensitif (Neraca, Laba/Rugi, HPP, Buku Kas)',
    description: 'Melihat Laba/Rugi, Neraca, HPP modal barang, dan Buku Kas menyeluruh.',
    isModule: false,
  },
  {
    key: 'pelanggan',
    label: 'Pelanggan, Piutang & Tukar Poin',
    description: 'Terima cicilan piutang pelanggan dan penukaran poin reward.',
    isModule: true,
    moduleId: 'pelanggan',
  },
  {
    key: 'pengaturan',
    label: 'Pengaturan, Hak Akses, Backup & Reset',
    description: 'Kelola ceklist akses akun, backup/restore JSON, dan reset sistem.',
    isModule: true,
    moduleId: 'pengaturan',
  },
];

export const ROLE_SUMMARIES: Record<EmuraRole, RoleSummary> = {
  MASTER: {
    role: 'MASTER',
    label: 'Master Sistem',
    description: 'Semua modul, konfigurasi izin, manajemen user, backup, dan otorisasi perubahan.',
    restrictionNote: 'Operasi destruktif memerlukan konfirmasi ganda dan tercatat dalam log audit.',
  },
  OWNER: {
    role: 'OWNER',
    label: 'Owner Usaha',
    description: 'Pantau seluruh KPI, penjualan, pembelian, kas/akuntansi, laporan bisnis, dan persetujuan.',
    restrictionNote: 'Tidak mengambil alih kontrol keamanan Master tanpa delegasi.',
  },
  ADMIN: {
    role: 'ADMIN',
    label: 'Admin Operasional',
    description: 'Kelola master barang, supplier, pelanggan, pembelian, mutasi, opname, dan laporan operasional.',
    restrictionNote: 'Tidak otomatis melihat laporan laba rugi sensitif, biaya internal, atau fitur backup.',
  },
  KEUANGAN: {
    role: 'KEUANGAN',
    label: 'Staf Keuangan',
    description: 'Rekening KAS, akun deposit, biaya usaha, piutang, utang supplier, rekonsiliasi, dan laporan keuangan.',
    restrictionNote: 'Tidak mengubah daftar pengguna atau langsung mengedit/memutasi stok barang.',
  },
  KASIR: {
    role: 'KASIR',
    label: 'Kasir Toko',
    description: 'Penjualan POS, pemeriksaan stok opname toko (draft/ajukan persetujuan), pembayaran tunai/QRIS/transfer, dan rekap shift.',
    restrictionNote: 'Dilarang melihat harga modal/HPP, Laba Rugi, seluruh rekening KAS, biaya, atau menyetujui penyesuaian stok.',
  },
  GUDANG: {
    role: 'GUDANG',
    label: 'Staf Gudang',
    description: 'Kelola stok SKU barang, penerimaan pembelian, mutasi Gudang → Toko, draft stok opname, dan daftar supplier.',
    restrictionNote: 'Tidak mengakses kasir POS, rekening KAS, laporan keuangan/Laba Rugi, atau akun pengguna.',
  },
};

export const ROLE_PERMISSION_MATRIX: Record<
  EmuraRole,
  Record<ModuleId, PermissionAction[]>
> = {
  MASTER: {
    dashboard: ['VIEW', 'EXPORT'],
    pos: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    penjualan: ['VIEW', 'VOID', 'EXPORT'],
    pembelian: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    mutasi: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    stok_opname: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    saldo_digital: ['VIEW', 'CREATE', 'EDIT', 'VOID', 'EXPORT'],
    master: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'EXPORT', 'ADMIN'],
    akuntansi: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    laporan: ['VIEW', 'EXPORT'],
    rekap_harian: ['VIEW', 'CREATE', 'EXPORT'],
    kekurangan_kasir: ['VIEW', 'EXPORT'],
    pelanggan: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'EXPORT'],
    pengaturan: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'ADMIN'],
  },
  OWNER: {
    dashboard: ['VIEW', 'EXPORT'],
    pos: ['VIEW', 'CREATE', 'APPROVE', 'VOID', 'EXPORT'],
    penjualan: ['VIEW', 'VOID', 'EXPORT'],
    pembelian: ['VIEW', 'CREATE', 'APPROVE', 'VOID', 'EXPORT'],
    mutasi: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    stok_opname: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    saldo_digital: ['VIEW', 'CREATE', 'EDIT', 'VOID', 'EXPORT'],
    master: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'EXPORT'],
    akuntansi: ['VIEW', 'CREATE', 'APPROVE', 'EXPORT'],
    laporan: ['VIEW', 'EXPORT'],
    rekap_harian: ['VIEW', 'CREATE', 'EXPORT'],
    kekurangan_kasir: ['VIEW', 'EXPORT'],
    pelanggan: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'EXPORT'],
    pengaturan: ['VIEW'],
  },
  ADMIN: {
    dashboard: ['VIEW'],
    pos: ['VIEW', 'CREATE', 'EDIT', 'EXPORT'],
    penjualan: ['VIEW', 'VOID', 'EXPORT'],
    pembelian: ['VIEW', 'CREATE', 'EDIT', 'EXPORT'],
    mutasi: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    stok_opname: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT'],
    saldo_digital: ['VIEW', 'CREATE', 'EDIT', 'EXPORT'],
    master: ['VIEW', 'CREATE', 'EDIT', 'EXPORT'],
    akuntansi: [],
    laporan: ['VIEW', 'EXPORT'],
    rekap_harian: ['VIEW', 'CREATE', 'EXPORT'],
    kekurangan_kasir: ['VIEW', 'EXPORT'],
    pelanggan: ['VIEW', 'CREATE', 'EDIT'],
    pengaturan: [],
  },
  KEUANGAN: {
    dashboard: ['VIEW', 'EXPORT'],
    pos: ['VIEW'],
    penjualan: ['VIEW', 'EXPORT'],
    pembelian: ['VIEW', 'APPROVE', 'EXPORT'],
    mutasi: [],
    stok_opname: [],
    saldo_digital: ['VIEW', 'CREATE', 'EDIT', 'VOID', 'EXPORT'],
    master: ['VIEW', 'CREATE', 'EDIT'],
    akuntansi: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'EXPORT'],
    laporan: ['VIEW', 'EXPORT'],
    rekap_harian: ['VIEW', 'CREATE', 'EXPORT'],
    kekurangan_kasir: ['VIEW', 'EXPORT'],
    pelanggan: ['VIEW', 'EDIT', 'EXPORT'],
    pengaturan: [],
  },
  KASIR: {
    dashboard: ['VIEW'],
    pos: ['VIEW', 'CREATE'],
    penjualan: ['VIEW'],
    pembelian: [],
    mutasi: [],
    stok_opname: ['VIEW', 'CREATE', 'EDIT'],
    saldo_digital: [],
    master: [],
    akuntansi: [],
    laporan: ['VIEW'],
    rekap_harian: ['VIEW', 'CREATE'],
    kekurangan_kasir: [],
    pelanggan: ['VIEW', 'CREATE'],
    pengaturan: [],
  },
  GUDANG: {
    dashboard: ['VIEW'],
    pos: [],
    penjualan: [],
    pembelian: ['VIEW', 'CREATE', 'EDIT'],
    mutasi: ['VIEW', 'CREATE', 'EDIT', 'VOID', 'EXPORT'],
    stok_opname: ['VIEW', 'CREATE', 'EDIT', 'EXPORT'],
    saldo_digital: [],
    master: ['VIEW', 'CREATE', 'EDIT'],
    akuntansi: [],
    laporan: ['VIEW'],
    rekap_harian: [],
    kekurangan_kasir: [],
    pelanggan: [],
    pengaturan: [],
  },
};

export function hasModuleAccess(role: EmuraRole, moduleId: ModuleId): boolean {
  const permissions = ROLE_PERMISSION_MATRIX[role]?.[moduleId];
  return Array.isArray(permissions) && permissions.includes('VIEW');
}

export function resolveEffectiveModuleAccess(
  role: EmuraRole,
  moduleId: ModuleId,
  override?: UserPermissionOverride | null
): boolean {
  if (role === 'MASTER' && moduleId === 'pengaturan') {
    return true;
  }
  if (moduleId === 'kekurangan_kasir' && (role === 'KASIR' || role === 'GUDANG')) {
    return false;
  }
  const explicit = override?.moduleAccess?.[moduleId];
  if (typeof explicit === 'boolean') {
    return explicit;
  }
  return hasModuleAccess(role, moduleId);
}

export function resolveEffectiveSensitiveFinance(
  role: EmuraRole,
  override?: UserPermissionOverride | null
): boolean {
  if (typeof override?.sensitiveFinanceAllowed === 'boolean') {
    return override.sensitiveFinanceAllowed;
  }
  return canViewProfitLossReport(role);
}

export function canPerformAction(
  role: EmuraRole,
  moduleId: ModuleId,
  action: PermissionAction
): boolean {
  const permissions = ROLE_PERMISSION_MATRIX[role]?.[moduleId] ?? [];
  return permissions.includes(action);
}

export function canViewCostAndProfit(
  role: EmuraRole,
  override?: UserPermissionOverride | null
): boolean {
  if (override) {
    return resolveEffectiveSensitiveFinance(role, override);
  }
  return role === 'MASTER' || role === 'OWNER' || role === 'KEUANGAN';
}

export function canViewProfitLossReport(
  role: EmuraRole,
  override?: UserPermissionOverride | null
): boolean {
  if (override) {
    return resolveEffectiveSensitiveFinance(role, override);
  }
  return role === 'MASTER' || role === 'OWNER' || role === 'KEUANGAN';
}

export function canViewFullCashAccounts(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'KEUANGAN' || role === 'ADMIN';
}

export function canManageCatalogAndSuppliers(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'ADMIN' || role === 'GUDANG';
}

export function canManageFinanceAccounts(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'KEUANGAN';
}

export function canManageCustomersAndDiscounts(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'ADMIN' || role === 'KEUANGAN';
}

export function canManageAppUsers(role: EmuraRole): boolean {
  return role === 'MASTER';
}

export function canManageStockTransfer(role: EmuraRole): boolean {
  return role !== 'KASIR' && role !== 'KEUANGAN';
}

export function canApproveStockOpname(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'ADMIN';
}

export function canProcessStockOpname(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'ADMIN';
}

export function canCancelProcessedStockOpname(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER' || role === 'ADMIN';
}

export function canViewCashierShortageReport(role: EmuraRole): boolean {
  return role !== 'KASIR' && role !== 'GUDANG';
}

export function canResetMasterData(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER';
}

export function canDeletePosTransactions(role: EmuraRole): boolean {
  return role === 'ADMIN';
}

export function canDeleteSalesFromList(role: EmuraRole): boolean {
  return role === 'ADMIN' || role === 'OWNER' || role === 'MASTER';
}

export function canEditSalesFromList(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER';
}

export function canBackdatePosSale(role: EmuraRole): boolean {
  return role === 'OWNER' || role === 'ADMIN' || role === 'MASTER';
}

export function canSelectManualPurchaseDate(role: EmuraRole): boolean {
  return role === 'OWNER' || role === 'ADMIN' || role === 'MASTER';
}

export function canAssignCashierInPos(role: EmuraRole): boolean {
  return role === 'MASTER' || role === 'OWNER';
}
