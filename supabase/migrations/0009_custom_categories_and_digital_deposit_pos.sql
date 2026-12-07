-- ============================================================================
-- EMURA APP - MIGRASI 0009
-- Fitur:
-- 1. Kategori Produk Custom terpusat & Anti-Duplikasi lintas seluruh sistem
-- 2. Saldo Digital terintegrasi dengan Akun Deposit (Beli Saldo + Admin Bank,
--    Jual hanya Harga Modal & Harga Jual, serta Gabung Otomatis Nota POS Campuran)
-- ============================================================================

-- 1. Perluas tabel categories untuk mendukung Tipe Produk & Siklus (Masa Aktif / Garansi)
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS product_type VARCHAR(24) NOT NULL DEFAULT 'FISIK'
    CHECK (product_type IN ('FISIK', 'SALDO_DIGITAL')),
  ADD COLUMN IF NOT EXISTS lifecycle_type VARCHAR(16) NOT NULL DEFAULT 'NONE'
    CHECK (lifecycle_type IN ('NONE', 'EXPIRY', 'WARRANTY')),
  ADD COLUMN IF NOT EXISTS description TEXT;

-- Sinkronkan metadata kategori lama berdasarkan kode/nama kanonik
UPDATE public.categories
SET product_type = 'SALDO_DIGITAL',
    lifecycle_type = 'NONE'
WHERE UPPER(TRIM(code)) = 'SLD'
   OR LOWER(TRIM(name)) LIKE '%saldo digital%';

UPDATE public.categories
SET product_type = 'FISIK',
    lifecycle_type = 'EXPIRY'
WHERE (UPPER(TRIM(code)) IN ('PRD', 'VCR')
   OR LOWER(TRIM(name)) LIKE '%perdana%'
   OR LOWER(TRIM(name)) LIKE '%voucher%')
  AND product_type <> 'SALDO_DIGITAL';

UPDATE public.categories
SET product_type = 'FISIK',
    lifecycle_type = 'WARRANTY'
WHERE (UPPER(TRIM(code)) = 'AKS'
   OR LOWER(TRIM(name)) LIKE '%aksesoris%')
  AND product_type <> 'SALDO_DIGITAL';

-- Normalisasi kategori Voucher Fisik -> Voucher Data jika VCR ada
UPDATE public.categories
SET name = 'Voucher Data'
WHERE UPPER(TRIM(code)) = 'VCR'
  AND LOWER(TRIM(name)) = 'voucher fisik'
  AND NOT EXISTS (
    SELECT 1 FROM public.categories c2
    WHERE c2.tenant_id = categories.tenant_id
      AND c2.id <> categories.id
      AND LOWER(TRIM(c2.name)) = 'voucher data'
  );

-- Gabungkan & bersihkan kategori duplikat berdasarkan nama yang sama per tenant
DO $$
DECLARE
  v_group RECORD;
  v_dup RECORD;
BEGIN
  FOR v_group IN
    SELECT tenant_id, LOWER(TRIM(name)) AS norm_name,
           (ARRAY_AGG(id ORDER BY created_at ASC, id ASC))[1] AS keep_id
    FROM public.categories
    GROUP BY tenant_id, LOWER(TRIM(name))
    HAVING COUNT(*) > 1
  LOOP
    FOR v_dup IN
      SELECT id FROM public.categories
      WHERE tenant_id = v_group.tenant_id
        AND LOWER(TRIM(name)) = v_group.norm_name
        AND id <> v_group.keep_id
    LOOP
      UPDATE public.products
      SET category_id = v_group.keep_id
      WHERE tenant_id = v_group.tenant_id
        AND category_id = v_dup.id;

      DELETE FROM public.categories
      WHERE id = v_dup.id AND tenant_id = v_group.tenant_id;
    END LOOP;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_tenant_norm_name
  ON public.categories (tenant_id, LOWER(TRIM(name)));

-- Aktifkan hak tulis RLS untuk public.categories bagi akun yang memiliki akses modul Master
DROP POLICY IF EXISTS "categories_insert_policy" ON public.categories;
CREATE POLICY "categories_insert_policy"
  ON public.categories FOR INSERT
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

