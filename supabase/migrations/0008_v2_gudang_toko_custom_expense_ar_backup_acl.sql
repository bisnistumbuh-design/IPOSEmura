-- EMURA APP — Migrasi 0008: Stok Gudang & Toko, Mutasi Barang, Biaya Custom,
-- Pembayaran Piutang & Tukar Poin Reward, Ceklist Hak Akses per Akun,
-- Reset 2 Mode (Transaksi vs Nol), & Restore Backup JSON.
-- Aman dijalankan ulang (idempoten) pada Supabase SQL Editor setelah 0007 / EMURA_BOOTSTRAP_ONE_CLICK.sql.

-- 1. Stok Ganda (Gudang & Toko) + Lokasi Pembelian + Tabel Mutasi Gudang -> Toko
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS stock_gudang NUMERIC(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stock_toko NUMERIC(18,3) NOT NULL DEFAULT 0;

UPDATE public.products
SET stock_toko = GREATEST(0, stock_qty),
    stock_gudang = 0
WHERE stock_gudang = 0 AND stock_toko = 0 AND stock_qty > 0;

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS target_location VARCHAR(16) NOT NULL DEFAULT 'GUDANG';

ALTER TABLE public.purchases
  DROP CONSTRAINT IF EXISTS purchases_target_location_check;
ALTER TABLE public.purchases
  ADD CONSTRAINT purchases_target_location_check CHECK (target_location IN ('GUDANG', 'TOKO'));

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  transfer_number VARCHAR(48) NOT NULL,
  transfer_date DATE NOT NULL DEFAULT CURRENT_DATE,
  from_location VARCHAR(16) NOT NULL DEFAULT 'GUDANG' CHECK (from_location IN ('GUDANG', 'TOKO')),
  to_location VARCHAR(16) NOT NULL DEFAULT 'TOKO' CHECK (to_location IN ('GUDANG', 'TOKO')),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, transfer_number)
);

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  transfer_id UUID NOT NULL REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Kategori Biaya Custom
CREATE TABLE IF NOT EXISTS public.custom_expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  account_code VARCHAR(16) NOT NULL DEFAULT '6109',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS custom_category_id UUID REFERENCES public.custom_expense_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS custom_category_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS account_code VARCHAR(16);

-- 3. Pembayaran Piutang Pelanggan & Penukaran Poin Reward (Potongan Belanja & Hadiah Barang)
CREATE TABLE IF NOT EXISTS public.customer_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  payment_number VARCHAR(48) NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_name VARCHAR(150) NOT NULL,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  cash_account_name VARCHAR(120) NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  points_earned NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, payment_number)
);

CREATE TABLE IF NOT EXISTS public.reward_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  redemption_number VARCHAR(48) NOT NULL,
  redemption_date DATE NOT NULL DEFAULT CURRENT_DATE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_name VARCHAR(150) NOT NULL,
  reward_type VARCHAR(24) NOT NULL CHECK (reward_type IN ('DISKON_TAGIHAN', 'HADIAH_BARANG')),
  points_used NUMERIC(18,2) NOT NULL CHECK (points_used > 0),
  discount_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  voucher_code VARCHAR(48),
  product_id UUID,
  product_sku VARCHAR(64),
  product_name VARCHAR(200),
  qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, redemption_number)
);

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS reward_redemption_id UUID REFERENCES public.reward_redemptions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reward_discount_amount NUMERIC(18,2) NOT NULL DEFAULT 0;

-- 4. Ceklist Hak Akses Per Akun (Default Peran + Override Per Akun)
CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module_access JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensitive_finance_allowed BOOLEAN,
  updated_by UUID REFERENCES auth.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_tenant ON public.stock_transfers(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_payments_tenant ON public.customer_payments(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reward_redemptions_tenant ON public.reward_redemptions(tenant_id, created_at DESC);

-- Helper Resolusi Izin Efektif (Override Per Akun ?? Default Peran)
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
    WHEN 'pelanggan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pengaturan' THEN v_role IN ('MASTER', 'OWNER')
    ELSE FALSE
  END;

  RETURN v_default;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_user_can_view_finance()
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
  v_flag BOOLEAN;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT sensitive_finance_allowed INTO v_flag
  FROM public.user_permission_overrides
  WHERE tenant_id = v_tenant AND user_id = v_uid
  LIMIT 1;

  IF v_flag IS NOT NULL THEN
    RETURN v_flag;
  END IF;

  RETURN v_role IN ('MASTER', 'OWNER', 'KEUANGAN');
END;
$$;

-- RLS Tabel Baru & Penyelarasan Override Izin
ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stock_transfers_select_policy" ON public.stock_transfers;
CREATE POLICY "stock_transfers_select_policy" ON public.stock_transfers
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('pembelian'));

DROP POLICY IF EXISTS "stock_transfer_items_select_policy" ON public.stock_transfer_items;
CREATE POLICY "stock_transfer_items_select_policy" ON public.stock_transfer_items
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('pembelian'));

DROP POLICY IF EXISTS "custom_expense_categories_select_policy" ON public.custom_expense_categories;
CREATE POLICY "custom_expense_categories_select_policy" ON public.custom_expense_categories
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "customer_payments_select_policy" ON public.customer_payments;
CREATE POLICY "customer_payments_select_policy" ON public.customer_payments
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_user_has_module('pelanggan') OR public.emura_user_can_view_finance()));

DROP POLICY IF EXISTS "reward_redemptions_select_policy" ON public.reward_redemptions;
CREATE POLICY "reward_redemptions_select_policy" ON public.reward_redemptions
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('pos')));

DROP POLICY IF EXISTS "user_permission_overrides_select_policy" ON public.user_permission_overrides;
CREATE POLICY "user_permission_overrides_select_policy" ON public.user_permission_overrides
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (user_id = auth.uid() OR public.emura_current_role() IN ('MASTER', 'OWNER'))
  );

DROP POLICY IF EXISTS "journal_lines_select_finance" ON public.journal_lines;
CREATE POLICY "journal_lines_select_finance" ON public.journal_lines
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_can_view_finance());

