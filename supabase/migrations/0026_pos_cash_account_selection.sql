-- 0026_pos_cash_account_selection.sql
-- 1. Menambahkan kolom cash_account_id pada tabel sales agar setiap transaksi POS Tunai/Campur
--    mencatat rekening KAS TUNAI tujuan secara persisten.
-- 2. Menegakkan aturan pembayaran Tunai POS hanya ke rekening bertipe TUNAI (default KAS TUNAI)
--    pada saat checkout (emura_post_pos_sale), edit nota (emura_update_pos_sale),
--    hapus nota (emura_delete_pos_sales), dan HAPUS TRANSAKSI (emura_reset_transactions_only_v2).
-- 3. Mengganti seluruh variabel RECORD rawan error di emura_post_pos_sale dengan skalar aman.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS cash_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_sales_cash_account_id
  ON public.sales(tenant_id, cash_account_id);

-- Helper deterministik: pilih rekening TUNAI aktif dengan prioritas utama bernama/kode "KAS TUNAI"
CREATE OR REPLACE FUNCTION public.emura_resolve_default_tunai_account_id(p_tenant_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id
  FROM public.cash_accounts
  WHERE tenant_id = p_tenant_id
    AND account_type = 'TUNAI'
  ORDER BY
    is_active DESC,
    CASE
      WHEN UPPER(REGEXP_REPLACE(COALESCE(code, ''), '[^A-Za-z0-9]', '', 'g')) = 'KASTUNAI'
        OR UPPER(TRIM(COALESCE(name, ''))) IN ('KAS TUNAI', 'KAS-TUNAI', 'TUNAI - KAS TUNAI', 'TUNAI-KAS TUNAI')
      THEN 0
      WHEN UPPER(COALESCE(name, '')) LIKE '%KAS TUNAI%'
        OR UPPER(COALESCE(name, '')) LIKE '%KAS-TUNAI%'
      THEN 1
      ELSE 2
    END,
    created_at ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.emura_resolve_default_tunai_account_id(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_resolve_default_tunai_account_id(UUID) TO authenticated;

-- 1. Upgrade emura_post_pos_sale: mendukung p_cash_account_id (wajib tipe TUNAI, default KAS TUNAI)
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID);
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID, UUID);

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
  p_promo_code TEXT DEFAULT NULL,
  p_sale_date DATE DEFAULT NULL,
  p_qris_account_id UUID DEFAULT NULL,
  p_cash_account_id UUID DEFAULT NULL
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
  v_actor_role VARCHAR(24);
  v_existing_sale_id UUID := NULL;
  v_existing_invoice_number VARCHAR(48) := NULL;
  v_existing_sale_date DATE := NULL;
  v_existing_grand_total NUMERIC(18,2) := 0;
  v_customer_id UUID := NULL;
  v_customer_code VARCHAR(64) := NULL;
  v_customer_level TEXT := NULL;
  v_has_customer BOOLEAN := FALSE;
  v_reward_id UUID := NULL;
  v_reward_amount NUMERIC(18,2) := 0;
  v_has_reward BOOLEAN := FALSE;
  v_promo_code_db VARCHAR(32) := NULL;
  v_promo_is_active BOOLEAN := FALSE;
  v_promo_customer_scope VARCHAR(24) := 'ALL_CUSTOMERS';
  v_promo_allowed_levels TEXT[] := '{}'::TEXT[];
  v_promo_schedule_scope VARCHAR(24) := 'ANY_DAY';
  v_promo_allowed_days INTEGER[] := '{}'::INTEGER[];
  v_promo_start_date DATE := NULL;
  v_promo_end_date DATE := NULL;
  v_promo_target_scope VARCHAR(24) := 'ALL_ITEMS';
  v_promo_target_product_ids UUID[] := '{}'::UUID[];
  v_promo_min_spend NUMERIC(18,2) := 0;
  v_promo_discount_type VARCHAR(16) := 'NOMINAL';
  v_promo_discount_value NUMERIC(18,2) := 0;
  v_promo_max_discount NUMERIC(18,2) := NULL;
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
  v_jakarta_today DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_effective_sale_date DATE;
  v_effective_dow INTEGER;
  v_effective_created_at TIMESTAMPTZ;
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
  v_safe_cash_acc UUID := NULL;
  v_cash_acc_name VARCHAR(120) := 'KAS TUNAI';
  v_cash_acc_type VARCHAR(24) := NULL;
  v_safe_qris_acc UUID := NULL;
  v_qris_acc_name VARCHAR(120) := 'QRIS Settlement Emura';
  v_safe_transfer_acc UUID := NULL;
  v_transfer_acc_name VARCHAR(120) := 'Bank Transfer';
  v_transfer_acc_type VARCHAR(24) := 'BANK';
  v_transfer_gl_code VARCHAR(16) := '1102';
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('pos') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin membuat transaksi POS.';
  END IF;
  IF p_idempotency_key IS NULL OR LENGTH(TRIM(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'Kunci idempotensi wajib diisi.';
  END IF;

  SELECT id, invoice_number, sale_date, grand_total
  INTO v_existing_sale_id, v_existing_invoice_number, v_existing_sale_date, v_existing_grand_total
  FROM public.sales WHERE tenant_id = v_tenant_id AND idempotency_key = TRIM(p_idempotency_key) LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'sale_id', v_existing_sale_id,
      'invoice_number', v_existing_invoice_number,
      'sale_date', v_existing_sale_date,
      'grand_total', v_existing_grand_total
    );
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Keranjang transaksi POS masih kosong.';
  END IF;

  SELECT store_id, full_name, role::TEXT
  INTO v_store_id, v_cashier_name, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;

  -- Validasi Tanggal Entry Transaksi POS (backdate khusus OWNER, ADMIN, MASTER)
  v_effective_sale_date := COALESCE(p_sale_date, v_jakarta_today);
  IF v_effective_sale_date > v_jakarta_today THEN
    RAISE EXCEPTION 'Tanggal entry transaksi POS tidak boleh melebihi hari ini (%).', v_jakarta_today;
  END IF;
  IF v_effective_sale_date < v_jakarta_today
    AND COALESCE(UPPER(v_actor_role), '') NOT IN ('OWNER', 'ADMIN', 'MASTER') THEN
    RAISE EXCEPTION 'Akses ditolak: pilihan tanggal entry transaksi sebelumnya hanya tersedia untuk Owner, Admin, atau Master.';
  END IF;

  v_effective_dow := EXTRACT(DOW FROM v_effective_sale_date)::INTEGER;
  v_effective_created_at := CASE
    WHEN v_effective_sale_date = v_jakarta_today THEN NOW()
    ELSE ((v_effective_sale_date::TEXT || ' 12:00:00')::TIMESTAMP AT TIME ZONE 'Asia/Jakarta')
  END;

  IF p_customer_id IS NOT NULL THEN
    SELECT id, code, customer_level::TEXT
    INTO v_customer_id, v_customer_code, v_customer_level
    FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
    v_has_customer := TRUE;
  END IF;

  IF COALESCE(p_is_unpaid, FALSE) THEN
    IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' THEN
      RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.';
    END IF;
  END IF;

  IF p_reward_redemption_id IS NOT NULL THEN
    SELECT id, discount_amount
    INTO v_reward_id, v_reward_amount
    FROM public.reward_redemptions
    WHERE id = p_reward_redemption_id AND tenant_id = v_tenant_id AND is_used = FALSE AND reward_type = 'DISKON_TAGIHAN' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Voucher poin reward tidak valid atau sudah terpakai.'; END IF;
    v_has_reward := TRUE;
    v_reward_discount := LEAST(COALESCE(v_reward_amount, 0), v_reward_discount);
  END IF;

  IF LENGTH(v_promo_code_clean) > 0 THEN
    SELECT
      code,
      is_active,
      COALESCE(customer_scope, 'ALL_CUSTOMERS'),
      COALESCE(allowed_customer_levels, '{}'::TEXT[]),
      COALESCE(schedule_scope, 'ANY_DAY'),
      COALESCE(allowed_days, '{}'::INTEGER[]),
      start_date,
      end_date,
      COALESCE(target_scope, 'ALL_ITEMS'),
      COALESCE(target_product_ids, '{}'::UUID[]),
      COALESCE(min_spend, 0),
      COALESCE(discount_type, 'NOMINAL'),
      COALESCE(discount_value, 0),
      max_discount_amount
    INTO
      v_promo_code_db,
      v_promo_is_active,
      v_promo_customer_scope,
      v_promo_allowed_levels,
      v_promo_schedule_scope,
      v_promo_allowed_days,
      v_promo_start_date,
      v_promo_end_date,
      v_promo_target_scope,
      v_promo_target_product_ids,
      v_promo_min_spend,
      v_promo_discount_type,
      v_promo_discount_value,
      v_promo_max_discount
    FROM public.discount_codes
    WHERE tenant_id = v_tenant_id AND UPPER(TRIM(code)) = v_promo_code_clean
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak ditemukan.', v_promo_code_clean;
    END IF;
    v_has_promo := TRUE;
    v_applied_promo_code := v_promo_code_db;
    IF NOT v_promo_is_active THEN
      RAISE EXCEPTION 'Kode diskon "%" sedang nonaktif.', v_promo_code_db;
    END IF;

    IF v_promo_customer_scope = 'MEMBERS_ONLY' THEN
      IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' THEN
        RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk pelanggan terdaftar (selain UMUM).', v_promo_code_db;
      END IF;
    ELSIF v_promo_customer_scope = 'SPECIFIC_LEVELS' THEN
      IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' OR NOT (COALESCE(v_customer_level, '') = ANY(v_promo_allowed_levels)) THEN
        RAISE EXCEPTION 'Kode promo "%" tidak berlaku untuk level pelanggan terpilih.', v_promo_code_db;
      END IF;
    END IF;

    IF v_promo_schedule_scope = 'SPECIFIC_DAYS' AND NOT (v_effective_dow = ANY(v_promo_allowed_days)) THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak berlaku pada hari tanggal transaksi.', v_promo_code_db;
    END IF;
    IF v_promo_schedule_scope = 'DATE_RANGE' THEN
      IF v_promo_start_date IS NOT NULL AND v_effective_sale_date < v_promo_start_date THEN
        RAISE EXCEPTION 'Kode diskon "%" baru berlaku mulai tanggal %.', v_promo_code_db, v_promo_start_date;
      END IF;
      IF v_promo_end_date IS NOT NULL AND v_effective_sale_date > v_promo_end_date THEN
        RAISE EXCEPTION 'Masa berlaku kode diskon "%" sudah berakhir pada tanggal transaksi.', v_promo_code_db;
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
      IF v_has_promo AND v_promo_target_scope = 'ALL_ITEMS' THEN
        v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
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
        IF v_promo_target_scope = 'ALL_ITEMS'
          OR (v_promo_target_scope = 'PHYSICAL_ONLY' AND v_prod.product_type = 'FISIK')
          OR (v_promo_target_scope = 'SPECIFIC_PRODUCTS' AND v_prod.item_id = ANY(v_promo_target_product_ids))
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

  -- Kunci & validasi kecukupan saldo per Akun Deposit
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

  -- Hitung potongan Kode Diskon Promo
  IF v_has_promo THEN
    IF v_promo_target_scope = 'PHYSICAL_ONLY' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk penjualan barang fisik.', v_promo_code_db;
    END IF;
    IF v_promo_target_scope = 'SPECIFIC_PRODUCTS' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode diskon "%" hanya berlaku untuk barang tertentu yang belum ada di nota.', v_promo_code_db;
    END IF;
    IF v_promo_eligible_sub < v_promo_min_spend THEN
      RAISE EXCEPTION 'Minimal belanja item promo Rp % untuk kode "%" belum terpenuhi.', v_promo_min_spend, v_promo_code_db;
    END IF;
    IF v_promo_discount_type = 'PERCENT' THEN
      v_promo_discount := ROUND(v_promo_eligible_sub * (LEAST(100, GREATEST(0, v_promo_discount_value)) / 100.0), 2);
      IF v_promo_max_discount IS NOT NULL AND v_promo_max_discount > 0 THEN
        v_promo_discount := LEAST(v_promo_discount, v_promo_max_discount);
      END IF;
    ELSE
      v_promo_discount := ROUND(LEAST(v_promo_eligible_sub, GREATEST(0, v_promo_discount_value)), 2);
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

  -- Resolusi Rekening Tujuan Tunai (wajib tipe TUNAI, default KAS TUNAI)
  IF v_cash_alloc > 0 THEN
    IF p_cash_account_id IS NOT NULL THEN
      SELECT id, name, account_type
      INTO v_safe_cash_acc, v_cash_acc_name, v_cash_acc_type
      FROM public.cash_accounts
      WHERE id = p_cash_account_id AND tenant_id = v_tenant_id
      LIMIT 1;
      IF NOT FOUND OR COALESCE(v_cash_acc_type, '') <> 'TUNAI' THEN
        RAISE EXCEPTION 'Rekening pembayaran Tunai hanya diperbolehkan menggunakan rekening bertipe TUNAI (KAS TUNAI).';
      END IF;
    ELSE
      v_safe_cash_acc := public.emura_resolve_default_tunai_account_id(v_tenant_id);
      IF v_safe_cash_acc IS NOT NULL THEN
        SELECT name INTO v_cash_acc_name
        FROM public.cash_accounts WHERE id = v_safe_cash_acc AND tenant_id = v_tenant_id LIMIT 1;
      END IF;
    END IF;
    IF v_safe_cash_acc IS NULL THEN
      RAISE EXCEPTION 'Rekening KAS Tunai belum tersedia di Master KAS.';
    END IF;
  END IF;

  IF v_qris_alloc > 0 THEN
    IF p_qris_account_id IS NOT NULL THEN
      SELECT id, name INTO v_safe_qris_acc, v_qris_acc_name
      FROM public.cash_accounts
      WHERE id = p_qris_account_id AND tenant_id = v_tenant_id
      LIMIT 1;
    END IF;
    IF v_safe_qris_acc IS NULL THEN
      SELECT id, name INTO v_safe_qris_acc, v_qris_acc_name
      FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id
        AND account_type IN ('QRIS', 'EWALLET', 'BANK')
      ORDER BY
        is_active DESC,
        CASE account_type WHEN 'QRIS' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END,
        created_at ASC
      LIMIT 1;
    END IF;
    IF v_safe_qris_acc IS NULL THEN
      RAISE EXCEPTION 'Tujuan rekening QRIS belum tersedia di Master KAS.';
    END IF;
  ELSIF p_qris_account_id IS NOT NULL THEN
    SELECT id, name INTO v_safe_qris_acc, v_qris_acc_name
    FROM public.cash_accounts WHERE id = p_qris_account_id AND tenant_id = v_tenant_id LIMIT 1;
  END IF;

  IF v_transfer_alloc > 0 THEN
    IF p_transfer_account_id IS NOT NULL THEN
      SELECT id, name, account_type INTO v_safe_transfer_acc, v_transfer_acc_name, v_transfer_acc_type
      FROM public.cash_accounts
      WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id
      LIMIT 1;
    END IF;
    IF v_safe_transfer_acc IS NULL THEN
      SELECT id, name, account_type INTO v_safe_transfer_acc, v_transfer_acc_name, v_transfer_acc_type
      FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id
        AND account_type IN ('BANK', 'EWALLET', 'QRIS')
      ORDER BY
        is_active DESC,
        CASE account_type WHEN 'BANK' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END,
        created_at ASC
      LIMIT 1;
    END IF;
    IF v_safe_transfer_acc IS NULL THEN
      RAISE EXCEPTION 'Rekening tujuan Transfer Bank / E-Wallet belum tersedia di Master KAS.';
    END IF;
    v_transfer_gl_code := CASE v_transfer_acc_type
      WHEN 'EWALLET' THEN '1105'
      WHEN 'QRIS' THEN '1104'
      ELSE '1102'
    END;
  ELSIF p_transfer_account_id IS NOT NULL THEN
    SELECT id, name, account_type INTO v_safe_transfer_acc, v_transfer_acc_name, v_transfer_acc_type
    FROM public.cash_accounts WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id LIMIT 1;
  END IF;

  v_invoice_number := 'INV-'
    || TO_CHAR(v_effective_sale_date, 'YYYYMMDD')
    || '-' || TO_CHAR(v_jakarta_now, 'HH24MISS')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.sales (
    tenant_id, store_id, invoice_number, sale_date, created_at, customer_id, payment_status,
    subtotal, discount_total, promo_code, promo_discount_amount,
    grand_total, cogs_total, idempotency_key,
    created_by, cashier_id, cashier_name, cash_allocated, qris_allocated, transfer_allocated,
    receivable_amount, change_due, cash_account_id, qris_account_id, transfer_account_id,
    reward_redemption_id, reward_discount_amount
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, v_effective_sale_date, v_effective_created_at,
    p_customer_id, v_payment_status,
    v_subtotal, v_discount_total, v_applied_promo_code, v_effective_promo_disc,
    v_grand_total, v_cogs_total, TRIM(p_idempotency_key),
    v_actor_id, v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc,
    v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_cash_acc, v_safe_qris_acc, v_safe_transfer_acc,
    p_reward_redemption_id, v_reward_discount
  ) RETURNING id INTO v_sale_id;

  IF v_has_reward THEN
    UPDATE public.reward_redemptions SET is_used = TRUE WHERE id = v_reward_id;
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
      qty, unit_price, purchase_price, line_total, profit_amount, created_at
    ) VALUES (
      v_tenant_id, v_sale_id, v_product_id, v_item_sku, v_item_name, v_item_jenis, v_item_type,
      v_dep_id, v_dep_name, v_dep_open, v_dep_close,
      v_qty, v_net_unit, v_raw_modal, v_line_total, v_line_profit, v_effective_created_at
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

  IF v_cash_alloc > 0 AND v_safe_cash_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_cash_alloc
    WHERE id = v_safe_cash_acc AND tenant_id = v_tenant_id;
  END IF;
  IF v_qris_alloc > 0 AND v_safe_qris_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_qris_alloc
    WHERE id = v_safe_qris_acc AND tenant_id = v_tenant_id;
  END IF;
  IF v_transfer_alloc > 0 AND v_safe_transfer_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_transfer_alloc
    WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id;
  END IF;

  IF v_has_customer THEN
    UPDATE public.customers
    SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc),
        receivable_balance = receivable_balance + v_receivable,
        points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000)
    WHERE id = v_customer_id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_effective_sale_date, 'POS_SALE', v_sale_id, v_invoice_number,
    'Penjualan POS ' || v_invoice_number || ' (' || v_payment_status || ')'
      || CASE WHEN v_applied_promo_code IS NOT NULL THEN ' [Promo ' || v_applied_promo_code || ']' ELSE '' END,
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  IF v_cash_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1101', COALESCE(v_cash_acc_name, 'Kas Laci Tunai Toko'), v_cash_alloc, 0);
  END IF;
  IF v_qris_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1104', COALESCE(v_qris_acc_name, 'QRIS Settlement Emura'), v_qris_alloc, 0);
  END IF;
  IF v_transfer_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_transfer_gl_code, COALESCE(v_transfer_acc_name, 'Bank Transfer'), v_transfer_alloc, 0);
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
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || COALESCE(NULLIF(v_dep_names, ''), 'Digital') || ')', 0, v_dig_cogs);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'sale_id', v_sale_id,
    'invoice_number', v_invoice_number,
    'sale_date', v_effective_sale_date,
    'grand_total', v_grand_total,
    'promo_discount_amount', v_effective_promo_disc,
    'cash_account_id', v_safe_cash_acc,
    'qris_account_id', v_safe_qris_acc,
    'transfer_account_id', v_safe_transfer_acc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(
  UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID, UUID
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(
  UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID, UUID
) TO authenticated;

-- 2. Upgrade emura_update_pos_sale: mendukung p_cash_account_id & rollback persis dari s.cash_account_id lama
DROP FUNCTION IF EXISTS public.emura_update_pos_sale(UUID, UUID, DATE, UUID);
DROP FUNCTION IF EXISTS public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB
);
DROP FUNCTION IF EXISTS public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB, UUID
);

