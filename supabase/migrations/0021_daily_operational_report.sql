-- =============================================================================
-- EMURA APP — Migrasi 0021:
-- Pengembangan Laporan Pendapatan Harian Kasir & Pengawasan Operasional:
--   1. Tabel Pemeriksaan Saldo Digital Harian (public.daily_deposit_checks)
--   2. Tabel Pemeriksaan Stok Barang Fisik Harian (public.daily_stock_checks)
--   3. Tabel Biaya Pengeluaran Laci Harian (public.daily_cash_expenses)
--      dengan soft-delete teraudit & single-source-of-truth ke public.expenses
--   4. Perluasan aman public.daily_cashier_recaps (shift, saldo awal laci,
--      kunci shift CLOSED, snapshot pemeriksaan saldo & stok)
--   5. RPC Agregasi Pergerakan Saldo & Stok (aman untuk RBAC Kasir & >1000 SKU)
--   6. Integrasi Reset 2 Mode & emura_get_schema_version ('0021')
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten). Tidak mengubah data transaksi lama.

-- 1. Probe versi skema terbaru ('0021')
CREATE OR REPLACE FUNCTION public.emura_get_schema_version()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;

  RETURN jsonb_build_object(
    'version', '0021',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'expense_vcat_fixed', TRUE,
    'deposit_transfer_ready', TRUE,
    'edit_delete_accounting_ready', TRUE,
    'daily_operational_report_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete',
      'expense_modal_vcat_fixed',
      'deposit_to_deposit_transfer',
      'edit_delete_internal_transfer',
      'edit_delete_deposit_transfer',
      'edit_delete_expense_modal',
      'edit_delete_supplier_ap_and_purchase',
      'daily_operational_report'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

-- 2. Perluasan aman tabel daily_cashier_recaps (tanpa merusak kolom & data lama)
ALTER TABLE public.daily_cashier_recaps
  ADD COLUMN IF NOT EXISTS shift_code VARCHAR(32) NOT NULL DEFAULT 'ALL',
  ADD COLUMN IF NOT EXISTS shift_status VARCHAR(16) NOT NULL DEFAULT 'OPEN'
    CHECK (shift_status IN ('OPEN', 'CLOSED')),
  ADD COLUMN IF NOT EXISTS opening_drawer_cash NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_sales_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_cash_mutation NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS actual_drawer_checked BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS deposit_checks_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS stock_checks_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id);

CREATE INDEX IF NOT EXISTS idx_daily_cashier_recaps_shift
  ON public.daily_cashier_recaps(tenant_id, recap_date, shift_code, cashier_id);

-- 3. Tabel Pemeriksaan Saldo Digital Harian (Non-Destruktif — tidak ubah master balance)
CREATE TABLE IF NOT EXISTS public.daily_deposit_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  recap_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  shift_code VARCHAR(32) NOT NULL DEFAULT 'ALL',
  cashier_scope VARCHAR(64) NOT NULL DEFAULT 'ALL',
  deposit_account_id UUID NOT NULL REFERENCES public.deposit_accounts(id) ON DELETE RESTRICT,
  account_name VARCHAR(150) NOT NULL,
  system_opening_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  system_in_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  system_sold_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  system_adjustment_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  system_closing_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  actual_balance NUMERIC(18,2) CHECK (actual_balance IS NULL OR actual_balance >= 0),
  variance_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'BELUM_DIPERIKSA'
    CHECK (status IN ('BELUM_DIPERIKSA', 'SESUAI', 'KELEBIHAN', 'KEKURANGAN')),
  notes TEXT,
  checked_by UUID REFERENCES auth.users(id),
  checked_by_name VARCHAR(150),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, recap_date, shift_code, cashier_scope, deposit_account_id)
);

CREATE INDEX IF NOT EXISTS idx_daily_deposit_checks_lookup
  ON public.daily_deposit_checks(tenant_id, recap_date DESC, shift_code, cashier_scope);

ALTER TABLE public.daily_deposit_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "daily_deposit_checks_select_policy" ON public.daily_deposit_checks;
CREATE POLICY "daily_deposit_checks_select_policy" ON public.daily_deposit_checks
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      (
        public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
        AND (
          public.emura_user_has_module('rekap_harian')
          OR public.emura_user_has_module('kekurangan_kasir')
        )
      )
      OR (
        public.emura_current_role() = 'KASIR'
        AND public.emura_user_has_module('rekap_harian')
        AND (
          cashier_scope = auth.uid()::TEXT
          OR checked_by = auth.uid()
        )
      )
    )
  );

GRANT SELECT ON public.daily_deposit_checks TO authenticated;

-- 4. Tabel Pemeriksaan Stok Barang Fisik Harian (Non-Destruktif — tidak ubah master stok)
CREATE TABLE IF NOT EXISTS public.daily_stock_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  recap_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  shift_code VARCHAR(32) NOT NULL DEFAULT 'ALL',
  cashier_scope VARCHAR(64) NOT NULL DEFAULT 'ALL',
  product_id UUID NOT NULL REFERENCES public.products(item_id) ON DELETE RESTRICT,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  unit_name VARCHAR(40) NOT NULL DEFAULT 'PCS',
  system_opening_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  system_purchased_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  system_sold_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  system_adjustment_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  system_closing_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  actual_qty NUMERIC(18,3) CHECK (actual_qty IS NULL OR actual_qty >= 0),
  variance_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'BELUM_DIPERIKSA'
    CHECK (status IN ('BELUM_DIPERIKSA', 'SESUAI', 'KELEBIHAN', 'KEKURANGAN')),
  notes TEXT,
  approved_by UUID REFERENCES auth.users(id),
  approved_at TIMESTAMPTZ,
  checked_by UUID REFERENCES auth.users(id),
  checked_by_name VARCHAR(150),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, recap_date, shift_code, cashier_scope, product_id)
);

CREATE INDEX IF NOT EXISTS idx_daily_stock_checks_lookup
  ON public.daily_stock_checks(tenant_id, recap_date DESC, shift_code, cashier_scope);

ALTER TABLE public.daily_stock_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "daily_stock_checks_select_policy" ON public.daily_stock_checks;
CREATE POLICY "daily_stock_checks_select_policy" ON public.daily_stock_checks
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      (
        public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
        AND (
          public.emura_user_has_module('rekap_harian')
          OR public.emura_user_has_module('kekurangan_kasir')
        )
      )
      OR (
        public.emura_current_role() = 'KASIR'
        AND public.emura_user_has_module('rekap_harian')
        AND (
          cashier_scope = auth.uid()::TEXT
          OR checked_by = auth.uid()
        )
      )
    )
  );

GRANT SELECT ON public.daily_stock_checks TO authenticated;

-- 5. Tabel Biaya Pengeluaran Laci Harian (Soft Delete + Idempotensi + Single Source of Truth)
CREATE TABLE IF NOT EXISTS public.daily_cash_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  recap_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  shift_code VARCHAR(32) NOT NULL DEFAULT 'ALL',
  cashier_id UUID NOT NULL REFERENCES auth.users(id),
  cashier_name VARCHAR(150) NOT NULL,
  cash_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  description TEXT NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(24) NOT NULL DEFAULT 'TUNAI' CHECK (payment_method IN ('TUNAI', 'NON_TUNAI')),
  linked_expense_id UUID,
  idempotency_key VARCHAR(120) NOT NULL,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES auth.users(id),
  deleted_by_name VARCHAR(150),
  delete_reason TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_by_name VARCHAR(150) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_daily_cash_expenses_lookup
  ON public.daily_cash_expenses(tenant_id, recap_date DESC, shift_code, is_deleted);