GRANT SELECT ON
  public.stock_transfers,
  public.stock_transfer_items,
  public.custom_expense_categories,
  public.customer_payments,
  public.reward_redemptions,
  public.user_permission_overrides
TO authenticated;

-- 5. Upgrade emura_post_purchase (mendukung Lokasi Masuk: GUDANG atau TOKO)
DROP FUNCTION IF EXISTS public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB);
CREATE OR REPLACE FUNCTION public.emura_post_purchase(
  p_supplier_id UUID,
  p_supplier_invoice_no TEXT,
  p_purchase_date DATE,
  p_payment_method TEXT,
  p_cash_account_id UUID,
  p_other_cost NUMERIC,
  p_notes TEXT,
  p_items JSONB,
  p_target_location TEXT DEFAULT 'GUDANG'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_supplier RECORD;
  v_cash RECORD;
  v_store_id UUID;
  v_item JSONB;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_unit_cost NUMERIC(18,2);
  v_line_total NUMERIC(18,2);
  v_expiry DATE;
  v_warranty_months INTEGER;
  v_warranty_until DATE;
  v_subtotal NUMERIC(18,2) := 0;
  v_other_cost NUMERIC(18,2) := GREATEST(0, COALESCE(p_other_cost, 0));
  v_grand_total NUMERIC(18,2) := 0;
  v_payment_method VARCHAR(24) := UPPER(COALESCE(p_payment_method, 'KREDIT'));
  v_target_loc VARCHAR(16) := UPPER(COALESCE(p_target_location, 'GUDANG'));
  v_payment_status VARCHAR(24);
  v_invoice_number VARCHAR(48);
  v_purchase_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('pembelian') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mencatat pembelian barang.';
  END IF;
  IF v_target_loc NOT IN ('GUDANG', 'TOKO') THEN
    RAISE EXCEPTION 'Lokasi masuk pembelian harus GUDANG atau TOKO.';
  END IF;
  IF v_payment_method NOT IN ('KREDIT', 'TUNAI_KAS') THEN
    RAISE EXCEPTION 'Metode pembayaran pembelian tidak valid.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 item barang wajib dimasukkan.';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id = p_supplier_id AND tenant_id = v_tenant_id AND is_active = TRUE;
  IF v_supplier.id IS NULL THEN RAISE EXCEPTION 'Supplier aktif tidak ditemukan.'; END IF;

  SELECT store_id INTO v_store_id FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Produk fisik % tidak ditemukan.', v_product_id;
    END IF;
    v_subtotal := v_subtotal + ROUND(v_qty * v_unit_cost, 2);
  END LOOP;

  v_grand_total := ROUND(v_subtotal + v_other_cost, 2);
  IF v_grand_total <= 0 THEN RAISE EXCEPTION 'Grand total pembelian harus lebih dari 0.'; END IF;

  IF v_payment_method = 'TUNAI_KAS' THEN
    SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_cash.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.'; END IF;
    IF v_cash.current_balance < v_grand_total THEN RAISE EXCEPTION 'Saldo % tidak mencukupi.', v_cash.name; END IF;
    UPDATE public.cash_accounts SET current_balance = current_balance - v_grand_total WHERE id = v_cash.id;
    v_payment_status := 'LUNAS';
  ELSE
    v_payment_status := 'BELUM_LUNAS';
  END IF;

  v_invoice_number := 'PO-' || TO_CHAR(COALESCE(p_purchase_date, CURRENT_DATE), 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.purchases (
    tenant_id, store_id, invoice_number, supplier_invoice_no, purchase_date,
    supplier_id, supplier_name, target_location, payment_method, cash_account_id, payment_status,
    subtotal, other_cost, grand_total, paid_amount, remaining_debt, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
    COALESCE(p_purchase_date, CURRENT_DATE), v_supplier.id, v_supplier.name, v_target_loc, v_payment_method,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_cash.id ELSE NULL END, v_payment_status,
    v_subtotal, v_other_cost, v_grand_total,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_grand_total ELSE 0 END,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 0 ELSE v_grand_total END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_purchase_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    v_line_total := ROUND(v_qty * v_unit_cost, 2);
    v_expiry := NULLIF(TRIM(COALESCE(v_item ->> 'expiry_date', '')), '')::DATE;
    v_warranty_months := GREATEST(0, COALESCE((v_item ->> 'warranty_months')::INTEGER, 0));
    v_warranty_until := NULLIF(TRIM(COALESCE(v_item ->> 'warranty_until', '')), '')::DATE;
    IF v_warranty_months > 0 AND v_warranty_until IS NULL THEN
      v_warranty_until := (COALESCE(p_purchase_date, CURRENT_DATE) + (v_warranty_months || ' months')::INTERVAL)::DATE;
    END IF;

    SELECT p.*, c.code AS cat_code INTO v_prod
    FROM public.products p LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE p.item_id = v_product_id AND p.tenant_id = v_tenant_id;

    INSERT INTO public.purchase_items (
      tenant_id, purchase_id, product_id, sku, item_name, category_code,
      qty, unit_cost, line_total, expiry_date, warranty_months, warranty_until
    ) VALUES (
      v_tenant_id, v_purchase_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.cat_code,
      v_qty, v_unit_cost, v_line_total, v_expiry, v_warranty_months, v_warranty_until
    );

    UPDATE public.products
    SET stock_gudang = CASE WHEN v_target_loc = 'GUDANG' THEN stock_gudang + v_qty ELSE stock_gudang END,
        stock_toko = CASE WHEN v_target_loc = 'TOKO' THEN stock_toko + v_qty ELSE stock_toko END,
        stock_qty = stock_gudang + stock_toko + v_qty,
        purchase_price = v_unit_cost,
        supplier_id = COALESCE(supplier_id, v_supplier.id),
        expiry_date = COALESCE(v_expiry, expiry_date),
        warranty_months = CASE WHEN v_warranty_months > 0 THEN v_warranty_months ELSE warranty_months END,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, COALESCE(p_purchase_date, CURRENT_DATE), 'PURCHASE', v_purchase_id, v_invoice_number,
    'Pembelian [' || v_target_loc || '] ' || v_invoice_number || ' dari ' || v_supplier.name, v_actor_id
  ) RETURNING id INTO v_journal_id;

  IF v_subtotal > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', v_subtotal, 0);
  END IF;
  IF v_other_cost > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '5102', 'Biaya Angkut & Lain Pembelian', v_other_cost, 0);
  END IF;
  IF v_payment_method = 'KREDIT' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_supplier.name || ')', 0, v_grand_total);
  ELSE
    v_cash_gl_code := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_grand_total);
  END IF;

  RETURN jsonb_build_object('purchase_id', v_purchase_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total, 'target_location', v_target_loc);
