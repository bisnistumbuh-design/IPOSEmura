-- EMURA APP — Migrasi 0006: Transaksi Kasir POS, Detail Item Terjual, Laporan Kasir, & Reset Master Data
-- Aman dijalankan ulang (idempoten) pada Supabase SQL Editor setelah 0005 atau EMURA_BOOTSTRAP_ONE_CLICK.sql.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS cashier_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS cash_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qris_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transfer_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS receivable_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS change_due NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transfer_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  product_type VARCHAR(24) NOT NULL CHECK (product_type IN ('FISIK', 'SALDO_DIGITAL')),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(18,2) NOT NULL DEFAULT 0,
  purchase_price NUMERIC(18,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_sale ON public.sale_items(tenant_id, sale_id);
CREATE INDEX IF NOT EXISTS idx_sales_tenant_created_at ON public.sales(tenant_id, created_at DESC);

ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sale_items_select_policy" ON public.sale_items;
CREATE POLICY "sale_items_select_policy" ON public.sale_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
      OR EXISTS (
        SELECT 1
        FROM public.sales s
        WHERE s.id = sale_items.sale_id
          AND s.created_by = auth.uid()
      )
    )
  );

GRANT SELECT ON public.sale_items TO authenticated;

-- RPC Transaksi Kasir POS Atomik (Verifikasi peran, pemotongan stok fisik, update kas/piutang/poin, audit)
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
  v_safe_transfer_acc UUID := NULL;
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
  IF jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'Maksimal 100 baris item per nota transaksi.';
  END IF;

  SELECT store_id, full_name INTO v_store_id, v_cashier_name
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = p_customer_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF v_customer.id IS NULL THEN
      RAISE EXCEPTION 'Data pelanggan tidak ditemukan.';
    END IF;
  END IF;

  IF COALESCE(p_is_unpaid, FALSE) THEN
    IF v_customer.id IS NULL OR v_customer.code = 'UMUM' THEN
      RAISE EXCEPTION 'Mode Belum Dibayar (Piutang) wajib memilih pelanggan terdaftar selain UMUM.';
    END IF;
  END IF;

  -- Validasi item dan hitung subtotal dari harga master di database
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));

    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty item harus lebih dari 0.';
    END IF;

    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE
    FOR UPDATE;

    IF v_prod.item_id IS NULL THEN
      RAISE EXCEPTION 'Produk % tidak ditemukan atau nonaktif.', v_product_id;
    END IF;

    IF v_prod.product_type = 'FISIK' AND v_prod.stock_qty < v_qty THEN
      RAISE EXCEPTION 'Stok % tidak mencukupi (tersedia %, diminta %).', v_prod.item_name, v_prod.stock_qty, v_qty;
    END IF;

    v_net_unit := GREATEST(0, v_prod.selling_price - v_disc_unit);
    v_line_total := ROUND(v_net_unit * v_qty, 2);
    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_qty, 2);
    v_cogs_total := v_cogs_total + ROUND(v_prod.purchase_price * v_qty, 2);
  END LOOP;

  v_grand_total := GREATEST(0, ROUND(v_subtotal - v_discount_total, 2));

  IF COALESCE(p_is_unpaid, FALSE) THEN
    v_cash_alloc := 0;
    v_qris_alloc := 0;
    v_transfer_alloc := 0;
    v_receivable := v_grand_total;
    v_payment_status := 'BELUM_DIBAYAR';
  ELSE
    v_paid_total := v_cash_alloc + v_qris_alloc + v_transfer_alloc;
    IF v_paid_total + 0.01 < v_grand_total THEN
      RAISE EXCEPTION 'Nominal pembayaran kurang dari total tagihan nota.';
    END IF;
    v_receivable := 0;
    v_payment_status := 'LUNAS';
  END IF;

  IF p_transfer_account_id IS NOT NULL THEN
    SELECT id INTO v_safe_transfer_acc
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
  )
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));

    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id;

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
      SET stock_qty = GREATEST(0, stock_qty - v_qty),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
    END IF;
  END LOOP;

  -- Perbarui rekening KAS terkait
  IF v_cash_alloc > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_cash_alloc
    WHERE id = (
      SELECT id FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI' AND is_active = TRUE
      ORDER BY created_at LIMIT 1
    );
  END IF;

  IF v_qris_alloc > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_qris_alloc
    WHERE id = (
      SELECT id FROM public.cash_accounts
      WHERE tenant_id = v_tenant_id AND account_type = 'QRIS' AND is_active = TRUE
      ORDER BY created_at LIMIT 1
    );
  END IF;

  IF v_transfer_alloc > 0 AND v_safe_transfer_acc IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = current_balance + v_transfer_alloc
    WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id;
  END IF;

  -- Perbarui total bayar, piutang & poin pelanggan (poin hanya dari pembayaran lunas)
  IF v_customer.id IS NOT NULL THEN
    UPDATE public.customers
    SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc),
        receivable_balance = receivable_balance + v_receivable,
        points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000)
    WHERE id = v_customer.id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.journal_entries (
    tenant_id, store_id, reference_type, reference_id, description, created_by
  ) VALUES (
    v_tenant_id, v_store_id, 'POS_SALE', v_sale_id,
    'Penjualan POS ' || v_invoice_number || ' (' || v_payment_status || ')',
    v_actor_id
  );

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Kasir POS', 'CREATE_POS_SALE', 'sales', v_sale_id::TEXT,
    'Transaksi POS ' || v_invoice_number,
    jsonb_build_object('invoice_number', v_invoice_number, 'grand_total', v_grand_total, 'payment_status', v_payment_status)
  );

  RETURN jsonb_build_object(
    'sale_id', v_sale_id,
    'invoice_number', v_invoice_number,
    'grand_total', v_grand_total
  );
END;
$$;

-- RPC Hapus Master Data Keseluruhan (Hanya MASTER / OWNER) untuk entri ulang dari awal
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
    'Menghapus keseluruhan master data & riwayat transaksi untuk entri ulang dari awal'
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

NOTIFY pgrst, 'reload schema';