DROP POLICY IF EXISTS "categories_update_policy" ON public.categories;
CREATE POLICY "categories_update_policy"
  ON public.categories FOR UPDATE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

DROP POLICY IF EXISTS "categories_delete_policy" ON public.categories;
CREATE POLICY "categories_delete_policy"
  ON public.categories FOR DELETE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.categories TO authenticated;

-- 2. Hubungkan Produk Saldo Digital & Item Penjualan POS ke Akun Deposit
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS deposit_account_id UUID REFERENCES public.deposit_accounts(id) ON DELETE SET NULL;

ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS deposit_account_id UUID REFERENCES public.deposit_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deposit_account_name VARCHAR(150);

-- 3. RPC Upsert & Hapus Kategori Produk Custom (dengan penjagaan anti-duplikasi)
CREATE OR REPLACE FUNCTION public.emura_upsert_product_category(
  p_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT '',
  p_name TEXT DEFAULT '',
  p_product_type TEXT DEFAULT 'FISIK',
  p_lifecycle_type TEXT DEFAULT 'NONE',
  p_is_active BOOLEAN DEFAULT TRUE,
  p_description TEXT DEFAULT NULL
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
    RAISE EXCEPTION 'Kategori dengan kode "%" atau nama "%" sudah ada. Gunakan kategori yang sudah tersedia untuk mencegah duplikasi.', v_code, v_name;
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE public.categories
    SET code = v_code,
        name = v_name,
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
      tenant_id, code, name, product_type, lifecycle_type, is_active, description, created_by
    ) VALUES (
      v_tenant_id, v_code, v_name, v_type, v_life, COALESCE(p_is_active, TRUE),
      NULLIF(TRIM(COALESCE(p_description, '')), ''), v_actor_id
    ) RETURNING id INTO v_result_id;
  END IF;

  RETURN v_result_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_delete_product_category(p_category_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_used_count INTEGER := 0;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('master') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menghapus kategori produk.';
  END IF;

  SELECT COUNT(*) INTO v_used_count
  FROM public.products
  WHERE tenant_id = v_tenant_id AND category_id = p_category_id;

  IF v_used_count > 0 THEN
    RAISE EXCEPTION 'Kategori masih digunakan oleh % produk di katalog. Ubah kategori produk terlebih dahulu sebelum menghapus.', v_used_count;
  END IF;

  DELETE FROM public.categories
  WHERE id = p_category_id AND tenant_id = v_tenant_id;

  RETURN TRUE;
END;
$$;

-- 4. Upgrade emura_post_pos_sale:
--    - Barang FISIK memotong STOK TOKO
--    - Barang SALDO_DIGITAL memotong saldo Akun Deposit sesuai Harga Modal (purchase_price * qty)
--    - Mendukung nota campuran Fisik + Saldo Digital sekaligus dalam 1 transaksi atomik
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
  v_dep RECORD;
  v_dep_usage JSONB := '{}'::jsonb;
  v_dep_rec RECORD;
  v_dep_names TEXT := '';
  v_product_id UUID;
  v_dep_id UUID;
  v_dep_name VARCHAR(150);
  v_qty NUMERIC(18,3);
  v_disc_unit NUMERIC(18,2);
  v_net_unit NUMERIC(18,2);
  v_line_total NUMERIC(18,2);
  v_line_modal NUMERIC(18,2);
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

  -- Tahap 1: Validasi seluruh item (Fisik = Stok Toko, Saldo Digital = Akun Deposit)
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty item harus lebih dari 0.'; END IF;

    SELECT * INTO v_prod FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF v_prod.item_id IS NULL THEN RAISE EXCEPTION 'Produk tidak ditemukan atau nonaktif.'; END IF;

    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_qty, 2);
    v_line_modal := ROUND(v_prod.purchase_price * v_qty, 2);

    IF v_prod.product_type = 'FISIK' THEN
      IF v_prod.stock_toko < v_qty THEN
        RAISE EXCEPTION 'Stok Toko % tidak mencukupi (Stok Toko %, Gudang %, diminta %).',
          v_prod.item_name, v_prod.stock_toko, v_prod.stock_gudang, v_qty;
      END IF;
      v_phys_cogs := v_phys_cogs + v_line_modal;
    ELSE
      v_dep_id := COALESCE(NULLIF(TRIM(v_item ->> 'deposit_account_id'), '')::UUID, v_prod.deposit_account_id);
      IF v_dep_id IS NULL THEN
        SELECT id INTO v_dep_id
        FROM public.deposit_accounts
        WHERE tenant_id = v_tenant_id AND is_active = TRUE
        ORDER BY created_at ASC LIMIT 1;
      END IF;
      IF v_dep_id IS NULL THEN
        RAISE EXCEPTION 'Produk Saldo Digital % membutuhkan Akun Deposit aktif. Silakan tambah Akun Deposit terlebih dahulu.', v_prod.item_name;
      END IF;

      v_dep_usage := jsonb_set(
        v_dep_usage,
        ARRAY[v_dep_id::TEXT],
        to_jsonb(COALESCE((v_dep_usage ->> v_dep_id::TEXT)::NUMERIC, 0) + v_line_modal)
      );
      v_dig_cogs := v_dig_cogs + v_line_modal;
    END IF;
  END LOOP;

  -- Kunci & validasi kecukupan saldo per Akun Deposit
  FOR v_dep_rec IN
    SELECT key::UUID AS dep_id, value::NUMERIC AS needed_modal
    FROM jsonb_each_text(v_dep_usage)
  LOOP
    SELECT * INTO v_dep FROM public.deposit_accounts
    WHERE id = v_dep_rec.dep_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF v_dep.id IS NULL THEN
      RAISE EXCEPTION 'Akun Deposit sumber untuk transaksi digital tidak ditemukan atau nonaktif.';
    END IF;
    IF v_dep.current_balance < v_dep_rec.needed_modal THEN
      RAISE EXCEPTION 'Saldo Deposit % tidak mencukupi (tersedia Rp %, dibutuhkan modal Rp %).',
        v_dep.account_name, v_dep.current_balance, v_dep_rec.needed_modal;
    END IF;
    v_dep_names := CASE
      WHEN v_dep_names = '' THEN v_dep.account_name
      ELSE v_dep_names || ', ' || v_dep.account_name
    END;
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

  -- Tahap 2: Simpan item & potong stok toko / saldo deposit
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    v_net_unit := GREATEST(0, v_prod.selling_price - v_disc_unit);
    v_line_total := ROUND(v_net_unit * v_qty, 2);
    v_line_modal := ROUND(v_prod.purchase_price * v_qty, 2);

    v_dep_id := NULL;
    v_dep_name := NULL;
    IF v_prod.product_type = 'SALDO_DIGITAL' THEN
      v_dep_id := COALESCE(NULLIF(TRIM(v_item ->> 'deposit_account_id'), '')::UUID, v_prod.deposit_account_id);
      IF v_dep_id IS NULL THEN
        SELECT id INTO v_dep_id FROM public.deposit_accounts
        WHERE tenant_id = v_tenant_id AND is_active = TRUE ORDER BY created_at ASC LIMIT 1;
      END IF;
      SELECT account_name INTO v_dep_name FROM public.deposit_accounts WHERE id = v_dep_id AND tenant_id = v_tenant_id;
    END IF;

    INSERT INTO public.sale_items (
      tenant_id, sale_id, product_id, sku, item_name, product_type,
      deposit_account_id, deposit_account_name, qty, unit_price, purchase_price, line_total
    ) VALUES (
      v_tenant_id, v_sale_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.product_type,
      v_dep_id, v_dep_name, v_qty, v_net_unit, v_prod.purchase_price, v_line_total
    );

    IF v_prod.product_type = 'FISIK' THEN
      UPDATE public.products
      SET stock_toko = GREATEST(0, stock_toko - v_qty),
          stock_qty = stock_gudang + GREATEST(0, stock_toko - v_qty),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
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
    IF v_dig_cogs > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || COALESCE(NULLIF(v_dep_names, ''), 'Digital') || ')', 0, v_dig_cogs);
    END IF;
  END IF;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

