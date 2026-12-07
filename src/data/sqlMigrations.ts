import migration0008Raw from '../../supabase/migrations/0008_v2_gudang_toko_custom_expense_ar_backup_acl.sql?raw';
import migration0009Raw from '../../supabase/migrations/0009_custom_categories_and_digital_deposit_pos.sql?raw';
import migration0010Raw from '../../supabase/migrations/0010_custom_jenis_deposit_pos_and_promo_codes.sql?raw';
import migration0011Raw from '../../supabase/migrations/0011_fix_pos_unassigned_record_rpc.sql?raw';

export const SQL_MIGRATION_0008_FILENAME = '0008_v2_gudang_toko_custom_expense_ar_backup_acl.sql';
export const SQL_MIGRATION_0008_CONTENT = migration0008Raw;

export const SQL_MIGRATION_0009_FILENAME = '0009_custom_categories_and_digital_deposit_pos.sql';
export const SQL_MIGRATION_0009_CONTENT = migration0009Raw;

export const SQL_MIGRATION_0010_FILENAME = '0010_custom_jenis_deposit_pos_and_promo_codes.sql';
export const SQL_MIGRATION_0010_CONTENT = migration0010Raw;

export const SQL_MIGRATION_0011_FILENAME = '0011_fix_pos_unassigned_record_rpc.sql';
export const SQL_MIGRATION_0011_CONTENT = migration0011Raw;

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