END;
$$;

-- 6. RPC Mutasi Barang Gudang -> Toko
CREATE OR REPLACE FUNCTION public.emura_post_stock_transfer(
  p_transfer_date DATE,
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
  v_item JSONB;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_transfer_no VARCHAR(48);
  v_transfer_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('pembelian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk mutasi barang Gudang ke Toko.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang dipilih untuk mutasi Gudang -> Toko.';
  END IF;

  SELECT store_id INTO v_store_id FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty mutasi harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_product_id;
    END IF;
    IF v_prod.stock_gudang < v_qty THEN
      RAISE EXCEPTION 'Stok Gudang % tidak cukup (tersedia %, diminta %).', v_prod.item_name, v_prod.stock_gudang, v_qty;
    END IF;
  END LOOP;

  v_transfer_no := 'MTG-' || TO_CHAR(COALESCE(p_transfer_date, CURRENT_DATE), 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.stock_transfers (
    tenant_id, store_id, transfer_number, transfer_date, from_location, to_location, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_transfer_no, COALESCE(p_transfer_date, CURRENT_DATE), 'GUDANG', 'TOKO',
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_transfer_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;

    INSERT INTO public.stock_transfer_items (tenant_id, transfer_id, product_id, sku, item_name, qty)
    VALUES (v_tenant_id, v_transfer_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_qty);

    UPDATE public.products
    SET stock_gudang = GREATEST(0, stock_gudang - v_qty),
        stock_toko = stock_toko + v_qty,
        stock_qty = GREATEST(0, stock_gudang - v_qty) + (stock_toko + v_qty),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pembelian', 'STOCK_TRANSFER', 'stock_transfers', v_transfer_id::TEXT,
    'Mutasi barang Gudang -> Toko ' || v_transfer_no);

  RETURN jsonb_build_object('transfer_id', v_transfer_id, 'transfer_number', v_transfer_no);
END;
$$;

-- 7. Upgrade emura_post_pos_sale (Potong STOK TOKO SAJA + opsi Voucher Poin Reward)
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB);
CREATE OR REPLACE FUNCTION public.emura_post_pos_sale(
  p_customer_id UUID,
  p_is_unpaid BOOLEAN,
  p_cash_allocated NUMERIC,
  p_qris_allocated NUMERIC,
  p_transfer_allocated NUMERIC,
  p_transfer_account_id UUID,
  p_change_due NUMERIC,
  p_discount_total NUMERIC,
  p_idempotency_key TEXT,
  p_items JSONB,
  p_reward_redemption_id UUID DEFAULT NULL,
  p_reward_discount NUMERIC DEFAULT 0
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
  v_cashier_name VARCHAR(150);
  v_existing_sale RECORD;
  v_customer RECORD;
  v_reward RECORD;
  v_item JSONB;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_disc_unit NUMERIC(18,2);
  v_net_unit NUMERIC(18,2);
  v_line_total NUMERIC(18,2);
  v_subtotal NUMERIC(18,2) := 0;
  v_phys_cogs NUMERIC(18,2) := 0;
  v_dig_cogs NUMERIC(18,2) := 0;
  v_cogs_total NUMERIC(18,2) := 0;
  v_discount_total NUMERIC(18,2) := GREATEST(0, COALESCE(p_discount_total, 0));
  v_reward_discount NUMERIC(18,2) := GREATEST(0, COALESCE(p_reward_discount, 0));
  v_grand_total NUMERIC(18,2) := 0;
  v_cash_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_cash_allocated, 0));
  v_qris_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_qris_allocated, 0));
  v_transfer_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_transfer_allocated, 0));
  v_paid_total NUMERIC(18,2) := 0;
  v_receivable NUMERIC(18,2) := 0;
  v_payment_status VARCHAR(24);
  v_invoice_number VARCHAR(48);
  v_sale_id UUID;
  v_journal_id UUID;
  v_safe_transfer_acc UUID := NULL;
  v_transfer_acc_name VARCHAR(120) := 'Bank Transfer';
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('pos') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin membuat transaksi POS.';
  END IF;
  IF p_idempotency_key IS NULL OR LENGTH(TRIM(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'Kunci idempotensi wajib diisi.';
  END IF;

  SELECT id, invoice_number, grand_total INTO v_existing_sale
  FROM public.sales WHERE tenant_id = v_tenant_id AND idempotency_key = TRIM(p_idempotency_key) LIMIT 1;
  IF v_existing_sale.id IS NOT NULL THEN
    RETURN jsonb_build_object('sale_id', v_existing_sale.id, 'invoice_number', v_existing_sale.invoice_number, 'grand_total', v_existing_sale.grand_total);
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Keranjang transaksi POS masih kosong.';
  END IF;

  SELECT store_id, full_name INTO v_store_id, v_cashier_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_customer.id IS NULL THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
  END IF;
  IF COALESCE(p_is_unpaid, FALSE) AND (v_customer.id IS NULL OR v_customer.code = 'UMUM') THEN
    RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.';
  END IF;

  IF p_reward_redemption_id IS NOT NULL THEN
    SELECT * INTO v_reward FROM public.reward_redemptions
    WHERE id = p_reward_redemption_id AND tenant_id = v_tenant_id AND is_used = FALSE AND reward_type = 'DISKON_TAGIHAN' FOR UPDATE;
    IF v_reward.id IS NULL THEN RAISE EXCEPTION 'Voucher poin reward tidak valid atau sudah terpakai.'; END IF;
    v_reward_discount := LEAST(v_reward.discount_amount, v_reward_discount);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty item harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF v_prod.item_id IS NULL THEN RAISE EXCEPTION 'Produk tidak ditemukan atau nonaktif.'; END IF;
    -- Aturan resmi: POS hanya memotong STOK TOKO
    IF v_prod.product_type = 'FISIK' AND v_prod.stock_toko < v_qty THEN
      RAISE EXCEPTION 'Stok Toko % tidak mencukupi (Stok Toko %, Gudang %, diminta %).', v_prod.item_name, v_prod.stock_toko, v_prod.stock_gudang, v_qty;
    END IF;
    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_qty, 2);
    IF v_prod.product_type = 'FISIK' THEN v_phys_cogs := v_phys_cogs + ROUND(v_prod.purchase_price * v_qty, 2);
    ELSE v_dig_cogs := v_dig_cogs + ROUND(v_prod.purchase_price * v_qty, 2); END IF;
  END LOOP;

  v_cogs_total := ROUND(v_phys_cogs + v_dig_cogs, 2);
  v_grand_total := GREATEST(0, ROUND(v_subtotal - v_discount_total - v_reward_discount, 2));

  IF COALESCE(p_is_unpaid, FALSE) THEN
    v_cash_alloc := 0; v_qris_alloc := 0; v_transfer_alloc := 0;
    v_receivable := v_grand_total; v_payment_status := 'BELUM_DIBAYAR';
  ELSE
    v_paid_total := v_cash_alloc + v_qris_alloc + v_transfer_alloc;
    IF v_paid_total + 0.01 < v_grand_total THEN
      RAISE EXCEPTION 'Nominal pembayaran kurang dari total tagihan nota.';
    END IF;
    v_receivable := 0; v_payment_status := 'LUNAS';
  END IF;

  IF p_transfer_account_id IS NOT NULL THEN
    SELECT id, name INTO v_safe_transfer_acc, v_transfer_acc_name
    FROM public.cash_accounts WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id LIMIT 1;
  END IF;

  v_invoice_number := 'INV-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.sales (
    tenant_id, store_id, invoice_number, customer_id, payment_status,
    subtotal, discount_total, grand_total, cogs_total, idempotency_key,
    created_by, cashier_name, cash_allocated, qris_allocated, transfer_allocated,
    receivable_amount, change_due, transfer_account_id, reward_redemption_id, reward_discount_amount
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, p_customer_id, v_payment_status,
    v_subtotal, v_discount_total, v_grand_total, v_cogs_total, TRIM(p_idempotency_key),
    v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc,
    v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_transfer_acc, p_reward_redemption_id, v_reward_discount
  ) RETURNING id INTO v_sale_id;

  IF v_reward.id IS NOT NULL THEN
    UPDATE public.reward_redemptions SET is_used = TRUE WHERE id = v_reward.id;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    v_net_unit := GREATEST(0, v_prod.selling_price - v_disc_unit);
    v_line_total := ROUND(v_net_unit * v_qty, 2);

    INSERT INTO public.sale_items (
      tenant_id, sale_id, product_id, sku, item_name, product_type, qty, unit_price, purchase_price, line_total
    ) VALUES (
      v_tenant_id, v_sale_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.product_type, v_qty, v_net_unit, v_prod.purchase_price, v_line_total
    );

    IF v_prod.product_type = 'FISIK' THEN
      UPDATE public.products
      SET stock_toko = GREATEST(0, stock_toko - v_qty),
          stock_qty = stock_gudang + GREATEST(0, stock_toko - v_qty),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
    END IF;
  END LOOP;

  IF v_cash_alloc > 0 THEN
    UPDATE public.cash_accounts SET current_balance = current_balance + v_cash_alloc
    WHERE id = (SELECT id FROM public.cash_accounts WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI' AND is_active = TRUE ORDER BY created_at LIMIT 1);
  END IF;
  IF v_qris_alloc > 0 THEN
    UPDATE public.cash_accounts SET current_balance = current_balance + v_qris_alloc
    WHERE id = (SELECT id FROM public.cash_accounts WHERE tenant_id = v_tenant_id AND account_type = 'QRIS' AND is_active = TRUE ORDER BY created_at LIMIT 1);
  END IF;
  IF v_transfer_alloc > 0 AND v_safe_transfer_acc IS NOT NULL THEN
    UPDATE public.cash_accounts SET current_balance = current_balance + v_transfer_alloc WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id;
  END IF;

  IF v_customer.id IS NOT NULL THEN
    UPDATE public.customers
    SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc),
        receivable_balance = receivable_balance + v_receivable,
        points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000)
    WHERE id = v_customer.id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, CURRENT_DATE, 'POS_SALE', v_sale_id, v_invoice_number,
    'Penjualan POS ' || v_invoice_number || ' (' || v_payment_status || ')', v_actor_id
  ) RETURNING id INTO v_journal_id;

  IF v_cash_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1101', 'Kas Laci Tunai Toko', v_cash_alloc, 0); END IF;
  IF v_qris_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1104', 'QRIS Settlement Emura', v_qris_alloc, 0); END IF;
  IF v_transfer_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1102', COALESCE(v_transfer_acc_name, 'Bank Transfer'), v_transfer_alloc, 0); END IF;
  IF v_receivable > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1201', 'Piutang Pelanggan (Belum Dibayar)', v_receivable, 0); END IF;
  IF (v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable) > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '4101', 'Pendapatan Penjualan Ritel', 0, v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable);
  END IF;
  IF v_cogs_total > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '5101', 'Harga Pokok Penjualan (HPP)', v_cogs_total, 0);
    IF v_phys_cogs > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', 0, v_phys_cogs); END IF;
    IF v_dig_cogs > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit Digital', 0, v_dig_cogs); END IF;
  END IF;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

