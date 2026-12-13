-- =============================================================================
-- EMURA APP — SQL MIGRATION 0023
-- Perbaikan Bug Pembelian (v_cash unassigned record), Reset Transaksi v2
-- (ambil rekening tunai default langsung dari cash_accounts via v_default_tunai_id), RBAC Tanggal Pembelian
-- (MASTER/OWNER/ADMIN), Kolom topup_date + Edit & Hapus Top Up Saldo Deposit
-- terintegrasi penuh (Saldo Deposit, Rekening KAS, Biaya Admin Bank, GL & Audit).
-- AMAN & IDEMPOTEN: tidak menghapus data transaksi yang sudah tersimpan.
-- =============================================================================

-- Bersihkan signature eksperimen lama (jika ada)
DROP FUNCTION IF EXISTS public.emura_save_purchase(UUID, JSONB);
DROP FUNCTION IF EXISTS public.emura_reset_transactions_only_v2(UUID);

-- 1. Tambah kolom tanggal pembelian/top up manual pada public.deposit_topups
ALTER TABLE public.deposit_topups
  ADD COLUMN IF NOT EXISTS topup_date DATE;

UPDATE public.deposit_topups
SET topup_date = (created_at AT TIME ZONE 'Asia/Jakarta')::DATE
WHERE topup_date IS NULL;

ALTER TABLE public.deposit_topups
  ALTER COLUMN topup_date SET DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;

CREATE INDEX IF NOT EXISTS idx_deposit_topups_date
  ON public.deposit_topups(tenant_id, topup_date DESC);

