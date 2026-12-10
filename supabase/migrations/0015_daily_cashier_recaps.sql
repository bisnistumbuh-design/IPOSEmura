-- =============================================================================
-- EMURA APP — Migrasi 0015: Rekap Pendapatan Harian & Laporan Kekurangan Kasir
-- + Hak Akses Modul (rekap_harian untuk Kasir+; kekurangan_kasir blokir Kasir & Gudang)
-- + RPC Simpan Rekap Harian (Non-GL) & Integrasi Reset 2 Mode
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Tabel Rekap Pendapatan Harian Kasir (Non-GL, Snapshot Balance Pendapatan)
CREATE TABLE IF NOT EXISTS public.daily_cashier_recaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  store_id UUID,
  recap_number VARCHAR(48) NOT NULL,
  recap_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  cashier_id UUID NOT NULL,
  cashier_name VARCHAR(150) NOT NULL,
  cashier_username VARCHAR(80),
  cashier_role VARCHAR(24),
  point1_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  point2_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  point3_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  system_target_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  drawer_cash_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  variance_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('KURANG', 'LEBIH', 'PAS')),
  notes TEXT,
  point1_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  point2_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  point3_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_cashier_recaps_tenant_date
  ON public.daily_cashier_recaps(tenant_id, recap_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_daily_cashier_recaps_cashier
  ON public.daily_cashier_recaps(tenant_id, cashier_id, recap_date DESC);

-- 2. Perbarui Helper RBAC Modul untuk rekap_harian & kekurangan_kasir
CREATE OR REPLACE FUNCTION public.emura_user_has_module(p_module TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_tenant UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_override JSONB;
  v_default BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR v_role IS NULL THEN
    RETURN FALSE;
  END IF;
  IF v_role = 'MASTER' AND p_module = 'pengaturan' THEN
    RETURN TRUE;
  END IF;
  -- Penegakan keras: Laporan Kekurangan Kasir tidak boleh diakses oleh KASIR maupun GUDANG
  IF p_module = 'kekurangan_kasir' AND v_role IN ('KASIR', 'GUDANG') THEN
    RETURN FALSE;
  END IF;

  SELECT module_access INTO v_override
  FROM public.user_permission_overrides
  WHERE tenant_id = v_tenant AND user_id = v_uid
  LIMIT 1;

  IF v_override IS NOT NULL AND v_override ? p_module THEN
    RETURN COALESCE((v_override ->> p_module)::BOOLEAN, FALSE);
  END IF;

  v_default := CASE p_module
    WHEN 'dashboard' THEN TRUE
    WHEN 'pos' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pembelian' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'master' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'akuntansi' THEN v_role IN ('MASTER', 'OWNER', 'KEUANGAN')
    WHEN 'laporan' THEN TRUE
    WHEN 'rekap_harian' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'kekurangan_kasir' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
    WHEN 'pelanggan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pengaturan' THEN v_role IN ('MASTER', 'OWNER')
    ELSE FALSE
  END;

  RETURN v_default;
END;
$$;

-- 3. RLS & Izin Baca daily_cashier_recaps
ALTER TABLE public.daily_cashier_recaps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "daily_cashier_recaps_select_policy" ON public.daily_cashier_recaps;
CREATE POLICY "daily_cashier_recaps_select_policy" ON public.daily_cashier_recaps
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      (
        public.emura_current_role() NOT IN ('KASIR', 'GUDANG')
        AND (
          public.emura_user_has_module('kekurangan_kasir')
          OR public.emura_user_has_module('rekap_harian')
        )
      )
      OR (
        public.emura_current_role() = 'KASIR'
        AND public.emura_user_has_module('rekap_harian')
        AND cashier_id = auth.uid()
      )
    )
  );

GRANT SELECT ON public.daily_cashier_recaps TO authenticated;

