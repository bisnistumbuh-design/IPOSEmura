-- ============================================================================
-- EMURA APP - MIGRASI 0010
-- Fitur:
-- 1. Jenis Produk Custom (menggantikan Tipe Produk preset yang kaku)
-- 2. Penjualan Saldo Akun Deposit langsung dari Kasir POS
--    (Saldo Awal - Harga Modal = Saldo Akhir, Harga Jual -> Laba/Rugi)
--    tergabung otomatis dengan item lain & tercatat ke Pembukuan GL
-- 3. Kode Diskon Promo untuk Barang Tertentu dan/atau Hari Tertentu (Asia/Jakarta)
-- ============================================================================

-- 1. Tambah kolom jenis_produk custom pada categories, products, dan sale_items
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS jenis_produk VARCHAR(120);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS jenis_produk VARCHAR(120);

ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS jenis_produk VARCHAR(120),
  ADD COLUMN IF NOT EXISTS deposit_opening_balance NUMERIC(18,2),
  ADD COLUMN IF NOT EXISTS deposit_closing_balance NUMERIC(18,2),
  ADD COLUMN IF NOT EXISTS profit_amount NUMERIC(18,2);

-- Izinkan product_id bernilai NULL pada sale_items untuk penjualan langsung dari Akun Deposit POS
ALTER TABLE public.sale_items
  ALTER COLUMN product_id DROP NOT NULL;

-- Backfill jenis_produk yang masih kosong dari nama kategori saat ini (opsional, tetap bisa diedit custom)
UPDATE public.categories
SET jenis_produk = name
WHERE jenis_produk IS NULL OR TRIM(jenis_produk) = '';

UPDATE public.products p
SET jenis_produk = COALESCE(NULLIF(TRIM(c.jenis_produk), ''), c.name)
FROM public.categories c
WHERE p.category_id = c.id
  AND (p.jenis_produk IS NULL OR TRIM(p.jenis_produk) = '');

-- 2. Tabel Jenis Produk Custom buatan pengguna per tenant (tanpa preset terkunci)
CREATE TABLE IF NOT EXISTS public.product_kinds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name VARCHAR(120) NOT NULL,
  stock_mode VARCHAR(24) NOT NULL DEFAULT 'FISIK' CHECK (stock_mode IN ('FISIK', 'SALDO_DIGITAL')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_kinds_tenant_norm_name
  ON public.product_kinds (tenant_id, LOWER(TRIM(name)));

ALTER TABLE public.product_kinds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "product_kinds_select_policy" ON public.product_kinds;
CREATE POLICY "product_kinds_select_policy"
  ON public.product_kinds FOR SELECT
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_is_active_user());

DROP POLICY IF EXISTS "product_kinds_insert_policy" ON public.product_kinds;
CREATE POLICY "product_kinds_insert_policy"
  ON public.product_kinds FOR INSERT
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

DROP POLICY IF EXISTS "product_kinds_update_policy" ON public.product_kinds;
CREATE POLICY "product_kinds_update_policy"
  ON public.product_kinds FOR UPDATE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

DROP POLICY IF EXISTS "product_kinds_delete_policy" ON public.product_kinds;
CREATE POLICY "product_kinds_delete_policy"
  ON public.product_kinds FOR DELETE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_kinds TO authenticated;

-- 3. Tabel Kode Diskon Promo (Barang Tertentu dan/atau Hari Tertentu)
CREATE TABLE IF NOT EXISTS public.discount_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(150) NOT NULL,
  discount_type VARCHAR(16) NOT NULL CHECK (discount_type IN ('PERCENT', 'NOMINAL')),
  discount_value NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_spend NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (min_spend >= 0),
  max_discount_amount NUMERIC(18,2),
  target_scope VARCHAR(24) NOT NULL DEFAULT 'ALL_ITEMS' CHECK (target_scope IN ('ALL_ITEMS', 'SPECIFIC_PRODUCTS')),
  target_product_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  schedule_scope VARCHAR(24) NOT NULL DEFAULT 'ANY_DAY' CHECK (schedule_scope IN ('ANY_DAY', 'SPECIFIC_DAYS', 'DATE_RANGE')),
  allowed_days INTEGER[] NOT NULL DEFAULT '{}'::INTEGER[],
  start_date DATE,
  end_date DATE,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_discount_codes_tenant_upper_code
  ON public.discount_codes (tenant_id, UPPER(TRIM(code)));