-- 8. RPC Kategori Biaya Custom & emura_post_expense (mendukung CUSTOM category)
CREATE OR REPLACE FUNCTION public.emura_upsert_custom_expense_category(
  p_code TEXT,
  p_name TEXT,
  p_account_code TEXT DEFAULT '6109'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak untuk membuat kategori biaya custom.';
  END IF;
  IF LENGTH(TRIM(COALESCE(p_code, ''))) = 0 OR LENGTH(TRIM(COALESCE(p_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Kode dan Nama kategori biaya wajib diisi.';
  END IF;

  INSERT INTO public.custom_expense_categories (tenant_id, code, name, account_code, created_by)
  VALUES (v_tenant_id, UPPER(TRIM(p_code)), TRIM(p_name), COALESCE(NULLIF(TRIM(p_account_code), ''), '6109'), v_actor_id)
  ON CONFLICT (tenant_id, code) DO UPDATE
  SET name = TRIM(p_name),
      account_code = COALESCE(NULLIF(TRIM(p_account_code), ''), custom_expense_categories.account_code),
      is_active = TRUE
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

DROP FUNCTION IF EXISTS public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE);
CREATE OR REPLACE FUNCTION public.emura_post_expense(
  p_entry_type TEXT,
  p_description TEXT,
  p_cash_account_id UUID,
  p_amount NUMERIC,
  p_entry_date DATE,
  p_custom_category_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_cash RECORD;
  v_cat RECORD;
  v_type VARCHAR(24) := UPPER(COALESCE(p_entry_type, 'OPERASIONAL'));
  v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0));
  v_exp_code VARCHAR(48);
  v_exp_id UUID;
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
  v_gl_code VARCHAR(16);
  v_gl_name VARCHAR(200);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak untuk mencatat biaya/modal.';
  END IF;
  IF v_type NOT IN ('OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL', 'CUSTOM') OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Data biaya/modal tidak valid.';
  END IF;

  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL OR (v_type <> 'MODAL' AND v_cash.current_balance < v_amount) THEN
    RAISE EXCEPTION 'Saldo KAS tidak mencukupi.';
  END IF;

  IF v_type = 'CUSTOM' THEN
    SELECT * INTO v_cat FROM public.custom_expense_categories WHERE id = p_custom_category_id AND tenant_id = v_tenant_id;
    IF v_cat.id IS NULL THEN RAISE EXCEPTION 'Kategori biaya custom tidak ditemukan.'; END IF;
  END IF;

  IF v_type = 'MODAL' THEN
    UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_cash.id;
  ELSE
    UPDATE public.cash_accounts SET current_balance = current_balance - v_amount WHERE id = v_cash.id;
  END IF;

  v_exp_code := (CASE v_type WHEN 'MODAL' THEN 'MDL-' WHEN 'PRIVE' THEN 'PRV-' WHEN 'CUSTOM' THEN 'BYC-' ELSE 'BOP-' END)
    || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');

  INSERT INTO public.expenses (
    tenant_id, store_id, expense_code, entry_type, custom_category_id, custom_category_name, account_code,
    entry_date, description, cash_account_id, amount, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, v_exp_code, v_type, v_cat.id, v_cat.name,
    CASE WHEN v_type = 'CUSTOM' THEN v_cat.account_code ELSE NULL END,
    COALESCE(p_entry_date, CURRENT_DATE), TRIM(p_description), v_cash.id, v_amount, v_actor_id
  ) RETURNING id INTO v_exp_id;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, COALESCE(p_entry_date, CURRENT_DATE),
    CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END,
    v_exp_id, v_exp_code, COALESCE(v_cat.name, v_type) || ': ' || TRIM(p_description), v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;

  IF v_type = 'MODAL' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, v_amount, 0),
           (v_tenant_id, v_journal_id, '3101', 'Modal Pemilik (' || TRIM(p_description) || ')', 0, v_amount);
  ELSE
    v_gl_code := CASE v_type WHEN 'PRIVE' THEN '3201' WHEN 'ADMIN_BANK' THEN '6105' WHEN 'CUSTOM' THEN COALESCE(v_cat.account_code, '6109') ELSE '6101' END;
    v_gl_name := CASE v_type WHEN 'CUSTOM' THEN v_cat.name || ' (' || TRIM(p_description) || ')' ELSE v_type || ': ' || TRIM(p_description) END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_gl_code, v_gl_name, v_amount, 0),
           (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, 0, v_amount);
  END IF;

  RETURN TRUE;