-- 5. Upgrade emura_post_deposit_topup: hormati Ceklist Hak Akses modul pembelian/akuntansi & catat biaya admin
DROP FUNCTION IF EXISTS public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT);
CREATE OR REPLACE FUNCTION public.emura_post_deposit_topup(
  p_deposit_account_id UUID,
  p_cash_account_id UUID,
  p_nominal NUMERIC,
  p_admin_fee NUMERIC,
  p_notes TEXT,
  p_entry_date DATE DEFAULT CURRENT_DATE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_store_id UUID;
  v_dep RECORD;
  v_cash RECORD;
  v_nominal NUMERIC(18,2) := GREATEST(0, COALESCE(p_nominal, 0));
  v_admin NUMERIC(18,2) := GREATEST(0, COALESCE(p_admin_fee, 0));
  v_total_out NUMERIC(18,2) := ROUND(v_nominal + v_admin, 2);
  v_entry_date DATE := COALESCE(p_entry_date, CURRENT_DATE);
  v_topup_no VARCHAR(48);
  v_topup_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk melakukan pembelian / top up Saldo Deposit.';
  END IF;
  IF v_nominal <= 0 THEN RAISE EXCEPTION 'Nominal pembelian saldo deposit harus lebih dari 0.'; END IF;

  SELECT * INTO v_dep FROM public.deposit_accounts WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_dep.id IS NULL OR v_cash.id IS NULL THEN RAISE EXCEPTION 'Akun deposit atau rekening KAS tidak ditemukan.'; END IF;
  IF v_cash.current_balance < v_total_out THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk pembelian saldo + biaya admin bank.', v_cash.name;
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
    VALUES (v_tenant_id, v_store_id, 'ADM-' || v_topup_no, 'ADMIN_BANK', v_entry_date,
      'Biaya Admin Beli Saldo ' || v_dep.account_name || ' (' || v_topup_no || ')', v_cash.id, v_admin, v_actor_id);
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_entry_date, 'DEPOSIT_TOPUP', v_topup_id, v_topup_no,
    'Pembelian Saldo Deposit ' || v_dep.account_name || ' (' || v_dep.provider_name || ')', v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl_code := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_dep.account_name || ')', v_nominal, 0);
  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Bank Pembelian Saldo Deposit', v_admin, 0);
  END IF;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_total_out);

  RETURN TRUE;
