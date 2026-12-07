-- =============================================================================
-- EMURA APP — Migrasi 0013: Nama Saldo Deposit di POS, RBAC Mutasi Gudang->Toko
-- (Semua Level kecuali Kasir & Keuangan), dan Ketentuan Promo Umum / Bersyarat
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten) dan mencakup pembaruan audit mutasi dari 0012.

-- 1. Pastikan kolom audit mutasi Gudang -> Toko & snapshot stok tersedia (idempoten)
ALTER TABLE public.stock_transfers
  ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS created_by_username VARCHAR(80),
  ADD COLUMN IF NOT EXISTS created_by_role VARCHAR(24),
  ADD COLUMN IF NOT EXISTS total_qty NUMERIC(18,3) NOT NULL DEFAULT 0;

ALTER TABLE public.stock_transfer_items
  ADD COLUMN IF NOT EXISTS before_gudang NUMERIC(18,3),
  ADD COLUMN IF NOT EXISTS after_gudang NUMERIC(18,3),
  ADD COLUMN IF NOT EXISTS before_toko NUMERIC(18,3),
  ADD COLUMN IF NOT EXISTS after_toko NUMERIC(18,3);

UPDATE public.stock_transfers st
SET
  created_by_name = COALESCE(NULLIF(TRIM(st.created_by_name), ''), p.full_name, 'Pengguna'),
  created_by_username = COALESCE(NULLIF(TRIM(st.created_by_username), ''), p.username),
  created_by_role = COALESCE(NULLIF(TRIM(st.created_by_role), ''), p.role::TEXT),
  total_qty = COALESCE((
    SELECT SUM(sti.qty) FROM public.stock_transfer_items sti WHERE sti.transfer_id = st.id
  ), 0)
FROM public.profiles p
WHERE st.created_by = p.id
  AND (st.created_by_name IS NULL OR st.total_qty = 0);

UPDATE public.stock_transfers st
SET total_qty = COALESCE((
  SELECT SUM(sti.qty) FROM public.stock_transfer_items sti WHERE sti.transfer_id = st.id
), 0)
WHERE st.total_qty = 0;

-- 2. Perluas tabel Kode Promo (discount_codes) untuk Berlaku Umum vs Ketentuan Berlaku
ALTER TABLE public.discount_codes
  ADD COLUMN IF NOT EXISTS promo_mode VARCHAR(16) NOT NULL DEFAULT 'BERSYARAT',
  ADD COLUMN IF NOT EXISTS customer_scope VARCHAR(24) NOT NULL DEFAULT 'ALL_CUSTOMERS',
  ADD COLUMN IF NOT EXISTS allowed_customer_levels TEXT[] NOT NULL DEFAULT '{}'::TEXT[];

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'public'
      AND t.relname = 'discount_codes'
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) ILIKE '%target_scope%'
        OR pg_get_constraintdef(c.oid) ILIKE '%promo_mode%'
        OR pg_get_constraintdef(c.oid) ILIKE '%customer_scope%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.discount_codes DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.discount_codes
  ADD CONSTRAINT discount_codes_target_scope_check
    CHECK (target_scope IN ('ALL_ITEMS', 'PHYSICAL_ONLY', 'SPECIFIC_PRODUCTS')),
  ADD CONSTRAINT discount_codes_promo_mode_check
    CHECK (promo_mode IN ('UMUM', 'BERSYARAT')),
  ADD CONSTRAINT discount_codes_customer_scope_check
    CHECK (customer_scope IN ('ALL_CUSTOMERS', 'MEMBERS_ONLY', 'SPECIFIC_LEVELS'));

UPDATE public.discount_codes
SET promo_mode = 'UMUM'
WHERE target_scope = 'ALL_ITEMS'
  AND schedule_scope = 'ANY_DAY'
  AND COALESCE(min_spend, 0) = 0
  AND COALESCE(customer_scope, 'ALL_CUSTOMERS') = 'ALL_CUSTOMERS';

