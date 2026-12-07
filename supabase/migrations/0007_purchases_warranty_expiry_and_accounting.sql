-- EMURA APP — Migrasi 0007: Pembelian Barang, Masa Aktif (Perdana/Voucher), Garansi (Aksesoris), Top Up Deposit & Pembukuan GL
-- Aman dijalankan ulang (idempoten) pada Supabase SQL Editor setelah 0006 atau EMURA_BOOTSTRAP_ONE_CLICK.sql.

-- 1. Kolom Masa Aktif & Masa Garansi pada Produk
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS expiry_date DATE,
  ADD COLUMN IF NOT EXISTS warranty_months INTEGER NOT NULL DEFAULT 0;

-- 2. Tabel Pembelian Barang & Rincian Item Pembelian
CREATE TABLE IF NOT EXISTS public.purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  invoice_number VARCHAR(48) NOT NULL,
  supplier_invoice_no VARCHAR(80),
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  supplier_name VARCHAR(150) NOT NULL,
  payment_method VARCHAR(24) NOT NULL CHECK (payment_method IN ('KREDIT', 'TUNAI_KAS')),
  cash_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL,
  payment_status VARCHAR(24) NOT NULL CHECK (payment_status IN ('LUNAS', 'BELUM_LUNAS')),
  subtotal NUMERIC(18,2) NOT NULL DEFAULT 0,
  other_cost NUMERIC(18,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  remaining_debt NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  purchase_id UUID NOT NULL REFERENCES public.purchases(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  category_code VARCHAR(24),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_cost NUMERIC(18,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  expiry_date DATE,
  warranty_months INTEGER NOT NULL DEFAULT 0,
  warranty_until DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Perluasan Tabel Jurnal GL, Baris Jurnal GL, Biaya & Top Up Deposit
ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS reference_number VARCHAR(64);

CREATE TABLE IF NOT EXISTS public.journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  account_code VARCHAR(24) NOT NULL,
  account_name VARCHAR(150) NOT NULL,
  debit NUMERIC(18,2) NOT NULL DEFAULT 0,
  credit NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS entry_type VARCHAR(24) NOT NULL DEFAULT 'OPERASIONAL',
  ADD COLUMN IF NOT EXISTS entry_date DATE NOT NULL DEFAULT CURRENT_DATE;

CREATE TABLE IF NOT EXISTS public.deposit_topups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  topup_number VARCHAR(48) NOT NULL,
  deposit_account_id UUID NOT NULL REFERENCES public.deposit_accounts(id) ON DELETE RESTRICT,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  nominal NUMERIC(18,2) NOT NULL CHECK (nominal > 0),
  admin_fee NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_purchases_tenant_created ON public.purchases(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON public.purchase_items(tenant_id, purchase_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON public.journal_lines(tenant_id, journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_deposit_topups_tenant ON public.deposit_topups(tenant_id, created_at DESC);

-- 4. RLS Ketat untuk Pembelian, Jurnal GL & Top Up Deposit
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposit_topups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "purchases_select_policy" ON public.purchases;
CREATE POLICY "purchases_select_policy" ON public.purchases
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
  );

DROP POLICY IF EXISTS "purchase_items_select_policy" ON public.purchase_items;
CREATE POLICY "purchase_items_select_policy" ON public.purchase_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
  );

DROP POLICY IF EXISTS "journal_lines_select_finance" ON public.journal_lines;
CREATE POLICY "journal_lines_select_finance" ON public.journal_lines
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN')
  );

DROP POLICY IF EXISTS "deposit_topups_select_policy" ON public.deposit_topups;
CREATE POLICY "deposit_topups_select_policy" ON public.deposit_topups
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
  );

GRANT SELECT ON
  public.purchases,
  public.purchase_items,
  public.journal_lines,
  public.deposit_topups
TO authenticated;

-- 5. RPC Pembelian Barang Atomik (Update Stok, Harga Beli, Masa Aktif/Garansi, Kas/AP, & Jurnal GL Seimbang)
CREATE OR REPLACE FUNCTION public.emura_post_purchase(
  p_supplier_id UUID,
  p_supplier_invoice_no TEXT,
  p_purchase_date DATE,
  p_payment_method TEXT,
  p_cash_account_id UUID,
  p_other_cost NUMERIC,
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
  v_role emura_role := public.emura_current_role();
  v_store_id UUID;
  v_supplier RECORD;
  v_cash RECORD;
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
  v_payment_status VARCHAR(24);
  v_invoice_number VARCHAR(48);
  v_purchase_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG') THEN
    RAISE EXCEPTION 'Akses ditolak: peran % tidak memiliki izin mencatat pembelian barang.', v_role;
  END IF;
  IF v_payment_method NOT IN ('KREDIT', 'TUNAI_KAS') THEN
    RAISE EXCEPTION 'Metode pembayaran pembelian tidak valid.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 item barang wajib dimasukkan pada faktur pembelian.';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers
  WHERE id = p_supplier_id AND tenant_id = v_tenant_id AND is_active = TRUE;
  IF v_supplier.id IS NULL THEN
    RAISE EXCEPTION 'Supplier aktif tidak ditemukan.';
  END IF;

  SELECT store_id INTO v_store_id FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.'; END IF;

    SELECT * INTO v_prod FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Produk fisik % tidak ditemukan.', v_product_id;
    END IF;

    v_subtotal := v_subtotal + ROUND(v_qty * v_unit_cost, 2);
  END LOOP;

  v_grand_total := ROUND(v_subtotal + v_other_cost, 2);
  IF v_grand_total <= 0 THEN
    RAISE EXCEPTION 'Grand total pembelian harus lebih dari 0.';
  END IF;

  IF v_payment_method = 'TUNAI_KAS' THEN
    SELECT * INTO v_cash FROM public.cash_accounts
    WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_cash.id IS NULL THEN
      RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.';
    END IF;
    IF v_cash.current_balance < v_grand_total THEN
      RAISE EXCEPTION 'Saldo % tidak mencukupi untuk pembayaran Rp%.', v_cash.name, v_grand_total;
    END IF;
    UPDATE public.cash_accounts
    SET current_balance = current_balance - v_grand_total
    WHERE id = v_cash.id AND tenant_id = v_tenant_id;
    v_payment_status := 'LUNAS';
  ELSE
    v_payment_status := 'BELUM_LUNAS';
  END IF;

  v_invoice_number := 'PO-' || TO_CHAR(COALESCE(p_purchase_date, CURRENT_DATE), 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.purchases (
    tenant_id, store_id, invoice_number, supplier_invoice_no, purchase_date,
    supplier_id, supplier_name, payment_method, cash_account_id, payment_status,
    subtotal, other_cost, grand_total, paid_amount, remaining_debt, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
    COALESCE(p_purchase_date, CURRENT_DATE), v_supplier.id, v_supplier.name, v_payment_method,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_cash.id ELSE NULL END, v_payment_status,
    v_subtotal, v_other_cost, v_grand_total,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_grand_total ELSE 0 END,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 0 ELSE v_grand_total END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  )
  RETURNING id INTO v_purchase_id;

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
    FROM public.products p
    LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE p.item_id = v_product_id AND p.tenant_id = v_tenant_id;

    INSERT INTO public.purchase_items (
      tenant_id, purchase_id, product_id, sku, item_name, category_code,
      qty, unit_cost, line_total, expiry_date, warranty_months, warranty_until
    ) VALUES (
      v_tenant_id, v_purchase_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.cat_code,
      v_qty, v_unit_cost, v_line_total, v_expiry, v_warranty_months, v_warranty_until
    );

    UPDATE public.products
    SET stock_qty = stock_qty + v_qty,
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
    'Pembelian Barang ' || v_invoice_number || ' dari ' || v_supplier.name || ' (' || v_payment_status || ')',
    v_actor_id
  )
  RETURNING id INTO v_journal_id;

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
    v_cash_gl_code := CASE v_cash.account_type
      WHEN 'TUNAI' THEN '1101'
      WHEN 'QRIS' THEN '1104'
      WHEN 'EWALLET' THEN '1105'
      ELSE '1102'
    END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_grand_total);
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Pembelian', 'CREATE_PURCHASE', 'purchases', v_purchase_id::TEXT,
    'Pembelian ' || v_invoice_number || ' dari ' || v_supplier.name,
    jsonb_build_object('invoice_number', v_invoice_number, 'grand_total', v_grand_total, 'payment_status', v_payment_status)
  );

  RETURN jsonb_build_object('purchase_id', v_purchase_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

-- 6. RPC Pelunasan Utang Supplier (AP)
CREATE OR REPLACE FUNCTION public.emura_pay_purchase_ap(
  p_purchase_id UUID,
  p_cash_account_id UUID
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
  v_pur RECORD;
  v_cash RECORD;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN
    RAISE EXCEPTION 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat melunasi utang supplier.';
  END IF;

  SELECT * INTO v_pur FROM public.purchases WHERE id = p_purchase_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_pur.id IS NULL OR v_pur.remaining_debt <= 0 THEN
    RAISE EXCEPTION 'Faktur pembelian tidak memiliki sisa utang.';
  END IF;

  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS wajib dipilih.'; END IF;
  IF v_cash.current_balance < v_pur.remaining_debt THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk melunasi utang.', v_cash.name;
  END IF;

  UPDATE public.cash_accounts
  SET current_balance = current_balance - v_pur.remaining_debt
  WHERE id = v_cash.id AND tenant_id = v_tenant_id;

  UPDATE public.purchases
  SET payment_status = 'LUNAS',
      cash_account_id = v_cash.id,
      paid_amount = grand_total,
      remaining_debt = 0
  WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_pur.store_id, CURRENT_DATE, 'AP_PAYMENT', v_pur.id, 'AP-' || v_pur.invoice_number,
    'Pelunasan Utang ' || v_pur.invoice_number || ' (' || v_pur.supplier_name || ') via ' || v_cash.name,
    v_actor_id
  )
  RETURNING id INTO v_journal_id;

  v_cash_gl_code := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_pur.supplier_name || ')', v_pur.remaining_debt, 0),
    (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_pur.remaining_debt);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pembelian', 'PAY_SUPPLIER_AP', 'purchases', v_pur.id::TEXT,
    'Pelunasan utang ' || v_pur.invoice_number || ' via ' || v_cash.name);

  RETURN TRUE;