ALTER TABLE public.discount_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "discount_codes_select_policy" ON public.discount_codes;
CREATE POLICY "discount_codes_select_policy"
  ON public.discount_codes FOR SELECT
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_is_active_user());

DROP POLICY IF EXISTS "discount_codes_insert_policy" ON public.discount_codes;
CREATE POLICY "discount_codes_insert_policy"
  ON public.discount_codes FOR INSERT
  WITH CHECK (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('master'))
  );

DROP POLICY IF EXISTS "discount_codes_update_policy" ON public.discount_codes;
CREATE POLICY "discount_codes_update_policy"
  ON public.discount_codes FOR UPDATE
  USING (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('master'))
  )
  WITH CHECK (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('master'))
  );

DROP POLICY IF EXISTS "discount_codes_delete_policy" ON public.discount_codes;
CREATE POLICY "discount_codes_delete_policy"
  ON public.discount_codes FOR DELETE
  USING (
    tenant_id = public.emura_current_tenant_id()
    AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('master'))
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.discount_codes TO authenticated;

-- Simpan metadata kode promo pada header penjualan
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS promo_code VARCHAR(32),
  ADD COLUMN IF NOT EXISTS promo_discount_amount NUMERIC(18,2) NOT NULL DEFAULT 0;

-- 4. Upgrade emura_upsert_product_category untuk menyimpan Jenis Produk Custom
DROP FUNCTION IF EXISTS public.emura_upsert_product_category(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT);
CREATE OR REPLACE FUNCTION public.emura_upsert_product_category(
  p_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT '',
  p_name TEXT DEFAULT '',
  p_product_type TEXT DEFAULT 'FISIK',
  p_lifecycle_type TEXT DEFAULT 'NONE',
  p_is_active BOOLEAN DEFAULT TRUE,
  p_description TEXT DEFAULT NULL,
  p_jenis_produk TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_code VARCHAR(32) := UPPER(REGEXP_REPLACE(TRIM(COALESCE(p_code, '')), '[^A-Za-z0-9_-]', '', 'g'));
  v_name VARCHAR(100) := REGEXP_REPLACE(TRIM(COALESCE(p_name, '')), '\s+', ' ', 'g');
  v_type VARCHAR(24) := CASE WHEN UPPER(TRIM(COALESCE(p_product_type, 'FISIK'))) = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END;
  v_jenis VARCHAR(120) := COALESCE(NULLIF(REGEXP_REPLACE(TRIM(COALESCE(p_jenis_produk, '')), '\s+', ' ', 'g'), ''), v_name);
  v_life VARCHAR(16);
  v_conflict_id UUID;
  v_result_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('master') THEN
    RAISE EXCEPTION 'Akses ditolak: Anda tidak memiliki izin mengelola kategori produk.';
  END IF;
  IF LENGTH(v_code) = 0 OR LENGTH(v_name) = 0 THEN
    RAISE EXCEPTION 'Kode dan Nama Kategori wajib diisi.';
  END IF;

  v_life := CASE
    WHEN v_type = 'SALDO_DIGITAL' THEN 'NONE'
    WHEN UPPER(TRIM(COALESCE(p_lifecycle_type, 'NONE'))) IN ('EXPIRY', 'WARRANTY') THEN UPPER(TRIM(p_lifecycle_type))
    ELSE 'NONE'
  END;

  SELECT id INTO v_conflict_id
  FROM public.categories
  WHERE tenant_id = v_tenant_id
    AND (UPPER(TRIM(code)) = v_code OR LOWER(TRIM(name)) = LOWER(v_name))
    AND (p_id IS NULL OR id <> p_id)
  LIMIT 1;

  IF v_conflict_id IS NOT NULL THEN
    RAISE EXCEPTION 'Kategori dengan kode "%" atau nama "%" sudah ada.', v_code, v_name;
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE public.categories
    SET code = v_code,
        name = v_name,
        jenis_produk = v_jenis,
        product_type = v_type,
        lifecycle_type = v_life,
        is_active = COALESCE(p_is_active, TRUE),
        description = NULLIF(TRIM(COALESCE(p_description, '')), '')
    WHERE id = p_id AND tenant_id = v_tenant_id
    RETURNING id INTO v_result_id;

    IF v_result_id IS NULL THEN
      RAISE EXCEPTION 'Kategori tidak ditemukan untuk diperbarui.';
    END IF;
  ELSE
    INSERT INTO public.categories (
      tenant_id, code, name, jenis_produk, product_type, lifecycle_type, is_active, description, created_by
    ) VALUES (
      v_tenant_id, v_code, v_name, v_jenis, v_type, v_life, COALESCE(p_is_active, TRUE),
      NULLIF(TRIM(COALESCE(p_description, '')), ''), v_actor_id
    ) RETURNING id INTO v_result_id;
  END IF;

  IF LENGTH(v_jenis) > 0 THEN
    INSERT INTO public.product_kinds (tenant_id, name, stock_mode, is_active, created_by)
    VALUES (v_tenant_id, v_jenis, v_type, TRUE, v_actor_id)
    ON CONFLICT (tenant_id, LOWER(TRIM(name))) DO NOTHING;
  END IF;

  RETURN v_result_id;
END;
$$;

-- 5. Upgrade emura_post_pos_sale:
--    - Mendukung Penjualan Langsung dari Akun Deposit (product_id NULL, Saldo Awal - Harga Modal = Saldo Akhir, Harga Jual -> Laba/Rugi)
--    - Mendukung Kode Diskon Promo dengan validasi server-side (barang tertentu, hari tertentu Asia/Jakarta, rentang tanggal, min_spend)
--    - Menggabungkan item Fisik + Saldo Digital SKU + Jual Deposit Langsung dalam 1 Nota & 1 Jurnal GL Seimbang
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC);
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
    IF NOT v_has_customer THEN
      RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.';
    END IF;
    IF v_customer.code = 'UMUM' THEN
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

  -- Tahap 1: Validasi seluruh item (Fisik, Digital SKU, & Jual Deposit Langsung)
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
        IF v_prod.stock_toko < v_qty THEN
          RAISE EXCEPTION 'Stok Toko % tidak mencukupi (Stok Toko %, Gudang %, diminta %).',
            v_prod.item_name, v_prod.stock_toko, v_prod.stock_gudang, v_qty;
        END IF;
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
        IF v_promo.target_scope = 'ALL_ITEMS' OR v_prod.item_id = ANY(v_promo.target_product_ids) THEN
          v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- Kunci & validasi kecukupan saldo per Akun Deposit + catat saldo awal berjalan
  FOR v_dep_rec IN
    SELECT key::UUID AS dep_id, value::NUMERIC AS needed_modal
    FROM jsonb_each_text(v_dep_usage)
  LOOP
    SELECT * INTO v_dep FROM public.deposit_accounts
    WHERE id = v_dep_rec.dep_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Akun Deposit sumber tidak ditemukan atau nonaktif.';
    END IF;
    IF v_dep.current_balance < v_dep_rec.needed_modal THEN
      RAISE EXCEPTION 'Saldo Deposit % tidak mencukupi (tersedia Rp %, dibutuhkan modal Rp %).',
        v_dep.account_name, v_dep.current_balance, v_dep_rec.needed_modal;
    END IF;
    v_dep_running := jsonb_set(v_dep_running, ARRAY[v_dep.id::TEXT], to_jsonb(v_dep.current_balance));
    v_dep_names := CASE
      WHEN v_dep_names = '' THEN v_dep.account_name
      ELSE v_dep_names || ', ' || v_dep.account_name
    END;
  END LOOP;

  -- Hitung potongan Kode Diskon Promo secara server-side
  IF v_has_promo THEN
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

  -- Tahap 2: Simpan item & potong stok toko / saldo deposit secara sekuensial (Saldo Awal -> Saldo Akhir)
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
      SELECT account_name INTO v_dep_name FROM public.deposit_accounts WHERE id = v_dep_id AND tenant_id = v_tenant_id;
      v_item_sku := 'DEP-DIRECT';
      v_item_name := COALESCE(NULLIF(TRIM(COALESCE(v_item ->> 'custom_item_name', '')), ''), 'Penjualan Deposit ' || COALESCE(v_dep_name, ''));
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
        SELECT account_name INTO v_dep_name FROM public.deposit_accounts WHERE id = v_dep_id AND tenant_id = v_tenant_id;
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