-- 2. Perbaiki emura_post_purchase: hindari unassigned v_cash RECORD saat KREDIT
--    & tegakkan RBAC tanggal manual khusus MASTER, OWNER, ADMIN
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
  v_role emura_role := public.emura_current_role();
  v_today_jkt DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_purchase_date DATE;
  v_supplier RECORD;
  v_cash_id UUID := NULL;
  v_cash_name VARCHAR(120) := NULL;
  v_cash_type VARCHAR(24) := NULL;
  v_cash_balance NUMERIC(18,2) := 0;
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
  v_other_cost NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_other_cost, 0)), 2);
  v_grand_total NUMERIC(18,2) := 0;
  v_payment_method VARCHAR(24) := UPPER(COALESCE(p_payment_method, 'KREDIT'));
  v_target_loc VARCHAR(16) := UPPER(COALESCE(p_target_location, 'GUDANG'));
  v_payment_status VARCHAR(24);
  v_invoice_number VARCHAR(48);
  v_purchase_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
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

  IF v_role IN ('MASTER', 'OWNER', 'ADMIN') THEN
    v_purchase_date := COALESCE(p_purchase_date, v_today_jkt);
  ELSE
    v_purchase_date := v_today_jkt;
  END IF;

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = p_supplier_id AND tenant_id = v_tenant_id AND is_active = TRUE;
  IF v_supplier.id IS NULL THEN
    RAISE EXCEPTION 'Supplier aktif tidak ditemukan.';
  END IF;

  SELECT store_id INTO v_store_id
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id
    FROM public.stores
    WHERE tenant_id = v_tenant_id
    ORDER BY created_at
    LIMIT 1;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.';
    END IF;
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id
    FOR UPDATE;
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
    SELECT id, name, account_type, current_balance
    INTO v_cash_id, v_cash_name, v_cash_type, v_cash_balance
    FROM public.cash_accounts
    WHERE id = p_cash_account_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF v_cash_id IS NULL THEN
      RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.';
    END IF;
    IF COALESCE(v_cash_balance, 0) < v_grand_total THEN
      RAISE EXCEPTION 'Saldo % tidak mencukupi.', v_cash_name;
    END IF;
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) - v_grand_total, 2)
    WHERE id = v_cash_id AND tenant_id = v_tenant_id;
    v_payment_status := 'LUNAS';
  ELSE
    v_payment_status := 'BELUM_LUNAS';
  END IF;

  v_invoice_number := 'PO-' || TO_CHAR(v_purchase_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.purchases (
    tenant_id, store_id, invoice_number, supplier_invoice_no, purchase_date,
    supplier_id, supplier_name, target_location, payment_method, cash_account_id, payment_status,
    subtotal, other_cost, grand_total, paid_amount, remaining_debt, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
    v_purchase_date, v_supplier.id, v_supplier.name, v_target_loc, v_payment_method,
    v_cash_id, v_payment_status,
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
      v_warranty_until := (v_purchase_date + (v_warranty_months || ' months')::INTERVAL)::DATE;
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
    v_tenant_id, v_store_id, v_purchase_date, 'PURCHASE', v_purchase_id, v_invoice_number,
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
    v_cash_gl_code := CASE v_cash_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash_name, 0, v_grand_total);
  END IF;

  RETURN jsonb_build_object(
    'purchase_id', v_purchase_id,
    'invoice_number', v_invoice_number,
    'grand_total', v_grand_total,
    'target_location', v_target_loc
  );
END;
$$;

-- 3. Perbaiki emura_update_purchase: hindari unassigned v_new_cash RECORD saat KREDIT
--    & tegakkan RBAC tanggal manual khusus MASTER, OWNER, ADMIN
CREATE OR REPLACE FUNCTION public.emura_update_purchase(
  p_purchase_id UUID,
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
  v_role emura_role := public.emura_current_role();
  v_pur RECORD;
  v_supplier RECORD;
  v_new_cash_id UUID := NULL;
  v_new_cash_name VARCHAR(120) := NULL;
  v_new_cash_type VARCHAR(24) := NULL;
  v_effective_date DATE;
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
  v_other_cost NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_other_cost, 0)), 2);
  v_grand_total NUMERIC(18,2) := 0;
  v_payment_method VARCHAR(24) := UPPER(COALESCE(p_payment_method, 'KREDIT'));
  v_old_loc VARCHAR(16);
  v_new_loc VARCHAR(16) := UPPER(COALESCE(p_target_location, 'GUDANG'));
  v_payment_status VARCHAR(24);
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit faktur pembelian/utang.';
  END IF;
  IF v_new_loc NOT IN ('GUDANG', 'TOKO') THEN
    RAISE EXCEPTION 'Lokasi masuk pembelian harus GUDANG atau TOKO.';
  END IF;
  IF v_payment_method NOT IN ('KREDIT', 'TUNAI_KAS') THEN
    RAISE EXCEPTION 'Metode pembayaran pembelian tidak valid.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 item barang wajib dimasukkan.';
  END IF;

  SELECT * INTO v_pur
  FROM public.purchases
  WHERE id = p_purchase_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktur pembelian supplier tidak ditemukan.';
  END IF;
  v_old_loc := UPPER(COALESCE(v_pur.target_location, 'GUDANG'));
  IF v_role IN ('MASTER', 'OWNER', 'ADMIN') THEN
    v_effective_date := COALESCE(p_purchase_date, v_pur.purchase_date);
  ELSE
    v_effective_date := v_pur.purchase_date;
  END IF;

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = p_supplier_id AND tenant_id = v_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier tidak ditemukan.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.';
    END IF;
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Produk fisik % tidak ditemukan.', v_product_id;
    END IF;
    v_subtotal := v_subtotal + ROUND(v_qty * v_unit_cost, 2);
  END LOOP;

  v_grand_total := ROUND(v_subtotal + v_other_cost, 2);
  IF v_grand_total <= 0 THEN
    RAISE EXCEPTION 'Grand total pembelian harus lebih dari Rp0.';
  END IF;

  PERFORM 1
  FROM public.products
  WHERE tenant_id = v_tenant_id
    AND item_id IN (
      SELECT product_id FROM public.purchase_items WHERE purchase_id = v_pur.id AND tenant_id = v_tenant_id
      UNION
      SELECT (x ->> 'product_id')::UUID FROM jsonb_array_elements(p_items) AS x
    )
  ORDER BY item_id
  FOR UPDATE;

  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.g_delta), 3) AS net_g,
           ROUND(SUM(d.t_delta), 3) AS net_t,
           pr.item_name,
           pr.stock_gudang,
           pr.stock_toko
    FROM (
      SELECT pi.product_id,
             CASE WHEN v_old_loc = 'GUDANG' THEN -pi.qty ELSE 0 END AS g_delta,
             CASE WHEN v_old_loc = 'TOKO' THEN -pi.qty ELSE 0 END AS t_delta
      FROM public.purchase_items pi
      WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id
      UNION ALL
      SELECT (x ->> 'product_id')::UUID AS product_id,
             CASE WHEN v_new_loc = 'GUDANG' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS g_delta,
             CASE WHEN v_new_loc = 'TOKO' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS t_delta
      FROM jsonb_array_elements(p_items) AS x
    ) d
    JOIN public.products pr ON pr.item_id = d.product_id AND pr.tenant_id = v_tenant_id
    WHERE pr.product_type = 'FISIK'
    GROUP BY d.product_id, pr.item_name, pr.stock_gudang, pr.stock_toko
  LOOP
    IF COALESCE(v_rec.stock_gudang, 0) + v_rec.net_g < -0.0005 THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi untuk penyesuaian faktur ini (tersisa %).',
        v_rec.item_name, v_rec.stock_gudang;
    END IF;
    IF COALESCE(v_rec.stock_toko, 0) + v_rec.net_t < -0.0005 THEN
      RAISE EXCEPTION 'Stok Toko % tidak mencukupi untuk penyesuaian faktur ini (tersisa %).',
        v_rec.item_name, v_rec.stock_toko;
    END IF;
  END LOOP;

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_pur.cash_account_id, CASE WHEN v_payment_method = 'TUNAI_KAS' THEN p_cash_account_id ELSE NULL END)
  ORDER BY id
  FOR UPDATE;

  IF v_payment_method = 'TUNAI_KAS' THEN
    SELECT id, name, account_type
    INTO v_new_cash_id, v_new_cash_name, v_new_cash_type
    FROM public.cash_accounts
    WHERE id = p_cash_account_id AND tenant_id = v_tenant_id;
    IF v_new_cash_id IS NULL THEN
      RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.';
    END IF;
  END IF;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, ca.name AS acc_name, ca.current_balance
    FROM (
      VALUES
        (v_pur.cash_account_id, ROUND(GREATEST(0, COALESCE(v_pur.paid_amount, 0)), 2)),
        (v_new_cash_id, -v_grand_total)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts ca ON ca.id = d.acc_id AND ca.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, ca.name, ca.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembayaran Rp %.',
        v_rec.acc_name, v_rec.current_balance, v_grand_total;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_pur.cash_account_id, ROUND(GREATEST(0, COALESCE(v_pur.paid_amount, 0)), 2)),
        (v_new_cash_id, -v_grand_total)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.g_delta), 3) AS net_g,
           ROUND(SUM(d.t_delta), 3) AS net_t
    FROM (
      SELECT pi.product_id,
             CASE WHEN v_old_loc = 'GUDANG' THEN -pi.qty ELSE 0 END AS g_delta,
             CASE WHEN v_old_loc = 'TOKO' THEN -pi.qty ELSE 0 END AS t_delta
      FROM public.purchase_items pi
      WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id
      UNION ALL
      SELECT (x ->> 'product_id')::UUID AS product_id,
             CASE WHEN v_new_loc = 'GUDANG' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS g_delta,
             CASE WHEN v_new_loc = 'TOKO' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS t_delta
      FROM jsonb_array_elements(p_items) AS x
    ) d
    GROUP BY d.product_id
    HAVING ABS(SUM(d.g_delta)) >= 0.0005 OR ABS(SUM(d.t_delta)) >= 0.0005
  LOOP
    UPDATE public.products
    SET stock_gudang = GREATEST(0, ROUND(stock_gudang + v_rec.net_g, 3)),
        stock_toko = GREATEST(0, ROUND(stock_toko + v_rec.net_t, 3)),
        stock_qty = GREATEST(0, ROUND(stock_gudang + v_rec.net_g, 3))
          + GREATEST(0, ROUND(stock_toko + v_rec.net_t, 3)),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id AND product_type = 'FISIK';
  END LOOP;

  v_payment_status := CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 'LUNAS' ELSE 'BELUM_LUNAS' END;

  UPDATE public.purchases
  SET supplier_invoice_no = NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
      purchase_date = v_effective_date,
      supplier_id = v_supplier.id,
      supplier_name = v_supplier.name,
      target_location = v_new_loc,
      payment_method = v_payment_method,
      cash_account_id = v_new_cash_id,
      payment_status = v_payment_status,
      subtotal = v_subtotal,
      other_cost = v_other_cost,
      grand_total = v_grand_total,
      paid_amount = CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_grand_total ELSE 0 END,
      remaining_debt = CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 0 ELSE v_grand_total END,
      notes = NULLIF(TRIM(COALESCE(p_notes, '')), '')
  WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  DELETE FROM public.purchase_items WHERE purchase_id = v_pur.id AND tenant_id = v_tenant_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    v_line_total := ROUND(v_qty * v_unit_cost, 2);
    v_expiry := NULLIF(TRIM(COALESCE(v_item ->> 'expiry_date', '')), '')::DATE;
    v_warranty_months := GREATEST(0, COALESCE((v_item ->> 'warranty_months')::INTEGER, 0));
    v_warranty_until := NULLIF(TRIM(COALESCE(v_item ->> 'warranty_until', '')), '')::DATE;
    IF v_warranty_months > 0 AND v_warranty_until IS NULL THEN
      v_warranty_until := (v_effective_date + (v_warranty_months || ' months')::INTERVAL)::DATE;
    END IF;

    SELECT p.*, c.code AS cat_code INTO v_prod
    FROM public.products p
    LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE p.item_id = v_product_id AND p.tenant_id = v_tenant_id;

    INSERT INTO public.purchase_items (
      tenant_id, purchase_id, product_id, sku, item_name, category_code,
      qty, unit_cost, line_total, expiry_date, warranty_months, warranty_until
    ) VALUES (
      v_tenant_id, v_pur.id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.cat_code,
      v_qty, v_unit_cost, v_line_total, v_expiry, v_warranty_months, v_warranty_until
    );

    UPDATE public.products
    SET purchase_price = v_unit_cost,
        expiry_date = COALESCE(v_expiry, expiry_date),
        warranty_months = CASE WHEN v_warranty_months > 0 THEN v_warranty_months ELSE warranty_months END,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id;

  SELECT id INTO v_journal_id
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'PURCHASE' AND reference_id = v_pur.id
  LIMIT 1;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = v_effective_date,
        description = 'Pembelian [' || v_new_loc || '] ' || v_pur.invoice_number || ' dari ' || v_supplier.name
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;
    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_pur.store_id, v_effective_date, 'PURCHASE', v_pur.id, v_pur.invoice_number,
      'Pembelian [' || v_new_loc || '] ' || v_pur.invoice_number || ' dari ' || v_supplier.name, v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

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
    v_cash_gl := CASE v_new_cash_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl, v_new_cash_name, 0, v_grand_total);
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pembelian', 'UPDATE_PURCHASE', 'purchases', v_pur.id::TEXT,
    'Edit faktur ' || v_pur.invoice_number || ' (' || v_supplier.name || ') Rp ' || v_grand_total);

  RETURN jsonb_build_object(
    'purchase_id', v_pur.id,
    'invoice_number', v_pur.invoice_number,
    'grand_total', v_grand_total,
    'target_location', v_new_loc
  );