END;
$$;

-- 6. Upgrade emura_restore_full_backup untuk memulihkan Kategori Produk Custom & link Akun Deposit Produk Digital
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

  -- Restore Kategori Produk Custom jika ada di backup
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
          tenant_id, code, name, product_type, lifecycle_type, is_active, description, created_by
        ) VALUES (
          v_tenant_id,
          v_cat_code,
          v_cat_name,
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
    v_cat_code := UPPER(COALESCE(NULLIF(TRIM(v_rec ->> 'categoryCode'), ''), 'UMUM'));
    v_cat_name := COALESCE(NULLIF(TRIM(v_rec ->> 'categoryName'), ''), 'Umum');

    SELECT id INTO v_cat_id FROM public.categories
    WHERE tenant_id = v_tenant_id
      AND (UPPER(TRIM(code)) = v_cat_code OR LOWER(TRIM(name)) = LOWER(v_cat_name))
    LIMIT 1;

    IF v_cat_id IS NULL THEN
      INSERT INTO public.categories (tenant_id, code, name, product_type, lifecycle_type, created_by)
      VALUES (
        v_tenant_id,
        v_cat_code,
        v_cat_name,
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
      tenant_id, store_id, sku, barcode, item_name, product_type, category_id, deposit_account_id,
      brand_id, supplier_id, uom_id, purchase_price, selling_price, stock_gudang, stock_toko, stock_qty,
      minimum_stock, rack_location, expiry_date, warranty_months, is_active, updated_by
    ) VALUES (
      v_tenant_id, v_store_id,
      COALESCE(v_rec ->> 'sku', 'SKU-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 6)),
      v_rec ->> 'barcode',
      COALESCE(v_rec ->> 'name', 'Produk'),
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

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pengaturan', 'RESTORE_JSON_BACKUP', 'tenant_backup', v_tenant_id::TEXT,
    'Memulihkan kategori custom, master data, dan saldo dari file backup JSON lokal');

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_upsert_product_category(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_delete_product_category(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_restore_full_backup(JSONB) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.emura_upsert_product_category(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_delete_product_category(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB, UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_restore_full_backup(JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