END;
$$;

-- 7. RPC Top Up Saldo Deposit (UAT-06)
CREATE OR REPLACE FUNCTION public.emura_post_deposit_topup(
  p_deposit_account_id UUID,
  p_cash_account_id UUID,
  p_nominal NUMERIC,
  p_admin_fee NUMERIC,
  p_notes TEXT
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
  v_store_id UUID;
  v_dep RECORD;
  v_cash RECORD;
  v_nominal NUMERIC(18,2) := GREATEST(0, COALESCE(p_nominal, 0));
  v_admin NUMERIC(18,2) := GREATEST(0, COALESCE(p_admin_fee, 0));
  v_total_out NUMERIC(18,2) := ROUND(v_nominal + v_admin, 2);
  v_topup_no VARCHAR(48);
  v_topup_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN') THEN
    RAISE EXCEPTION 'Peran % tidak memiliki izin melakukan Top Up Saldo Deposit.', v_role;
  END IF;
  IF v_nominal <= 0 THEN RAISE EXCEPTION 'Nominal deposit harus lebih dari 0.'; END IF;

  SELECT * INTO v_dep FROM public.deposit_accounts WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_dep.id IS NULL OR v_cash.id IS NULL THEN RAISE EXCEPTION 'Akun deposit atau rekening KAS tidak ditemukan.'; END IF;
  IF v_cash.current_balance < v_total_out THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk top up + admin bank.', v_cash.name;
  END IF;

  v_store_id := v_cash.store_id;
  v_topup_no := 'DEP-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');

  UPDATE public.deposit_accounts SET current_balance = current_balance + v_nominal WHERE id = v_dep.id;
  UPDATE public.cash_accounts SET current_balance = current_balance - v_total_out WHERE id = v_cash.id;

  INSERT INTO public.deposit_topups (
    tenant_id, store_id, topup_number, deposit_account_id, cash_account_id, nominal, admin_fee, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_topup_no, v_dep.id, v_cash.id, v_nominal, v_admin, NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_topup_id;

  IF v_admin > 0 THEN
    INSERT INTO public.expenses (tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by)
    VALUES (v_tenant_id, v_store_id, 'ADM-' || v_topup_no, 'ADMIN_BANK', CURRENT_DATE,
      'Biaya Admin Top Up ' || v_dep.provider_name || ' (' || v_topup_no || ')', v_cash.id, v_admin, v_actor_id);
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, CURRENT_DATE, 'DEPOSIT_TOPUP', v_topup_id, v_topup_no,
    'Top Up Deposit ' || v_dep.account_name || ' (' || v_dep.provider_name || ')', v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl_code := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_dep.provider_name || ')', v_nominal, 0);
  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Bank Top Up Deposit', v_admin, 0);
  END IF;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_total_out);

  RETURN TRUE;
