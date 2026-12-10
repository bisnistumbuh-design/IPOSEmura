-- =============================================================================
-- EMURA APP — Migrasi 0017:
-- 1. Penjaga Versi Skema & Pemblokiran Reset Versi Lama (emura_get_schema_version)
-- 2. RPC Baru HAPUS TRANSAKSI Berversi (emura_reset_transactions_only_v2) + JSONB Ringkasan
-- 3. Penguatan Rollback Saldo Digital (fallback product.deposit_account_id & selisih awal-akhir)
--    pada emura_reset_transactions_only_v2 dan emura_delete_pos_sales
-- 4. RPC Koreksi Saldo Akun Deposit Beraudit (emura_adjust_deposit_balance) untuk pemulihan saldo
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Probe versi skema agar aplikasi dapat memblokir reset transaksi bila SQL 0017 belum terpasang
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
    'version', '0017',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

-- 2. RPC Koreksi Saldo Akun Deposit Beraudit (MASTER, OWNER, KEUANGAN)
CREATE OR REPLACE FUNCTION public.emura_adjust_deposit_balance(
  p_deposit_account_id UUID,
  p_new_balance NUMERIC,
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
  v_dep RECORD;
  v_before NUMERIC(18,2);
  v_after NUMERIC(18,2);
  v_delta NUMERIC(18,2);
  v_clean_reason TEXT := TRIM(COALESCE(p_reason, ''));
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER, OWNER, atau KEUANGAN yang dapat melakukan koreksi saldo deposit.';
  END IF;
  IF p_deposit_account_id IS NULL THEN
    RAISE EXCEPTION 'Akun deposit wajib dipilih.';
  END IF;
  IF p_new_balance IS NULL OR p_new_balance < 0 THEN
    RAISE EXCEPTION 'Saldo baru akun deposit tidak boleh negatif.';
  END IF;
  IF LENGTH(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'Alasan koreksi saldo wajib diisi (minimal 3 karakter).';
  END IF;

  SELECT *
  INTO v_dep
  FROM public.deposit_accounts
  WHERE id = p_deposit_account_id
    AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Akun deposit tidak ditemukan.';
  END IF;

  v_before := ROUND(COALESCE(v_dep.current_balance, 0), 2);
  v_after := ROUND(p_new_balance, 2);
  v_delta := ROUND(v_after - v_before, 2);

  UPDATE public.deposit_accounts
  SET current_balance = v_after
  WHERE id = p_deposit_account_id
    AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id,
    actor_id,
    module_code,
    action,
    entity_name,
    entity_id,
    reason,
    before_data,
    after_data
  ) VALUES (
    v_tenant_id,
    v_actor_id,
    'Master Data',
    'ADJUST_DEPOSIT_BALANCE',
    'deposit_accounts',
    p_deposit_account_id::TEXT,
    'Koreksi Saldo ' || COALESCE(v_dep.provider_name, v_dep.code)
      || ' (' || v_before || ' -> ' || v_after || ', selisih '
      || CASE WHEN v_delta >= 0 THEN '+' ELSE '' END || v_delta || '): ' || v_clean_reason,
    jsonb_build_object(
      'code', v_dep.code,
      'provider_name', v_dep.provider_name,
      'balance', v_before
    ),
    jsonb_build_object(
      'code', v_dep.code,
      'provider_name', v_dep.provider_name,
      'balance', v_after,
      'delta', v_delta
    )
  );

  RETURN jsonb_build_object(
    'id', p_deposit_account_id,
    'code', v_dep.code,
    'provider_name', v_dep.provider_name,
    'before_balance', v_before,
    'after_balance', v_after,
    'delta', v_delta
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_adjust_deposit_balance(UUID, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_adjust_deposit_balance(UUID, NUMERIC, TEXT) TO authenticated;

-- 3. Perkuat Rollback Saldo Deposit pada Hapus Nota POS Khusus ADMIN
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

-- 4. RPC HAPUS TRANSAKSI Versi 2 (JSONB Terstruktur + Lock Akun + Hardened Deposit Rollback)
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
  v_deleted_sales INTEGER := 0;
  v_deleted_topups INTEGER := 0;
  v_cash_accounts_updated INTEGER := 0;
  v_cash_net_delta NUMERIC(18,2) := 0;
  v_deposit_accounts_updated INTEGER := 0;
  v_deposit_net_delta NUMERIC(18,2) := 0;
  v_products_updated INTEGER := 0;
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

  -- Kunci akun keuangan dan transaksi tenant agar rollback konsisten
  PERFORM 1 FROM public.cash_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.deposit_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.sales WHERE tenant_id = v_tenant_id FOR UPDATE;

  SELECT COUNT(*) INTO v_deleted_sales FROM public.sales WHERE tenant_id = v_tenant_id;
  SELECT COUNT(*) INTO v_deleted_topups FROM public.deposit_topups WHERE tenant_id = v_tenant_id;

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

  -- 4a. Akumulasi delta netto Rekening KAS (Total Saldo KAS Konsolidasi kembali ke saldo awal)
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

  -- 4b. Akumulasi delta netto Saldo Digital (fallback product.deposit_account_id & selisih awal-akhir)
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
      JOIN public.sales s
        ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr
        ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND (
          si.product_type = 'SALDO_DIGITAL'
          OR pr.product_type = 'SALDO_DIGITAL'
          OR si.sku = 'DEP-DIRECT'
        )
      UNION ALL
      SELECT dt.deposit_account_id AS dep_id,
             -GREATEST(0, COALESCE(dt.nominal, 0)) AS delta_amt
      FROM public.deposit_topups dt
      WHERE dt.tenant_id = v_tenant_id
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

  -- 4c. Akumulasi delta netto Stok Gudang & Stok Toko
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
      UNION ALL
      SELECT sai.product_id,
             CASE WHEN sai.location = 'GUDANG' THEN -sai.diff_qty ELSE 0 END AS delta_gudang,
             CASE WHEN sai.location = 'TOKO' THEN -sai.diff_qty ELSE 0 END AS delta_toko
      FROM public.stock_adjustment_items sai
      WHERE sai.tenant_id = v_tenant_id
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

  -- 4d. Rollback Poin Pelanggan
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

  -- 4e. Hapus seluruh data transaksi & rekap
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

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id,
    v_actor_id,
    'Pengaturan',
    'RESET_TRANSACTIONS_V2',
    'tenant_transactions',
    v_tenant_id::TEXT,
    'Reset transaksi v2 (0017): ' || v_deleted_sales || ' nota POS & ' || v_deleted_topups
      || ' top up dihapus; delta Deposit=' || v_deposit_net_delta
      || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0017',
    'deleted_sales', v_deleted_sales,
    'deleted_topups', v_deleted_topups,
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

-- 5. Tingkatkan fungsi lama emura_reset_transactions_only() agar mendelegasikan ke v2
CREATE OR REPLACE FUNCTION public.emura_reset_transactions_only()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  PERFORM public.emura_reset_transactions_only_v2();
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_reset_transactions_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_reset_transactions_only() TO authenticated;

NOTIFY pgrst, 'reload schema';