-- 3. Fungsi bantu resolusi Nama Saldo Deposit (prioritas provider_name, abaikan '0' atau nomor chip murni)
CREATE OR REPLACE FUNCTION public.emura_resolve_deposit_label(
  p_provider TEXT,
  p_account TEXT,
  p_code TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_prov TEXT := TRIM(COALESCE(p_provider, ''));
  v_acc TEXT := TRIM(COALESCE(p_account, ''));
  v_code TEXT := TRIM(COALESCE(p_code, ''));
  v_prov_is_chip BOOLEAN;
  v_acc_is_chip BOOLEAN;
BEGIN
  v_prov_is_chip := v_prov = '' OR LOWER(v_prov) IN ('0', '-', 'none', 'null', 'n/a') OR v_prov ~ '^\d+$';
  v_acc_is_chip := v_acc = '' OR LOWER(v_acc) IN ('0', '-', 'none', 'null', 'n/a') OR v_acc ~ '^\d+$';

  IF NOT v_prov_is_chip THEN
    RETURN v_prov;
  END IF;
  IF NOT v_acc_is_chip THEN
    RETURN v_acc;
  END IF;
  IF v_prov <> '' AND v_prov <> '0' AND v_prov <> '-' THEN
    RETURN v_prov;
  END IF;
  IF v_code <> '' THEN
    RETURN v_code;
  END IF;
  RETURN 'Akun Deposit';
END;
$$;

-- 4. Upgrade RPC Mutasi Barang Gudang -> Toko (semua level kecuali KASIR & KEUANGAN)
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
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_jakarta_date DATE := COALESCE(p_transfer_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_item JSONB;
  v_agg RECORD;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_qty_map JSONB := '{}'::jsonb;
  v_total_qty NUMERIC(18,3) := 0;
  v_before_gudang NUMERIC(18,3);
  v_after_gudang NUMERIC(18,3);
  v_before_toko NUMERIC(18,3);
  v_after_toko NUMERIC(18,3);
  v_transfer_no VARCHAR(48);
  v_transfer_id UUID;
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
    RAISE EXCEPTION 'Akses ditolak: fitur Mutasi Barang dari Gudang ke Toko tidak tersedia untuk peran Kasir atau Keuangan.';
  END IF;
  IF NOT public.emura_user_has_module('pembelian') THEN
    RAISE EXCEPTION 'Akses ditolak untuk mutasi barang Gudang ke Toko.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang dipilih untuk mutasi Gudang -> Toko.';
  END IF;

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
    v_qty := ROUND(COALESCE((v_item ->> 'qty')::NUMERIC, 0), 3);
    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'Barang mutasi wajib dipilih.';
    END IF;
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty mutasi harus lebih dari 0.';
    END IF;
    v_qty_map := jsonb_set(
      v_qty_map,
      ARRAY[v_product_id::TEXT],
      to_jsonb(COALESCE((v_qty_map ->> v_product_id::TEXT)::NUMERIC, 0) + v_qty)
    );
    v_total_qty := ROUND(v_total_qty + v_qty, 3);
  END LOOP;

  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS total_needed
    FROM jsonb_each_text(v_qty_map)
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id
    FOR UPDATE;

    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_agg.product_id;
    END IF;
    IF COALESCE(v_prod.stock_gudang, 0) <= 0 THEN
      RAISE EXCEPTION 'Stok Gudang % (%) kosong (0).', v_prod.item_name, v_prod.sku;
    END IF;
    IF v_prod.stock_gudang < v_agg.total_needed THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi (tersedia %, diminta %).',
        v_prod.item_name, v_prod.stock_gudang, v_agg.total_needed;
    END IF;
  END LOOP;

  v_transfer_no := 'MTG-' || TO_CHAR(v_jakarta_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.stock_transfers (
    tenant_id, store_id, transfer_number, transfer_date, from_location, to_location,
    notes, created_by, created_by_name, created_by_username, created_by_role, total_qty
  ) VALUES (
    v_tenant_id, v_store_id, v_transfer_no, v_jakarta_date, 'GUDANG', 'TOKO',
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id, v_actor_name, v_actor_username, v_actor_role, v_total_qty
  ) RETURNING id INTO v_transfer_id;

  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS qty_move
    FROM jsonb_each_text(v_qty_map)
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id;

    v_before_gudang := COALESCE(v_prod.stock_gudang, 0);
    v_before_toko := COALESCE(v_prod.stock_toko, 0);
    v_after_gudang := GREATEST(0, ROUND(v_before_gudang - v_agg.qty_move, 3));
    v_after_toko := ROUND(v_before_toko + v_agg.qty_move, 3);

    INSERT INTO public.stock_transfer_items (
      tenant_id, transfer_id, product_id, sku, item_name, qty,
      before_gudang, after_gudang, before_toko, after_toko
    ) VALUES (
      v_tenant_id, v_transfer_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_agg.qty_move,
      v_before_gudang, v_after_gudang, v_before_toko, v_after_toko
    );

    UPDATE public.products
    SET stock_gudang = v_after_gudang,
        stock_toko = v_after_toko,
        stock_qty = v_after_gudang + v_after_toko,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Pembelian', 'STOCK_TRANSFER', 'stock_transfers', v_transfer_id::TEXT,
    'Mutasi Gudang -> Toko ' || v_transfer_no || ' (' || v_total_qty || ' unit) oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'transfer_id', v_transfer_id,
    'transfer_number', v_transfer_no,
    'total_qty', v_total_qty,
    'created_by_name', v_actor_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) TO authenticated;

-- 5. Upgrade RPC Kasir POS (nama saldo deposit, validasi ketentuan promo Umum/Bersyarat, wajib Stok Toko)
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT);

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
  p_reward_discount NUMERIC DEFAULT 0,
  p_promo_code TEXT DEFAULT NULL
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
  v_has_customer BOOLEAN := FALSE;
  v_reward RECORD;
  v_has_reward BOOLEAN := FALSE;
  v_promo RECORD;
  v_has_promo BOOLEAN := FALSE;
  v_applied_promo_code VARCHAR(32) := NULL;
  v_item JSONB;
  v_prod RECORD;
  v_phys_usage JSONB := '{}'::jsonb;
  v_phys_rec RECORD;
  v_dep RECORD;
  v_dep_usage JSONB := '{}'::jsonb;
  v_dep_running JSONB := '{}'::jsonb;
  v_dep_rec RECORD;
  v_dep_names TEXT := '';
  v_product_id UUID;
  v_is_direct_dep BOOLEAN;
  v_dep_id UUID;
  v_dep_name VARCHAR(150);
  v_item_sku VARCHAR(64);
  v_item_name VARCHAR(200);
  v_item_jenis VARCHAR(120);
  v_item_type VARCHAR(24);
  v_qty NUMERIC(18,3);
  v_disc_unit NUMERIC(18,2);
  v_raw_sell NUMERIC(18,2);
  v_raw_modal NUMERIC(18,2);
  v_net_unit NUMERIC(18,2);
  v_line_total NUMERIC(18,2);
  v_line_modal NUMERIC(18,2);
  v_dep_open NUMERIC(18,2);
  v_dep_close NUMERIC(18,2);
  v_line_profit NUMERIC(18,2);
  v_subtotal NUMERIC(18,2) := 0;
  v_phys_cogs NUMERIC(18,2) := 0;
  v_dig_cogs NUMERIC(18,2) := 0;
  v_cogs_total NUMERIC(18,2) := 0;
  v_customer_discount NUMERIC(18,2) := GREATEST(0, COALESCE(p_discount_total, 0));
  v_promo_code_clean VARCHAR(32) := UPPER(REGEXP_REPLACE(TRIM(COALESCE(p_promo_code, '')), '[^A-Za-z0-9_-]', '', 'g'));
  v_promo_eligible_sub NUMERIC(18,2) := 0;
  v_promo_discount NUMERIC(18,2) := 0;
  v_effective_promo_disc NUMERIC(18,2) := 0;
  v_jakarta_now TIMESTAMP := NOW() AT TIME ZONE 'Asia/Jakarta';
  v_jakarta_date DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_jakarta_dow INTEGER := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Asia/Jakarta'))::INTEGER;
  v_discount_total NUMERIC(18,2) := 0;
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
  IF FOUND THEN
    RETURN jsonb_build_object('sale_id', v_existing_sale.id, 'invoice_number', v_existing_sale.invoice_number, 'grand_total', v_existing_sale.grand_total);
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Keranjang transaksi POS masih kosong.';
  END IF;

  SELECT store_id, full_name INTO v_store_id, v_cashier_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
    v_has_customer := TRUE;
  END IF;

  IF COALESCE(p_is_unpaid, FALSE) THEN
    IF NOT v_has_customer OR v_customer.code = 'UMUM' THEN
      RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.';
    END IF;
  END IF;

  IF p_reward_redemption_id IS NOT NULL THEN
    SELECT * INTO v_reward FROM public.reward_redemptions
    WHERE id = p_reward_redemption_id AND tenant_id = v_tenant_id AND is_used = FALSE AND reward_type = 'DISKON_TAGIHAN' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Voucher poin reward tidak valid atau sudah terpakai.'; END IF;
    v_has_reward := TRUE;
    v_reward_discount := LEAST(v_reward.discount_amount, v_reward_discount);
  END IF;

  IF LENGTH(v_promo_code_clean) > 0 THEN
    SELECT * INTO v_promo
    FROM public.discount_codes
    WHERE tenant_id = v_tenant_id AND UPPER(TRIM(code)) = v_promo_code_clean
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak ditemukan.', v_promo_code_clean;
    END IF;
    v_has_promo := TRUE;
    v_applied_promo_code := v_promo.code;
    IF NOT v_promo.is_active THEN
      RAISE EXCEPTION 'Kode diskon "%" sedang nonaktif.', v_promo.code;
    END IF;

    IF COALESCE(v_promo.customer_scope, 'ALL_CUSTOMERS') = 'MEMBERS_ONLY' THEN
      IF NOT v_has_customer OR v_customer.code = 'UMUM' THEN
        RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk pelanggan terdaftar (selain UMUM).', v_promo.code;
      END IF;
    ELSIF COALESCE(v_promo.customer_scope, 'ALL_CUSTOMERS') = 'SPECIFIC_LEVELS' THEN
      IF NOT v_has_customer OR v_customer.code = 'UMUM' OR NOT (v_customer.level::TEXT = ANY(COALESCE(v_promo.allowed_customer_levels, '{}'::TEXT[]))) THEN
        RAISE EXCEPTION 'Kode promo "%" tidak berlaku untuk level pelanggan terpilih.', v_promo.code;
      END IF;
    END IF;

    IF v_promo.schedule_scope = 'SPECIFIC_DAYS' AND NOT (v_jakarta_dow = ANY(v_promo.allowed_days)) THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak berlaku pada hari ini.', v_promo.code;
    END IF;
    IF v_promo.schedule_scope = 'DATE_RANGE' THEN
      IF v_promo.start_date IS NOT NULL AND v_jakarta_date < v_promo.start_date THEN
        RAISE EXCEPTION 'Kode diskon "%" baru berlaku mulai tanggal %.', v_promo.code, v_promo.start_date;
      END IF;
      IF v_promo.end_date IS NOT NULL AND v_jakarta_date > v_promo.end_date THEN
        RAISE EXCEPTION 'Masa berlaku kode diskon "%" sudah berakhir.', v_promo.code;
      END IF;
    END IF;
  END IF;

  -- Tahap 1: Validasi seluruh item (Fisik wajib Stok Toko, Digital SKU, & Jual Deposit Langsung)
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_is_direct_dep := COALESCE((v_item ->> 'is_direct_deposit')::BOOLEAN, FALSE)
      OR NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '') IS NULL;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty item harus lebih dari 0.'; END IF;

    IF v_is_direct_dep THEN
      v_dep_id := NULLIF(TRIM(COALESCE(v_item ->> 'deposit_account_id', '')), '')::UUID;
      IF v_dep_id IS NULL THEN
        RAISE EXCEPTION 'Akun Deposit wajib dipilih untuk transaksi penjualan deposit.';
      END IF;
      v_raw_sell := GREATEST(0, COALESCE((v_item ->> 'unit_price')::NUMERIC, 0));
      v_raw_modal := GREATEST(0, COALESCE((v_item ->> 'purchase_price')::NUMERIC, 0));
      v_net_unit := GREATEST(0, v_raw_sell - v_disc_unit);
      v_line_total := ROUND(v_net_unit * v_qty, 2);
      v_line_modal := ROUND(v_raw_modal * v_qty, 2);
      v_subtotal := v_subtotal + ROUND(v_raw_sell * v_qty, 2);
      v_dig_cogs := v_dig_cogs + v_line_modal;
      v_dep_usage := jsonb_set(
        v_dep_usage,
        ARRAY[v_dep_id::TEXT],
        to_jsonb(COALESCE((v_dep_usage ->> v_dep_id::TEXT)::NUMERIC, 0) + v_line_modal)
      );
      IF v_has_promo THEN
        IF v_promo.target_scope = 'ALL_ITEMS' THEN
          v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
        END IF;
      END IF;
    ELSE
      v_product_id := (v_item ->> 'product_id')::UUID;
      SELECT * INTO v_prod FROM public.products
      WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Produk tidak ditemukan atau nonaktif.'; END IF;

      v_raw_sell := v_prod.selling_price;
      v_raw_modal := v_prod.purchase_price;
      v_net_unit := GREATEST(0, v_raw_sell - v_disc_unit);
      v_line_total := ROUND(v_net_unit * v_qty, 2);
      v_line_modal := ROUND(v_raw_modal * v_qty, 2);
      v_subtotal := v_subtotal + ROUND(v_raw_sell * v_qty, 2);

      IF v_prod.product_type = 'FISIK' THEN
        v_phys_usage := jsonb_set(
          v_phys_usage,
          ARRAY[v_prod.item_id::TEXT],
          to_jsonb(COALESCE((v_phys_usage ->> v_prod.item_id::TEXT)::NUMERIC, 0) + v_qty)
        );
        v_phys_cogs := v_phys_cogs + v_line_modal;
      ELSE
        v_dep_id := COALESCE(NULLIF(TRIM(COALESCE(v_item ->> 'deposit_account_id', '')), '')::UUID, v_prod.deposit_account_id);
        IF v_dep_id IS NULL THEN
          SELECT id INTO v_dep_id FROM public.deposit_accounts
          WHERE tenant_id = v_tenant_id AND is_active = TRUE ORDER BY created_at ASC LIMIT 1;
        END IF;
        IF v_dep_id IS NULL THEN
          RAISE EXCEPTION 'Produk Saldo Digital % membutuhkan Akun Deposit aktif.', v_prod.item_name;
        END IF;
        v_dep_usage := jsonb_set(
          v_dep_usage,
          ARRAY[v_dep_id::TEXT],
          to_jsonb(COALESCE((v_dep_usage ->> v_dep_id::TEXT)::NUMERIC, 0) + v_line_modal)
        );
        v_dig_cogs := v_dig_cogs + v_line_modal;
      END IF;

      IF v_has_promo THEN
        IF v_promo.target_scope = 'ALL_ITEMS'
          OR (v_promo.target_scope = 'PHYSICAL_ONLY' AND v_prod.product_type = 'FISIK')
          OR (v_promo.target_scope = 'SPECIFIC_PRODUCTS' AND v_prod.item_id = ANY(v_promo.target_product_ids))
        THEN
          v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- Validasi agregat Stok Toko untuk seluruh barang fisik
  FOR v_phys_rec IN
    SELECT key::UUID AS product_id, value::NUMERIC AS needed_qty
    FROM jsonb_each_text(v_phys_usage)
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_phys_rec.product_id AND tenant_id = v_tenant_id;

    IF COALESCE(v_prod.stock_toko, 0) <= 0 OR v_prod.stock_toko < v_phys_rec.needed_qty THEN
      RAISE EXCEPTION 'Penjualan hanya boleh dari Stok Toko. Stok Toko % tersisa % (diminta %).%',
        v_prod.item_name,
        COALESCE(v_prod.stock_toko, 0),
        v_phys_rec.needed_qty,
        CASE
          WHEN COALESCE(v_prod.stock_gudang, 0) > 0 THEN
            ' Stok di Gudang: ' || v_prod.stock_gudang || ' — lakukan Mutasi Gudang -> Toko terlebih dahulu.'
          ELSE ' Stok di Gudang juga kosong (0).'
        END;
    END IF;
  END LOOP;

  -- Kunci & validasi kecukupan saldo per Akun Deposit dengan Nama Saldo yang benar
  FOR v_dep_rec IN
    SELECT key::UUID AS dep_id, value::NUMERIC AS needed_modal
    FROM jsonb_each_text(v_dep_usage)
  LOOP
    SELECT * INTO v_dep FROM public.deposit_accounts
    WHERE id = v_dep_rec.dep_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Akun Deposit sumber tidak ditemukan atau nonaktif.';
    END IF;
    v_dep_name := public.emura_resolve_deposit_label(v_dep.provider_name, v_dep.account_name, v_dep.code);
    IF v_dep.current_balance < v_dep_rec.needed_modal THEN
      RAISE EXCEPTION 'Saldo Deposit % tidak mencukupi (tersedia Rp %, dibutuhkan modal Rp %).',
        v_dep_name, v_dep.current_balance, v_dep_rec.needed_modal;
    END IF;
    v_dep_running := jsonb_set(v_dep_running, ARRAY[v_dep.id::TEXT], to_jsonb(v_dep.current_balance));
    v_dep_names := CASE
      WHEN v_dep_names = '' THEN v_dep_name
      ELSE v_dep_names || ', ' || v_dep_name
    END;
  END LOOP;

  -- Hitung potongan Kode Diskon Promo secara server-side
  IF v_has_promo THEN
    IF v_promo.target_scope = 'PHYSICAL_ONLY' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk penjualan barang fisik.', v_promo.code;
    END IF;
    IF v_promo.target_scope = 'SPECIFIC_PRODUCTS' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode diskon "%" hanya berlaku untuk barang tertentu yang belum ada di nota.', v_promo.code;
    END IF;
    IF v_promo_eligible_sub < v_promo.min_spend THEN
      RAISE EXCEPTION 'Minimal belanja item promo Rp % untuk kode "%" belum terpenuhi.', v_promo.min_spend, v_promo.code;
    END IF;
    IF v_promo.discount_type = 'PERCENT' THEN
      v_promo_discount := ROUND(v_promo_eligible_sub * (LEAST(100, GREATEST(0, v_promo.discount_value)) / 100.0), 2);
      IF v_promo.max_discount_amount IS NOT NULL AND v_promo.max_discount_amount > 0 THEN
        v_promo_discount := LEAST(v_promo_discount, v_promo.max_discount_amount);
      END IF;
    ELSE
      v_promo_discount := ROUND(LEAST(v_promo_eligible_sub, GREATEST(0, v_promo.discount_value)), 2);
    END IF;
  END IF;

  v_effective_promo_disc := LEAST(v_promo_discount, GREATEST(0, v_subtotal - v_customer_discount));
  v_discount_total := LEAST(v_subtotal, ROUND(v_customer_discount + v_effective_promo_disc, 2));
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

  v_invoice_number := 'INV-' || TO_CHAR(v_jakarta_now, 'YYYYMMDD-HH24MISS')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.sales (
    tenant_id, store_id, invoice_number, customer_id, payment_status,
    subtotal, discount_total, promo_code, promo_discount_amount,
    grand_total, cogs_total, idempotency_key,
    created_by, cashier_name, cash_allocated, qris_allocated, transfer_allocated,
    receivable_amount, change_due, transfer_account_id, reward_redemption_id, reward_discount_amount
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, p_customer_id, v_payment_status,
    v_subtotal, v_discount_total, v_applied_promo_code, v_effective_promo_disc,
    v_grand_total, v_cogs_total, TRIM(p_idempotency_key),
    v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc,
    v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_transfer_acc, p_reward_redemption_id, v_reward_discount
  ) RETURNING id INTO v_sale_id;

  IF v_has_reward THEN
    UPDATE public.reward_redemptions SET is_used = TRUE WHERE id = v_reward.id;
  END IF;

  -- Tahap 2: Simpan item & potong Stok Toko / saldo deposit secara sekuensial
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_is_direct_dep := COALESCE((v_item ->> 'is_direct_deposit')::BOOLEAN, FALSE)
      OR NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '') IS NULL;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));

    v_dep_id := NULL;
    v_dep_name := NULL;
    v_dep_open := NULL;
    v_dep_close := NULL;

    IF v_is_direct_dep THEN
      v_product_id := NULL;
      v_dep_id := NULLIF(TRIM(COALESCE(v_item ->> 'deposit_account_id', '')), '')::UUID;
      SELECT public.emura_resolve_deposit_label(provider_name, account_name, code)
      INTO v_dep_name
      FROM public.deposit_accounts WHERE id = v_dep_id AND tenant_id = v_tenant_id;
      v_item_sku := 'DEP-DIRECT';
      v_item_name := COALESCE(NULLIF(TRIM(COALESCE(v_item ->> 'custom_item_name', '')), ''), 'Penjualan Saldo ' || COALESCE(v_dep_name, ''));
      v_item_jenis := 'Penjualan Deposit';
      v_item_type := 'SALDO_DIGITAL';
      v_raw_sell := GREATEST(0, COALESCE((v_item ->> 'unit_price')::NUMERIC, 0));
      v_raw_modal := GREATEST(0, COALESCE((v_item ->> 'purchase_price')::NUMERIC, 0));
    ELSE
      v_product_id := (v_item ->> 'product_id')::UUID;
      SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
      v_item_sku := v_prod.sku;
      v_item_name := v_prod.item_name;
      v_item_jenis := COALESCE(NULLIF(TRIM(v_prod.jenis_produk), ''), v_prod.product_type);
      v_item_type := v_prod.product_type;
      v_raw_sell := v_prod.selling_price;
      v_raw_modal := v_prod.purchase_price;
      IF v_prod.product_type = 'SALDO_DIGITAL' THEN
        v_dep_id := COALESCE(NULLIF(TRIM(COALESCE(v_item ->> 'deposit_account_id', '')), '')::UUID, v_prod.deposit_account_id);
        IF v_dep_id IS NULL THEN
          SELECT id INTO v_dep_id FROM public.deposit_accounts
          WHERE tenant_id = v_tenant_id AND is_active = TRUE ORDER BY created_at ASC LIMIT 1;
        END IF;
        SELECT public.emura_resolve_deposit_label(provider_name, account_name, code)
        INTO v_dep_name
        FROM public.deposit_accounts WHERE id = v_dep_id AND tenant_id = v_tenant_id;
      END IF;
    END IF;

    v_net_unit := GREATEST(0, v_raw_sell - v_disc_unit);
    v_line_total := ROUND(v_net_unit * v_qty, 2);
    v_line_modal := ROUND(v_raw_modal * v_qty, 2);
    v_line_profit := ROUND(v_line_total - v_line_modal, 2);

    IF v_item_type = 'SALDO_DIGITAL' AND v_dep_id IS NOT NULL THEN
      v_dep_open := COALESCE((v_dep_running ->> v_dep_id::TEXT)::NUMERIC, 0);
      v_dep_close := ROUND(v_dep_open - v_line_modal, 2);
      v_dep_running := jsonb_set(v_dep_running, ARRAY[v_dep_id::TEXT], to_jsonb(v_dep_close));
    END IF;

    INSERT INTO public.sale_items (
      tenant_id, sale_id, product_id, sku, item_name, jenis_produk, product_type,
      deposit_account_id, deposit_account_name, deposit_opening_balance, deposit_closing_balance,
      qty, unit_price, purchase_price, line_total, profit_amount
    ) VALUES (
      v_tenant_id, v_sale_id, v_product_id, v_item_sku, v_item_name, v_item_jenis, v_item_type,
      v_dep_id, v_dep_name, v_dep_open, v_dep_close,
      v_qty, v_net_unit, v_raw_modal, v_line_total, v_line_profit
    );

    IF v_item_type = 'FISIK' AND v_product_id IS NOT NULL THEN
      UPDATE public.products
      SET stock_toko = GREATEST(0, stock_toko - v_qty),
          stock_qty = stock_gudang + GREATEST(0, stock_toko - v_qty),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    ELSIF v_dep_id IS NOT NULL AND v_line_modal > 0 THEN
      UPDATE public.deposit_accounts
      SET current_balance = GREATEST(0, current_balance - v_line_modal)
      WHERE id = v_dep_id AND tenant_id = v_tenant_id;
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

  IF v_has_customer THEN
    UPDATE public.customers
    SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc),
        receivable_balance = receivable_balance + v_receivable,
        points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000)
    WHERE id = v_customer.id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_jakarta_date, 'POS_SALE', v_sale_id, v_invoice_number,
    'Penjualan POS ' || v_invoice_number || ' (' || v_payment_status || ')'
      || CASE WHEN v_applied_promo_code IS NOT NULL THEN ' [Promo ' || v_applied_promo_code || ']' ELSE '' END,
    v_actor_id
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
    IF v_dig_cogs > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || COALESCE(NULLIF(v_dep_names, ''), 'Digital') || ')', 0, v_dig_cogs);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'sale_id', v_sale_id,
    'invoice_number', v_invoice_number,
    'grand_total', v_grand_total,
    'promo_discount_amount', v_effective_promo_disc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT) TO authenticated;