CREATE OR REPLACE FUNCTION public.emura_update_pos_sale(
  p_sale_id UUID,
  p_cashier_id UUID DEFAULT NULL,
  p_sale_date DATE DEFAULT NULL,
  p_customer_id UUID DEFAULT NULL,
  p_is_unpaid BOOLEAN DEFAULT FALSE,
  p_cash_allocated NUMERIC DEFAULT 0,
  p_qris_allocated NUMERIC DEFAULT 0,
  p_transfer_allocated NUMERIC DEFAULT 0,
  p_qris_account_id UUID DEFAULT NULL,
  p_transfer_account_id UUID DEFAULT NULL,
  p_change_due NUMERIC DEFAULT 0,
  p_discount_total NUMERIC DEFAULT 0,
  p_promo_code TEXT DEFAULT NULL,
  p_reward_redemption_id UUID DEFAULT NULL,
  p_reward_discount NUMERIC DEFAULT 0,
  p_items JSONB DEFAULT NULL,
  p_cash_account_id UUID DEFAULT NULL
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
  v_target_sale RECORD;
  v_store_id UUID;
  v_cashier_id UUID;
  v_cashier_name VARCHAR(150);
  v_cashier_found_id UUID := NULL;
  v_cashier_found_name VARCHAR(150) := NULL;
  v_cashier_found_role TEXT := NULL;
  v_jakarta_today DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_effective_sale_date DATE;
  v_effective_dow INTEGER;
  v_rec RECORD;
  v_default_tunai_id UUID;
  v_default_qris_id UUID;
  v_default_trf_id UUID;
  v_customer_id UUID := NULL;
  v_customer_code VARCHAR(64) := NULL;
  v_customer_level TEXT := NULL;
  v_has_customer BOOLEAN := FALSE;
  v_reward_id UUID := NULL;
  v_reward_amount NUMERIC(18,2) := 0;
  v_has_reward BOOLEAN := FALSE;
  v_promo_code_db VARCHAR(32) := NULL;
  v_promo_is_active BOOLEAN := FALSE;
  v_promo_customer_scope VARCHAR(24) := 'ALL_CUSTOMERS';
  v_promo_allowed_levels TEXT[] := '{}'::TEXT[];
  v_promo_schedule_scope VARCHAR(24) := 'ANY_DAY';
  v_promo_allowed_days INTEGER[] := '{}'::INTEGER[];
  v_promo_start_date DATE := NULL;
  v_promo_end_date DATE := NULL;
  v_promo_target_scope VARCHAR(24) := 'ALL_ITEMS';
  v_promo_target_product_ids UUID[] := '{}'::UUID[];
  v_promo_min_spend NUMERIC(18,2) := 0;
  v_promo_discount_type VARCHAR(16) := 'NOMINAL';
  v_promo_discount_value NUMERIC(18,2) := 0;
  v_promo_max_discount NUMERIC(18,2) := NULL;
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
  v_discount_total NUMERIC(18,2) := 0;
  v_reward_discount NUMERIC(18,2) := GREATEST(0, COALESCE(p_reward_discount, 0));
  v_grand_total NUMERIC(18,2) := 0;
  v_cash_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_cash_allocated, 0));
  v_qris_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_qris_allocated, 0));
  v_transfer_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_transfer_allocated, 0));
  v_paid_total NUMERIC(18,2) := 0;
  v_receivable NUMERIC(18,2) := 0;
  v_payment_status VARCHAR(24);
  v_safe_cash_acc UUID := NULL;
  v_cash_acc_name VARCHAR(120) := 'KAS TUNAI';
  v_cash_acc_type VARCHAR(24) := NULL;
  v_safe_qris_acc UUID := NULL;
  v_qris_acc_name VARCHAR(120) := 'QRIS Settlement Emura';
  v_safe_transfer_acc UUID := NULL;
  v_transfer_acc_name VARCHAR(120) := 'Bank Transfer';
  v_transfer_acc_type VARCHAR(24) := 'BANK';
  v_transfer_gl_code VARCHAR(16) := '1102';
  v_journal_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;

  IF COALESCE(v_role::TEXT, '') NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Hanya level user Master dan Owner yang berhak mengedit transaksi penjualan.';
  END IF;

  SELECT * INTO v_target_sale
  FROM public.sales
  WHERE id = p_sale_id
    AND tenant_id = v_tenant_id
    AND payment_status <> 'VOID'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi penjualan tidak ditemukan atau sudah dihapus.';
  END IF;

  v_store_id := v_target_sale.store_id;

  -- Resolusi Kasir Penjualan
  IF p_cashier_id IS NOT NULL THEN
    SELECT id, full_name, role::TEXT
    INTO v_cashier_found_id, v_cashier_found_name, v_cashier_found_role
    FROM public.profiles
    WHERE id = p_cashier_id
      AND tenant_id = v_tenant_id
      AND is_active = TRUE
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Data kasir penjualan tidak valid atau nonaktif.';
    END IF;
    IF COALESCE(v_cashier_found_role, '') = 'GUDANG' THEN
      RAISE EXCEPTION 'Akun dengan peran GUDANG tidak dapat ditugaskan sebagai kasir POS.';
    END IF;
    v_cashier_id := v_cashier_found_id;
    v_cashier_name := v_cashier_found_name;
  ELSE
    v_cashier_id := COALESCE(v_target_sale.cashier_id, v_target_sale.created_by);
    v_cashier_name := COALESCE(v_target_sale.cashier_name, 'Kasir');
  END IF;

  -- Validasi Tanggal Nota
  v_effective_sale_date := COALESCE(p_sale_date, v_target_sale.sale_date, (v_target_sale.created_at AT TIME ZONE 'Asia/Jakarta')::DATE);
  IF v_effective_sale_date > v_jakarta_today THEN
    RAISE EXCEPTION 'Tanggal transaksi penjualan tidak boleh melebihi hari ini (%).', v_jakarta_today;
  END IF;
  v_effective_dow := EXTRACT(DOW FROM v_effective_sale_date)::INTEGER;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Rincian item nota penjualan tidak boleh kosong.';
  END IF;

  -- =========================================================================
  -- TAHAP A: ROLLBACK ATOMIK EFEK NOTA LAMA
  -- =========================================================================
  v_default_tunai_id := public.emura_resolve_default_tunai_account_id(v_tenant_id);

  SELECT id INTO v_default_qris_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('QRIS', 'EWALLET', 'BANK')
  ORDER BY is_active DESC, CASE account_type WHEN 'QRIS' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  SELECT id INTO v_default_trf_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('BANK', 'EWALLET', 'QRIS')
  ORDER BY is_active DESC, CASE account_type WHEN 'BANK' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  -- A1. Kembalikan Stok Toko untuk barang fisik nota lama
  FOR v_rec IN
    SELECT si.product_id, ROUND(COALESCE(SUM(si.qty), 0), 3) AS qty_restore
    FROM public.sale_items si
    WHERE si.tenant_id = v_tenant_id
      AND si.sale_id = p_sale_id
      AND si.product_type = 'FISIK'
      AND si.product_id IS NOT NULL
    GROUP BY si.product_id
  LOOP
    UPDATE public.products
    SET stock_toko = stock_toko + v_rec.qty_restore,
        stock_qty = stock_gudang + stock_toko + v_rec.qty_restore,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- A2. Kembalikan Saldo Deposit Digital nota lama
  FOR v_rec IN
    SELECT dep_id, ROUND(SUM(modal_item), 2) AS modal_restore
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
             ) AS modal_item
      FROM public.sale_items si
      LEFT JOIN public.products pr
        ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND si.sale_id = p_sale_id
        AND (
          si.product_type = 'SALDO_DIGITAL'
          OR pr.product_type = 'SALDO_DIGITAL'
          OR si.sku = 'DEP-DIRECT'
        )
    ) dep_rows
    WHERE dep_id IS NOT NULL AND modal_item > 0
    GROUP BY dep_id
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.modal_restore, 2)
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- A3. Kurangi Saldo Rekening KAS sesuai pembayaran & rekening tujuan nota lama
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(amt), 2) AS total_revert
    FROM (
      SELECT COALESCE(v_target_sale.cash_account_id, v_default_tunai_id) AS acc_id,
             COALESCE(v_target_sale.cash_allocated, 0) AS amt
      WHERE COALESCE(v_target_sale.cash_allocated, 0) > 0
      UNION ALL
      SELECT COALESCE(v_target_sale.qris_account_id, v_default_qris_id) AS acc_id,
             COALESCE(v_target_sale.qris_allocated, 0) AS amt
      WHERE COALESCE(v_target_sale.qris_allocated, 0) > 0
      UNION ALL
      SELECT COALESCE(v_target_sale.transfer_account_id, v_default_trf_id) AS acc_id,
             COALESCE(v_target_sale.transfer_allocated, 0) AS amt
      WHERE COALESCE(v_target_sale.transfer_allocated, 0) > 0
    ) q
    WHERE acc_id IS NOT NULL
    GROUP BY acc_id
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = GREATEST(0, ROUND(COALESCE(current_balance, 0) - v_rec.total_revert, 2))
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- A4. Kembalikan total_paid, piutang & poin pelanggan lama
  IF v_target_sale.customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET total_paid = GREATEST(0, ROUND(total_paid - (COALESCE(v_target_sale.cash_allocated, 0) + COALESCE(v_target_sale.qris_allocated, 0) + COALESCE(v_target_sale.transfer_allocated, 0)), 2)),
        receivable_balance = GREATEST(0, ROUND(receivable_balance - COALESCE(v_target_sale.receivable_amount, 0), 2)),
        points_balance = GREATEST(0, ROUND(points_balance - FLOOR((COALESCE(v_target_sale.cash_allocated, 0) + COALESCE(v_target_sale.qris_allocated, 0) + COALESCE(v_target_sale.transfer_allocated, 0)) / 10000), 2))
    WHERE id = v_target_sale.customer_id AND tenant_id = v_tenant_id;
  END IF;

  -- A5. Aktifkan kembali voucher reward lama (jika ada)
  IF v_target_sale.reward_redemption_id IS NOT NULL THEN
    UPDATE public.reward_redemptions
    SET is_used = FALSE
    WHERE id = v_target_sale.reward_redemption_id AND tenant_id = v_tenant_id;
  END IF;

  -- A6. Hapus jurnal GL & detail item lama
  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'POS_SALE' AND reference_id = p_sale_id
    );

  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_type = 'POS_SALE'
    AND reference_id = p_sale_id;

  DELETE FROM public.sale_items
  WHERE tenant_id = v_tenant_id AND sale_id = p_sale_id;

  -- =========================================================================
  -- TAHAP B: VALIDASI & RE-APPLY DATA NOTA BARU (ROLLBACK OTOMATIS BILA GAGAL)
  -- =========================================================================
  IF p_customer_id IS NOT NULL THEN
    SELECT id, code, customer_level::TEXT
    INTO v_customer_id, v_customer_code, v_customer_level
    FROM public.customers
    WHERE id = p_customer_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
    v_has_customer := TRUE;
  END IF;

  IF COALESCE(p_is_unpaid, FALSE) THEN
    IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' THEN
      RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.';
    END IF;
  END IF;

  IF p_reward_redemption_id IS NOT NULL THEN
    SELECT id, discount_amount
    INTO v_reward_id, v_reward_amount
    FROM public.reward_redemptions
    WHERE id = p_reward_redemption_id AND tenant_id = v_tenant_id AND is_used = FALSE AND reward_type = 'DISKON_TAGIHAN'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Voucher poin reward tidak valid atau sudah terpakai.'; END IF;
    v_has_reward := TRUE;
    v_reward_discount := LEAST(COALESCE(v_reward_amount, 0), v_reward_discount);
  END IF;

  IF LENGTH(v_promo_code_clean) > 0 THEN
    SELECT
      code,
      is_active,
      COALESCE(customer_scope, 'ALL_CUSTOMERS'),
      COALESCE(allowed_customer_levels, '{}'::TEXT[]),
      COALESCE(schedule_scope, 'ANY_DAY'),
      COALESCE(allowed_days, '{}'::INTEGER[]),
      start_date,
      end_date,
      COALESCE(target_scope, 'ALL_ITEMS'),
      COALESCE(target_product_ids, '{}'::UUID[]),
      COALESCE(min_spend, 0),
      COALESCE(discount_type, 'NOMINAL'),
      COALESCE(discount_value, 0),
      max_discount_amount
    INTO
      v_promo_code_db,
      v_promo_is_active,
      v_promo_customer_scope,
      v_promo_allowed_levels,
      v_promo_schedule_scope,
      v_promo_allowed_days,
      v_promo_start_date,
      v_promo_end_date,
      v_promo_target_scope,
      v_promo_target_product_ids,
      v_promo_min_spend,
      v_promo_discount_type,
      v_promo_discount_value,
      v_promo_max_discount
    FROM public.discount_codes
    WHERE tenant_id = v_tenant_id AND UPPER(TRIM(code)) = v_promo_code_clean
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak ditemukan.', v_promo_code_clean;
    END IF;
    v_has_promo := TRUE;
    v_applied_promo_code := v_promo_code_db;
    IF NOT v_promo_is_active THEN
      RAISE EXCEPTION 'Kode diskon "%" sedang nonaktif.', v_promo_code_db;
    END IF;

    IF v_promo_customer_scope = 'MEMBERS_ONLY' THEN
      IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' THEN
        RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk pelanggan terdaftar (selain UMUM).', v_promo_code_db;
      END IF;
    ELSIF v_promo_customer_scope = 'SPECIFIC_LEVELS' THEN
      IF NOT v_has_customer OR COALESCE(v_customer_code, '') = 'UMUM' OR NOT (COALESCE(v_customer_level, '') = ANY(v_promo_allowed_levels)) THEN
        RAISE EXCEPTION 'Kode promo "%" tidak berlaku untuk level pelanggan terpilih.', v_promo_code_db;
      END IF;
    END IF;

    IF v_promo_schedule_scope = 'SPECIFIC_DAYS' AND NOT (v_effective_dow = ANY(v_promo_allowed_days)) THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak berlaku pada hari tanggal transaksi.', v_promo_code_db;
    END IF;
    IF v_promo_schedule_scope = 'DATE_RANGE' THEN
      IF v_promo_start_date IS NOT NULL AND v_effective_sale_date < v_promo_start_date THEN
        RAISE EXCEPTION 'Kode diskon "%" baru berlaku mulai tanggal %.', v_promo_code_db, v_promo_start_date;
      END IF;
      IF v_promo_end_date IS NOT NULL AND v_effective_sale_date > v_promo_end_date THEN
        RAISE EXCEPTION 'Masa berlaku kode diskon "%" sudah berakhir pada tanggal transaksi.', v_promo_code_db;
      END IF;
    END IF;
  END IF;

  -- Validasi seluruh item baru terhadap stok & deposit setelah rollback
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
      IF v_has_promo AND v_promo_target_scope = 'ALL_ITEMS' THEN
        v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
      END IF;
    ELSE
      v_product_id := (v_item ->> 'product_id')::UUID;
      SELECT * INTO v_prod FROM public.products
      WHERE item_id = v_product_id AND tenant_id = v_tenant_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Produk tidak ditemukan.'; END IF;

      v_raw_sell := CASE
        WHEN (v_item ? 'unit_price') AND (v_item ->> 'unit_price') IS NOT NULL
        THEN GREATEST(0, (v_item ->> 'unit_price')::NUMERIC)
        ELSE v_prod.selling_price
      END;
      v_raw_modal := CASE
        WHEN (v_item ? 'purchase_price') AND (v_item ->> 'purchase_price') IS NOT NULL
        THEN GREATEST(0, (v_item ->> 'purchase_price')::NUMERIC)
        ELSE v_prod.purchase_price
      END;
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
        IF v_promo_target_scope = 'ALL_ITEMS'
          OR (v_promo_target_scope = 'PHYSICAL_ONLY' AND v_prod.product_type = 'FISIK')
          OR (v_promo_target_scope = 'SPECIFIC_PRODUCTS' AND v_prod.item_id = ANY(v_promo_target_product_ids))
        THEN
          v_promo_eligible_sub := v_promo_eligible_sub + v_line_total;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- Validasi agregat Stok Toko untuk seluruh barang fisik baru
  FOR v_phys_rec IN
    SELECT key::UUID AS product_id, value::NUMERIC AS needed_qty
    FROM jsonb_each_text(v_phys_usage)
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_phys_rec.product_id AND tenant_id = v_tenant_id;

    IF COALESCE(v_prod.stock_toko, 0) <= 0 OR v_prod.stock_toko < v_phys_rec.needed_qty THEN
      RAISE EXCEPTION 'Penjualan hanya boleh dari Stok Toko. Stok Toko % tersisa % (diminta %).',
        v_prod.item_name, COALESCE(v_prod.stock_toko, 0), v_phys_rec.needed_qty;
    END IF;
  END LOOP;

  -- Kunci & validasi kecukupan saldo per Akun Deposit baru
  FOR v_dep_rec IN
    SELECT key::UUID AS dep_id, value::NUMERIC AS needed_modal
    FROM jsonb_each_text(v_dep_usage)
  LOOP
    SELECT * INTO v_dep FROM public.deposit_accounts
    WHERE id = v_dep_rec.dep_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Akun Deposit sumber tidak ditemukan.';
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

  -- Hitung promo & total nota
  IF v_has_promo THEN
    IF v_promo_target_scope = 'PHYSICAL_ONLY' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode promo "%" hanya berlaku untuk penjualan barang fisik.', v_promo_code_db;
    END IF;
    IF v_promo_target_scope = 'SPECIFIC_PRODUCTS' AND v_promo_eligible_sub <= 0 THEN
      RAISE EXCEPTION 'Kode diskon "%" hanya berlaku untuk barang tertentu yang belum ada di nota.', v_promo_code_db;
    END IF;
    IF v_promo_eligible_sub < v_promo_min_spend THEN
      RAISE EXCEPTION 'Minimal belanja item promo Rp % untuk kode "%" belum terpenuhi.', v_promo_min_spend, v_promo_code_db;
    END IF;
    IF v_promo_discount_type = 'PERCENT' THEN
      v_promo_discount := ROUND(v_promo_eligible_sub * (LEAST(100, GREATEST(0, v_promo_discount_value)) / 100.0), 2);
      IF v_promo_max_discount IS NOT NULL AND v_promo_max_discount > 0 THEN
        v_promo_discount := LEAST(v_promo_discount, v_promo_max_discount);
      END IF;
    ELSE
      v_promo_discount := ROUND(LEAST(v_promo_eligible_sub, GREATEST(0, v_promo_discount_value)), 2);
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

  -- Resolusi rekening tujuan baru (wajib tipe TUNAI untuk pembayaran tunai)
  IF v_cash_alloc > 0 THEN
    IF p_cash_account_id IS NOT NULL THEN
      SELECT id, name, account_type
      INTO v_safe_cash_acc, v_cash_acc_name, v_cash_acc_type
      FROM public.cash_accounts
      WHERE id = p_cash_account_id AND tenant_id = v_tenant_id
      LIMIT 1;
      IF NOT FOUND OR COALESCE(v_cash_acc_type, '') <> 'TUNAI' THEN
        RAISE EXCEPTION 'Rekening pembayaran Tunai hanya diperbolehkan menggunakan rekening bertipe TUNAI (KAS TUNAI).';
      END IF;
    ELSE
      v_safe_cash_acc := COALESCE(v_target_sale.cash_account_id, v_default_tunai_id);
      IF v_safe_cash_acc IS NOT NULL THEN
        SELECT id, name, account_type
        INTO v_safe_cash_acc, v_cash_acc_name, v_cash_acc_type
        FROM public.cash_accounts WHERE id = v_safe_cash_acc AND tenant_id = v_tenant_id LIMIT 1;
        IF COALESCE(v_cash_acc_type, '') <> 'TUNAI' THEN
          v_safe_cash_acc := v_default_tunai_id;
          SELECT name INTO v_cash_acc_name FROM public.cash_accounts WHERE id = v_safe_cash_acc AND tenant_id = v_tenant_id LIMIT 1;
        END IF;
      END IF;
    END IF;
    IF v_safe_cash_acc IS NULL THEN
      RAISE EXCEPTION 'Rekening KAS Tunai belum tersedia di Master KAS.';
    END IF;
  END IF;

  IF v_qris_alloc > 0 THEN
    IF p_qris_account_id IS NOT NULL THEN
      SELECT id, name INTO v_safe_qris_acc, v_qris_acc_name
      FROM public.cash_accounts WHERE id = p_qris_account_id AND tenant_id = v_tenant_id LIMIT 1;
    END IF;
    IF v_safe_qris_acc IS NULL THEN
      SELECT id, name INTO v_safe_qris_acc, v_qris_acc_name
      FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id AND account_type IN ('QRIS', 'EWALLET', 'BANK')
      ORDER BY is_active DESC, CASE account_type WHEN 'QRIS' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;
    END IF;
    IF v_safe_qris_acc IS NULL THEN
      RAISE EXCEPTION 'Tujuan rekening QRIS belum tersedia di Master KAS.';
    END IF;
  END IF;

  IF v_transfer_alloc > 0 THEN
    IF p_transfer_account_id IS NOT NULL THEN
      SELECT id, name, account_type INTO v_safe_transfer_acc, v_transfer_acc_name, v_transfer_acc_type
      FROM public.cash_accounts WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id LIMIT 1;
    END IF;
    IF v_safe_transfer_acc IS NULL THEN
      SELECT id, name, account_type INTO v_safe_transfer_acc, v_transfer_acc_name, v_transfer_acc_type
      FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id AND account_type IN ('BANK', 'EWALLET', 'QRIS')
      ORDER BY is_active DESC, CASE account_type WHEN 'BANK' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;
    END IF;
    IF v_safe_transfer_acc IS NULL THEN
      RAISE EXCEPTION 'Rekening tujuan Transfer Bank / E-Wallet belum tersedia di Master KAS.';
    END IF;
    v_transfer_gl_code := CASE v_transfer_acc_type
      WHEN 'EWALLET' THEN '1105'
      WHEN 'QRIS' THEN '1104'
      ELSE '1102'
    END;
  END IF;

  -- Perbarui header nota asli (pertahankan id, invoice_number, & created_at)
  UPDATE public.sales
  SET cashier_id = v_cashier_id,
      cashier_name = COALESCE(v_cashier_name, 'Kasir'),
      sale_date = v_effective_sale_date,
      customer_id = p_customer_id,
      payment_status = v_payment_status,
      subtotal = v_subtotal,
      discount_total = v_discount_total,
      promo_code = v_applied_promo_code,
      promo_discount_amount = v_effective_promo_disc,
      grand_total = v_grand_total,
      cogs_total = v_cogs_total,
      cash_allocated = v_cash_alloc,
      qris_allocated = v_qris_alloc,
      transfer_allocated = v_transfer_alloc,
      receivable_amount = v_receivable,
      change_due = GREATEST(0, COALESCE(p_change_due, 0)),
      cash_account_id = v_safe_cash_acc,
      qris_account_id = v_safe_qris_acc,
      transfer_account_id = v_safe_transfer_acc,
      reward_redemption_id = p_reward_redemption_id,
      reward_discount_amount = v_reward_discount
  WHERE id = p_sale_id AND tenant_id = v_tenant_id;

  IF v_has_reward THEN
    UPDATE public.reward_redemptions SET is_used = TRUE WHERE id = v_reward_id;
  END IF;

  -- Simpan item baru & potong stok toko / deposit secara sekuensial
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
      v_raw_sell := CASE
        WHEN (v_item ? 'unit_price') AND (v_item ->> 'unit_price') IS NOT NULL
        THEN GREATEST(0, (v_item ->> 'unit_price')::NUMERIC)
        ELSE v_prod.selling_price
      END;
      v_raw_modal := CASE
        WHEN (v_item ? 'purchase_price') AND (v_item ->> 'purchase_price') IS NOT NULL
        THEN GREATEST(0, (v_item ->> 'purchase_price')::NUMERIC)
        ELSE v_prod.purchase_price
      END;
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
      qty, unit_price, purchase_price, line_total, profit_amount, created_at
    ) VALUES (
      v_tenant_id, p_sale_id, v_product_id, v_item_sku, v_item_name, v_item_jenis, v_item_type,
      v_dep_id, v_dep_name, v_dep_open, v_dep_close,
      v_qty, v_net_unit, v_raw_modal, v_line_total, v_line_profit, v_target_sale.created_at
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

  -- Tambahkan ke rekening KAS baru
  IF v_cash_alloc > 0 AND v_safe_cash_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_cash_alloc
    WHERE id = v_safe_cash_acc AND tenant_id = v_tenant_id;
  END IF;
  IF v_qris_alloc > 0 AND v_safe_qris_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_qris_alloc
    WHERE id = v_safe_qris_acc AND tenant_id = v_tenant_id;
  END IF;
  IF v_transfer_alloc > 0 AND v_safe_transfer_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_transfer_alloc
    WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id;
  END IF;

  -- Perbarui pelanggan baru
  IF v_has_customer THEN
    UPDATE public.customers
    SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc),
        receivable_balance = receivable_balance + v_receivable,
        points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000)
    WHERE id = v_customer_id AND tenant_id = v_tenant_id;
  END IF;

  -- Re-create Jurnal GL POS_SALE yang seimbang
  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_effective_sale_date, 'POS_SALE', p_sale_id, v_target_sale.invoice_number,
    'Penjualan POS ' || v_target_sale.invoice_number || ' (' || v_payment_status || ')'
      || CASE WHEN v_applied_promo_code IS NOT NULL THEN ' [Promo ' || v_applied_promo_code || ']' ELSE '' END,
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  IF v_cash_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1101', COALESCE(v_cash_acc_name, 'Kas Laci Tunai Toko'), v_cash_alloc, 0);
  END IF;
  IF v_qris_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1104', COALESCE(v_qris_acc_name, 'QRIS Settlement Emura'), v_qris_alloc, 0);
  END IF;
  IF v_transfer_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_transfer_gl_code, COALESCE(v_transfer_acc_name, 'Bank Transfer'), v_transfer_alloc, 0);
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
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || COALESCE(NULLIF(v_dep_names, ''), 'Digital') || ')', 0, v_dig_cogs);
    END IF;
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Penjualan', 'EDIT_POS_SALE', 'sales', p_sale_id::TEXT,
    COALESCE(v_role::TEXT, 'OWNER') || ' mengedit lengkap nota POS ' || v_target_sale.invoice_number,
    jsonb_build_object(
      'invoice_number', v_target_sale.invoice_number,
      'sale_date', v_effective_sale_date,
      'cashier_id', v_cashier_id,
      'cash_account_id', v_safe_cash_acc,
      'grand_total', v_grand_total,
      'payment_status', v_payment_status
    )
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'sale_id', p_sale_id,
    'invoice_number', v_target_sale.invoice_number,
    'sale_date', v_effective_sale_date,
    'grand_total', v_grand_total,
    'cash_account_id', v_safe_cash_acc,
    'message', 'Nota ' || v_target_sale.invoice_number || ' berhasil diperbarui dan disinkronkan ke seluruh sistem.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB, UUID
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB, UUID
) TO authenticated;

