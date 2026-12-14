import migration0008Raw from '../../supabase/migrations/0008_v2_gudang_toko_custom_expense_ar_backup_acl.sql?raw';
import migration0009Raw from '../../supabase/migrations/0009_custom_categories_and_digital_deposit_pos.sql?raw';
import migration0010Raw from '../../supabase/migrations/0010_custom_jenis_deposit_pos_and_promo_codes.sql?raw';
import migration0011Raw from '../../supabase/migrations/0011_fix_pos_unassigned_record_rpc.sql?raw';
import migration0012Raw from '../../supabase/migrations/0012_stock_transfer_audit_and_toko_enforcement.sql?raw';
import migration0013Raw from '../../supabase/migrations/0013_deposit_name_transfer_rbac_promo_terms.sql?raw';
import migration0014Raw from '../../supabase/migrations/0014_stock_opname_and_bulk_import_fixes.sql?raw';
import migration0015Raw from '../../supabase/migrations/0015_daily_cashier_recaps.sql?raw';
import migration0016Raw from '../../supabase/migrations/0016_pos_entry_date_payment_accounts_delete_and_clean_reset.sql?raw';
import migration0017Raw from '../../supabase/migrations/0017_versioned_reset_guard_and_deposit_balance_correction.sql?raw';
import migration0018Raw from '../../supabase/migrations/0018_penjualan_module_and_sales_delete_rbac.sql?raw';
import migration0019Raw from '../../supabase/migrations/0019_fix_expense_modal_vcat_and_deposit_transfers.sql?raw';
import migration0020Raw from '../../supabase/migrations/0020_edit_delete_internal_expense_ap.sql?raw';
import migration0021Raw from '../../supabase/migrations/0021_daily_operational_report.sql?raw';
import migration0022Raw from '../../supabase/migrations/0022_separate_mutasi_stok_and_opname_workflow.sql?raw';
import migration0023Raw from '../../supabase/migrations/0023_purchase_and_reset_fixes.sql?raw';
import migration0024Raw from '../../supabase/migrations/0024_pos_cashier_assignment.sql?raw';
import migration0025Raw from '../../supabase/migrations/0025_pos_sale_update_rpc.sql?raw';
import migration0026Raw from '../../supabase/migrations/0026_pos_cash_account_selection.sql?raw';

export interface SqlMigrationDescriptor {
  id: string;
  versionNum: number;
  filename: string;
  description: string;
  content: string;
}

export const BASELINE_EXECUTED_MIGRATION_IDS: readonly string[] = [
  '0008',
  '0009',
  '0010',
  '0011',
  '0012',
  '0013',
  '0014',
  '0015',
  '0016',
  '0017',
  '0018',
  '0019',
  '0020',
  '0021',
  '0022',
  '0023',
];

export const SQL_MIGRATION_0008_FILENAME = '0008_v2_gudang_toko_custom_expense_ar_backup_acl.sql';
export const SQL_MIGRATION_0008_CONTENT = migration0008Raw;

export const SQL_MIGRATION_0009_FILENAME = '0009_custom_categories_and_digital_deposit_pos.sql';
export const SQL_MIGRATION_0009_CONTENT = migration0009Raw;

export const SQL_MIGRATION_0010_FILENAME = '0010_custom_jenis_deposit_pos_and_promo_codes.sql';
export const SQL_MIGRATION_0010_CONTENT = migration0010Raw;

export const SQL_MIGRATION_0011_FILENAME = '0011_fix_pos_unassigned_record_rpc.sql';
export const SQL_MIGRATION_0011_CONTENT = migration0011Raw;

export const SQL_MIGRATION_0012_FILENAME = '0012_stock_transfer_audit_and_toko_enforcement.sql';
export const SQL_MIGRATION_0012_CONTENT = migration0012Raw;

export const SQL_MIGRATION_0013_FILENAME = '0013_deposit_name_transfer_rbac_promo_terms.sql';
export const SQL_MIGRATION_0013_CONTENT = migration0013Raw;

export const SQL_MIGRATION_0014_FILENAME = '0014_stock_opname_and_bulk_import_fixes.sql';
export const SQL_MIGRATION_0014_CONTENT = migration0014Raw;

export const SQL_MIGRATION_0015_FILENAME = '0015_daily_cashier_recaps.sql';
export const SQL_MIGRATION_0015_CONTENT = migration0015Raw;