END;
$$;

-- 8. RPC Mutasi Internal Antar Rekening KAS
CREATE OR REPLACE FUNCTION public.emura_post_internal_transfer(
  p_from_cash_account_id UUID,
  p_to_cash_account_id UUID,
  p_amount NUMERIC,
  p_notes TEXT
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
  v_from RECORD;
  v_to RECORD;
  v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0));
  v_ref_id UUID := gen_random_uuid();
  v_ref_no VARCHAR(48);
  v_journal_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN
    RAISE EXCEPTION 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat melakukan mutasi kas.';
  END IF;
  IF p_from_cash_account_id = p_to_cash_account_id THEN
    RAISE EXCEPTION 'Rekening sumber dan tujuan tidak boleh sama.';
  END IF;
  IF v_amount <= 0 THEN RAISE EXCEPTION 'Nominal mutasi harus lebih dari 0.'; END IF;

  SELECT * INTO v_from FROM public.cash_accounts WHERE id = p_from_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  SELECT * INTO v_to FROM public.cash_accounts WHERE id = p_to_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS tidak ditemukan.'; END IF;
  IF v_from.current_balance < v_amount THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk mutasi.', v_from.name;
  END IF;

  UPDATE public.cash_accounts SET current_balance = current_balance - v_amount WHERE id = v_from.id;
  UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_to.id;

  v_ref_no := 'TRF-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');
  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_from.store_id, CURRENT_DATE, 'INTERNAL_TRANSFER', v_ref_id, v_ref_no,
    'Mutasi Internal: ' || v_from.name || ' -> ' || v_to.name || COALESCE(' (' || NULLIF(TRIM(p_notes), '') || ')', ''),
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, CASE v_to.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_to.name, v_amount, 0),
    (v_tenant_id, v_journal_id, CASE v_from.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_from.name, 0, v_amount);

  RETURN TRUE;