-- 6. Upgrade RPC Tukar Poin Reward: pastikan Hadiah Barang hanya dari Stok Toko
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
  v_prod_id UUID := NULL;
  v_prod_sku VARCHAR(64) := NULL;
  v_prod_name VARCHAR(200) := NULL;
  v_type VARCHAR(24) := UPPER(COALESCE(p_reward_type, 'DISKON_TAGIHAN'));
  v_pts NUMERIC(18,2) := GREATEST(0, COALESCE(p_points_used, 0));
  v_disc NUMERIC(18,2) := GREATEST(0, COALESCE(p_discount_amount, 0));
  v_qty NUMERIC(18,3) := GREATEST(0, COALESCE(p_qty, 0));
  v_jakarta_date DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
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
  IF NOT FOUND THEN RAISE EXCEPTION 'Pelanggan tidak ditemukan.'; END IF;
  IF v_cust.points_balance < v_pts THEN
    RAISE EXCEPTION 'Poin pelanggan % tidak mencukupi (tersedia %).', v_cust.name, v_cust.points_balance;
  END IF;

  v_red_no := 'RWD-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  IF v_type = 'HADIAH_BARANG' THEN
    IF p_product_id IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Pilih barang hadiah dan qty > 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = p_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik hadiah tidak ditemukan.';
    END IF;
    IF COALESCE(v_prod.stock_toko, 0) < v_qty THEN
      RAISE EXCEPTION 'Hadiah barang hanya boleh diambil dari Stok Toko. Stok Toko % tersisa % (Gudang: % — lakukan Mutasi Gudang -> Toko terlebih dahulu).',
        v_prod.item_name, COALESCE(v_prod.stock_toko, 0), COALESCE(v_prod.stock_gudang, 0);
    END IF;
    v_prod_id := v_prod.item_id;
    v_prod_sku := v_prod.sku;
    v_prod_name := v_prod.item_name;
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
    v_tenant_id, v_store_id, v_red_no, v_jakarta_date, v_cust.id, v_cust.name,
    v_type, v_pts, CASE WHEN v_type = 'DISKON_TAGIHAN' THEN v_disc ELSE v_cost END,
    v_voucher_code, v_prod_id, v_prod_sku, v_prod_name,
    CASE WHEN v_type = 'HADIAH_BARANG' THEN v_qty ELSE 0 END,
    CASE WHEN v_type = 'HADIAH_BARANG' THEN TRUE ELSE FALSE END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_red_id;

  IF v_type = 'HADIAH_BARANG' AND v_cost > 0 THEN
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_store_id, v_jakarta_date, 'REWARD_REDEMPTION', v_red_id, v_red_no,
      'Tukar Poin Hadiah ' || v_prod_name || ' (' || v_cust.name || ')', v_actor_id
    ) RETURNING id INTO v_journal_id;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, '6108', 'Beban Promosi & Hadiah (' || v_prod_name || ')', v_cost, 0),
      (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', 0, v_cost);
  END IF;

  RETURN jsonb_build_object('redemption_id', v_red_id, 'redemption_number', v_red_no, 'voucher_code', v_voucher_code);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_redeem_customer_reward(UUID, TEXT, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_redeem_customer_reward(UUID, TEXT, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