END;
$$;

-- 9. RPC Terima Pembayaran Piutang Pelanggan (AR)
CREATE OR REPLACE FUNCTION public.emura_post_customer_payment(
  p_customer_id UUID,
  p_cash_account_id UUID,
  p_amount NUMERIC,
  p_payment_date DATE,
  p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_cust RECORD;
  v_cash RECORD;
  v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0));
  v_points NUMERIC(18,2);
  v_pay_no VARCHAR(48);
  v_pay_id UUID;
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk menerima pembayaran piutang.';
  END IF;
  IF v_amount <= 0 THEN RAISE EXCEPTION 'Nominal pembayaran harus lebih dari 0.'; END IF;

  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cust.id IS NULL THEN RAISE EXCEPTION 'Pelanggan tidak ditemukan.'; END IF;
  IF v_amount > v_cust.receivable_balance THEN
    RAISE EXCEPTION 'Nominal melebihi sisa piutang pelanggan (Rp%).', v_cust.receivable_balance;
  END IF;

  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS penerima wajib dipilih.'; END IF;

  v_points := FLOOR(v_amount / 10000);
  v_pay_no := 'AR-' || TO_CHAR(COALESCE(p_payment_date, CURRENT_DATE), 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_cash.id;
  UPDATE public.customers
  SET receivable_balance = GREATEST(0, receivable_balance - v_amount),
      total_paid = total_paid + v_amount,
      points_balance = points_balance + v_points
  WHERE id = v_cust.id;

  INSERT INTO public.customer_payments (
    tenant_id, store_id, payment_number, payment_date, customer_id, customer_name,
    cash_account_id, cash_account_name, amount, points_earned, notes, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, v_pay_no, COALESCE(p_payment_date, CURRENT_DATE), v_cust.id, v_cust.name,
    v_cash.id, v_cash.name, v_amount, v_points, NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_pay_id;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, COALESCE(p_payment_date, CURRENT_DATE), 'AR_PAYMENT', v_pay_id, v_pay_no,
    'Terima Piutang ' || v_cust.name || ' via ' || v_cash.name, v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, v_amount, 0),
    (v_tenant_id, v_journal_id, '1201', 'Piutang Pelanggan (' || v_cust.name || ')', 0, v_amount);

  RETURN jsonb_build_object('payment_id', v_pay_id, 'payment_number', v_pay_no, 'points_earned', v_points);
END;
$$;

-- 10. RPC Tukar Poin Reward Pelanggan (Potongan Tagihan / Voucher POS & Hadiah Barang)
CREATE OR REPLACE FUNCTION public.emura_redeem_customer_reward(
  p_customer_id UUID,
  p_reward_type TEXT,
  p_points_used NUMERIC,
  p_discount_amount NUMERIC,
  p_product_id UUID,
  p_qty NUMERIC,
  p_notes TEXT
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
  v_cust RECORD;
  v_prod RECORD;
  v_type VARCHAR(24) := UPPER(COALESCE(p_reward_type, 'DISKON_TAGIHAN'));
  v_pts NUMERIC(18,2) := GREATEST(0, COALESCE(p_points_used, 0));
  v_disc NUMERIC(18,2) := GREATEST(0, COALESCE(p_discount_amount, 0));
  v_qty NUMERIC(18,3) := GREATEST(0, COALESCE(p_qty, 0));
  v_red_no VARCHAR(48);
  v_voucher_code VARCHAR(48);
  v_red_id UUID;
  v_journal_id UUID;
  v_cost NUMERIC(18,2) := 0;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT public.emura_user_has_module('pelanggan') THEN
    RAISE EXCEPTION 'Akses ditolak untuk penukaran poin reward.';
  END IF;
  IF v_type NOT IN ('DISKON_TAGIHAN', 'HADIAH_BARANG') OR v_pts <= 0 THEN
    RAISE EXCEPTION 'Parameter penukaran poin reward tidak valid.';
  END IF;

  SELECT store_id INTO v_store_id FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cust.id IS NULL THEN RAISE EXCEPTION 'Pelanggan tidak ditemukan.'; END IF;
  IF v_cust.points_balance < v_pts THEN
    RAISE EXCEPTION 'Poin pelanggan % tidak mencukupi (tersedia %).', v_cust.name, v_cust.points_balance;
  END IF;

  v_red_no := 'RWD-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  IF v_type = 'HADIAH_BARANG' THEN
    IF p_product_id IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Pilih barang hadiah dan qty > 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = p_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' OR v_prod.stock_toko < v_qty THEN
      RAISE EXCEPTION 'Stok Toko barang hadiah tidak mencukupi.';
    END IF;
    v_cost := ROUND(v_prod.purchase_price * v_qty, 2);
    UPDATE public.products
    SET stock_toko = GREATEST(0, stock_toko - v_qty),
        stock_qty = stock_gudang + GREATEST(0, stock_toko - v_qty),
        updated_by = v_actor_id, updated_at = NOW()
    WHERE item_id = v_prod.item_id;
  ELSE
    IF v_disc <= 0 THEN RAISE EXCEPTION 'Nominal potongan diskon harus > 0.'; END IF;
    v_voucher_code := 'VCR-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 6));
  END IF;

  UPDATE public.customers SET points_balance = GREATEST(0, points_balance - v_pts) WHERE id = v_cust.id;

  INSERT INTO public.reward_redemptions (
    tenant_id, store_id, redemption_number, redemption_date, customer_id, customer_name,
    reward_type, points_used, discount_amount, voucher_code, product_id, product_sku, product_name,
    qty, is_used, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_red_no, CURRENT_DATE, v_cust.id, v_cust.name,
    v_type, v_pts, CASE WHEN v_type = 'DISKON_TAGIHAN' THEN v_disc ELSE v_cost END,
    v_voucher_code, v_prod.item_id, v_prod.sku, v_prod.item_name,
    CASE WHEN v_type = 'HADIAH_BARANG' THEN v_qty ELSE 0 END,
    CASE WHEN v_type = 'HADIAH_BARANG' THEN TRUE ELSE FALSE END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_red_id;

  IF v_type = 'HADIAH_BARANG' AND v_cost > 0 THEN
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_store_id, CURRENT_DATE, 'REWARD_REDEMPTION', v_red_id, v_red_no,
      'Tukar Poin Hadiah ' || v_prod.item_name || ' (' || v_cust.name || ')', v_actor_id
    ) RETURNING id INTO v_journal_id;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, '6108', 'Beban Promosi & Hadiah (' || v_prod.item_name || ')', v_cost, 0),
      (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', 0, v_cost);
  END IF;

  RETURN jsonb_build_object('redemption_id', v_red_id, 'redemption_number', v_red_no, 'voucher_code', v_voucher_code);
END;
$$;

-- 11. RPC Simpan Ceklist Hak Akses per Akun
CREATE OR REPLACE FUNCTION public.emura_save_user_permission_override(
  p_user_id UUID,
  p_module_access JSONB,
  p_sensitive_finance_allowed BOOLEAN,
  p_reset_to_default BOOLEAN DEFAULT FALSE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_target RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Hanya MASTER atau OWNER yang dapat mengubah hak akses per akun.';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id AND tenant_id = v_tenant_id;
  IF v_target.id IS NULL THEN RAISE EXCEPTION 'Akun pengguna tidak ditemukan di tenant ini.'; END IF;

  IF COALESCE(p_reset_to_default, FALSE) THEN
    DELETE FROM public.user_permission_overrides WHERE tenant_id = v_tenant_id AND user_id = p_user_id;
  ELSE
    IF v_target.role = 'MASTER' AND (p_module_access ? 'pengaturan') AND COALESCE((p_module_access ->> 'pengaturan')::BOOLEAN, TRUE) = FALSE THEN
      RAISE EXCEPTION 'Akun MASTER tidak boleh menonaktifkan akses Pengaturan dirinya sendiri.';
    END IF;

    INSERT INTO public.user_permission_overrides (
      tenant_id, user_id, module_access, sensitive_finance_allowed, updated_by, updated_at
    ) VALUES (
      v_tenant_id, p_user_id, COALESCE(p_module_access, '{}'::jsonb), p_sensitive_finance_allowed, v_actor_id, NOW()
    )
    ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET module_access = COALESCE(p_module_access, '{}'::jsonb),
        sensitive_finance_allowed = p_sensitive_finance_allowed,
        updated_by = v_actor_id,
        updated_at = NOW();
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pengaturan', 'UPDATE_USER_ACL', 'user_permission_overrides', p_user_id::TEXT,
    'Pembaruan ceklist hak akses untuk akun ' || v_target.full_name);

  RETURN TRUE;
END;
$$;

-- 12. RPC Reset 2 Mode: Hapus Transaksi Saja vs Hapus Semua Termasuk Master dari 0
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
    'Menghapus seluruh riwayat transaksi, mutasi, biaya, dan jurnal dengan mempertahankan Master Data');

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
  DELETE FROM public.products WHERE tenant_id = v_tenant_id;
  DELETE FROM public.suppliers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customer_discount_rules WHERE tenant_id = v_tenant_id;
  DELETE FROM public.categories WHERE tenant_id = v_tenant_id;
  DELETE FROM public.brands WHERE tenant_id = v_tenant_id;
  DELETE FROM public.units WHERE tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Master Data', 'RESET_ALL_FROM_ZERO', 'tenant_master', v_tenant_id::TEXT,
    'Menghapus seluruh transaksi dan seluruh Master Data dari 0 (akun login dipertahankan)');

  RETURN TRUE;