END;
$$;

-- 9. RPC Biaya Operasional / Prive / Modal
CREATE OR REPLACE FUNCTION public.emura_post_expense(
  p_entry_type TEXT,
  p_description TEXT,
  p_cash_account_id UUID,
  p_amount NUMERIC,
  p_entry_date DATE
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
  v_cash RECORD;
  v_type VARCHAR(24) := UPPER(COALESCE(p_entry_type, 'OPERASIONAL'));
  v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0));
  v_exp_code VARCHAR(48);
  v_exp_id UUID;
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN
    RAISE EXCEPTION 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat mencatat biaya/modal.';
  END IF;
  IF v_type NOT IN ('OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL') THEN
    RAISE EXCEPTION 'Kategori catatan kas tidak valid.';
  END IF;
  IF v_amount <= 0 OR LENGTH(TRIM(COALESCE(p_description, ''))) = 0 THEN
    RAISE EXCEPTION 'Keterangan dan nominal lebih dari 0 wajib diisi.';
  END IF;

  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS tidak ditemukan.'; END IF;
  IF v_type <> 'MODAL' AND v_cash.current_balance < v_amount THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi.', v_cash.name;
  END IF;

  IF v_type = 'MODAL' THEN
    UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_cash.id;
  ELSE
    UPDATE public.cash_accounts SET current_balance = current_balance - v_amount WHERE id = v_cash.id;
  END IF;

  v_exp_code := (CASE v_type WHEN 'MODAL' THEN 'MDL-' WHEN 'PRIVE' THEN 'PRV-' ELSE 'BOP-' END)
    || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');

  INSERT INTO public.expenses (
    tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, v_exp_code, v_type, COALESCE(p_entry_date, CURRENT_DATE), TRIM(p_description), v_cash.id, v_amount, v_actor_id
  ) RETURNING id INTO v_exp_id;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_cash.store_id, COALESCE(p_entry_date, CURRENT_DATE),
    CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END,
    v_exp_id, v_exp_code, v_type || ': ' || TRIM(p_description) || ' (' || v_cash.name || ')', v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;

  IF v_type = 'MODAL' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, v_amount, 0),
      (v_tenant_id, v_journal_id, '3101', 'Modal Pemilik (' || TRIM(p_description) || ')', 0, v_amount);
  ELSE
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id,
       CASE v_type WHEN 'PRIVE' THEN '3201' WHEN 'ADMIN_BANK' THEN '6105' ELSE '6101' END,
       CASE v_type WHEN 'PRIVE' THEN 'Prive Pemilik (' || TRIM(p_description) || ')' WHEN 'ADMIN_BANK' THEN 'Beban Admin Bank (' || TRIM(p_description) || ')' ELSE 'Beban Operasional (' || TRIM(p_description) || ')' END,
       v_amount, 0),
      (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, 0, v_amount);
  END IF;

  RETURN TRUE;
