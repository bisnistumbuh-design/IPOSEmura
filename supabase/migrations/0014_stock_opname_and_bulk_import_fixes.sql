-- =============================================================================
-- EMURA APP — Migrasi 0014: Penyesuaian Stok (Stok Opname) pada Mutasi Stok
-- + Integrasi Penuh Stok Gudang/Toko, Akuntansi (GL), Laba/Rugi, Neraca & Reset
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Tabel Header & Item Penyesuaian Stok (Stok Opname)
CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  store_id UUID,
  adjustment_number VARCHAR(48) NOT NULL,
  adjustment_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  location VARCHAR(16) NOT NULL CHECK (location IN ('GUDANG', 'TOKO')),
  notes TEXT,
  total_plus_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  total_minus_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  net_value_delta NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_by UUID NOT NULL,
  created_by_name VARCHAR(150),
  created_by_username VARCHAR(80),
  created_by_role VARCHAR(24),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_adjustment_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  adjustment_id UUID NOT NULL REFERENCES public.stock_adjustments(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(item_id),
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  location VARCHAR(16) NOT NULL CHECK (location IN ('GUDANG', 'TOKO')),
  system_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  actual_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  diff_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(18,2) NOT NULL DEFAULT 0,
  value_delta NUMERIC(18,2) NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_tenant
  ON public.stock_adjustments(tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_adjustment_items_adj
  ON public.stock_adjustment_items(adjustment_id);

-- 2. RLS & Izin Baca
ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_adjustment_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stock_adjustments_select_policy" ON public.stock_adjustments;
CREATE POLICY "stock_adjustments_select_policy" ON public.stock_adjustments
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('laporan') OR public.emura_user_can_view_finance())
  );

DROP POLICY IF EXISTS "stock_adjustment_items_select_policy" ON public.stock_adjustment_items;
CREATE POLICY "stock_adjustment_items_select_policy" ON public.stock_adjustment_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('laporan') OR public.emura_user_can_view_finance())
  );

GRANT SELECT ON public.stock_adjustments, public.stock_adjustment_items TO authenticated;