-- 6. Perbarui Reset 2 Mode & Restore JSON Backup agar mencakup product_kinds & discount_codes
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
    'Menghapus seluruh transaksi, master data, jenis produk custom, dan kode promo dari 0');

  RETURN TRUE;
END;
$$;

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
  v_cat_code VARCHAR(32);
  v_cat_name VARCHAR(100);
  v_brand_id UUID;
  v_unit_id UUID;
  v_sup_id UUID;
  v_dep_id UUID;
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

  PERFORM public.emura_master_reset_all();

  -- Restore Jenis Produk Custom
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'productKinds', '[]'::jsonb)) LOOP
    INSERT INTO public.product_kinds (tenant_id, name, stock_mode, is_active, created_by)
    VALUES (
      v_tenant_id,
      COALESCE(NULLIF(TRIM(v_rec ->> 'name'), ''), 'Produk Custom'),
      CASE WHEN (v_rec ->> 'stockMode') = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END,
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
      v_actor_id
    ) ON CONFLICT (tenant_id, LOWER(TRIM(name))) DO NOTHING;
  END LOOP;

  -- Restore Kategori Produk Custom
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'productCategories', '[]'::jsonb)) LOOP
    v_cat_code := UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_rec ->> 'code', '')), '[^A-Za-z0-9_-]', '', 'g'));
    v_cat_name := REGEXP_REPLACE(TRIM(COALESCE(v_rec ->> 'name', 'Umum')), '\s+', ' ', 'g');
    IF LENGTH(v_cat_code) > 0 AND LENGTH(v_cat_name) > 0 THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.categories
        WHERE tenant_id = v_tenant_id
          AND (UPPER(TRIM(code)) = v_cat_code OR LOWER(TRIM(name)) = LOWER(v_cat_name))
      ) THEN
        INSERT INTO public.categories (
          tenant_id, code, name, jenis_produk, product_type, lifecycle_type, is_active, description, created_by
        ) VALUES (
          v_tenant_id,
          v_cat_code,
          v_cat_name,
          COALESCE(NULLIF(TRIM(COALESCE(v_rec ->> 'jenisProduk', '')), ''), v_cat_name),
          CASE WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END,
          CASE
            WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'NONE'
            WHEN (v_rec ->> 'lifecycleType') IN ('EXPIRY', 'WARRANTY') THEN (v_rec ->> 'lifecycleType')
            ELSE 'NONE'
          END,
          COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
          NULLIF(TRIM(COALESCE(v_rec ->> 'description', '')), ''),
          v_actor_id
        );
      END IF;
    END IF;
  END LOOP;

  -- Restore Supplier, KAS, Deposit, Pelanggan, Diskon Level, Biaya Custom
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

  -- Restore Barang & SKU (beserta jenis_produk custom)
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'products', '[]'::jsonb)) LOOP
    v_cat_code := UPPER(COALESCE(NULLIF(TRIM(v_rec ->> 'categoryCode'), ''), 'UMUM'));
    v_cat_name := COALESCE(NULLIF(TRIM(v_rec ->> 'categoryName'), ''), 'Umum');

    SELECT id INTO v_cat_id FROM public.categories
    WHERE tenant_id = v_tenant_id
      AND (UPPER(TRIM(code)) = v_cat_code OR LOWER(TRIM(name)) = LOWER(v_cat_name))
    LIMIT 1;

    IF v_cat_id IS NULL THEN
      INSERT INTO public.categories (tenant_id, code, name, jenis_produk, product_type, lifecycle_type, created_by)
      VALUES (
        v_tenant_id,
        v_cat_code,
        v_cat_name,
        COALESCE(NULLIF(TRIM(COALESCE(v_rec ->> 'jenisProduk', '')), ''), v_cat_name),
        CASE WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END,
        CASE
          WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'NONE'
          WHEN v_cat_code IN ('PRD', 'VCR') THEN 'EXPIRY'
          WHEN v_cat_code = 'AKS' THEN 'WARRANTY'
          ELSE 'NONE'
        END,
        v_actor_id
      )
      ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name
      RETURNING id INTO v_cat_id;
    END IF;

    INSERT INTO public.brands (tenant_id, code, name)
    VALUES (v_tenant_id, UPPER(LEFT(REGEXP_REPLACE(COALESCE(v_rec ->> 'brandName', 'UMUM'), '[^A-Za-z0-9]', '', 'g'), 16)), COALESCE(NULLIF(v_rec ->> 'brandName', ''), 'UMUM'))
    ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_brand_id;

    INSERT INTO public.units (tenant_id, code, name)
    VALUES (v_tenant_id, UPPER(LEFT(COALESCE(NULLIF(v_rec ->> 'unitName', ''), 'PCS'), 16)), COALESCE(NULLIF(v_rec ->> 'unitName', ''), 'PCS'))
    ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id INTO v_unit_id;

    SELECT id INTO v_sup_id FROM public.suppliers WHERE tenant_id = v_tenant_id AND name = (v_rec ->> 'supplierName') LIMIT 1;

    v_dep_id := NULL;
    IF (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN
      SELECT id INTO v_dep_id FROM public.deposit_accounts
      WHERE tenant_id = v_tenant_id
        AND (LOWER(TRIM(account_name)) = LOWER(TRIM(COALESCE(v_rec ->> 'depositAccountName', '')))
             OR UPPER(TRIM(code)) = UPPER(TRIM(COALESCE(v_rec ->> 'depositAccountName', ''))))
      LIMIT 1;
    END IF;

    INSERT INTO public.products (
      tenant_id, store_id, sku, barcode, item_name, jenis_produk, product_type, category_id, deposit_account_id,
      brand_id, supplier_id, uom_id, purchase_price, selling_price, stock_gudang, stock_toko, stock_qty,
      minimum_stock, rack_location, expiry_date, warranty_months, is_active, updated_by
    ) VALUES (
      v_tenant_id, v_store_id,
      COALESCE(v_rec ->> 'sku', 'SKU-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 6)),
      v_rec ->> 'barcode',
      COALESCE(v_rec ->> 'name', 'Produk'),
      COALESCE(NULLIF(TRIM(COALESCE(v_rec ->> 'jenisProduk', '')), ''), v_cat_name),
      CASE WHEN (v_rec ->> 'productType') = 'SALDO_DIGITAL' THEN 'SALDO_DIGITAL' ELSE 'FISIK' END,
      v_cat_id, v_dep_id, v_brand_id, v_sup_id, v_unit_id,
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

  -- Restore Kode Diskon Promo
  FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_data -> 'discountCodes', '[]'::jsonb)) LOOP
    INSERT INTO public.discount_codes (
      tenant_id, code, name, discount_type, discount_value, min_spend, max_discount_amount,
      target_scope, target_product_ids, schedule_scope, allowed_days, start_date, end_date,
      description, is_active, created_by
    ) VALUES (
      v_tenant_id,
      UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_rec ->> 'code', '')), '[^A-Za-z0-9_-]', '', 'g')),
      COALESCE(v_rec ->> 'name', 'Kode Promo'),
      CASE WHEN (v_rec ->> 'discountType') IN ('PERCENT','NOMINAL') THEN (v_rec ->> 'discountType') ELSE 'PERCENT' END,
      COALESCE((v_rec ->> 'discountValue')::NUMERIC, 0),
      COALESCE((v_rec ->> 'minSpend')::NUMERIC, 0),
      NULLIF(v_rec ->> 'maxDiscountAmount', '')::NUMERIC,
      CASE WHEN (v_rec ->> 'targetScope') = 'SPECIFIC_PRODUCTS' THEN 'SPECIFIC_PRODUCTS' ELSE 'ALL_ITEMS' END,
      ARRAY(SELECT x::UUID FROM jsonb_array_elements_text(COALESCE(v_rec -> 'targetProductIds', '[]'::jsonb)) AS t(x) WHERE x ~ '^[0-9a-fA-F-]{36}$'),
      CASE WHEN (v_rec ->> 'scheduleScope') IN ('SPECIFIC_DAYS','DATE_RANGE') THEN (v_rec ->> 'scheduleScope') ELSE 'ANY_DAY' END,
      ARRAY(SELECT x::INTEGER FROM jsonb_array_elements_text(COALESCE(v_rec -> 'allowedDays', '[]'::jsonb)) AS t(x) WHERE x ~ '^[0-6]$'),
      NULLIF(v_rec ->> 'startDate', '')::DATE,
      NULLIF(v_rec ->> 'endDate', '')::DATE,
      v_rec ->> 'description',
      COALESCE((v_rec ->> 'isActive')::BOOLEAN, TRUE),
      v_actor_id
    ) ON CONFLICT (tenant_id, UPPER(TRIM(code))) DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pengaturan', 'RESTORE_JSON_BACKUP', 'tenant_backup', v_tenant_id::TEXT,
    'Memulihkan jenis produk custom, master data, kode promo, dan saldo dari file backup JSON lokal');

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_upsert_product_category(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_restore_full_backup(JSONB) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.emura_upsert_product_category(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_restore_full_backup(JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