export const SQL_MIGRATION_0016_FILENAME =
  '0016_pos_entry_date_payment_accounts_delete_and_clean_reset.sql';
export const SQL_MIGRATION_0016_CONTENT = migration0016Raw;

export const SQL_MIGRATION_0017_FILENAME =
  '0017_versioned_reset_guard_and_deposit_balance_correction.sql';
export const SQL_MIGRATION_0017_CONTENT = migration0017Raw;

export const SQL_MIGRATION_0018_FILENAME =
  '0018_penjualan_module_and_sales_delete_rbac.sql';
export const SQL_MIGRATION_0018_CONTENT = migration0018Raw;

export const SQL_MIGRATION_0019_FILENAME =
  '0019_fix_expense_modal_vcat_and_deposit_transfers.sql';
export const SQL_MIGRATION_0019_CONTENT = migration0019Raw;

export const SQL_MIGRATION_0020_FILENAME =
  '0020_edit_delete_internal_expense_ap.sql';
export const SQL_MIGRATION_0020_CONTENT = migration0020Raw;

export const SQL_MIGRATION_0021_FILENAME =
  '0021_daily_operational_report.sql';
export const SQL_MIGRATION_0021_CONTENT = migration0021Raw;

export const SQL_MIGRATION_0022_FILENAME =
  '0022_separate_mutasi_stok_and_opname_workflow.sql';
export const SQL_MIGRATION_0022_CONTENT = migration0022Raw;

export const SQL_MIGRATION_0023_FILENAME =
  '0023_purchase_and_reset_fixes.sql';
export const SQL_MIGRATION_0023_CONTENT = migration0023Raw;

export const SQL_MIGRATION_0024_FILENAME =
  '0024_pos_cashier_assignment.sql';
export const SQL_MIGRATION_0024_CONTENT = migration0024Raw;

export const SQL_MIGRATION_0025_FILENAME =
  '0025_pos_sale_update_rpc.sql';
export const SQL_MIGRATION_0025_CONTENT = migration0025Raw;

export const SQL_MIGRATION_0026_FILENAME =
  '0026_pos_cash_account_selection.sql';
export const SQL_MIGRATION_0026_CONTENT = migration0026Raw;