-- 3. RPC Posting Stok Opname & Penyesuaian Stok (Atomik: Stok + Jurnal GL + Audit)
CREATE OR REPLACE FUNCTION public.emura_post_stock_adjustment(
  p_adjustment_date DATE,
  p_location TEXT,
  p_notes TEXT,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_store_id UUID;
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_location VARCHAR(16) := UPPER(TRIM(COALESCE(p_location, '')));
  v_jakarta_date DATE := COALESCE(p_adjustment_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_item JSONB;
  v_seen_ids UUID[] := ARRAY[]::UUID[];
  v_product_id UUID;
  v_actual_qty NUMERIC(18,3);
  v_system_qty NUMERIC(18,3);
  v_diff_qty NUMERIC(18,3);
  v_unit_cost NUMERIC(18,2);
  v_value_delta NUMERIC(18,2);
  v_reason TEXT;
  v_prod RECORD;
  v_after_gudang NUMERIC(18,3);
  v_after_toko NUMERIC(18,3);
  v_total_plus_qty NUMERIC(18,3) := 0;
  v_total_minus_qty NUMERIC(18,3) := 0;
  v_total_gain_val NUMERIC(18,2) := 0;
  v_total_loss_val NUMERIC(18,2) := 0;
  v_net_value_delta NUMERIC(18,2) := 0;
  v_changed_count INTEGER := 0;
  v_adj_no VARCHAR(48);
  v_adj_id UUID;
  v_journal_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_actor_name, v_actor_username, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF COALESCE(UPPER(v_actor_role), '') NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG') THEN
    RAISE EXCEPTION 'Akses ditolak: fitur Penyesuaian Stok (Stok Opname) tidak tersedia untuk peran Kasir atau Keuangan.';
  END IF;
  IF NOT public.emura_user_has_module('pembelian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk penyesuaian stok opname.';
  END IF;
  IF v_location NOT IN ('GUDANG', 'TOKO') THEN
    RAISE EXCEPTION 'Lokasi stok opname tidak valid (wajib GUDANG atau TOKO).';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang dipilih untuk penyesuaian stok opname.';
  END IF;

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  v_adj_no := 'OPN-' || TO_CHAR(v_jakarta_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.stock_adjustments (
    tenant_id, store_id, adjustment_number, adjustment_date, location,
    notes, total_plus_qty, total_minus_qty, net_value_delta,
    created_by, created_by_name, created_by_username, created_by_role
  ) VALUES (
    v_tenant_id, v_store_id, v_adj_no, v_jakarta_date, v_location,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), 0, 0, 0,
    v_actor_id, v_actor_name, v_actor_username, v_actor_role
  ) RETURNING id INTO v_adj_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
    v_actual_qty := ROUND(COALESCE((v_item ->> 'actual_qty')::NUMERIC, -1), 3);
    v_reason := NULLIF(TRIM(COALESCE(v_item ->> 'reason', '')), '');

    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'Barang stok opname wajib dipilih.';
    END IF;
    IF v_product_id = ANY(v_seen_ids) THEN
      RAISE EXCEPTION 'Barang terduplikasi pada daftar stok opname.';
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_product_id);

    IF v_actual_qty < 0 THEN
      RAISE EXCEPTION 'Jumlah stok fisik opname tidak boleh negatif.';
    END IF;

    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id
    FOR UPDATE;

    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_product_id;
    END IF;

    v_system_qty := CASE WHEN v_location = 'GUDANG'
      THEN COALESCE(v_prod.stock_gudang, 0)
      ELSE COALESCE(v_prod.stock_toko, 0)
    END;
    v_diff_qty := ROUND(v_actual_qty - v_system_qty, 3);

    IF ABS(v_diff_qty) < 0.0001 THEN
      CONTINUE;
    END IF;

    v_unit_cost := ROUND(GREATEST(COALESCE(v_prod.purchase_price, 0), 0), 2);
    v_value_delta := ROUND(v_diff_qty * v_unit_cost, 2);
    v_after_gudang := CASE WHEN v_location = 'GUDANG' THEN v_actual_qty ELSE COALESCE(v_prod.stock_gudang, 0) END;
    v_after_toko := CASE WHEN v_location = 'TOKO' THEN v_actual_qty ELSE COALESCE(v_prod.stock_toko, 0) END;

    IF v_reason IS NULL THEN
      v_reason := CASE WHEN v_diff_qty < 0 THEN 'Stok Minus Opname' ELSE 'Stok Lebih Opname' END;
    END IF;

    INSERT INTO public.stock_adjustment_items (
      tenant_id, adjustment_id, product_id, sku, item_name, location,
      system_qty, actual_qty, diff_qty, unit_cost, value_delta, reason
    ) VALUES (
      v_tenant_id, v_adj_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_location,
      v_system_qty, v_actual_qty, v_diff_qty, v_unit_cost, v_value_delta, v_reason
    );

    UPDATE public.products
    SET stock_gudang = v_after_gudang,
        stock_toko = v_after_toko,
        stock_qty = ROUND(v_after_gudang + v_after_toko, 3),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;

    IF v_diff_qty > 0 THEN
      v_total_plus_qty := ROUND(v_total_plus_qty + v_diff_qty, 3);
      v_total_gain_val := ROUND(v_total_gain_val + v_value_delta, 2);
    ELSE
      v_total_minus_qty := ROUND(v_total_minus_qty + ABS(v_diff_qty), 3);
      v_total_loss_val := ROUND(v_total_loss_val + ABS(v_value_delta), 2);
    END IF;
    v_changed_count := v_changed_count + 1;
  END LOOP;

  IF v_changed_count = 0 THEN
    RAISE EXCEPTION 'Tidak ada selisih stok (Stok Fisik Opname sama dengan Stok Sistem).';
  END IF;

  v_net_value_delta := ROUND(v_total_gain_val - v_total_loss_val, 2);

  UPDATE public.stock_adjustments
  SET total_plus_qty = v_total_plus_qty,
      total_minus_qty = v_total_minus_qty,
      net_value_delta = v_net_value_delta
  WHERE id = v_adj_id AND tenant_id = v_tenant_id;

  IF v_total_loss_val > 0 OR v_total_gain_val > 0 THEN
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_store_id, v_jakarta_date, 'STOCK_OPNAME', v_adj_id, v_adj_no,
      'Penyesuaian Stok Opname ' || v_location || ' (' || v_changed_count || ' SKU: +' || v_total_plus_qty || ' / -' || v_total_minus_qty || ' unit)',
      v_actor_id
    ) RETURNING id INTO v_journal_id;

    IF v_total_loss_val > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES
        (v_tenant_id, v_journal_id, '5102', 'Beban Selisih / Penyusutan Stok Opname (' || v_location || ')', v_total_loss_val, 0),
        (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang (' || v_location || ')', 0, v_total_loss_val);
    END IF;

    IF v_total_gain_val > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES
        (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang (' || v_location || ')', v_total_gain_val, 0),
        (v_tenant_id, v_journal_id, '4109', 'Pendapatan Penyesuaian Stok Opname (' || v_location || ')', 0, v_total_gain_val);
    END IF;
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Pembelian', 'STOCK_OPNAME', 'stock_adjustments', v_adj_id::TEXT,
    'Stok Opname ' || v_adj_no || ' [' || v_location || ']: ' || v_changed_count || ' SKU (+' || v_total_plus_qty || ' / -' || v_total_minus_qty || ' unit) oleh ' || v_actor_name || COALESCE(' (' || v_actor_role || ')', '')
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj_id,
    'adjustment_number', v_adj_no,
    'changed_count', v_changed_count,
    'net_value_delta', v_net_value_delta
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_stock_adjustment(DATE, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_stock_adjustment(DATE, TEXT, TEXT, JSONB) TO authenticated;

-- 4. Perbarui Reset 2 Mode agar turut membersihkan stock_adjustments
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
    'Menghapus seluruh riwayat transaksi, mutasi, stok opname, biaya, dan jurnal dengan mempertahankan Master Data');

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
    'Menghapus seluruh transaksi, stok opname, master data, jenis produk custom, dan kode promo dari 0');

  RETURN TRUE;
END;
$$;