ALTER TABLE public.daily_cash_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "daily_cash_expenses_select_policy" ON public.daily_cash_expenses;
CREATE POLICY "daily_cash_expenses_select_policy" ON public.daily_cash_expenses
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      (
        public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
        AND (
          public.emura_user_has_module('rekap_harian')
          OR public.emura_user_has_module('kekurangan_kasir')
        )
      )
      OR (
        public.emura_current_role() = 'KASIR'
        AND public.emura_user_has_module('rekap_harian')
        AND (
          cashier_id = auth.uid()
          OR created_by = auth.uid()
        )
      )
    )
  );

GRANT SELECT ON public.daily_cash_expenses TO authenticated;

-- 6. Helper Internal: Cek Kunci Shift CLOSED
CREATE OR REPLACE FUNCTION public.emura_is_recap_shift_closed(
  p_tenant_id UUID,
  p_recap_date DATE,
  p_shift_code TEXT,
  p_cashier_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.daily_cashier_recaps r
    WHERE r.tenant_id = p_tenant_id
      AND r.recap_date = p_recap_date
      AND r.shift_status = 'CLOSED'
      AND (
        COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL') = 'ALL'
        OR r.shift_code = COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL')
      )
      AND (
        p_cashier_id IS NULL
        OR r.cashier_id = p_cashier_id
      )
  );
$$;