export const SQL_MIGRATION_REGISTRY: SqlMigrationDescriptor[] = [
  {
    id: '0026',
    versionNum: 26,
    filename: SQL_MIGRATION_0026_FILENAME,
    description:
      'Terbaru (0026): Pemilihan rekening KAS TUNAI pada checkout POS (Tunai/Campur) & Edit Nota, penegakan pembayaran Tunai khusus tipe TUNAI (default KAS TUNAI), sinkronisasi kolom sales.cash_account_id, hapus nota, reset, serta perbaikan skalar aman emura_post_pos_sale.',
    content: SQL_MIGRATION_0026_CONTENT,
  },
  {
    id: '0025',
    versionNum: 25,
    filename: SQL_MIGRATION_0025_FILENAME,
    description:
      'Migrasi 0025: RPC Edit Lengkap Nota Penjualan POS (item Fisik & Saldo Digital, harga, diskon/promo/voucher, kasir, tanggal, pelanggan, metode & rekening pembayaran, serta sinkronisasi atomik stok, deposit, KAS, piutang, poin & GL) khusus Master & Owner.',
    content: SQL_MIGRATION_0025_CONTENT,
  },
  {
    id: '0024',
    versionNum: 24,
    filename: SQL_MIGRATION_0024_FILENAME,
    description:
      'Migrasi 0024: Penambahan kolom cashier_id pada tabel sales dan pembaruan policy RLS agar kasir yang ditugaskan oleh Master/Owner dapat melihat transaksinya di Laporan Kasir.',
    content: SQL_MIGRATION_0024_CONTENT,
  },
  {
    id: '0023',
    versionNum: 23,
    filename: SQL_MIGRATION_0023_FILENAME,
    description:
      'Migrasi 0023: Perbaikan Pembelian Kredit & HAPUS TRANSAKSI, penegakan tanggal pembelian manual khusus MASTER/OWNER/ADMIN, serta Tanggal Manual + Edit & Hapus Top Up Saldo Deposit.',
    content: SQL_MIGRATION_0023_CONTENT,
  },
  {
    id: '0022',
    versionNum: 22,
    filename: SQL_MIGRATION_0022_FILENAME,
    description:
      'Migrasi 0022: Pemisahan Menu Mutasi Stok (Gudang -> Toko), Stok Opname (Gudang & Toko), dan Saldo Digital; siklus Draft/Proses/Approval/Batal aman non-destruktif.',
    content: SQL_MIGRATION_0022_CONTENT,
  },
  {
    id: '0021',
    versionNum: 21,
    filename: SQL_MIGRATION_0021_FILENAME,
    description:
      'Migrasi 0021: Laporan Pendapatan Harian Operasional (Cek Saldo Digital, Stok Fisik Aktual, Biaya Pengeluaran Soft-Delete & Kunci Shift, dan Agregasi Pergerakan).',
    content: SQL_MIGRATION_0021_CONTENT,
  },
  {
    id: '0020',
    versionNum: 20,
    filename: SQL_MIGRATION_0020_FILENAME,
    description:
      'Migrasi 0020: Edit & Hapus terintegrasi untuk Mutasi Internal KAS, Transfer Saldo Digital, Biaya & Modal, serta Utang Supplier (AP) & Faktur Pembelian.',
    content: SQL_MIGRATION_0020_CONTENT,
  },
  {
    id: '0019',
    versionNum: 19,
    filename: SQL_MIGRATION_0019_FILENAME,
    description:
      'Migrasi 0019: Perbaikan v_cat pada Setoran Modal & Biaya serta fitur Transfer Antar Saldo Digital lengkap dengan Jurnal GL & Reset 2 Mode.',
    content: SQL_MIGRATION_0019_CONTENT,
  },
  {
    id: '0018',
    versionNum: 18,
    filename: SQL_MIGRATION_0018_FILENAME,
    description:
      'Migrasi 0018: Modul Daftar Penjualan (/penjualan) dengan otorisasi hapus nota POS terintegrasi penuh untuk Master, Owner & Admin.',
    content: SQL_MIGRATION_0018_CONTENT,
  },
  {
    id: '0017',
    versionNum: 17,
    filename: SQL_MIGRATION_0017_FILENAME,
    description:
      'Migrasi 0017: Penjaga versi skema & pemblokiran HAPUS TRANSAKSI versi lama, penguatan rollback Saldo Digital, serta RPC Koreksi Saldo Deposit beraudit.',
    content: SQL_MIGRATION_0017_CONTENT,
  },
  {
    id: '0016',
    versionNum: 16,
    filename: SQL_MIGRATION_0016_FILENAME,
    description:
      'Migrasi 0016: Tanggal entry POS mundur, integrasi rekening Transfer & QRIS di POS, serta perbaikan HAPUS TRANSAKSI ke saldo awal.',
    content: SQL_MIGRATION_0016_CONTENT,
  },
  {
    id: '0015',
    versionNum: 15,
    filename: SQL_MIGRATION_0015_FILENAME,
    description:
      'Migrasi 0015: Tabel Rekap Pendapatan Harian & Laporan Kekurangan Kasir serta penegakan akses modul.',
    content: SQL_MIGRATION_0015_CONTENT,
  },
  {
    id: '0014',
    versionNum: 14,
    filename: SQL_MIGRATION_0014_FILENAME,
    description:
      'Migrasi 0014: Fitur Penyesuaian Stok (Stok Opname) dengan pembaruan stok Gudang/Toko & Jurnal GL otomatis.',
    content: SQL_MIGRATION_0014_CONTENT,
  },
  {
    id: '0013',
    versionNum: 13,
    filename: SQL_MIGRATION_0013_FILENAME,
    description:
      'Migrasi 0013: Nama Saldo Deposit di POS, RBAC Mutasi Gudang -> Toko, dan Ketentuan Promo Umum vs Bersyarat.',
    content: SQL_MIGRATION_0013_CONTENT,
  },
  {
    id: '0012',
    versionNum: 12,
    filename: SQL_MIGRATION_0012_FILENAME,
    description:
      'Migrasi 0012: Audit lengkap Mutasi Barang Gudang -> Toko dan penegakan penjualan fisik dari Stok Toko.',
    content: SQL_MIGRATION_0012_CONTENT,
  },
  {
    id: '0011',
    versionNum: 11,
    filename: SQL_MIGRATION_0011_FILENAME,
    description:
      'Hotfix (0011): Memperbaiki error record v_customer pada transaksi Kasir POS Pelanggan UMUM.',
    content: SQL_MIGRATION_0011_CONTENT,
  },
  {
    id: '0010',
    versionNum: 10,
    filename: SQL_MIGRATION_0010_FILENAME,
    description:
      'Migrasi 0010: Jenis Produk custom bebas isi, penjualan Akun Deposit langsung di Kasir POS, serta Kode Diskon Promo.',
    content: SQL_MIGRATION_0010_CONTENT,
  },
  {
    id: '0009',
    versionNum: 9,
    filename: SQL_MIGRATION_0009_FILENAME,
    description:
      'Migrasi 0009: Kategori Produk Custom terpusat, Produk Saldo Digital terhubung ke Akun Deposit, serta nota campuran POS.',
    content: SQL_MIGRATION_0009_CONTENT,
  },
  {
    id: '0008',
    versionNum: 8,
    filename: SQL_MIGRATION_0008_FILENAME,
    description:
      'Migrasi V2 dasar (0008): Gudang/Toko, Mutasi Stok, Biaya Custom, Terima Piutang, Tukar Poin, Restore Backup JSON & Ceklist Hak Akses.',
    content: SQL_MIGRATION_0008_CONTENT,
  },
];