END;
$$;

-- 13. RPC Restore Backup JSON Lokal ke Database Tenant (hemat storage Supabase)
CREATE OR REPLACE FUNCTION public.emura_restore_full_backup(p_snapshot JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_store_id UUID;
  v_data JSONB;
  v_rec JSONB;
  v_cat_id UUID;
  v_brand_id UUID;
  v_unit_id UUID;
  v_sup_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Hanya MASTER atau OWNER yang dapat melakukan restore backup.';
  END IF;
  IF p_snapshot IS NULL OR (p_snapshot ->> 'format') <> 'emura-backup-v2' THEN
    RAISE EXCEPTION 'Format file backup tidak valid (wajib emura-backup-v2).';
  END IF;
  v_data := p_snapshot -> 'data';
  IF v_data IS NULL OR jsonb_typeof(v_data) <> 'object' THEN
    RAISE EXCEPTION 'Objek data backup kosong.';
  END IF;

  SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;

  -- Bersihkan isi tenant terlebih dahulu (mempertahankan tenants, stores, profiles, auth.users)
  PERFORM public.emura_master_reset_all();

  -- Restore Supplier
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'suppliers', '[]'::jsonb)) LOOP
    INSERT INTO public.suppliers (tenant_id, code, name, phone, address, payment_term_days, is_active, created_by)
    VALUES (
      v_tenant_id,
      COALESCE(v_rec ->> 'code', 'SUP-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 6)),
      COALESCE(v_rec ->> 'name', 'Supplier'),
      v_rec ->> 'phone',
      v_rec ->> 'address',
      COALESCE((v_rec ->> 'paymentTermDays')::INTEGER, 0),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
      v_actor_id
    ) ON CONFLICT (tenant_id, code) DO NOTHING;
  END LOOP;

  -- Restore Rekening KAS
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'cashAccounts', '[]'::jsonb)) LOOP
    INSERT INTO public.cash_accounts (tenant_id, store_id, code, name, account_type, current_balance, is_active)
    VALUES (
      v_tenant_id, v_store_id,
      COALESCE(v_rec ->> 'code', 'KAS-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 4)),
      COALESCE(v_rec ->> 'name', 'Kas'),
      CASE WHEN (v_rec ->> 'type') IN ('TUNAI','BANK','EWALLET','QRIS') THEN (v_rec ->> 'type') ELSE 'BANK' END,
      COALESCE((v_rec ->> 'balance')::NUMERIC, 0),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE)
    ) ON CONFLICT (tenant_id, store_id, code) DO NOTHING;
  END LOOP;

  -- Restore Akun Deposit
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'depositAccounts', '[]'::jsonb)) LOOP
    INSERT INTO public.deposit_accounts (tenant_id, store_id, code, provider_name, account_name, current_balance, is_active)
    VALUES (
      v_tenant_id, v_store_id,
      COALESCE(v_rec ->> 'code', 'DEP-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 4)),
      COALESCE(v_rec ->> 'provider', 'Provider'),
      COALESCE(v_rec ->> 'accountName', 'Akun Deposit'),
      COALESCE((v_rec ->> 'balance')::NUMERIC, 0),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE)
    ) ON CONFLICT (tenant_id, store_id, code) DO NOTHING;
  END LOOP;

  -- Restore Pelanggan & Aturan Diskon
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'customers', '[]'::jsonb)) LOOP
    INSERT INTO public.customers (tenant_id, code, name, phone, customer_level, custom_discount_percent, total_paid, receivable_balance, points_balance, consent_granted, is_active)
    VALUES (
      v_tenant_id,
      COALESCE(v_rec ->> 'code', 'PLG-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 4)),
      COALESCE(v_rec ->> 'name', 'Pelanggan'),
      v_rec ->> 'phone',
      CASE WHEN (v_rec ->> 'level') IN ('BARU','LOYAL','VIP') THEN (v_rec ->> 'level') ELSE 'BARU' END,
      COALESCE((v_rec ->> 'customDiscountPercent')::NUMERIC, 0),
      COALESCE((v_rec ->> 'totalPaid')::NUMERIC, 0),
      COALESCE((v_rec ->> 'receivableBalance')::NUMERIC, 0),
      COALESCE((v_rec ->> 'pointsBalance')::NUMERIC, 0),
      COALESCE((v_rec ->> 'consentGranted')::BOOLEAN, TRUE),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE)
    ) ON CONFLICT (tenant_id, code) DO NOTHING;
  END LOOP;

  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'discountRules', '[]'::jsonb)) LOOP
    INSERT INTO public.customer_discount_rules (tenant_id, customer_level, rule_name, discount_type, discount_value, min_spend, max_discount_amount, description, is_active)
    VALUES (
      v_tenant_id,
      CASE WHEN (v_rec ->> 'level') IN ('BARU','LOYAL','VIP') THEN (v_rec ->> 'level') ELSE 'BARU' END,
      COALESCE(v_rec ->> 'name', 'Aturan Diskon'),
      CASE WHEN (v_rec ->> 'discountType') IN ('PERCENT','NOMINAL') THEN (v_rec ->> 'discountType') ELSE 'PERCENT' END,
      COALESCE((v_rec ->> 'discountValue')::NUMERIC, 0),
      COALESCE((v_rec ->> 'minSpend')::NUMERIC, 0),
      NULLIF(v_rec ->> 'maxDiscountAmount', '')::NUMERIC,
      v_rec ->> 'description',
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE)
    );
  END LOOP;

  -- Restore Kategori Biaya Custom
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'customExpenseCategories', '[]'::jsonb)) LOOP
    INSERT INTO public.custom_expense_categories (tenant_id, code, name, account_code, is_active, created_by)
    VALUES (
      v_tenant_id,
      COALESCE(v_rec ->> 'code', 'BY-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 4)),
      COALESCE(v_rec ->> 'name', 'Biaya Custom'),
      COALESCE(v_rec ->> 'accountCode', '6109'),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
      v_actor_id
    ) ON CONFLICT (tenant_id, code) DO NOTHING;
  END LOOP;

  -- Restore Barang & SKU
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'products', '[]'::jsonb)) LOOP
    INSERT INTO public.categories (tenant_id, code, name)
    VALUES (v_tenant_id, COALESCE(NULLIF(v_rec ->> 'categoryCode', ''), 'UMUM'), COALESCE(NULLIF(v_rec ->> 'categoryName', ''), 'Umum'))
    ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_cat_id;

    INSERT INTO public.brands (tenant_id, code, name)
    VALUES (v_tenant_id, UPPER(LEFT(REGEXP_REPLACE(COALESCE(v_rec ->> 'brandName', 'UMUM'), '[^A-Za-z0-9]', '', 'g'), 16)), COALESCE(NULLIF(v_rec ->> 'brandName', ''), 'UMUM'))
    ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_brand_id;

    INSERT INTO public.units (tenant_id, code, name)
    VALUES (v_tenant_id, UPPER(LEFT(COALESCE(NULLIF(v_rec ->> 'unitName', ''), 'PCS'), 16)), COALESCE(NULLIF(v_rec ->> 'unitName', ''), 'PCS'))
    ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_unit_id;

    SELECT id INTO v_sup_id FROM public.suppliers WHERE tenant_id = v_tenant_id AND name = (v_rec ->> 'supplierName') LIMIT 1;

    INSERT INTO public.products (
      tenant_id, store_id, sku, barcode, item_name, product_type, category_id, brand_id, supplier_id, uom_id,
      purchase_price, selling_price, stock_gudang, stock_toko, stock_qty, minimum_stock, rack_location,
      expiry_date, warranty_months, is_active, updated_by
    ) VALUES (
      v_tenant_id, v_store_id,
      COALESCE(v_rec ->> 'sku', 'SKU-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 6)),
      v_rec ->> 'barcode',
      COALESCE(v_rec ->> 'name', 'Produk'),
      CASE WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END,
      v_cat_id, v_brand_id, v_sup_id, v_unit_id,
      COALESCE((v_rec ->> 'purchasePrice')::NUMERIC, 0),
      COALESCE((v_rec ->> 'sellingPrice')::NUMERIC, 0),
      COALESCE((v_rec ->> 'stockGudang')::NUMERIC, 0),
      COALESCE((v_rec ->> 'stockToko')::NUMERIC, COALESCE((v_rec ->> 'stockQty')::NUMERIC, 0)),
      COALESCE((v_rec ->> 'stockQty')::NUMERIC, 0),
      COALESCE((v_rec ->> 'minimumStock')::NUMERIC, 0),
      v_rec ->> 'rackLocation',
      NULLIF(v_rec ->> 'expiryDate', '')::DATE,
      COALESCE((v_rec ->> 'warrantyMonths')::INTEGER, 0),
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
      v_actor_id
    ) ON CONFLICT (tenant_id, store_id, sku) DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pengaturan', 'RESTORE_JSON_BACKUP', 'tenant_backup', v_tenant_id::TEXT,
    'Memulihkan master data dan saldo dari file backup JSON lokal');

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_user_has_module(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_user_can_view_finance() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_upsert_custom_expense_category(TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_customer_payment(UUID, UUID, NUMERIC, DATE, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_redeem_customer_reward(UUID, TEXT, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_save_user_permission_override(UUID, JSONB, BOOLEAN, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_reset_transactions_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_restore_full_backup(JSONB) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.emura_user_has_module(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_user_can_view_finance() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_upsert_custom_expense_category(TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_customer_payment(UUID, UUID, NUMERIC, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_redeem_customer_reward(UUID, TEXT, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_save_user_permission_override(UUID, JSONB, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_reset_transactions_only() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_restore_full_backup(JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
