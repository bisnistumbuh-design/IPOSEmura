-- =============================================================================
-- EMURA APP — Migrasi 0016:
-- 1. Tanggal Entry Transaksi POS (khusus OWNER, ADMIN, MASTER)
-- 2. Integrasi Pembayaran QRIS & Transfer Bank/E-Wallet untuk Semua Level (termasuk KASIR)
-- 3. Hapus Transaksi POS per Tanggal Khusus Level ADMIN (Rollback Atomik Penuh)
-- 4. Perbaikan HAPUS TRANSAKSI (Mode 1) mengembalikan Total Saldo KAS & Saldo Digital ke Saldo Awal
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Kolom sale_date & qris_account_id pada tabel sales
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS sale_date DATE,
  ADD COLUMN IF NOT EXISTS qris_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL;

UPDATE public.sales
SET sale_date = (created_at AT TIME ZONE 'Asia/Jakarta')::DATE
WHERE sale_date IS NULL;

ALTER TABLE public.sales
  ALTER COLUMN sale_date SET DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE;

CREATE INDEX IF NOT EXISTS idx_sales_tenant_sale_date
  ON public.sales(tenant_id, sale_date DESC, created_at DESC);

-- 2. RPC Aman Daftar Rekening Tujuan Pembayaran POS (tanpa membuka nominal saldo bagi KASIR)
CREATE OR REPLACE FUNCTION public.emura_list_pos_payment_accounts()
RETURNS TABLE (
  id UUID,
  code VARCHAR(32),
  name VARCHAR(120),
  account_type VARCHAR(24),
  is_active BOOLEAN
)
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
  IF NOT (
    public.emura_user_has_module('pos')
    OR public.emura_user_has_module('rekap_harian')
    OR public.emura_user_has_module('akuntansi')
  ) THEN
    RAISE EXCEPTION 'Akses ditolak untuk daftar rekening pembayaran POS.';
  END IF;

  RETURN QUERY
  SELECT
    ca.id,
    ca.code,
    ca.name,
    ca.account_type,
    ca.is_active
  FROM public.cash_accounts ca
  WHERE ca.tenant_id = v_tenant_id
  ORDER BY ca.created_at ASC, ca.name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_list_pos_payment_accounts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_list_pos_payment_accounts() TO authenticated;

