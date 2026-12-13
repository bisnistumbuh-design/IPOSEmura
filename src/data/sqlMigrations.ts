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