-- 4. RPC Simpan Rekap Pendapatan Harian (Non-GL — Tidak Mengubah Saldo/Jurnal)
CREATE OR REPLACE FUNCTION public.emura_save_daily_cashier_recap(
  p_recap_date DATE,
  p_cashier_id UUID,
  p_point1_total NUMERIC,
  p_point2_total NUMERIC,
  p_point3_total NUMERIC,
  p_drawer_cash_amount NUMERIC,
  p_notes TEXT DEFAULT '',
  p_point1_details JSONB DEFAULT '[]'::jsonb,
  p_point2_details JSONB DEFAULT '[]'::jsonb,
  p_point3_details JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_actor_role emura_role := public.emura_current_role();
  v_store_id UUID;
  v_target_cashier_id UUID;
  v_cashier_name VARCHAR(150);
  v_cashier_username VARCHAR(80);
  v_cashier_role VARCHAR(24);
  v_recap_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_p1 NUMERIC(18,2) := ROUND(COALESCE(p_point1_total, 0), 2);
  v_p2 NUMERIC(18,2) := ROUND(COALESCE(p_point2_total, 0), 2);
  v_p3 NUMERIC(18,2) := ROUND(COALESCE(p_point3_total, 0), 2);
  v_drawer NUMERIC(18,2) := ROUND(GREATEST(COALESCE(p_drawer_cash_amount, 0), 0), 2);
  v_target NUMERIC(18,2);
  v_variance NUMERIC(18,2);
  v_status VARCHAR(16);
  v_recap_no VARCHAR(48);
  v_recap_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_actor_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menyimpan Rekap Pendapatan Harian.';
  END IF;

  IF v_actor_role = 'KASIR' THEN
    v_target_cashier_id := v_actor_id;
  ELSE
    v_target_cashier_id := COALESCE(p_cashier_id, v_actor_id);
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

  -- Rumus: Selisih = ((Poin 1 + Poin 2) - Poin 3) - Uang di Laci
  v_target := ROUND(v_p1 + v_p2 - v_p3, 2);
  v_variance := ROUND(v_target - v_drawer, 2);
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
    cashier_id, cashier_name, cashier_username, cashier_role,
    point1_total, point2_total, point3_total,
    system_target_total, drawer_cash_amount, variance_amount, status,
    notes, point1_details, point2_details, point3_details, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_recap_no, v_recap_date,
    v_target_cashier_id, v_cashier_name, v_cashier_username, v_cashier_role,
    v_p1, v_p2, v_p3,
    v_target, v_drawer, v_variance, v_status,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    COALESCE(p_point1_details, '[]'::jsonb),
    COALESCE(p_point2_details, '[]'::jsonb),
    COALESCE(p_point3_details, '[]'::jsonb),
    v_actor_id
  ) RETURNING id INTO v_recap_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Rekap Harian', 'SAVE_DAILY_RECAP', 'daily_cashier_recaps', v_recap_id::TEXT,
    'Rekap Harian ' || v_recap_no || ' (' || v_cashier_name || ') status ' || v_status || ' selisih Rp ' || v_variance
  );

  RETURN jsonb_build_object(
    'recap_id', v_recap_id,
    'recap_number', v_recap_no,
    'status', v_status,
    'variance_amount', v_variance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_save_daily_cashier_recap(DATE, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, JSONB, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_save_daily_cashier_recap(DATE, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, JSONB, JSONB, JSONB) TO authenticated;

-- 5. Perbarui Reset 2 Mode agar turut membersihkan daily_cashier_recaps
CREATE OR REPLACE FUNCTION public.emura_reset_transactions_only()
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
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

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
  DELETE FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_lines WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_entries WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_sessions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.expenses WHERE tenant_id = v_tenant_id;

  UPDATE public.customers
  SET total_paid = 0, receivable_balance = 0
  WHERE tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pengaturan', 'RESET_TRANSACTIONS_ONLY', 'tenant_transactions', v_tenant_id::TEXT,
    'Menghapus seluruh riwayat transaksi, mutasi, stok opname, rekap harian, biaya, dan jurnal dengan mempertahankan Master Data');

  RETURN TRUE;
END;
$$;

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
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan data dari 0.';
  END IF;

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
  VALUES (v_tenant_id, v_actor_id, 'Master Data', 'RESET_ALL_FROM_ZERO', 'tenant_master', v_tenant_id::TEXT,
    'Menghapus seluruh transaksi, stok opname, rekap harian, master data, jenis produk custom, dan kode promo dari 0');

  RETURN TRUE;
END;
$$;