END;
$$;

-- 4. Upgrade emura_post_deposit_topup & tambah emura_update_deposit_topup + emura_delete_deposit_topup
DROP FUNCTION IF EXISTS public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT);
CREATE OR REPLACE FUNCTION public.emura_post_deposit_topup(
  p_deposit_account_id UUID,
  p_cash_account_id UUID,
  p_nominal NUMERIC,
  p_admin_fee NUMERIC DEFAULT 0,
  p_notes TEXT DEFAULT NULL,
  p_entry_date DATE DEFAULT NULL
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
  v_today_jkt DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_entry_date DATE;
  v_store_id UUID;
  v_dep RECORD;
  v_cash RECORD;
  v_dep_label TEXT;
  v_nominal NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_nominal, 0)), 2);
  v_admin NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_admin_fee, 0)), 2);
  v_total_out NUMERIC(18,2) := ROUND(v_nominal + v_admin, 2);
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_topup_no VARCHAR(48);
  v_topup_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (
    public.emura_user_has_module('saldo_digital')
    OR public.emura_user_has_module('pembelian')
    OR public.emura_user_has_module('akuntansi')
  ) THEN
    RAISE EXCEPTION 'Akses ditolak untuk melakukan pembelian / top up Saldo Deposit.';
  END IF;
  IF v_nominal <= 0 THEN
    RAISE EXCEPTION 'Nominal pembelian saldo deposit harus lebih dari 0.';
  END IF;

  IF v_role IN ('MASTER', 'OWNER', 'ADMIN') THEN
    v_entry_date := COALESCE(p_entry_date, v_today_jkt);
  ELSE
    v_entry_date := v_today_jkt;
  END IF;

  SELECT * INTO v_dep
  FROM public.deposit_accounts
  WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  SELECT * INTO v_cash
  FROM public.cash_accounts
  WHERE id = p_cash_account_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF v_dep.id IS NULL OR v_cash.id IS NULL THEN
    RAISE EXCEPTION 'Akun deposit atau rekening KAS tidak ditemukan.';
  END IF;
  IF COALESCE(v_cash.current_balance, 0) < v_total_out THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk pembelian saldo + biaya admin bank.', v_cash.name;
  END IF;

  v_dep_label := CASE
    WHEN TRIM(COALESCE(v_dep.provider_name, '')) <> '' AND TRIM(v_dep.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_dep.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_dep.provider_name)
    ELSE COALESCE(NULLIF(TRIM(v_dep.account_name), ''), v_dep.code)
  END;

  v_store_id := v_cash.store_id;
  v_topup_no := 'DEP-' || TO_CHAR(v_entry_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  UPDATE public.deposit_accounts
  SET current_balance = ROUND(COALESCE(current_balance, 0) + v_nominal, 2)
  WHERE id = v_dep.id AND tenant_id = v_tenant_id;

  UPDATE public.cash_accounts
  SET current_balance = ROUND(COALESCE(current_balance, 0) - v_total_out, 2)
  WHERE id = v_cash.id AND tenant_id = v_tenant_id;

  INSERT INTO public.deposit_topups (
    tenant_id, store_id, topup_number, topup_date, deposit_account_id, cash_account_id,
    nominal, admin_fee, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_topup_no, v_entry_date, v_dep.id, v_cash.id,
    v_nominal, v_admin, v_clean_notes, v_actor_id
  ) RETURNING id INTO v_topup_id;

  IF v_admin > 0 THEN
    INSERT INTO public.expenses (
      tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by
    ) VALUES (
      v_tenant_id, v_store_id, 'ADM-' || v_topup_no, 'ADMIN_BANK', v_entry_date,
      'Biaya Admin Top Up ' || v_dep_label || ' (' || v_topup_no || ')',
      v_cash.id, v_admin, v_actor_id
    );
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_entry_date, 'DEPOSIT_TOPUP', v_topup_id, v_topup_no,
    'Pembelian Saldo Deposit ' || v_dep_label || COALESCE(' (' || v_clean_notes || ')', ''),
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl_code := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_dep_label || ')', v_nominal, 0);

  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Bank Top Up Deposit', v_admin, 0);
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_total_out);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Saldo Digital', 'TOPUP_DEPOSIT', 'deposit_topups', v_topup_id::TEXT,
    'Top up ' || v_topup_no || ' (' || v_dep_label || ') +Rp ' || v_nominal
  );

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_update_deposit_topup(
  p_topup_id UUID,
  p_deposit_account_id UUID,
  p_cash_account_id UUID,
  p_nominal NUMERIC,
  p_admin_fee NUMERIC DEFAULT 0,
  p_notes TEXT DEFAULT NULL,
  p_entry_date DATE DEFAULT NULL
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
  v_top RECORD;
  v_dep RECORD;
  v_cash RECORD;
  v_old_nominal NUMERIC(18,2);
  v_old_admin NUMERIC(18,2);
  v_old_total_out NUMERIC(18,2);
  v_nominal NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_nominal, 0)), 2);
  v_admin NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_admin_fee, 0)), 2);
  v_total_out NUMERIC(18,2);
  v_entry_date DATE;
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_dep_label TEXT;
  v_admin_code TEXT;
  v_admin_desc TEXT;
  v_expense_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (
    public.emura_user_has_module('saldo_digital')
    OR public.emura_user_has_module('pembelian')
    OR public.emura_user_has_module('akuntansi')
  ) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit top up saldo deposit.';
  END IF;
  IF p_deposit_account_id IS NULL OR p_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Akun deposit tujuan dan rekening KAS sumber wajib dipilih.';
  END IF;
  IF v_nominal <= 0 THEN
    RAISE EXCEPTION 'Nominal pokok saldo deposit harus lebih dari Rp0.';
  END IF;

  v_total_out := ROUND(v_nominal + v_admin, 2);

  SELECT * INTO v_top
  FROM public.deposit_topups
  WHERE id = p_topup_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data riwayat top up saldo deposit tidak ditemukan.';
  END IF;

  IF v_role IN ('MASTER', 'OWNER', 'ADMIN') THEN
    v_entry_date := COALESCE(
      p_entry_date,
      COALESCE(v_top.topup_date, (v_top.created_at AT TIME ZONE 'Asia/Jakarta')::DATE)
    );
  ELSE
    v_entry_date := COALESCE(v_top.topup_date, (v_top.created_at AT TIME ZONE 'Asia/Jakarta')::DATE);
  END IF;

  v_old_nominal := ROUND(GREATEST(0, COALESCE(v_top.nominal, 0)), 2);
  v_old_admin := ROUND(GREATEST(0, COALESCE(v_top.admin_fee, 0)), 2);
  v_old_total_out := ROUND(v_old_nominal + v_old_admin, 2);

  PERFORM 1
  FROM public.deposit_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_top.deposit_account_id, p_deposit_account_id)
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_top.cash_account_id, p_cash_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_dep FROM public.deposit_accounts WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id;
  IF v_dep.id IS NULL OR v_cash.id IS NULL THEN
    RAISE EXCEPTION 'Akun deposit atau rekening KAS tidak ditemukan.';
  END IF;

  FOR v_rec IN
    SELECT d.dep_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, da.provider_name, da.account_name, da.current_balance
    FROM (
      VALUES
        (v_top.deposit_account_id, -v_old_nominal),
        (v_dep.id, v_nominal)
    ) AS d(dep_id, delta_amt)
    JOIN public.deposit_accounts da ON da.id = d.dep_id AND da.tenant_id = v_tenant_id
    WHERE d.dep_id IS NOT NULL
    GROUP BY d.dep_id, da.provider_name, da.account_name, da.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk perubahan nominal top up ini.',
        COALESCE(NULLIF(TRIM(v_rec.provider_name), ''), v_rec.account_name), v_rec.current_balance;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, ca.name AS acc_name, ca.current_balance
    FROM (
      VALUES
        (v_top.cash_account_id, v_old_total_out),
        (v_cash.id, -v_total_out)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts ca ON ca.id = d.acc_id AND ca.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, ca.name, ca.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembayaran Rp %.',
        v_rec.acc_name, v_rec.current_balance, v_total_out;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.dep_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_top.deposit_account_id, -v_old_nominal),
        (v_dep.id, v_nominal)
    ) AS d(dep_id, delta_amt)
    WHERE d.dep_id IS NOT NULL
    GROUP BY d.dep_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
  END LOOP;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_top.cash_account_id, v_old_total_out),
        (v_cash.id, -v_total_out)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  v_dep_label := CASE
    WHEN TRIM(COALESCE(v_dep.provider_name, '')) <> '' AND TRIM(v_dep.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_dep.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_dep.provider_name)
    ELSE COALESCE(NULLIF(TRIM(v_dep.account_name), ''), v_dep.code)
  END;

  UPDATE public.deposit_topups
  SET topup_date = v_entry_date,
      deposit_account_id = v_dep.id,
      cash_account_id = v_cash.id,
      nominal = v_nominal,
      admin_fee = v_admin,
      notes = v_clean_notes
  WHERE id = v_top.id AND tenant_id = v_tenant_id;

  v_admin_code := 'ADM-' || v_top.topup_number;
  v_admin_desc := 'Biaya Admin Top Up ' || v_dep_label || ' (' || v_top.topup_number || ')';

  SELECT id INTO v_expense_id
  FROM public.expenses
  WHERE tenant_id = v_tenant_id AND expense_code = v_admin_code
  LIMIT 1;

  IF v_admin > 0 THEN
    IF v_expense_id IS NOT NULL THEN
      UPDATE public.expenses
      SET entry_type = 'ADMIN_BANK',
          entry_date = v_entry_date,
          description = v_admin_desc,
          cash_account_id = v_cash.id,
          amount = v_admin
      WHERE id = v_expense_id AND tenant_id = v_tenant_id;
    ELSE
      INSERT INTO public.expenses (
        tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by
      ) VALUES (
        v_tenant_id, COALESCE(v_top.store_id, v_cash.store_id), v_admin_code, 'ADMIN_BANK',
        v_entry_date, v_admin_desc, v_cash.id, v_admin, v_actor_id
      );
    END IF;
  ELSIF v_expense_id IS NOT NULL THEN
    DELETE FROM public.expenses WHERE id = v_expense_id AND tenant_id = v_tenant_id;
  END IF;

  SELECT id INTO v_journal_id
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_type = 'DEPOSIT_TOPUP'
    AND reference_id = v_top.id
  LIMIT 1;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = v_entry_date,
        description = 'Pembelian Saldo Deposit ' || v_dep_label || COALESCE(' (' || v_clean_notes || ')', '')
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;

    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, COALESCE(v_top.store_id, v_cash.store_id), v_entry_date,
      'DEPOSIT_TOPUP', v_top.id, v_top.topup_number,
      'Pembelian Saldo Deposit ' || v_dep_label || COALESCE(' (' || v_clean_notes || ')', ''),
      v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

  v_cash_gl_code := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_dep_label || ')', v_nominal, 0);

  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Bank Top Up Deposit', v_admin, 0);
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_total_out);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Saldo Digital', 'UPDATE_DEPOSIT_TOPUP', 'deposit_topups', v_top.id::TEXT,
    'Edit top up ' || v_top.topup_number || ' (' || v_dep_label || ') Rp ' || v_nominal
  );

  RETURN jsonb_build_object('ok', TRUE, 'topup_id', v_top.id, 'topup_number', v_top.topup_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_delete_deposit_topup(
  p_topup_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_top RECORD;
  v_dep RECORD;
  v_nominal NUMERIC(18,2);
  v_admin NUMERIC(18,2);
  v_total_out NUMERIC(18,2);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (
    public.emura_user_has_module('saldo_digital')
    OR public.emura_user_has_module('pembelian')
    OR public.emura_user_has_module('akuntansi')
  ) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin menghapus top up saldo deposit.';
  END IF;

  SELECT * INTO v_top
  FROM public.deposit_topups
  WHERE id = p_topup_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data riwayat top up saldo deposit tidak ditemukan.';
  END IF;

  v_nominal := ROUND(GREATEST(0, COALESCE(v_top.nominal, 0)), 2);
  v_admin := ROUND(GREATEST(0, COALESCE(v_top.admin_fee, 0)), 2);
  v_total_out := ROUND(v_nominal + v_admin, 2);

  SELECT * INTO v_dep
  FROM public.deposit_accounts
  WHERE id = v_top.deposit_account_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  PERFORM 1
  FROM public.cash_accounts
  WHERE id = v_top.cash_account_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF v_dep.id IS NOT NULL AND ROUND(COALESCE(v_dep.current_balance, 0), 2) < v_nominal THEN
    RAISE EXCEPTION 'Saldo % (Rp %) lebih kecil dari nominal top up Rp % yang akan dihapus.',
      COALESCE(NULLIF(TRIM(v_dep.provider_name), ''), v_dep.account_name),
      v_dep.current_balance,
      v_nominal;
  END IF;

  IF v_dep.id IS NOT NULL AND v_nominal > 0 THEN
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(GREATEST(0, COALESCE(current_balance, 0) - v_nominal), 2)
    WHERE id = v_dep.id AND tenant_id = v_tenant_id;
  END IF;

  IF v_top.cash_account_id IS NOT NULL AND v_total_out > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_total_out, 2)
    WHERE id = v_top.cash_account_id AND tenant_id = v_tenant_id;
  END IF;

  DELETE FROM public.expenses
  WHERE tenant_id = v_tenant_id
    AND expense_code = 'ADM-' || v_top.topup_number;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'DEPOSIT_TOPUP' AND reference_id = v_top.id
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'DEPOSIT_TOPUP' AND reference_id = v_top.id;

  DELETE FROM public.deposit_topups
  WHERE id = v_top.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Saldo Digital', 'DELETE_DEPOSIT_TOPUP', 'deposit_topups', v_top.id::TEXT,
    'Hapus top up ' || v_top.topup_number || ' Rp ' || v_nominal
  );

  RETURN jsonb_build_object('deleted', TRUE, 'topup_number', v_top.topup_number);