END;
$$;

-- 10. Perbarui emura_post_pos_sale agar ikut mencatat baris jurnal GL seimbang ke public.journal_lines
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
  v_role emura_role := public.emura_current_role();
  v_store_id UUID;
  v_cashier_name VARCHAR(150);
  v_existing_sale RECORD;
  v_customer RECORD;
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
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'KASIR') THEN
    RAISE EXCEPTION 'Akses ditolak: peran % tidak memiliki izin membuat transaksi POS.', v_role;
  END IF;
  IF p_idempotency_key IS NULL OR LENGTH(TRIM(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'Kunci idempotensi wajib diisi.';
  END IF;

  SELECT id, invoice_number, grand_total INTO v_existing_sale
  FROM public.sales
  WHERE tenant_id = v_tenant_id AND idempotency_key = TRIM(p_idempotency_key)
  LIMIT 1;
  IF v_existing_sale.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'sale_id', v_existing_sale.id,
      'invoice_number', v_existing_sale.invoice_number,
      'grand_total', v_existing_sale.grand_total
    );
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Keranjang transaksi POS masih kosong.';
  END IF;

  SELECT store_id, full_name INTO v_store_id, v_cashier_name
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_customer.id IS NULL THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
  END IF;
  IF COALESCE(p_is_unpaid, FALSE) AND (v_customer.id IS NULL OR v_customer.code = 'UMUM') THEN
    RAISE EXCEPTION 'Mode Belum Dibayar (Piutang) wajib memilih pelanggan terdaftar selain UMUM.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty item harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF v_prod.item_id IS NULL THEN RAISE EXCEPTION 'Produk % tidak ditemukan atau nonaktif.', v_product_id; END IF;
    IF v_prod.product_type = 'FISIK' AND v_prod.stock_qty < v_qty THEN
      RAISE EXCEPTION 'Stok % tidak mencukupi (tersedia %, diminta %).', v_prod.item_name, v_prod.stock_qty, v_qty;
    END IF;
    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_qty, 2);
    IF v_prod.product_type = 'FISIK' THEN
      v_phys_cogs := v_phys_cogs + ROUND(v_prod.purchase_price * v_qty, 2);
    ELSE
      v_dig_cogs := v_dig_cogs + ROUND(v_prod.purchase_price * v_qty, 2);
    END IF;
  END LOOP;

  v_cogs_total := ROUND(v_phys_cogs + v_dig_cogs, 2);
  v_grand_total := GREATEST(0, ROUND(v_subtotal - v_discount_total, 2));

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
    FROM public.cash_accounts
    WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id
    LIMIT 1;
  END IF;

  v_invoice_number := 'INV-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.sales (
    tenant_id, store_id, invoice_number, customer_id, payment_status,
    subtotal, discount_total, grand_total, cogs_total, idempotency_key,
    created_by, cashier_name, cash_allocated, qris_allocated, transfer_allocated,
    receivable_amount, change_due, transfer_account_id
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, p_customer_id, v_payment_status,
    v_subtotal, v_discount_total, v_grand_total, v_cogs_total, TRIM(p_idempotency_key),
    v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc,
    v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_transfer_acc
  ) RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    v_net_unit := GREATEST(0, v_prod.selling_price - v_disc_unit);
    v_line_total := ROUND(v_net_unit * v_qty, 2);

    INSERT INTO public.sale_items (
      tenant_id, sale_id, product_id, sku, item_name, product_type,
      qty, unit_price, purchase_price, line_total
    ) VALUES (
      v_tenant_id, v_sale_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.product_type,
      v_qty, v_net_unit, v_prod.purchase_price, v_line_total
    );

    IF v_prod.product_type = 'FISIK' THEN
      UPDATE public.products
      SET stock_qty = GREATEST(0, stock_qty - v_qty), updated_by = v_actor_id, updated_at = NOW()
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
    UPDATE public.cash_accounts SET current_balance = current_balance + v_transfer_alloc
    WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id;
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

  IF v_cash_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1101', 'Kas Laci Tunai Toko', v_cash_alloc, 0);
  END IF;
  IF v_qris_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1104', 'QRIS Settlement Emura', v_qris_alloc, 0);
  END IF;
  IF v_transfer_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1102', COALESCE(v_transfer_acc_name, 'Bank Transfer'), v_transfer_alloc, 0);
  END IF;
  IF v_receivable > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1201', 'Piutang Pelanggan (Belum Dibayar)', v_receivable, 0);
  END IF;
  IF (v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable) > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '4101', 'Pendapatan Penjualan Ritel', 0, v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable);
  END IF;
  IF v_cogs_total > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '5101', 'Harga Pokok Penjualan (HPP)', v_cogs_total, 0);
    IF v_phys_cogs > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', 0, v_phys_cogs);
    END IF;
    IF v_dig_cogs > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit Digital', 0, v_dig_cogs);
    END IF;
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Kasir POS', 'CREATE_POS_SALE', 'sales', v_sale_id::TEXT,
    'Transaksi POS ' || v_invoice_number,
    jsonb_build_object('invoice_number', v_invoice_number, 'grand_total', v_grand_total, 'payment_status', v_payment_status)
  );

  RETURN jsonb_build_object('sale_id', v_sale_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

-- 11. Perbarui emura_master_reset_all agar membersihkan tabel pembelian, topup & journal_lines juga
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
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan Master Data.';
  END IF;

  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_lines WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_entries WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_sessions WHERE tenant_id = v_tenant_id;
  DELETE FROM public.expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.products WHERE tenant_id = v_tenant_id;
  DELETE FROM public.suppliers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.cash_accounts WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.customer_discount_rules WHERE tenant_id = v_tenant_id;
  DELETE FROM public.categories WHERE tenant_id = v_tenant_id;
  DELETE FROM public.brands WHERE tenant_id = v_tenant_id;
  DELETE FROM public.units WHERE tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Master Data', 'RESET_ALL_MASTER', 'tenant_master', v_tenant_id::TEXT,
    'Menghapus keseluruhan master data, pembelian, deposit, dan jurnal untuk entri ulang dari awal'
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_pay_purchase_ap(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_pay_purchase_ap(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

NOTIFY pgrst, 'reload schema';