-- 3. Upgrade RPC Kasir POS (p_sale_date, p_qris_account_id, & integrasi rekening untuk semua level)
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID);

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
  p_qris_account_id UUID DEFAULT NULL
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
  v_safe_qris_acc UUID := NULL;
  v_qris_acc_name VARCHAR(120) := 'QRIS Settlement Emura';
  v_safe_transfer_acc UUID := NULL;
  v_transfer_acc_name VARCHAR(120) := 'Bank Transfer';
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

  SELECT id, invoice_number, sale_date, grand_total INTO v_existing_sale
  FROM public.sales WHERE tenant_id = v_tenant_id AND idempotency_key = TRIM(p_idempotency_key) LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'sale_id', v_existing_sale.id,
      'invoice_number', v_existing_sale.invoice_number,
      'sale_date', v_existing_sale.sale_date,
      'grand_total', v_existing_sale.grand_total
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

    IF v_promo.schedule_scope = 'SPECIFIC_DAYS' AND NOT (v_effective_dow = ANY(v_promo.allowed_days)) THEN
      RAISE EXCEPTION 'Kode diskon "%" tidak berlaku pada hari tanggal transaksi.', v_promo.code;
    END IF;
    IF v_promo.schedule_scope = 'DATE_RANGE' THEN
      IF v_promo.start_date IS NOT NULL AND v_effective_sale_date < v_promo.start_date THEN
        RAISE EXCEPTION 'Kode diskon "%" baru berlaku mulai tanggal %.', v_promo.code, v_promo.start_date;
      END IF;
      IF v_promo.end_date IS NOT NULL AND v_effective_sale_date > v_promo.end_date THEN
        RAISE EXCEPTION 'Masa berlaku kode diskon "%" sudah berakhir pada tanggal transaksi.', v_promo.code;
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

  -- Resolusi Rekening Tujuan Tunai, QRIS, & Transfer (berlaku untuk SEMUA level termasuk KASIR)
  IF v_cash_alloc > 0 THEN
    SELECT id INTO v_safe_cash_acc
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI'
    ORDER BY is_active DESC, created_at ASC
    LIMIT 1;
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
      SELECT id, name INTO v_safe_transfer_acc, v_transfer_acc_name
      FROM public.cash_accounts
      WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id
      LIMIT 1;
    END IF;
    IF v_safe_transfer_acc IS NULL THEN
      SELECT id, name INTO v_safe_transfer_acc, v_transfer_acc_name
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
  ELSIF p_transfer_account_id IS NOT NULL THEN
    SELECT id, name INTO v_safe_transfer_acc, v_transfer_acc_name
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
    created_by, cashier_name, cash_allocated, qris_allocated, transfer_allocated,
    receivable_amount, change_due, qris_account_id, transfer_account_id,
    reward_redemption_id, reward_discount_amount
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, v_effective_sale_date, v_effective_created_at,
    p_customer_id, v_payment_status,
    v_subtotal, v_discount_total, v_applied_promo_code, v_effective_promo_disc,
    v_grand_total, v_cogs_total, TRIM(p_idempotency_key),
    v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc,
    v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_qris_acc, v_safe_transfer_acc,
    p_reward_redemption_id, v_reward_discount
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
    WHERE id = v_customer.id AND tenant_id = v_tenant_id;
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
    VALUES (v_tenant_id, v_journal_id, '1101', 'Kas Laci Tunai Toko', v_cash_alloc, 0);
  END IF;
  IF v_qris_alloc > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1104', COALESCE(v_qris_acc_name, 'QRIS Settlement Emura'), v_qris_alloc, 0);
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
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || COALESCE(NULLIF(v_dep_names, ''), 'Digital') || ')', 0, v_dig_cogs);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'sale_id', v_sale_id,
    'invoice_number', v_invoice_number,
    'sale_date', v_effective_sale_date,
    'grand_total', v_grand_total,
    'promo_discount_amount', v_effective_promo_disc,
    'qris_account_id', v_safe_qris_acc,
    'transfer_account_id', v_safe_transfer_acc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC, TEXT, DATE, UUID) TO authenticated;