-- 7. RPC Agregasi Pergerakan Saldo Digital & Stok Fisik pada & setelah tanggal laporan
--    (Aman untuk KASIR karena hanya mengembalikan total kuantitas/nominal per akun/produk
--     tanpa membocorkan harga beli supplier, kas bank, maupun detail modal pemilik)
CREATE OR REPLACE FUNCTION public.emura_get_daily_operational_movements(
  p_recap_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_target_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_dep_rows JSONB := '[]'::jsonb;
  v_prod_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak: Anda tidak memiliki izin membuka Laporan Pendapatan Harian.';
  END IF;

  -- 7a. Pergerakan per Akun Deposit Digital
  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
  INTO v_dep_rows
  FROM (
    SELECT jsonb_build_object(
      'deposit_account_id', da.id,
      'in_on_date', ROUND(COALESCE(top_on.amt, 0) + COALESCE(trf_in_on.amt, 0), 2),
      'in_after_date', ROUND(COALESCE(top_after.amt, 0) + COALESCE(trf_in_after.amt, 0), 2),
      'sold_on_date_all', ROUND(COALESCE(sale_on.amt, 0), 2),
      'sold_after_date_all', ROUND(COALESCE(sale_after.amt, 0), 2),
      'adj_on_date', ROUND(COALESCE(trf_out_on.amt, 0) + COALESCE(aud_on.amt, 0), 2),
      'adj_after_date', ROUND(COALESCE(trf_out_after.amt, 0) + COALESCE(aud_after.amt, 0), 2)
    ) AS row_obj
    FROM public.deposit_accounts da
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN (created_at AT TIME ZONE 'Asia/Jakarta')::DATE = v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
      FROM public.deposit_topups
      WHERE tenant_id = v_tenant_id
      GROUP BY deposit_account_id
    ) top_on ON top_on.deposit_account_id = da.id
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN (created_at AT TIME ZONE 'Asia/Jakarta')::DATE > v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
      FROM public.deposit_topups
      WHERE tenant_id = v_tenant_id
      GROUP BY deposit_account_id
    ) top_after ON top_after.deposit_account_id = da.id
    LEFT JOIN (
      SELECT to_deposit_account_id AS dep_id,
             SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date THEN GREATEST(0, COALESCE(amount, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY to_deposit_account_id
    ) trf_in_on ON trf_in_on.dep_id = da.id
    LEFT JOIN (
      SELECT to_deposit_account_id AS dep_id,
             SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date THEN GREATEST(0, COALESCE(amount, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY to_deposit_account_id
    ) trf_in_after ON trf_in_after.dep_id = da.id
    LEFT JOIN (
      SELECT from_deposit_account_id AS dep_id,
             -SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date THEN GREATEST(0, COALESCE(amount, 0)) + GREATEST(0, COALESCE(admin_fee, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY from_deposit_account_id
    ) trf_out_on ON trf_out_on.dep_id = da.id
    LEFT JOIN (
      SELECT from_deposit_account_id AS dep_id,
             -SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date THEN GREATEST(0, COALESCE(amount, 0)) + GREATEST(0, COALESCE(admin_fee, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY from_deposit_account_id
    ) trf_out_after ON trf_out_after.dep_id = da.id
    LEFT JOIN (
      SELECT COALESCE(si.deposit_account_id, pr.deposit_account_id) AS dep_id,
             SUM(
               GREATEST(
                 ROUND(GREATEST(0, COALESCE(si.purchase_price, 0)) * GREATEST(0, COALESCE(si.qty, 0)), 2),
                 CASE
                   WHEN si.deposit_opening_balance IS NOT NULL
                    AND si.deposit_closing_balance IS NOT NULL
                    AND si.deposit_opening_balance > si.deposit_closing_balance
                   THEN ROUND(si.deposit_opening_balance - si.deposit_closing_balance, 2)
                   ELSE 0
                 END
               )
             ) AS amt
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      GROUP BY COALESCE(si.deposit_account_id, pr.deposit_account_id)
    ) sale_on ON sale_on.dep_id = da.id
    LEFT JOIN (
      SELECT COALESCE(si.deposit_account_id, pr.deposit_account_id) AS dep_id,
             SUM(
               GREATEST(
                 ROUND(GREATEST(0, COALESCE(si.purchase_price, 0)) * GREATEST(0, COALESCE(si.qty, 0)), 2),
                 CASE
                   WHEN si.deposit_opening_balance IS NOT NULL
                    AND si.deposit_closing_balance IS NOT NULL
                    AND si.deposit_opening_balance > si.deposit_closing_balance
                   THEN ROUND(si.deposit_opening_balance - si.deposit_closing_balance, 2)
                   ELSE 0
                 END
               )
             ) AS amt
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      GROUP BY COALESCE(si.deposit_account_id, pr.deposit_account_id)
    ) sale_after ON sale_after.dep_id = da.id
    LEFT JOIN (
      SELECT entity_id::UUID AS dep_id,
             SUM(COALESCE((after_data ->> 'delta')::NUMERIC, 0)) AS amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE = v_target_date
      GROUP BY entity_id
    ) aud_on ON aud_on.dep_id = da.id
    LEFT JOIN (
      SELECT entity_id::UUID AS dep_id,
             SUM(COALESCE((after_data ->> 'delta')::NUMERIC, 0)) AS amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE > v_target_date
      GROUP BY entity_id
    ) aud_after ON aud_after.dep_id = da.id
    WHERE da.tenant_id = v_tenant_id
  ) t;

  -- 7b. Pergerakan per Produk Barang Fisik (Stok Toko)
  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
  INTO v_prod_rows
  FROM (
    SELECT jsonb_build_object(
      'product_id', pr.item_id,
      'purchased_toko_on_date', ROUND(COALESCE(pur_on.toko_qty, 0), 3),
      'purchased_toko_after_date', ROUND(COALESCE(pur_after.toko_qty, 0), 3),
      'purchased_gudang_on_date', ROUND(COALESCE(pur_on.gudang_qty, 0), 3),
      'sold_on_date_all', ROUND(COALESCE(sal_on.qty, 0), 3),
      'sold_after_date_all', ROUND(COALESCE(sal_after.qty, 0), 3),
      'transfer_toko_on_date', ROUND(COALESCE(trf_on.toko_delta, 0), 3),
      'transfer_toko_after_date', ROUND(COALESCE(trf_after.toko_delta, 0), 3),
      'opname_toko_on_date', ROUND(COALESCE(opn_on.toko_delta, 0), 3),
      'opname_toko_after_date', ROUND(COALESCE(opn_after.toko_delta, 0), 3),
      'reward_on_date', ROUND(COALESCE(rwd_on.qty, 0), 3),
      'reward_after_date', ROUND(COALESCE(rwd_after.qty, 0), 3)
    ) AS row_obj
    FROM public.products pr
    LEFT JOIN (
      SELECT pi.product_id,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS toko_qty,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'GUDANG' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS gudang_qty
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
        AND COALESCE(p.purchase_date, (p.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY pi.product_id
    ) pur_on ON pur_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT pi.product_id,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS toko_qty
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
        AND COALESCE(p.purchase_date, (p.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY pi.product_id
    ) pur_after ON pur_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT si.product_id, SUM(GREATEST(0, COALESCE(si.qty, 0))) AS qty
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY si.product_id
    ) sal_on ON sal_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT si.product_id, SUM(GREATEST(0, COALESCE(si.qty, 0))) AS qty
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY si.product_id
    ) sal_after ON sal_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT sti.product_id,
             SUM(
               (CASE WHEN st.to_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
               - (CASE WHEN st.from_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
             ) AS toko_delta
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
        AND COALESCE(st.transfer_date, (st.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY sti.product_id
    ) trf_on ON trf_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT sti.product_id,
             SUM(
               (CASE WHEN st.to_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
               - (CASE WHEN st.from_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
             ) AS toko_delta
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
        AND COALESCE(st.transfer_date, (st.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY sti.product_id
    ) trf_after ON trf_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND sai.location = 'TOKO'
        AND COALESCE(sa.adjustment_date, (sa.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY sai.product_id
    ) opn_on ON opn_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND sai.location = 'TOKO'
        AND COALESCE(sa.adjustment_date, (sa.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY sai.product_id
    ) opn_after ON opn_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT rr.product_id, SUM(GREATEST(0, COALESCE(rr.qty, 0))) AS qty
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
        AND rr.reward_type = 'HADIAH_BARANG'
        AND rr.product_id IS NOT NULL
        AND COALESCE(rr.redemption_date, (rr.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY rr.product_id
    ) rwd_on ON rwd_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT rr.product_id, SUM(GREATEST(0, COALESCE(rr.qty, 0))) AS qty
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
        AND rr.reward_type = 'HADIAH_BARANG'
        AND rr.product_id IS NOT NULL
        AND COALESCE(rr.redemption_date, (rr.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY rr.product_id
    ) rwd_after ON rwd_after.product_id = pr.item_id
    WHERE pr.tenant_id = v_tenant_id
      AND pr.product_type = 'FISIK'
  ) t;

  RETURN jsonb_build_object(
    'recap_date', v_target_date,
    'deposit_accounts', v_dep_rows,
    'physical_products', v_prod_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_daily_operational_movements(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_daily_operational_movements(DATE) TO authenticated;

-- 8. RPC Simpan Pemeriksaan Saldo Digital Aktual (Tidak Mengubah Master Saldo Deposit)
CREATE OR REPLACE FUNCTION public.emura_upsert_daily_deposit_check(
  p_recap_date DATE,
  p_shift_code TEXT,
  p_cashier_scope TEXT,
  p_deposit_account_id UUID,
  p_system_opening_balance NUMERIC,
  p_system_in_amount NUMERIC,
  p_system_sold_amount NUMERIC,
  p_system_adjustment_amount NUMERIC,
  p_system_closing_balance NUMERIC,
  p_actual_balance NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_actor_name VARCHAR(150);
  v_store_id UUID;
  v_recap_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_shift_code VARCHAR(32) := UPPER(COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL'));
  v_cashier_scope VARCHAR(64);
  v_dep RECORD;
  v_closing NUMERIC(18,2) := ROUND(COALESCE(p_system_closing_balance, 0), 2);
  v_actual NUMERIC(18,2);
  v_variance NUMERIC(18,2) := 0;
  v_status VARCHAR(24) := 'BELUM_DIPERIKSA';
  v_check_id UUID;
  v_lock_cashier_id UUID := NULL;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menyimpan pemeriksaan saldo digital.';
  END IF;
  IF p_deposit_account_id IS NULL THEN
    RAISE EXCEPTION 'Akun saldo digital wajib dipilih.';
  END IF;
  IF p_actual_balance IS NOT NULL AND p_actual_balance < 0 THEN
    RAISE EXCEPTION 'Saldo aktual tidak boleh bernilai negatif.';
  END IF;

  IF v_role = 'KASIR' THEN
    v_cashier_scope := v_actor_id::TEXT;
  ELSE
    v_cashier_scope := COALESCE(NULLIF(TRIM(p_cashier_scope), ''), 'ALL');
  END IF;

  IF v_cashier_scope <> 'ALL' THEN
    BEGIN
      v_lock_cashier_id := v_cashier_scope::UUID;
    EXCEPTION WHEN invalid_text_representation THEN
      v_lock_cashier_id := NULL;
    END;
  END IF;

  IF v_role <> 'MASTER' AND public.emura_is_recap_shift_closed(v_tenant_id, v_recap_date, v_shift_code, v_lock_cashier_id) THEN
    RAISE EXCEPTION 'Shift % pada tanggal % sudah ditutup (CLOSED). Hanya MASTER yang dapat mengubah data pemeriksaan.',
      v_shift_code, v_recap_date;
  END IF;

  SELECT * INTO v_dep
  FROM public.deposit_accounts
  WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Akun saldo digital tidak ditemukan.';
  END IF;

  SELECT full_name, store_id INTO v_actor_name, v_store_id
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_store_id IS NULL THEN
    v_store_id := v_dep.store_id;
  END IF;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Kasir');

  IF p_actual_balance IS NULL THEN
    v_actual := NULL;
    v_variance := 0;
    v_status := 'BELUM_DIPERIKSA';
  ELSE
    v_actual := ROUND(p_actual_balance, 2);
    v_variance := ROUND(v_actual - v_closing, 2);
    IF ABS(v_variance) < 0.01 THEN
      v_variance := 0;
      v_status := 'SESUAI';
    ELSIF v_variance > 0 THEN
      v_status := 'KELEBIHAN';
    ELSE
      v_status := 'KEKURANGAN';
    END IF;
  END IF;

  INSERT INTO public.daily_deposit_checks (
    tenant_id, store_id, recap_date, shift_code, cashier_scope, deposit_account_id,
    account_name, system_opening_balance, system_in_amount, system_sold_amount,
    system_adjustment_amount, system_closing_balance, actual_balance,
    variance_amount, status, notes, checked_by, checked_by_name, updated_at
  ) VALUES (
    v_tenant_id, v_store_id, v_recap_date, v_shift_code, v_cashier_scope, v_dep.id,
    COALESCE(NULLIF(TRIM(v_dep.account_name), ''), v_dep.provider_name),
    ROUND(COALESCE(p_system_opening_balance, 0), 2),
    ROUND(COALESCE(p_system_in_amount, 0), 2),
    ROUND(COALESCE(p_system_sold_amount, 0), 2),
    ROUND(COALESCE(p_system_adjustment_amount, 0), 2),
    v_closing, v_actual, v_variance, v_status,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    v_actor_id, v_actor_name, NOW()
  )
  ON CONFLICT (tenant_id, store_id, recap_date, shift_code, cashier_scope, deposit_account_id)
  DO UPDATE SET
    account_name = EXCLUDED.account_name,
    system_opening_balance = EXCLUDED.system_opening_balance,
    system_in_amount = EXCLUDED.system_in_amount,
    system_sold_amount = EXCLUDED.system_sold_amount,
    system_adjustment_amount = EXCLUDED.system_adjustment_amount,
    system_closing_balance = EXCLUDED.system_closing_balance,
    actual_balance = EXCLUDED.actual_balance,
    variance_amount = EXCLUDED.variance_amount,
    status = EXCLUDED.status,
    notes = COALESCE(EXCLUDED.notes, public.daily_deposit_checks.notes),
    checked_by = EXCLUDED.checked_by,
    checked_by_name = EXCLUDED.checked_by_name,
    updated_at = NOW()
  RETURNING id INTO v_check_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'CHECK_DAILY_DEPOSIT', 'daily_deposit_checks', v_check_id::TEXT,
    'Cek saldo ' || COALESCE(NULLIF(TRIM(v_dep.account_name), ''), v_dep.provider_name)
      || ' tgl ' || v_recap_date || ' [' || v_shift_code || ']: status ' || v_status
      || CASE WHEN v_actual IS NOT NULL THEN ' (Aktual Rp ' || v_actual || ', Selisih Rp ' || v_variance || ')' ELSE ' (Belum Diisi)' END,
    jsonb_build_object(
      'deposit_account_id', v_dep.id,
      'recap_date', v_recap_date,
      'shift_code', v_shift_code,
      'cashier_scope', v_cashier_scope,
      'actual_balance', v_actual,
      'variance_amount', v_variance,
      'status', v_status
    )
  );

  RETURN jsonb_build_object(
    'id', v_check_id,
    'deposit_account_id', v_dep.id,
    'actual_balance', v_actual,
    'variance_amount', v_variance,
    'status', v_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_upsert_daily_deposit_check(DATE, TEXT, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_upsert_daily_deposit_check(DATE, TEXT, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO authenticated;

-- 9. RPC Simpan Pemeriksaan Stok Fisik Aktual (Tidak Mengubah Master Stok Produk)
CREATE OR REPLACE FUNCTION public.emura_upsert_daily_stock_check(
  p_recap_date DATE,
  p_shift_code TEXT,
  p_cashier_scope TEXT,
  p_product_id UUID,
  p_system_opening_qty NUMERIC,
  p_system_purchased_qty NUMERIC,
  p_system_sold_qty NUMERIC,
  p_system_adjustment_qty NUMERIC,
  p_system_closing_qty NUMERIC,
  p_actual_qty NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_actor_name VARCHAR(150);
  v_store_id UUID;
  v_recap_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_shift_code VARCHAR(32) := UPPER(COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL'));
  v_cashier_scope VARCHAR(64);
  v_prod RECORD;
  v_unit_name VARCHAR(40);
  v_closing NUMERIC(18,3) := ROUND(COALESCE(p_system_closing_qty, 0), 3);
  v_actual NUMERIC(18,3);
  v_variance NUMERIC(18,3) := 0;
  v_status VARCHAR(24) := 'BELUM_DIPERIKSA';
  v_check_id UUID;
  v_lock_cashier_id UUID := NULL;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menyimpan pemeriksaan stok fisik.';
  END IF;
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'Produk barang fisik wajib dipilih.';
  END IF;
  IF p_actual_qty IS NOT NULL AND p_actual_qty < 0 THEN
    RAISE EXCEPTION 'Stok aktual tidak boleh bernilai negatif.';
  END IF;

  IF v_role = 'KASIR' THEN
    v_cashier_scope := v_actor_id::TEXT;
  ELSE
    v_cashier_scope := COALESCE(NULLIF(TRIM(p_cashier_scope), ''), 'ALL');
  END IF;

  IF v_cashier_scope <> 'ALL' THEN
    BEGIN
      v_lock_cashier_id := v_cashier_scope::UUID;
    EXCEPTION WHEN invalid_text_representation THEN
      v_lock_cashier_id := NULL;
    END;
  END IF;

  IF v_role <> 'MASTER' AND public.emura_is_recap_shift_closed(v_tenant_id, v_recap_date, v_shift_code, v_lock_cashier_id) THEN
    RAISE EXCEPTION 'Shift % pada tanggal % sudah ditutup (CLOSED). Hanya MASTER yang dapat mengubah data pemeriksaan stok.',
      v_shift_code, v_recap_date;
  END IF;

  SELECT p.*, u.name AS uom_name
  INTO v_prod
  FROM public.products p
  LEFT JOIN public.units u ON u.id = p.uom_id
  WHERE p.item_id = p_product_id AND p.tenant_id = v_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produk tidak ditemukan.';
  END IF;
  v_unit_name := COALESCE(NULLIF(TRIM(v_prod.uom_name), ''), 'PCS');

  SELECT full_name, store_id INTO v_actor_name, v_store_id
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_store_id IS NULL THEN
    v_store_id := v_prod.store_id;
  END IF;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Kasir');

  IF p_actual_qty IS NULL THEN
    v_actual := NULL;
    v_variance := 0;
    v_status := 'BELUM_DIPERIKSA';
  ELSE
    v_actual := ROUND(p_actual_qty, 3);
    v_variance := ROUND(v_actual - v_closing, 3);
    IF ABS(v_variance) < 0.001 THEN
      v_variance := 0;
      v_status := 'SESUAI';
    ELSIF v_variance > 0 THEN
      v_status := 'KELEBIHAN';
    ELSE
      v_status := 'KEKURANGAN';
    END IF;
  END IF;

  INSERT INTO public.daily_stock_checks (
    tenant_id, store_id, recap_date, shift_code, cashier_scope, product_id,
    sku, item_name, unit_name,
    system_opening_qty, system_purchased_qty, system_sold_qty,
    system_adjustment_qty, system_closing_qty, actual_qty,
    variance_qty, status, notes, checked_by, checked_by_name, updated_at
  ) VALUES (
    v_tenant_id, v_store_id, v_recap_date, v_shift_code, v_cashier_scope, v_prod.item_id,
    v_prod.sku, v_prod.item_name, v_unit_name,
    ROUND(COALESCE(p_system_opening_qty, 0), 3),
    ROUND(COALESCE(p_system_purchased_qty, 0), 3),
    ROUND(COALESCE(p_system_sold_qty, 0), 3),
    ROUND(COALESCE(p_system_adjustment_qty, 0), 3),
    v_closing, v_actual, v_variance, v_status,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    v_actor_id, v_actor_name, NOW()
  )
  ON CONFLICT (tenant_id, store_id, recap_date, shift_code, cashier_scope, product_id)
  DO UPDATE SET
    sku = EXCLUDED.sku,
    item_name = EXCLUDED.item_name,
    unit_name = EXCLUDED.unit_name,
    system_opening_qty = EXCLUDED.system_opening_qty,
    system_purchased_qty = EXCLUDED.system_purchased_qty,
    system_sold_qty = EXCLUDED.system_sold_qty,
    system_adjustment_qty = EXCLUDED.system_adjustment_qty,
    system_closing_qty = EXCLUDED.system_closing_qty,
    actual_qty = EXCLUDED.actual_qty,
    variance_qty = EXCLUDED.variance_qty,
    status = EXCLUDED.status,
    notes = COALESCE(EXCLUDED.notes, public.daily_stock_checks.notes),
    checked_by = EXCLUDED.checked_by,
    checked_by_name = EXCLUDED.checked_by_name,
    updated_at = NOW()
  RETURNING id INTO v_check_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'CHECK_DAILY_STOCK', 'daily_stock_checks', v_check_id::TEXT,
    'Cek stok ' || v_prod.item_name || ' (' || v_prod.sku || ') tgl ' || v_recap_date || ' [' || v_shift_code || ']: '
      || v_status || CASE WHEN v_actual IS NOT NULL THEN ' (Aktual ' || v_actual || ' ' || v_unit_name || ', Selisih ' || v_variance || ')' ELSE ' (Belum Diisi)' END,
    jsonb_build_object(
      'product_id', v_prod.item_id,
      'recap_date', v_recap_date,
      'shift_code', v_shift_code,
      'cashier_scope', v_cashier_scope,
      'actual_qty', v_actual,
      'variance_qty', v_variance,
      'status', v_status
    )
  );

  RETURN jsonb_build_object(
    'id', v_check_id,
    'product_id', v_prod.item_id,
    'actual_qty', v_actual,
    'variance_qty', v_variance,
    'status', v_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_upsert_daily_stock_check(DATE, TEXT, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_upsert_daily_stock_check(DATE, TEXT, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO authenticated;

-- 10. RPC Tambah Biaya Pengeluaran Harian (Single-Source Integration ke Expenses + KAS + GL + Idempotensi)
CREATE OR REPLACE FUNCTION public.emura_add_daily_cash_expense(
  p_recap_date DATE,
  p_shift_code TEXT,
  p_cashier_id UUID,
  p_description TEXT,
  p_amount NUMERIC,
  p_idempotency_key TEXT,
  p_payment_method TEXT DEFAULT 'TUNAI'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_recap_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_shift_code VARCHAR(32) := UPPER(COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL'));
  v_target_cashier_id UUID;
  v_cashier_name VARCHAR(150);
  v_actor_name VARCHAR(150);
  v_store_id UUID;
  v_desc TEXT := TRIM(COALESCE(p_description, ''));
  v_amount NUMERIC(18,2) := ROUND(COALESCE(p_amount, 0), 2);
  v_method VARCHAR(24) := UPPER(COALESCE(NULLIF(TRIM(p_payment_method), ''), 'TUNAI'));
  v_idem TEXT := TRIM(COALESCE(p_idempotency_key, ''));
  v_existing RECORD;
  v_tunai_cash RECORD;
  v_exp_id UUID := NULL;
  v_exp_code VARCHAR(48);
  v_journal_id UUID;
  v_new_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin menambah biaya pengeluaran harian.';
  END IF;
  IF LENGTH(v_desc) = 0 THEN
    RAISE EXCEPTION 'Keterangan pengeluaran wajib diisi.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal pengeluaran harus lebih besar dari Rp 0.';
  END IF;
  IF v_method NOT IN ('TUNAI', 'NON_TUNAI') THEN
    RAISE EXCEPTION 'Metode pengeluaran tidak valid.';
  END IF;
  IF LENGTH(v_idem) = 0 THEN
    v_idem := 'DCE-' || gen_random_uuid()::TEXT;
  END IF;

  -- Idempotency check
  SELECT * INTO v_existing
  FROM public.daily_cash_expenses
  WHERE tenant_id = v_tenant_id AND idempotency_key = v_idem
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'linked_expense_id', v_existing.linked_expense_id,
      'duplicate', TRUE
    );
  END IF;

  IF v_role = 'KASIR' THEN
    v_target_cashier_id := v_actor_id;
  ELSE
    v_target_cashier_id := COALESCE(p_cashier_id, v_actor_id);
  END IF;

  IF v_role <> 'MASTER' AND public.emura_is_recap_shift_closed(v_tenant_id, v_recap_date, v_shift_code, v_target_cashier_id) THEN
    RAISE EXCEPTION 'Shift % pada tanggal % sudah ditutup (CLOSED). Hanya MASTER yang dapat menambah biaya pengeluaran.',
      v_shift_code, v_recap_date;
  END IF;

  SELECT full_name, store_id INTO v_actor_name, v_store_id
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Kasir');

  SELECT full_name INTO v_cashier_name
  FROM public.profiles
  WHERE id = v_target_cashier_id AND tenant_id = v_tenant_id
  LIMIT 1;
  v_cashier_name := COALESCE(NULLIF(TRIM(v_cashier_name), ''), v_actor_name);

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;

  IF v_method = 'TUNAI' THEN
    SELECT * INTO v_tunai_cash
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI'
    ORDER BY is_active DESC, created_at ASC
    LIMIT 1
    FOR UPDATE;

    IF v_tunai_cash.id IS NOT NULL THEN
      IF ROUND(COALESCE(v_tunai_cash.current_balance, 0), 2) < v_amount THEN
        RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pengeluaran tunai Rp %.',
          v_tunai_cash.name, v_tunai_cash.current_balance, v_amount;
      END IF;

      UPDATE public.cash_accounts
      SET current_balance = ROUND(COALESCE(current_balance, 0) - v_amount, 2)
      WHERE id = v_tunai_cash.id AND tenant_id = v_tenant_id;

      v_exp_code := 'BOP-' || TO_CHAR(v_recap_date, 'YYYYMMDD') || '-'
        || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

      INSERT INTO public.expenses (
        tenant_id, store_id, expense_code, entry_type, entry_date,
        description, cash_account_id, amount, created_by
      ) VALUES (
        v_tenant_id, v_store_id, v_exp_code, 'OPERASIONAL', v_recap_date,
        v_desc, v_tunai_cash.id, v_amount, v_actor_id
      ) RETURNING id INTO v_exp_id;

      INSERT INTO public.journal_entries (
        tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
      ) VALUES (
        v_tenant_id, v_store_id, v_recap_date, 'EXPENSE', v_exp_id, v_exp_code,
        'Biaya Pengeluaran Laci: ' || v_desc || ' (' || v_tunai_cash.name || ')',
        v_actor_id
      ) RETURNING id INTO v_journal_id;

      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES
        (v_tenant_id, v_journal_id, '6101', 'Beban Operasional (' || v_desc || ')', v_amount, 0),
        (v_tenant_id, v_journal_id, '1101', v_tunai_cash.name, 0, v_amount);
    END IF;
  END IF;

  INSERT INTO public.daily_cash_expenses (
    tenant_id, store_id, recap_date, shift_code, cashier_id, cashier_name,
    cash_account_id, description, amount, payment_method,
    linked_expense_id, idempotency_key, created_by, created_by_name
  ) VALUES (
    v_tenant_id, v_store_id, v_recap_date, v_shift_code, v_target_cashier_id, v_cashier_name,
    v_tunai_cash.id, v_desc, v_amount, v_method,
    v_exp_id, v_idem, v_actor_id, v_actor_name
  ) RETURNING id INTO v_new_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'ADD_DAILY_CASH_EXPENSE', 'daily_cash_expenses', v_new_id::TEXT,
    'Tambah biaya pengeluaran ' || v_recap_date || ' [' || v_shift_code || ']: ' || v_desc || ' Rp ' || v_amount,
    jsonb_build_object(
      'recap_date', v_recap_date,
      'shift_code', v_shift_code,
      'cashier_id', v_target_cashier_id,
      'amount', v_amount,
      'linked_expense_id', v_exp_id
    )
  );

  RETURN jsonb_build_object(
    'id', v_new_id,
    'linked_expense_id', v_exp_id,
    'duplicate', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_add_daily_cash_expense(DATE, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_add_daily_cash_expense(DATE, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;

-- 11. RPC Soft-Delete / Pembatalan Biaya Pengeluaran Harian (Rollback KAS + Expenses + GL + Audit)
CREATE OR REPLACE FUNCTION public.emura_cancel_daily_cash_expense(
  p_expense_id UUID,
  p_reason TEXT DEFAULT 'Dibatalkan dari Laporan Pendapatan Harian'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_actor_name VARCHAR(150);
  v_row RECORD;
  v_reason TEXT := COALESCE(NULLIF(TRIM(p_reason), ''), 'Dibatalkan oleh pengguna');
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk membatalkan biaya pengeluaran harian.';
  END IF;

  SELECT * INTO v_row
  FROM public.daily_cash_expenses
  WHERE id = p_expense_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan biaya pengeluaran harian tidak ditemukan.';
  END IF;
  IF v_row.is_deleted THEN
    RAISE EXCEPTION 'Biaya pengeluaran ini sudah dibatalkan sebelumnya.';
  END IF;

  IF v_role = 'KASIR' AND v_row.cashier_id <> v_actor_id AND v_row.created_by <> v_actor_id THEN
    RAISE EXCEPTION 'Kasir hanya dapat membatalkan biaya pengeluaran milik shift dirinya sendiri.';
  END IF;

  IF v_role <> 'MASTER' AND public.emura_is_recap_shift_closed(v_tenant_id, v_row.recap_date, v_row.shift_code, v_row.cashier_id) THEN
    RAISE EXCEPTION 'Shift % pada tanggal % sudah ditutup (CLOSED). Penghapusan biaya memerlukan otorisasi MASTER.',
      v_row.shift_code, v_row.recap_date;
  END IF;

  SELECT full_name INTO v_actor_name
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  UPDATE public.daily_cash_expenses
  SET is_deleted = TRUE,
      deleted_at = NOW(),
      deleted_by = v_actor_id,
      deleted_by_name = v_actor_name,
      delete_reason = v_reason
  WHERE id = v_row.id AND tenant_id = v_tenant_id;

  -- Rollback entri expenses, cash_accounts, dan GL terkait jika ada
  IF v_row.linked_expense_id IS NOT NULL THEN
    IF v_row.cash_account_id IS NOT NULL AND v_row.payment_method = 'TUNAI' THEN
      UPDATE public.cash_accounts
      SET current_balance = ROUND(COALESCE(current_balance, 0) + v_row.amount, 2)
      WHERE id = v_row.cash_account_id AND tenant_id = v_tenant_id;
    END IF;

    DELETE FROM public.journal_lines
    WHERE tenant_id = v_tenant_id
      AND journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE tenant_id = v_tenant_id AND reference_id = v_row.linked_expense_id AND reference_type = 'EXPENSE'
      );

    DELETE FROM public.journal_entries
    WHERE tenant_id = v_tenant_id
      AND reference_id = v_row.linked_expense_id
      AND reference_type = 'EXPENSE';

    DELETE FROM public.expenses
    WHERE id = v_row.linked_expense_id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, before_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'CANCEL_DAILY_CASH_EXPENSE', 'daily_cash_expenses', v_row.id::TEXT,
    'Batalkan biaya "' || v_row.description || '" Rp ' || v_row.amount || ' (' || v_reason || ')',
    jsonb_build_object(
      'recap_date', v_row.recap_date,
      'shift_code', v_row.shift_code,
      'amount', v_row.amount,
      'description', v_row.description
    )
  );

  RETURN jsonb_build_object('id', v_row.id, 'cancelled', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_cancel_daily_cash_expense(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_cancel_daily_cash_expense(UUID, TEXT) TO authenticated;

-- 12. RPC Simpan Rekap Operasional Harian v2 (Shift + Laci + Lock Shift + Kompatibel Kekurangan Kasir)
CREATE OR REPLACE FUNCTION public.emura_save_daily_cashier_recap_v2(
  p_recap_date DATE,
  p_shift_code TEXT,
  p_cashier_id UUID,
  p_opening_drawer_cash NUMERIC,
  p_cash_sales_total NUMERIC,
  p_expenses_total NUMERIC,
  p_other_cash_mutation NUMERIC,
  p_drawer_cash_amount NUMERIC,
  p_actual_drawer_checked BOOLEAN,
  p_close_shift BOOLEAN DEFAULT FALSE,
  p_notes TEXT DEFAULT '',
  p_point1_total NUMERIC DEFAULT 0,
  p_point1_details JSONB DEFAULT '[]'::jsonb,
  p_point2_details JSONB DEFAULT '[]'::jsonb,
  p_point3_details JSONB DEFAULT '[]'::jsonb,
  p_deposit_checks_snapshot JSONB DEFAULT '[]'::jsonb,
  p_stock_checks_snapshot JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_store_id UUID;
  v_target_cashier_id UUID;
  v_cashier_name VARCHAR(150);
  v_cashier_username VARCHAR(80);
  v_cashier_role VARCHAR(24);
  v_recap_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_shift_code VARCHAR(32) := UPPER(COALESCE(NULLIF(TRIM(p_shift_code), ''), 'ALL'));
  v_opening NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_opening_drawer_cash, 0)), 2);
  v_cash_in NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_cash_sales_total, 0)), 2);
  v_exp_out NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_expenses_total, 0)), 2);
  v_other_mut NUMERIC(18,2) := ROUND(COALESCE(p_other_cash_mutation, 0), 2);
  v_expected NUMERIC(18,2);
  v_drawer NUMERIC(18,2);
  v_variance NUMERIC(18,2);
  v_status VARCHAR(16);
  v_shift_status VARCHAR(16) := CASE WHEN COALESCE(p_close_shift, FALSE) THEN 'CLOSED' ELSE 'OPEN' END;
  v_recap_no VARCHAR(48);
  v_recap_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menyimpan Laporan Pendapatan Harian.';
  END IF;
  IF NOT COALESCE(p_actual_drawer_checked, FALSE) OR p_drawer_cash_amount IS NULL THEN
    RAISE EXCEPTION 'Uang Tunai Aktual di Laci wajib diisi (isi 0 jika laci kosong) sebelum menyimpan rekap.';
  END IF;
  IF p_drawer_cash_amount < 0 THEN
    RAISE EXCEPTION 'Uang Tunai Aktual di Laci tidak boleh negatif.';
  END IF;

  IF v_role = 'KASIR' THEN
    v_target_cashier_id := v_actor_id;
  ELSE
    v_target_cashier_id := COALESCE(p_cashier_id, v_actor_id);
  END IF;

  IF v_role <> 'MASTER' AND public.emura_is_recap_shift_closed(v_tenant_id, v_recap_date, v_shift_code, v_target_cashier_id) THEN
    RAISE EXCEPTION 'Shift % pada tanggal % sudah ditutup (CLOSED). Hanya MASTER yang dapat menyimpan revisi rekap.',
      v_shift_code, v_recap_date;
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_cashier_name, v_cashier_username, v_cashier_role
  FROM public.profiles
  WHERE id = v_target_cashier_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_cashier_name IS NULL THEN
    SELECT store_id, full_name, username, role::TEXT
    INTO v_store_id, v_cashier_name, v_cashier_username, v_cashier_role
    FROM public.profiles
    WHERE id = v_actor_id AND tenant_id = v_tenant_id
    LIMIT 1;
    v_target_cashier_id := v_actor_id;
  END IF;

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_cashier_name := COALESCE(NULLIF(TRIM(v_cashier_name), ''), 'Kasir');

  v_expected := ROUND(v_opening + v_cash_in - v_exp_out + v_other_mut, 2);
  v_drawer := ROUND(GREATEST(0, p_drawer_cash_amount), 2);
  -- Kompatibel dengan KekuranganKasirPage: varianceAmount = expected - actual (>0 KURANG, <0 LEBIH)
  v_variance := ROUND(v_expected - v_drawer, 2);
  IF v_variance > 0.009 THEN
    v_status := 'KURANG';
  ELSIF v_variance < -0.009 THEN
    v_status := 'LEBIH';
  ELSE
    v_variance := 0;
    v_status := 'PAS';
  END IF;

  v_recap_no := 'RKP-' || TO_CHAR(v_recap_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.daily_cashier_recaps (
    tenant_id, store_id, recap_number, recap_date,
    shift_code, shift_status,
    cashier_id, cashier_name, cashier_username, cashier_role,
    opening_drawer_cash, cash_sales_total, other_cash_mutation,
    point1_total, point2_total, point3_total,
    system_target_total, drawer_cash_amount, variance_amount, status,
    actual_drawer_checked, notes,
    point1_details, point2_details, point3_details,
    deposit_checks_snapshot, stock_checks_snapshot,
    created_by, updated_at, updated_by
  ) VALUES (
    v_tenant_id, v_store_id, v_recap_no, v_recap_date,
    v_shift_code, v_shift_status,
    v_target_cashier_id, v_cashier_name, v_cashier_username, v_cashier_role,
    v_opening, v_cash_in, v_other_mut,
    ROUND(COALESCE(p_point1_total, 0), 2),
    ROUND(v_opening + v_cash_in + v_other_mut, 2),
    v_exp_out,
    v_expected, v_drawer, v_variance, v_status,
    TRUE, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    COALESCE(p_point1_details, '[]'::jsonb),
    COALESCE(p_point2_details, '[]'::jsonb),
    COALESCE(p_point3_details, '[]'::jsonb),
    COALESCE(p_deposit_checks_snapshot, '[]'::jsonb),
    COALESCE(p_stock_checks_snapshot, '[]'::jsonb),
    v_actor_id, NOW(), v_actor_id
  ) RETURNING id INTO v_recap_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'SAVE_DAILY_RECAP_V2', 'daily_cashier_recaps', v_recap_id::TEXT,
    'Rekap Operasional ' || v_recap_no || ' (' || v_cashier_name || ' · ' || v_shift_code || ') status '
      || v_status || ' [' || v_shift_status || '], selisih Rp ' || (v_drawer - v_expected),
    jsonb_build_object(
      'recap_date', v_recap_date,
      'shift_code', v_shift_code,
      'shift_status', v_shift_status,
      'expected_cash', v_expected,
      'actual_cash', v_drawer,
      'variance_amount', v_variance,
      'status', v_status
    )
  );

  RETURN jsonb_build_object(
    'recap_id', v_recap_id,
    'recap_number', v_recap_no,
    'shift_status', v_shift_status,
    'status', v_status,
    'variance_amount', v_variance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_save_daily_cashier_recap_v2(DATE, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, NUMERIC, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_save_daily_cashier_recap_v2(DATE, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, NUMERIC, JSONB, JSONB, JSONB, JSONB, JSONB) TO authenticated;

-- 13. Perbarui HAPUS TRANSAKSI v2 & RESET TOTAL agar turut membersihkan tabel 0021
CREATE OR REPLACE FUNCTION public.emura_reset_transactions_only_v2()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_default_tunai_id UUID;
  v_default_qris_id UUID;
  v_default_trf_id UUID;
  v_deleted_sales INTEGER := 0;
  v_deleted_topups INTEGER := 0;
  v_deleted_deposit_transfers INTEGER := 0;
  v_cash_accounts_updated INTEGER := 0;
  v_cash_net_delta NUMERIC(18,2) := 0;
  v_deposit_accounts_updated INTEGER := 0;
  v_deposit_net_delta NUMERIC(18,2) := 0;
  v_products_updated INTEGER := 0;
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

  PERFORM 1 FROM public.cash_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.deposit_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.sales WHERE tenant_id = v_tenant_id FOR UPDATE;

  SELECT COUNT(*) INTO v_deleted_sales FROM public.sales WHERE tenant_id = v_tenant_id;
  SELECT COUNT(*) INTO v_deleted_topups FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  SELECT COUNT(*) INTO v_deleted_deposit_transfers FROM public.deposit_transfers WHERE tenant_id = v_tenant_id;

  SELECT id INTO v_default_tunai_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI'
  ORDER BY is_active DESC, created_at ASC LIMIT 1;

  SELECT id INTO v_default_qris_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('QRIS', 'EWALLET', 'BANK')
  ORDER BY is_active DESC, CASE account_type WHEN 'QRIS' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  SELECT id INTO v_default_trf_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('BANK', 'EWALLET', 'QRIS')
  ORDER BY is_active DESC, CASE account_type WHEN 'BANK' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  -- 13a. Delta netto Rekening KAS
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(delta_amt), 2) AS net_delta
    FROM (
      SELECT v_default_tunai_id AS acc_id, -s.cash_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.cash_allocated > 0
      UNION ALL
      SELECT COALESCE(s.qris_account_id, v_default_qris_id) AS acc_id, -s.qris_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.qris_allocated > 0
      UNION ALL
      SELECT COALESCE(s.transfer_account_id, v_default_trf_id) AS acc_id, -s.transfer_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.transfer_allocated > 0
      UNION ALL
      SELECT p.cash_account_id AS acc_id, p.paid_amount AS delta_amt
      FROM public.purchases p
      WHERE p.tenant_id = v_tenant_id AND p.cash_account_id IS NOT NULL AND p.paid_amount > 0
      UNION ALL
      SELECT dt.cash_account_id AS acc_id, (dt.nominal + COALESCE(dt.admin_fee, 0)) AS delta_amt
      FROM public.deposit_topups dt
      WHERE dt.tenant_id = v_tenant_id
      UNION ALL
      SELECT e.cash_account_id AS acc_id,
             CASE WHEN e.entry_type = 'MODAL' THEN -e.amount ELSE e.amount END AS delta_amt
      FROM public.expenses e
      WHERE e.tenant_id = v_tenant_id
        AND e.expense_code NOT LIKE 'ADM-DEP-%'
        AND NOT EXISTS (
          SELECT 1 FROM public.deposit_topups dt
          WHERE dt.tenant_id = v_tenant_id AND e.expense_code = 'ADM-' || dt.topup_number
        )
      UNION ALL
      SELECT cp.cash_account_id AS acc_id, -cp.amount AS delta_amt
      FROM public.customer_payments cp
      WHERE cp.tenant_id = v_tenant_id
      UNION ALL
      SELECT ca.id AS acc_id,
             CASE WHEN jl.debit > 0 THEN -jl.debit ELSE jl.credit END AS delta_amt
      FROM public.journal_lines jl
      JOIN public.journal_entries je ON je.id = jl.journal_entry_id AND je.tenant_id = jl.tenant_id
      JOIN public.cash_accounts ca ON ca.tenant_id = v_tenant_id AND ca.name = jl.account_name
      WHERE jl.tenant_id = v_tenant_id
        AND je.reference_type = 'INTERNAL_TRANSFER'
    ) cash_deltas
    WHERE acc_id IS NOT NULL
    GROUP BY acc_id
    HAVING ABS(SUM(delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = GREATEST(0, ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2))
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
    v_cash_accounts_updated := v_cash_accounts_updated + 1;
    v_cash_net_delta := ROUND(v_cash_net_delta + v_rec.net_delta, 2);
  END LOOP;

  -- 13b. Delta netto Saldo Digital
  FOR v_rec IN
    SELECT dep_id, ROUND(SUM(delta_amt), 2) AS net_delta
    FROM (
      SELECT COALESCE(si.deposit_account_id, pr.deposit_account_id) AS dep_id,
             GREATEST(
               ROUND(GREATEST(0, COALESCE(si.purchase_price, 0)) * GREATEST(0, COALESCE(si.qty, 0)), 2),
               CASE
                 WHEN si.deposit_opening_balance IS NOT NULL
                  AND si.deposit_closing_balance IS NOT NULL
                  AND si.deposit_opening_balance > si.deposit_closing_balance
                 THEN ROUND(si.deposit_opening_balance - si.deposit_closing_balance, 2)
                 ELSE 0
               END
             ) AS delta_amt
      FROM public.sale_items si
      JOIN public.sales s
        ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr
        ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND (
          si.product_type = 'SALDO_DIGITAL'
          OR pr.product_type = 'SALDO_DIGITAL'
          OR si.sku = 'DEP-DIRECT'
        )
      UNION ALL
      SELECT dt.deposit_account_id AS dep_id,
             -GREATEST(0, COALESCE(dt.nominal, 0)) AS delta_amt
      FROM public.deposit_topups dt
      WHERE dt.tenant_id = v_tenant_id
      UNION ALL
      SELECT dtr.from_deposit_account_id AS dep_id,
             ROUND(GREATEST(0, COALESCE(dtr.amount, 0)) + GREATEST(0, COALESCE(dtr.admin_fee, 0)), 2) AS delta_amt
      FROM public.deposit_transfers dtr
      WHERE dtr.tenant_id = v_tenant_id
      UNION ALL
      SELECT dtr.to_deposit_account_id AS dep_id,
             -ROUND(GREATEST(0, COALESCE(dtr.amount, 0)), 2) AS delta_amt
      FROM public.deposit_transfers dtr
      WHERE dtr.tenant_id = v_tenant_id
    ) dep_deltas
    WHERE dep_id IS NOT NULL
    GROUP BY dep_id
    HAVING ABS(SUM(delta_amt)) >= 0.005
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = GREATEST(0, ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2))
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
    v_deposit_accounts_updated := v_deposit_accounts_updated + 1;
    v_deposit_net_delta := ROUND(v_deposit_net_delta + v_rec.net_delta, 2);
  END LOOP;

  -- 13c. Delta netto Stok Gudang & Stok Toko
  FOR v_rec IN
    SELECT product_id,
           ROUND(SUM(delta_gudang), 3) AS net_gudang,
           ROUND(SUM(delta_toko), 3) AS net_toko
    FROM (
      SELECT si.product_id, 0::NUMERIC AS delta_gudang, si.qty AS delta_toko
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
      UNION ALL
      SELECT pi.product_id,
             CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'GUDANG' THEN -pi.qty ELSE 0 END AS delta_gudang,
             CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN -pi.qty ELSE 0 END AS delta_toko
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
      UNION ALL
      SELECT sti.product_id,
             (CASE WHEN st.from_location = 'GUDANG' THEN sti.qty ELSE 0 END)
               - (CASE WHEN st.to_location = 'GUDANG' THEN sti.qty ELSE 0 END) AS delta_gudang,
             (CASE WHEN st.from_location = 'TOKO' THEN sti.qty ELSE 0 END)
               - (CASE WHEN st.to_location = 'TOKO' THEN sti.qty ELSE 0 END) AS delta_toko
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
      UNION ALL
      SELECT sai.product_id,
             CASE WHEN sai.location = 'GUDANG' THEN -sai.diff_qty ELSE 0 END AS delta_gudang,
             CASE WHEN sai.location = 'TOKO' THEN -sai.diff_qty ELSE 0 END AS delta_toko
      FROM public.stock_adjustment_items sai
      WHERE sai.tenant_id = v_tenant_id
      UNION ALL
      SELECT rr.product_id, 0::NUMERIC AS delta_gudang, rr.qty AS delta_toko
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
        AND rr.reward_type = 'HADIAH_BARANG'
        AND rr.product_id IS NOT NULL
        AND rr.qty > 0
    ) prod_deltas
    WHERE product_id IS NOT NULL
    GROUP BY product_id
    HAVING ABS(SUM(delta_gudang)) >= 0.0005 OR ABS(SUM(delta_toko)) >= 0.0005
  LOOP
    UPDATE public.products
    SET stock_gudang = GREATEST(0, ROUND(stock_gudang + v_rec.net_gudang, 3)),
        stock_toko = GREATEST(0, ROUND(stock_toko + v_rec.net_toko, 3)),
        stock_qty = GREATEST(0, ROUND(stock_gudang + v_rec.net_gudang, 3))
          + GREATEST(0, ROUND(stock_toko + v_rec.net_toko, 3)),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id AND product_type = 'FISIK';
    v_products_updated := v_products_updated + 1;
  END LOOP;

  -- 13d. Rollback Poin Pelanggan
  FOR v_rec IN
    SELECT cust_id, ROUND(SUM(delta_pts), 2) AS net_pts
    FROM (
      SELECT s.customer_id AS cust_id,
             -FLOOR((s.cash_allocated + s.qris_allocated + s.transfer_allocated) / 10000) AS delta_pts
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.customer_id IS NOT NULL
      UNION ALL
      SELECT cp.customer_id AS cust_id, -COALESCE(cp.points_earned, 0) AS delta_pts
      FROM public.customer_payments cp
      WHERE cp.tenant_id = v_tenant_id
      UNION ALL
      SELECT rr.customer_id AS cust_id, COALESCE(rr.points_used, 0) AS delta_pts
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
    ) pts_deltas
    WHERE cust_id IS NOT NULL
    GROUP BY cust_id
    HAVING ABS(SUM(delta_pts)) >= 0.01
  LOOP
    UPDATE public.customers
    SET points_balance = GREATEST(0, ROUND(points_balance + v_rec.net_pts, 2))
    WHERE id = v_rec.cust_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- 13e. Hapus seluruh data transaksi & pemeriksaan harian
  DELETE FROM public.daily_deposit_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_stock_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cash_expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cashier_recaps WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customer_payments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.reward_redemptions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_lines WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_entries WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_sessions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.expenses WHERE tenant_id = v_tenant_id;

  UPDATE public.customers
  SET total_paid = 0, receivable_balance = 0
  WHERE tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id,
    v_actor_id,
    'Pengaturan',
    'RESET_TRANSACTIONS_V2',
    'tenant_transactions',
    v_tenant_id::TEXT,
    'Reset transaksi v2 (0021): ' || v_deleted_sales || ' nota POS, ' || v_deleted_topups
      || ' top up & ' || v_deleted_deposit_transfers || ' transfer saldo digital dihapus; delta Deposit='
      || v_deposit_net_delta || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0021',
    'deleted_sales', v_deleted_sales,
    'deleted_topups', v_deleted_topups,
    'deleted_deposit_transfers', v_deleted_deposit_transfers,
    'cash_net_delta', v_cash_net_delta,
    'cash_accounts_updated', v_cash_accounts_updated,
    'deposit_net_delta', v_deposit_net_delta,
    'deposit_accounts_updated', v_deposit_accounts_updated,
    'products_updated', v_products_updated
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_reset_transactions_only_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_reset_transactions_only_v2() TO authenticated;

CREATE OR REPLACE FUNCTION public.emura_master_reset_all()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan data dari 0.';
  END IF;

  DELETE FROM public.daily_deposit_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_stock_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cash_expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cashier_recaps WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customer_payments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.reward_redemptions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_lines WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_entries WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_sessions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.custom_expense_categories WHERE tenant_id = v_tenant_id;
  DELETE FROM public.discount_codes WHERE tenant_id = v_tenant_id;
  DELETE FROM public.products WHERE tenant_id = v_tenant_id;
  DELETE FROM public.suppliers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customer_discount_rules WHERE tenant_id = v_tenant_id;
  DELETE FROM public.categories WHERE tenant_id = v_tenant_id;
  DELETE FROM public.product_kinds WHERE tenant_id = v_tenant_id;
  DELETE FROM public.brands WHERE tenant_id = v_tenant_id;
  DELETE FROM public.units WHERE tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id,
    v_actor_id,
    'Master Data',
    'RESET_ALL_FROM_ZERO',
    'tenant_master',
    v_tenant_id::TEXT,
    'Menghapus seluruh transaksi, pemeriksaan harian, master data, jenis produk custom, dan kode promo dari 0'
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

NOTIFY pgrst, 'reload schema';
