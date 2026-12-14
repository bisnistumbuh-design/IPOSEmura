-- 0025_pos_sale_update_rpc.sql
-- Memungkinkan Master & Owner mengedit lengkap Nota Penjualan (Kasir POS):
-- kasir, tanggal, pelanggan, rincian item Fisik/Saldo Digital, diskon/promo/voucher,
-- serta metode & rekening pembayaran — dengan Rollback-then-Reapply atomik penuh
-- yang menyelaraskan Stok Toko, Saldo Deposit, KAS, Piutang, Poin, & Jurnal GL
-- sambil mempertahankan id, invoice_number, dan created_at asli.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS cashier_id UUID REFERENCES auth.users(id);

DROP FUNCTION IF EXISTS public.emura_update_pos_sale(UUID, UUID, DATE, UUID);
DROP FUNCTION IF EXISTS public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB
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
  p_items JSONB DEFAULT NULL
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

  -- A3. Kurangi Saldo Rekening KAS sesuai pembayaran nota lama
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(amt), 2) AS total_revert
    FROM (
      SELECT v_default_tunai_id AS acc_id, COALESCE(v_target_sale.cash_allocated, 0) AS amt
      WHERE COALESCE(v_target_sale.cash_allocated, 0) > 0
      UNION ALL
      SELECT COALESCE(v_target_sale.qris_account_id, v_default_qris_id) AS acc_id, COALESCE(v_target_sale.qris_allocated, 0) AS amt
      WHERE COALESCE(v_target_sale.qris_allocated, 0) > 0
      UNION ALL
      SELECT COALESCE(v_target_sale.transfer_account_id, v_default_trf_id) AS acc_id, COALESCE(v_target_sale.transfer_allocated, 0) AS amt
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
    SELECT id, code, level::TEXT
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

  -- Resolusi rekening tujuan baru
  IF v_cash_alloc > 0 THEN
    v_safe_cash_acc := v_default_tunai_id;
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
    VALUES (v_tenant_id, v_journal_id, '1101', 'Kas Laci Tunai Toko', v_cash_alloc, 0);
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
    'message', 'Nota ' || v_target_sale.invoice_number || ' berhasil diperbarui dan disinkronkan ke seluruh sistem.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_pos_sale(
  UUID, UUID, DATE, UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, UUID, NUMERIC, NUMERIC, TEXT, UUID, NUMERIC, JSONB
) TO authenticated;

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
    'version', '0025',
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
      'pos_sale_full_edit_sync'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

NOTIFY pgrst, 'reload schema';