-- 4. RPC Hapus Transaksi POS per ID / Tanggal Khusus Level ADMIN (Rollback Atomik Penuh)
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
  IF COALESCE(v_role::TEXT, '') <> 'ADMIN' THEN
    RAISE EXCEPTION 'Akses ditolak: penghapusan transaksi Kasir POS hanya diperbolehkan khusus untuk level ADMIN.';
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

  -- Kunci baris sales
  PERFORM 1 FROM public.sales WHERE tenant_id = v_tenant_id AND id = ANY(v_target_ids) FOR UPDATE;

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

  -- 4a. Kembalikan Stok Toko untuk barang fisik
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

  -- 4b. Kembalikan Saldo Deposit Digital sebesar modal terpakai
  FOR v_rec IN
    SELECT si.deposit_account_id AS dep_id,
           ROUND(COALESCE(SUM(GREATEST(0, si.purchase_price) * GREATEST(0, si.qty)), 0), 2) AS modal_restore
    FROM public.sale_items si
    WHERE si.tenant_id = v_tenant_id
      AND si.sale_id = ANY(v_target_ids)
      AND si.product_type = 'SALDO_DIGITAL'
      AND si.deposit_account_id IS NOT NULL
    GROUP BY si.deposit_account_id
    HAVING SUM(GREATEST(0, si.purchase_price) * GREATEST(0, si.qty)) > 0
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(current_balance + v_rec.modal_restore, 2)
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
    v_deposit_restored := ROUND(v_deposit_restored + v_rec.modal_restore, 2);
  END LOOP;

  -- 4c. Kurangi Saldo Rekening KAS (Tunai, QRIS, Transfer) sesuai rekening masuknya
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(amt), 2) AS total_revert
    FROM (
      SELECT v_default_tunai_id AS acc_id, s.cash_allocated AS amt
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
    SET current_balance = GREATEST(0, ROUND(current_balance - v_rec.total_revert, 2))
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
    v_cash_reversed := ROUND(v_cash_reversed + v_rec.total_revert, 2);
  END LOOP;

  -- 4d. Kembalikan total_paid, piutang & poin pelanggan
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

  -- 4e. Aktifkan kembali Voucher Poin Reward bila sempat digunakan pada nota ini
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

  -- 4f. Hapus Jurnal GL POS_SALE, Detail Item, & Header Nota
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
    v_tenant_id, v_actor_id, 'Kasir POS', 'DELETE_POS_SALES', 'sales', v_deleted_count::TEXT,
    'Admin menghapus ' || v_deleted_count || ' nota POS (' || LEFT(v_invoice_list, 300) || ')'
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

CREATE OR REPLACE FUNCTION public.emura_delete_pos_sales_by_date(
  p_sale_date DATE,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_ids UUID[];
BEGIN
  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF COALESCE(v_role::TEXT, '') <> 'ADMIN' THEN
    RAISE EXCEPTION 'Akses ditolak: penghapusan transaksi Kasir POS per tanggal hanya diperbolehkan khusus untuk level ADMIN.';
  END IF;
  IF p_sale_date IS NULL THEN
    RAISE EXCEPTION 'Tanggal transaksi wajib dipilih.';
  END IF;

  SELECT ARRAY_AGG(s.id ORDER BY s.created_at)
  INTO v_ids
  FROM public.sales s
  WHERE s.tenant_id = v_tenant_id
    AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = p_sale_date
    AND s.payment_status <> 'VOID';

  IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Tidak ada transaksi Kasir POS pada tanggal %.', p_sale_date;
  END IF;

  RETURN public.emura_delete_pos_sales(v_ids, COALESCE(NULLIF(TRIM(p_reason), ''), 'Hapus seluruh nota POS tanggal ' || p_sale_date));
END;
$$;

REVOKE ALL ON FUNCTION public.emura_delete_pos_sales_by_date(DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_pos_sales_by_date(DATE, TEXT) TO authenticated;

-- 5. Perbaikan HAPUS TRANSAKSI (Mode 1): Rollback penuh Saldo KAS Konsolidasi, Saldo Digital, Stok & Poin ke saldo awal sebelum transaksi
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
  v_default_tunai_id UUID;
  v_default_qris_id UUID;
  v_default_trf_id UUID;
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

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

  -- 5a. Akumulasi delta netto Rekening KAS (Total Saldo KAS Konsolidasi kembali ke saldo awal)
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(delta_amt), 2) AS net_delta
    FROM (
      -- POS Tunai (-)
      SELECT v_default_tunai_id AS acc_id, -s.cash_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.cash_allocated > 0
      UNION ALL
      -- POS QRIS (-)
      SELECT COALESCE(s.qris_account_id, v_default_qris_id) AS acc_id, -s.qris_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.qris_allocated > 0
      UNION ALL
      -- POS Transfer (-)
      SELECT COALESCE(s.transfer_account_id, v_default_trf_id) AS acc_id, -s.transfer_allocated AS delta_amt
      FROM public.sales s
      WHERE s.tenant_id = v_tenant_id AND s.payment_status <> 'VOID' AND s.transfer_allocated > 0
      UNION ALL
      -- Pembelian Tunai / Pelunasan Utang Supplier (+)
      SELECT p.cash_account_id AS acc_id, p.paid_amount AS delta_amt
      FROM public.purchases p
      WHERE p.tenant_id = v_tenant_id AND p.cash_account_id IS NOT NULL AND p.paid_amount > 0
      UNION ALL
      -- Top Up Deposit (+) mencakup nominal + biaya admin
      SELECT dt.cash_account_id AS acc_id, (dt.nominal + COALESCE(dt.admin_fee, 0)) AS delta_amt
      FROM public.deposit_topups dt
      WHERE dt.tenant_id = v_tenant_id
      UNION ALL
      -- Biaya / Prive (+) / Tambah Modal (-) kecuali baris duplikat admin topup ADM-DEP-%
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
      -- Pembayaran Piutang Pelanggan (-)
      SELECT cp.cash_account_id AS acc_id, -cp.amount AS delta_amt
      FROM public.customer_payments cp
      WHERE cp.tenant_id = v_tenant_id
      UNION ALL
      -- Mutasi Internal antar Rekening KAS (dari Jurnal GL INTERNAL_TRANSFER)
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
    SET current_balance = GREATEST(0, ROUND(current_balance + v_rec.net_delta, 2))
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- 5b. Akumulasi delta netto Saldo Digital (kembali ke saldo awal sebelum topup & penjualan digital)
  FOR v_rec IN
    SELECT dep_id, ROUND(SUM(delta_amt), 2) AS net_delta
    FROM (
      SELECT si.deposit_account_id AS dep_id,
             ROUND(GREATEST(0, si.purchase_price) * GREATEST(0, si.qty), 2) AS delta_amt
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'SALDO_DIGITAL'
        AND si.deposit_account_id IS NOT NULL
      UNION ALL
      SELECT dt.deposit_account_id AS dep_id, -dt.nominal AS delta_amt
      FROM public.deposit_topups dt
      WHERE dt.tenant_id = v_tenant_id
    ) dep_deltas
    WHERE dep_id IS NOT NULL
    GROUP BY dep_id
    HAVING ABS(SUM(delta_amt)) >= 0.005
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = GREATEST(0, ROUND(current_balance + v_rec.net_delta, 2))
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- 5c. Akumulasi delta netto Stok Gudang & Stok Toko
  FOR v_rec IN
    SELECT product_id,
           ROUND(SUM(delta_gudang), 3) AS net_gudang,
           ROUND(SUM(delta_toko), 3) AS net_toko
    FROM (
      -- Penjualan POS Fisik (+ ke Toko)
      SELECT si.product_id, 0::NUMERIC AS delta_gudang, si.qty AS delta_toko
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
      UNION ALL
      -- Pembelian Fisik (- dari lokasi masuk Gudang/Toko)
      SELECT pi.product_id,
             CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'GUDANG' THEN -pi.qty ELSE 0 END AS delta_gudang,
             CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN -pi.qty ELSE 0 END AS delta_toko
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
      UNION ALL
      -- Mutasi Stok (+ from_location, - to_location)
      SELECT sti.product_id,
             (CASE WHEN st.from_location = 'GUDANG' THEN sti.qty ELSE 0 END)
               - (CASE WHEN st.to_location = 'GUDANG' THEN sti.qty ELSE 0 END) AS delta_gudang,
             (CASE WHEN st.from_location = 'TOKO' THEN sti.qty ELSE 0 END)
               - (CASE WHEN st.to_location = 'TOKO' THEN sti.qty ELSE 0 END) AS delta_toko
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
      UNION ALL
      -- Penyesuaian Stok Opname (- diff_qty)
      SELECT sai.product_id,
             CASE WHEN sai.location = 'GUDANG' THEN -sai.diff_qty ELSE 0 END AS delta_gudang,
             CASE WHEN sai.location = 'TOKO' THEN -sai.diff_qty ELSE 0 END AS delta_toko
      FROM public.stock_adjustment_items sai
      WHERE sai.tenant_id = v_tenant_id
      UNION ALL
      -- Hadiah Tukar Poin Barang (+ ke Toko)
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
  END LOOP;

  -- 5d. Rollback Poin Pelanggan dari transaksi & nolkan piutang/total dibayar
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

  -- 5e. Hapus seluruh data transaksi & rekap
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
  VALUES (
    v_tenant_id, v_actor_id, 'Pengaturan', 'RESET_TRANSACTIONS_ONLY', 'tenant_transactions', v_tenant_id::TEXT,
    'Menghapus seluruh riwayat transaksi serta mengembalikan Saldo KAS Konsolidasi, Saldo Digital, Stok & Poin ke posisi awal sebelum transaksi'
  );

  RETURN TRUE;
END;
$$;

NOTIFY pgrst, 'reload schema';