/**
 * Mengembalikan hanya file migrasi SQL yang belum dijalankan di database.
 * Setiap migrasi yang sudah dijalankan (termasuk 0008..0023 maupun versi berikutnya
 * yang sudah terdeteksi aktif di Supabase) otomatis dihapus dari daftar agar tidak menumpuk.
 */
export function getPendingSqlMigrations(
  executedMigrationIds: readonly string[]
): SqlMigrationDescriptor[] {
  const executedSet = new Set<string>([
    ...BASELINE_EXECUTED_MIGRATION_IDS,
    ...executedMigrationIds,
  ]);
  return SQL_MIGRATION_REGISTRY.filter((item) => !executedSet.has(item.id));
}

function triggerSqlDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/sql;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSqlMigration(filename: string, content: string): void {
  triggerSqlDownload(filename, content);
}

export function downloadMigration0008Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0008_FILENAME, SQL_MIGRATION_0008_CONTENT);
}

export function downloadMigration0009Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0009_FILENAME, SQL_MIGRATION_0009_CONTENT);
}

export function downloadMigration0010Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0010_FILENAME, SQL_MIGRATION_0010_CONTENT);
}

export function downloadMigration0011Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0011_FILENAME, SQL_MIGRATION_0011_CONTENT);
}

export function downloadMigration0012Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0012_FILENAME, SQL_MIGRATION_0012_CONTENT);
}

export function downloadMigration0013Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0013_FILENAME, SQL_MIGRATION_0013_CONTENT);
}

export function downloadMigration0014Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0014_FILENAME, SQL_MIGRATION_0014_CONTENT);
}

export function downloadMigration0015Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0015_FILENAME, SQL_MIGRATION_0015_CONTENT);
}

export function downloadMigration0016Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0016_FILENAME, SQL_MIGRATION_0016_CONTENT);
}

export function downloadMigration0017Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0017_FILENAME, SQL_MIGRATION_0017_CONTENT);
}

export function downloadMigration0018Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0018_FILENAME, SQL_MIGRATION_0018_CONTENT);
}

export function downloadMigration0019Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0019_FILENAME, SQL_MIGRATION_0019_CONTENT);
}

export function downloadMigration0020Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0020_FILENAME, SQL_MIGRATION_0020_CONTENT);
}

export function downloadMigration0021Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0021_FILENAME, SQL_MIGRATION_0021_CONTENT);
}

export function downloadMigration0022Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0022_FILENAME, SQL_MIGRATION_0022_CONTENT);
}

export function downloadMigration0023Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0023_FILENAME, SQL_MIGRATION_0023_CONTENT);
}

export function downloadMigration0024Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0024_FILENAME, SQL_MIGRATION_0024_CONTENT);
}

export function downloadMigration0025Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0025_FILENAME, SQL_MIGRATION_0025_CONTENT);
}

export function downloadMigration0026Sql(): void {
  triggerSqlDownload(SQL_MIGRATION_0026_FILENAME, SQL_MIGRATION_0026_CONTENT);
}
