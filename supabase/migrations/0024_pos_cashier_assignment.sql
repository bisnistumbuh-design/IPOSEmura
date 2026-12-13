-- 0024_pos_cashier_assignment.sql
-- Mendukung penugasan nama kasir penjualan (POS) oleh Master & Owner
-- dan integrasi ke Laporan Kasir masing-masing kasir.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS cashier_id UUID REFERENCES auth.users(id);

CREATE INDEX IF NOT EXISTS idx_sales_cashier_id
  ON public.sales(tenant_id, cashier_id);

-- Update RLS policy agar kasir yang ditugaskan dapat melihat transaksinya di Laporan Kasir
DROP POLICY IF EXISTS "sales_select_policy" ON public.sales;
CREATE POLICY "sales_select_policy" ON public.sales
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
      OR created_by = auth.uid()
      OR cashier_id = auth.uid()
    )
  );
