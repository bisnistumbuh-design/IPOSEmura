-- =============================================================================
-- EMURA APP — Migrasi 0018:
-- 1. Modul Daftar Penjualan ('penjualan') pada RBAC emura_user_has_module
-- 2. Izin Hapus Transaksi Penjualan dari Menu Penjualan untuk ADMIN, OWNER, MASTER
--    (dengan Rollback Atomik penuh ke Stok Toko, Deposit, KAS, Piutang, Poin,
--     Voucher Reward, Jurnal GL, Laba/Rugi, Neraca & Buku Kas)
-- 3. Pembaruan emura_get_schema_version() ke versi '0018'
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Probe versi skema terbaru ('0018')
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
    'version', '0018',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

-- 2. Perbarui Helper RBAC Modul agar mendukung modul 'penjualan' (semua kecuali GUDANG)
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
  -- Penegakan keras: Laporan Kekurangan Kasir tidak boleh diakses oleh KASIR maupun GUDANG
  IF p_module = 'kekurangan_kasir' AND v_role IN ('KASIR', 'GUDANG') THEN
    RETURN FALSE;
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
    WHEN 'penjualan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pembelian' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'master' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'akuntansi' THEN v_role IN ('MASTER', 'OWNER', 'KEUANGAN')
    WHEN 'laporan' THEN TRUE
    WHEN 'rekap_harian' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'kekurangan_kasir' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
    WHEN 'pelanggan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pengaturan' THEN v_role IN ('MASTER', 'OWNER')
    ELSE FALSE
  END;

  RETURN v_default;
END;
$$;

-- 3. Perbarui emura_delete_pos_sales agar ADMIN, OWNER, & MASTER dapat menghapus nota
--    dari menu Daftar Penjualan dengan rollback integrasi penuh ke semua laporan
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

  -- 3b. Kembalikan Saldo Deposit Digital (fallback product.deposit_account_id & selisih opening-closing)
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

  -- 3c. Kurangi Saldo Rekening KAS sesuai rekening masuknya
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

NOTIFY pgrst, 'reload schema';