END;
$$;

-- 5. Perbarui pergerakan laporan operasional harian agar menggunakan COALESCE(topup_date, ...)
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

  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
  INTO v_dep_rows
  FROM (
    SELECT jsonb_build_object(
      'deposit_account_id', da.id,
      'in_on_date', ROUND(COALESCE(top_on.amt, 0) + COALESCE(trf_in_on.amt, 0) + COALESCE(aud_on.pos_amt, 0), 2),
      'in_after_date', ROUND(COALESCE(top_after.amt, 0) + COALESCE(trf_in_after.amt, 0) + COALESCE(aud_after.pos_amt, 0), 2),
      'sold_on_date_all', ROUND(COALESCE(sale_on.amt, 0), 2),
      'sold_after_date_all', ROUND(COALESCE(sale_after.amt, 0), 2),
      'adj_on_date', ROUND(COALESCE(trf_out_on.amt, 0) + COALESCE(aud_on.neg_amt, 0), 2),
      'adj_after_date', ROUND(COALESCE(trf_out_after.amt, 0) + COALESCE(aud_after.neg_amt, 0), 2)
    ) AS row_obj
    FROM public.deposit_accounts da
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN COALESCE(topup_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
      FROM public.deposit_topups
      WHERE tenant_id = v_tenant_id
      GROUP BY deposit_account_id
    ) top_on ON top_on.deposit_account_id = da.id
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN COALESCE(topup_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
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
             SUM(CASE WHEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) > 0 THEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) ELSE 0 END) AS pos_amt,
             SUM(CASE WHEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) < 0 THEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) ELSE 0 END) AS neg_amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE = v_target_date
      GROUP BY entity_id
    ) aud_on ON aud_on.dep_id = da.id
    LEFT JOIN (
      SELECT entity_id::UUID AS dep_id,
             SUM(CASE WHEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) > 0 THEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) ELSE 0 END) AS pos_amt,
             SUM(CASE WHEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) < 0 THEN COALESCE((after_data ->> 'delta')::NUMERIC, 0) ELSE 0 END) AS neg_amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE > v_target_date
      GROUP BY entity_id
    ) aud_after ON aud_after.dep_id = da.id
    WHERE da.tenant_id = v_tenant_id
  ) t;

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
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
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
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
        AND COALESCE(st.transfer_date, (st.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY sti.product_id
    ) trf_after ON trf_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
        AND sai.location = 'TOKO'
        AND COALESCE(sa.adjustment_date, (sa.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY sai.product_id
    ) opn_on ON opn_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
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

-- 6. Perbaiki emura_reset_transactions_only_v2(): gunakan v_default_tunai_id untuk penjualan tunai
--    yang tidak ada di public.sales dan ganti dengan v_default_tunai_id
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
  v_rec RECORD;
  v_cash_accounts_updated INTEGER := 0;
  v_deposit_accounts_updated INTEGER := 0;
  v_products_updated INTEGER := 0;
  v_cash_net_delta NUMERIC(18,2) := 0;
  v_deposit_net_delta NUMERIC(18,2) := 0;
  v_deleted_sales INTEGER := 0;
  v_deleted_topups INTEGER := 0;
  v_deleted_deposit_transfers INTEGER := 0;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

  PERFORM 1 FROM public.cash_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.deposit_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.products WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.customers WHERE tenant_id = v_tenant_id FOR UPDATE;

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

  -- 1. Delta netto rekening KAS (mengembalikan total saldo KAS ke saldo awal)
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

  -- 2. Delta netto Saldo Digital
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
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      UNION ALL
      SELECT dt.deposit_account_id AS dep_id, -GREATEST(0, COALESCE(dt.nominal, 0)) AS delta_amt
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

  -- 3. Delta netto Stok Gudang & Toko (hanya mutasi & opname berstatus DIPROSES)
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
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
      UNION ALL
      SELECT sai.product_id,
             CASE WHEN sai.location = 'GUDANG' THEN -COALESCE(sai.diff_qty, 0) ELSE 0 END AS delta_gudang,
             CASE WHEN sai.location = 'TOKO' THEN -COALESCE(sai.diff_qty, 0) ELSE 0 END AS delta_toko
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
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

  -- 4. Rollback Poin Pelanggan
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

  -- 5. Hapus seluruh transaksi & urutan nomor dokumen transaksi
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
  DELETE FROM public.stock_adjustment_sequences WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_sequences WHERE tenant_id = v_tenant_id;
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
    v_tenant_id, v_actor_id, 'Pengaturan', 'RESET_TRANSACTIONS_V2', 'tenant_transactions', v_tenant_id::TEXT,
    'Reset transaksi v2 (0023): ' || v_deleted_sales || ' nota POS, ' || v_deleted_topups
      || ' top up & ' || v_deleted_deposit_transfers || ' transfer saldo digital dihapus; delta Deposit='
      || v_deposit_net_delta || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0023',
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

-- 7. Perbarui Probe Versi Skema ('0023')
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
    'version', '0023',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'expense_vcat_fixed', TRUE,
    'deposit_transfer_ready', TRUE,
    'edit_delete_accounting_ready', TRUE,
    'edit_delete_integrated_ready', TRUE,
    'daily_operational_report_ready', TRUE,
    'mutasi_opname_separated_ready', TRUE,
    'purchase_reset_fixes_ready', TRUE,
    'deposit_topup_edit_delete_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete',
      'fixed_expense_modal_vcat_and_deposit_transfers',
      'edit_delete_internal_expense_ap_purchase',
      'daily_operational_report_checks_and_shift_lock',
      'separated_mutasi_stok_and_opname_workflow',
      'purchase_vcash_and_reset_tunai_fixes',
      'deposit_topup_manual_date_edit_delete'
    )
  );
END;
$$;

-- 8. Grants & Permissions
REVOKE ALL ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_update_purchase(UUID, UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_purchase(UUID, UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_update_deposit_topup(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_deposit_topup(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_delete_deposit_topup(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_deposit_topup(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_get_daily_operational_movements(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_daily_operational_movements(DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_reset_transactions_only_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_reset_transactions_only_v2() TO authenticated;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

NOTIFY pgrst, 'reload schema';