-- 3. Perbarui emura_delete_pos_sales: kurangi saldo rekening TUNAI sesuai s.cash_account_id nota
CREATE OR REPLACE FUNCTION public.emura_delete_pos_sales(
  p_sale_ids UUID[],
  p_reason TEXT DEFAULT NULL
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
  v_target_ids UUID[];
  v_deleted_count INTEGER := 0;
  v_deleted_omzet NUMERIC(18,2) := 0;
  v_cash_reversed NUMERIC(18,2) := 0;
  v_deposit_restored NUMERIC(18,2) := 0;
  v_stock_restored NUMERIC(18,3) := 0;
  v_default_tunai_id UUID;
  v_default_qris_id UUID;
  v_default_trf_id UUID;
  v_invoice_list TEXT := '';
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF COALESCE(v_role::TEXT, '') NOT IN ('ADMIN', 'OWNER', 'MASTER') THEN
    RAISE EXCEPTION 'Akses ditolak: penghapusan transaksi Penjualan POS hanya diperbolehkan untuk MASTER, OWNER, atau ADMIN.';
  END IF;
  IF p_sale_ids IS NULL OR array_length(p_sale_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Pilih minimal 1 nota transaksi POS untuk dihapus.';
  END IF;

  SELECT
    ARRAY_AGG(s.id ORDER BY s.created_at),
    COALESCE(SUM(s.grand_total), 0),
    COALESCE(STRING_AGG(s.invoice_number, ', ' ORDER BY s.created_at), '')
  INTO v_target_ids, v_deleted_omzet, v_invoice_list
  FROM public.sales s
  WHERE s.tenant_id = v_tenant_id
    AND s.id = ANY(p_sale_ids)
    AND s.payment_status <> 'VOID';

  IF v_target_ids IS NULL OR array_length(v_target_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Transaksi POS yang dipilih tidak ditemukan atau sudah dihapus.';
  END IF;
  v_deleted_count := array_length(v_target_ids, 1);

  PERFORM 1 FROM public.sales WHERE tenant_id = v_tenant_id AND id = ANY(v_target_ids) FOR UPDATE;

  v_default_tunai_id := public.emura_resolve_default_tunai_account_id(v_tenant_id);

  SELECT id INTO v_default_qris_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('QRIS', 'EWALLET', 'BANK')
  ORDER BY is_active DESC, CASE account_type WHEN 'QRIS' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  SELECT id INTO v_default_trf_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('BANK', 'EWALLET', 'QRIS')
  ORDER BY is_active DESC, CASE account_type WHEN 'BANK' THEN 1 WHEN 'EWALLET' THEN 2 ELSE 3 END, created_at ASC LIMIT 1;

  -- 3a. Kembalikan Stok Toko untuk barang fisik
  FOR v_rec IN
    SELECT si.product_id, ROUND(COALESCE(SUM(si.qty), 0), 3) AS qty_restore
    FROM public.sale_items si
    WHERE si.tenant_id = v_tenant_id
      AND si.sale_id = ANY(v_target_ids)
      AND si.product_type = 'FISIK'
      AND si.product_id IS NOT NULL
    GROUP BY si.product_id
  LOOP
    UPDATE public.products
    SET stock_toko = stock_toko + v_rec.qty_restore,
        stock_qty = stock_gudang + stock_toko + v_rec.qty_restore,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id;
    v_stock_restored := ROUND(v_stock_restored + v_rec.qty_restore, 3);
  END LOOP;

  -- 3b. Kembalikan Saldo Deposit Digital
  FOR v_rec IN
    SELECT dep_id, ROUND(SUM(modal_item), 2) AS modal_restore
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
             ) AS modal_item
      FROM public.sale_items si
      LEFT JOIN public.products pr
        ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND si.sale_id = ANY(v_target_ids)
        AND (
          si.product_type = 'SALDO_DIGITAL'
          OR pr.product_type = 'SALDO_DIGITAL'
          OR si.sku = 'DEP-DIRECT'
        )
    ) dep_rows
    WHERE dep_id IS NOT NULL AND modal_item > 0
    GROUP BY dep_id
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.modal_restore, 2)
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
    v_deposit_restored := ROUND(v_deposit_restored + v_rec.modal_restore, 2);
  END LOOP;

  -- 3c. Kurangi Saldo Rekening KAS sesuai rekening masuknya (termasuk s.cash_account_id)
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(amt), 2) AS total_revert
    FROM (
      SELECT COALESCE(s.cash_account_id, v_default_tunai_id) AS acc_id, s.cash_allocated AS amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.id = ANY(v_target_ids) AND s.cash_allocated > 0
      UNION ALL
      SELECT COALESCE(s.qris_account_id, v_default_qris_id) AS acc_id, s.qris_allocated AS amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.id = ANY(v_target_ids) AND s.qris_allocated > 0
      UNION ALL
      SELECT COALESCE(s.transfer_account_id, v_default_trf_id) AS acc_id, s.transfer_allocated AS amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.id = ANY(v_target_ids) AND s.transfer_allocated > 0
    ) q
    WHERE acc_id IS NOT NULL
    GROUP BY acc_id
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = GREATEST(0, ROUND(COALESCE(current_balance, 0) - v_rec.total_revert, 2))
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
    v_cash_reversed := ROUND(v_cash_reversed + v_rec.total_revert, 2);
  END LOOP;

  -- 3d. Kembalikan total_paid, piutang & poin pelanggan
  FOR v_rec IN
    SELECT s.customer_id,
           ROUND(COALESCE(SUM(s.cash_allocated + s.qris_allocated + s.transfer_allocated), 0), 2) AS paid_rev,
           ROUND(COALESCE(SUM(s.receivable_amount), 0), 2) AS rec_rev,
           COALESCE(SUM(FLOOR((s.cash_allocated + s.qris_allocated + s.transfer_allocated) / 10000)), 0) AS pts_rev
    FROM public.sales s
    WHERE s.tenant_id = v_tenant_id
      AND s.id = ANY(v_target_ids)
      AND s.customer_id IS NOT NULL
    GROUP BY s.customer_id
  LOOP
    UPDATE public.customers
    SET total_paid = GREATEST(0, ROUND(total_paid - v_rec.paid_rev, 2)),
        receivable_balance = GREATEST(0, ROUND(receivable_balance - v_rec.rec_rev, 2)),
        points_balance = GREATEST(0, ROUND(points_balance - v_rec.pts_rev, 2))
    WHERE id = v_rec.customer_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- 3e. Aktifkan kembali Voucher Poin Reward
  UPDATE public.reward_redemptions
  SET is_used = FALSE
  WHERE tenant_id = v_tenant_id
    AND id IN (
      SELECT DISTINCT s.reward_redemption_id
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id
        AND s.id = ANY(v_target_ids)
        AND s.reward_redemption_id IS NOT NULL
    );

  -- 3f. Hapus Jurnal GL POS_SALE, Detail Item, & Header Nota
  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'POS_SALE' AND reference_id = ANY(v_target_ids)
    );

  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_type = 'POS_SALE'
    AND reference_id = ANY(v_target_ids);

  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id AND sale_id = ANY(v_target_ids);
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id AND id = ANY(v_target_ids);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Penjualan', 'DELETE_POS_SALES', 'sales', v_deleted_count::TEXT,
    COALESCE(v_role::TEXT, 'ADMIN') || ' menghapus ' || v_deleted_count || ' nota POS (' || LEFT(v_invoice_list, 300) || ')'
      || COALESCE(' — Alasan: ' || NULLIF(TRIM(p_reason), ''), '')
  );

  RETURN jsonb_build_object(
    'deleted_count', v_deleted_count,
    'deleted_omzet', v_deleted_omzet,
    'cash_reversed', v_cash_reversed,
    'deposit_restored', v_deposit_restored,
    'stock_restored', v_stock_restored
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_delete_pos_sales(UUID[], TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_pos_sales(UUID[], TEXT) TO authenticated;

-- 4. Perbarui emura_reset_transactions_only_v2(): gunakan COALESCE(s.cash_account_id, v_default_tunai_id)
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

  v_default_tunai_id := public.emura_resolve_default_tunai_account_id(v_tenant_id);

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
      SELECT COALESCE(s.cash_account_id, v_default_tunai_id) AS acc_id, -s.cash_allocated AS delta_amt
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
    'Reset transaksi v2 (0026): ' || v_deleted_sales || ' nota POS, ' || v_deleted_topups
      || ' top up & ' || v_deleted_deposit_transfers || ' transfer saldo digital dihapus; delta Deposit='
      || v_deposit_net_delta || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0026',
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

-- 5. Perbarui Probe Versi Skema ('0026')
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
    'version', '0026',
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
    'pos_cashier_assignment_ready', TRUE,
    'pos_sale_update_ready', TRUE,
    'pos_sale_update_v2_ready', TRUE,
    'pos_cash_account_selection_ready', TRUE,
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
      'deposit_topup_manual_date_edit_delete',
      'pos_cashier_assignment',
      'pos_sale_full_edit_sync',
      'pos_cash_account_selection'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

NOTIFY pgrst, 'reload schema';
