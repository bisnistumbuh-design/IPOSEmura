-- =============================================================================
-- EMURA APP — Migrasi 0019:
-- 1. Hotfix RPC emura_post_expense: perbaikan error
--    'record "v_cat" is not assigned yet' saat input Setoran Modal (+),
--    Prive (-), Beban Operasional, atau Beban Admin Bank
-- 2. Tabel & RPC Atomik Transfer Antar Saldo Digital (public.deposit_transfers
--    & public.emura_post_deposit_transfer), misal Seabank (25) -> Shopeepay
-- 3. Integrasi ke HAPUS TRANSAKSI v2 (emura_reset_transactions_only_v2) &
--    Reset Total (emura_master_reset_all) serta emura_get_schema_version ('0019')
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Probe versi skema terbaru ('0019')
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
    'version', '0019',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'expense_vcat_fixed', TRUE,
    'deposit_transfer_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete',
      'expense_modal_vcat_fixed',
      'deposit_to_deposit_transfer'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

-- 2. Hotfix RPC emura_post_expense (hapus ketergantungan RECORD v_cat yang belum terisi)
DROP FUNCTION IF EXISTS public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE);
DROP FUNCTION IF EXISTS public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID);

CREATE OR REPLACE FUNCTION public.emura_post_expense(
  p_entry_type TEXT,
  p_description TEXT,
  p_cash_account_id UUID,
  p_amount NUMERIC,
  p_entry_date DATE,
  p_custom_category_id UUID DEFAULT NULL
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
  v_cash RECORD;
  v_cat_id UUID := NULL;
  v_cat_name VARCHAR(120) := NULL;
  v_cat_acc_code VARCHAR(16) := NULL;
  v_type VARCHAR(24) := UPPER(TRIM(COALESCE(p_entry_type, 'OPERASIONAL')));
  v_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_entry_date DATE := COALESCE(p_entry_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_clean_desc TEXT := TRIM(COALESCE(p_description, ''));
  v_exp_code VARCHAR(48);
  v_exp_id UUID;
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
  v_gl_code VARCHAR(16);
  v_gl_name VARCHAR(200);
  v_type_label TEXT;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak untuk mencatat biaya/modal.';
  END IF;
  IF v_type NOT IN ('OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL', 'CUSTOM') THEN
    RAISE EXCEPTION 'Jenis transaksi biaya/modal tidak valid.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal transaksi harus lebih dari Rp0.';
  END IF;
  IF LENGTH(v_clean_desc) = 0 THEN
    RAISE EXCEPTION 'Keterangan transaksi wajib diisi.';
  END IF;
  IF p_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Rekening KAS wajib dipilih.';
  END IF;

  SELECT *
  INTO v_cash
  FROM public.cash_accounts
  WHERE id = p_cash_account_id
    AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rekening KAS tidak ditemukan.';
  END IF;

  IF v_type <> 'MODAL' AND ROUND(COALESCE(v_cash.current_balance, 0), 2) < v_amount THEN
    RAISE EXCEPTION 'Saldo Rekening KAS % tidak mencukupi.', v_cash.name;
  END IF;

  IF v_type = 'CUSTOM' THEN
    IF p_custom_category_id IS NULL THEN
      RAISE EXCEPTION 'Pilih kategori biaya custom terlebih dahulu.';
    END IF;
    SELECT id, name, account_code
    INTO v_cat_id, v_cat_name, v_cat_acc_code
    FROM public.custom_expense_categories
    WHERE id = p_custom_category_id
      AND tenant_id = v_tenant_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Kategori biaya custom tidak ditemukan.';
    END IF;
  END IF;

  v_store_id := v_cash.store_id;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id
    FROM public.stores
    WHERE tenant_id = v_tenant_id
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;

  IF v_type = 'MODAL' THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_amount, 2)
    WHERE id = v_cash.id AND tenant_id = v_tenant_id;
  ELSE
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) - v_amount, 2)
    WHERE id = v_cash.id AND tenant_id = v_tenant_id;
  END IF;

  v_exp_code := (
    CASE v_type
      WHEN 'MODAL' THEN 'MDL-'
      WHEN 'PRIVE' THEN 'PRV-'
      WHEN 'CUSTOM' THEN 'BYC-'
      WHEN 'ADMIN_BANK' THEN 'ADM-'
      ELSE 'BOP-'
    END
  ) || TO_CHAR(v_entry_date, 'YYYYMMDD') || '-'
    || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  v_type_label := CASE v_type
    WHEN 'MODAL' THEN 'Setoran Modal'
    WHEN 'PRIVE' THEN 'Prive Pemilik'
    WHEN 'ADMIN_BANK' THEN 'Beban Admin Bank'
    WHEN 'CUSTOM' THEN COALESCE(v_cat_name, 'Biaya Custom')
    ELSE 'Beban Operasional'
  END;

  INSERT INTO public.expenses (
    tenant_id,
    store_id,
    expense_code,
    entry_type,
    custom_category_id,
    custom_category_name,
    account_code,
    entry_date,
    description,
    cash_account_id,
    amount,
    created_by
  ) VALUES (
    v_tenant_id,
    v_store_id,
    v_exp_code,
    v_type,
    v_cat_id,
    v_cat_name,
    CASE WHEN v_type = 'CUSTOM' THEN COALESCE(v_cat_acc_code, '6109') ELSE NULL END,
    v_entry_date,
    v_clean_desc,
    v_cash.id,
    v_amount,
    v_actor_id
  ) RETURNING id INTO v_exp_id;

  INSERT INTO public.journal_entries (
    tenant_id,
    store_id,
    entry_date,
    reference_type,
    reference_id,
    reference_number,
    description,
    created_by
  ) VALUES (
    v_tenant_id,
    v_store_id,
    v_entry_date,
    CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END,
    v_exp_id,
    v_exp_code,
    v_type_label || ': ' || v_clean_desc || ' (' || v_cash.name || ')',
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  v_cash_gl := CASE v_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  IF v_type = 'MODAL' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, v_amount, 0),
      (v_tenant_id, v_journal_id, '3101', 'Modal Pemilik (' || v_clean_desc || ')', 0, v_amount);
  ELSE
    v_gl_code := CASE v_type
      WHEN 'PRIVE' THEN '3201'
      WHEN 'ADMIN_BANK' THEN '6105'
      WHEN 'CUSTOM' THEN COALESCE(v_cat_acc_code, '6109')
      ELSE '6101'
    END;
    v_gl_name := CASE v_type
      WHEN 'PRIVE' THEN 'Prive Pemilik (' || v_clean_desc || ')'
      WHEN 'ADMIN_BANK' THEN 'Beban Admin Bank (' || v_clean_desc || ')'
      WHEN 'CUSTOM' THEN COALESCE(v_cat_name, 'Biaya Custom') || ' (' || v_clean_desc || ')'
      ELSE 'Beban Operasional (' || v_clean_desc || ')'
    END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, v_gl_code, v_gl_name, v_amount, 0),
      (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, 0, v_amount);
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id,
    v_actor_id,
    'Akuntansi',
    'RECORD_' || v_type,
    'expenses',
    v_exp_id::TEXT,
    v_exp_code || ' · ' || v_type_label || ': ' || v_clean_desc
      || ' via ' || v_cash.name || ' Rp ' || v_amount
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID) TO authenticated;

-- 3. Tabel Transfer Antar Saldo Digital (misal Seabank (25) -> Shopeepay)
CREATE TABLE IF NOT EXISTS public.deposit_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  transfer_number VARCHAR(48) NOT NULL,
  transfer_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE,
  from_deposit_account_id UUID NOT NULL REFERENCES public.deposit_accounts(id) ON DELETE RESTRICT,
  from_deposit_name VARCHAR(150) NOT NULL,
  to_deposit_account_id UUID NOT NULL REFERENCES public.deposit_accounts(id) ON DELETE RESTRICT,
  to_deposit_name VARCHAR(150) NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  admin_fee NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (admin_fee >= 0),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT deposit_transfers_diff_accounts CHECK (from_deposit_account_id <> to_deposit_account_id)
);

CREATE INDEX IF NOT EXISTS idx_deposit_transfers_tenant_date
  ON public.deposit_transfers(tenant_id, transfer_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_deposit_transfers_tenant_ref
  ON public.deposit_transfers(tenant_id, transfer_number);

ALTER TABLE public.deposit_transfers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deposit_transfers_select_policy" ON public.deposit_transfers;
CREATE POLICY "deposit_transfers_select_policy" ON public.deposit_transfers
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_user_has_module('pembelian')
      OR public.emura_user_has_module('akuntansi')
      OR public.emura_user_has_module('laporan')
    )
  );

GRANT SELECT ON public.deposit_transfers TO authenticated;

-- 4. RPC Atomik Transfer Antar Saldo Digital + Double-Entry GL
CREATE OR REPLACE FUNCTION public.emura_post_deposit_transfer(
  p_from_deposit_account_id UUID,
  p_to_deposit_account_id UUID,
  p_amount NUMERIC,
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
  v_store_id UUID;
  v_from RECORD;
  v_to RECORD;
  v_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_admin NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_admin_fee, 0)), 2);
  v_total_out NUMERIC(18,2);
  v_entry_date DATE := COALESCE(p_entry_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_from_label TEXT;
  v_to_label TEXT;
  v_from_before NUMERIC(18,2);
  v_from_after NUMERIC(18,2);
  v_to_before NUMERIC(18,2);
  v_to_after NUMERIC(18,2);
  v_trf_no VARCHAR(48);
  v_trf_id UUID;
  v_journal_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin melakukan transfer antar saldo digital.';
  END IF;
  IF p_from_deposit_account_id IS NULL OR p_to_deposit_account_id IS NULL THEN
    RAISE EXCEPTION 'Akun saldo digital sumber dan tujuan wajib dipilih.';
  END IF;
  IF p_from_deposit_account_id = p_to_deposit_account_id THEN
    RAISE EXCEPTION 'Akun saldo digital sumber dan tujuan tidak boleh sama.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal transfer saldo digital harus lebih dari Rp0.';
  END IF;

  v_total_out := ROUND(v_amount + v_admin, 2);

  -- Kunci kedua akun deposit secara terurut berdasarkan UUID untuk mencegah deadlock
  PERFORM 1
  FROM public.deposit_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (p_from_deposit_account_id, p_to_deposit_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT *
  INTO v_from
  FROM public.deposit_accounts
  WHERE id = p_from_deposit_account_id AND tenant_id = v_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Akun saldo digital sumber tidak ditemukan.';
  END IF;

  SELECT *
  INTO v_to
  FROM public.deposit_accounts
  WHERE id = p_to_deposit_account_id AND tenant_id = v_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Akun saldo digital tujuan tidak ditemukan.';
  END IF;

  v_from_label := CASE
    WHEN TRIM(COALESCE(v_from.provider_name, '')) <> ''
      AND TRIM(v_from.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_from.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_from.provider_name)
    WHEN TRIM(COALESCE(v_from.account_name, '')) <> ''
      AND TRIM(v_from.account_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_from.account_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_from.account_name)
    ELSE COALESCE(NULLIF(TRIM(v_from.provider_name), ''), v_from.code)
  END;

  v_to_label := CASE
    WHEN TRIM(COALESCE(v_to.provider_name, '')) <> ''
      AND TRIM(v_to.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_to.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_to.provider_name)
    WHEN TRIM(COALESCE(v_to.account_name, '')) <> ''
      AND TRIM(v_to.account_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_to.account_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_to.account_name)
    ELSE COALESCE(NULLIF(TRIM(v_to.provider_name), ''), v_to.code)
  END;

  v_from_before := ROUND(COALESCE(v_from.current_balance, 0), 2);
  v_to_before := ROUND(COALESCE(v_to.current_balance, 0), 2);

  IF v_from_before < v_total_out THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi (tersedia Rp %, dibutuhkan Rp %).',
      v_from_label, v_from_before, v_total_out;
  END IF;

  v_from_after := ROUND(v_from_before - v_total_out, 2);
  v_to_after := ROUND(v_to_before + v_amount, 2);

  v_store_id := COALESCE(v_from.store_id, v_to.store_id);
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id
    FROM public.stores
    WHERE tenant_id = v_tenant_id
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;

  UPDATE public.deposit_accounts
  SET current_balance = v_from_after
  WHERE id = v_from.id AND tenant_id = v_tenant_id;

  UPDATE public.deposit_accounts
  SET current_balance = v_to_after
  WHERE id = v_to.id AND tenant_id = v_tenant_id;

  v_trf_no := 'DTR-' || TO_CHAR(v_entry_date, 'YYYYMMDD')
    || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));

  INSERT INTO public.deposit_transfers (
    tenant_id,
    store_id,
    transfer_number,
    transfer_date,
    from_deposit_account_id,
    from_deposit_name,
    to_deposit_account_id,
    to_deposit_name,
    amount,
    admin_fee,
    notes,
    created_by
  ) VALUES (
    v_tenant_id,
    v_store_id,
    v_trf_no,
    v_entry_date,
    v_from.id,
    v_from_label,
    v_to.id,
    v_to_label,
    v_amount,
    v_admin,
    v_clean_notes,
    v_actor_id
  ) RETURNING id INTO v_trf_id;

  INSERT INTO public.journal_entries (
    tenant_id,
    store_id,
    entry_date,
    reference_type,
    reference_id,
    reference_number,
    description,
    created_by
  ) VALUES (
    v_tenant_id,
    v_store_id,
    v_entry_date,
    'DEPOSIT_TRANSFER',
    v_trf_id,
    v_trf_no,
    'Transfer Saldo Digital: ' || v_from_label || ' -> ' || v_to_label
      || COALESCE(' (' || v_clean_notes || ')', ''),
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_to_label || ')', v_amount, 0);

  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (
        v_tenant_id,
        v_journal_id,
        '6105',
        'Beban Admin Transfer Saldo Digital (' || v_from_label || ' -> ' || v_to_label || ')',
        v_admin,
        0
      );
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_from_label || ')', 0, v_total_out);

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, before_data, after_data
  ) VALUES (
    v_tenant_id,
    v_actor_id,
    'Akuntansi',
    'DEPOSIT_TRANSFER',
    'deposit_transfers',
    v_trf_id::TEXT,
    v_trf_no || ' · ' || v_from_label || ' -> ' || v_to_label
      || ' Rp ' || v_amount || CASE WHEN v_admin > 0 THEN ' (Admin Rp ' || v_admin || ')' ELSE '' END,
    jsonb_build_object(
      'from_deposit', v_from_label,
      'from_balance', v_from_before,
      'to_deposit', v_to_label,
      'to_balance', v_to_before
    ),
    jsonb_build_object(
      'from_deposit', v_from_label,
      'from_balance', v_from_after,
      'to_deposit', v_to_label,
      'to_balance', v_to_after,
      'amount', v_amount,
      'admin_fee', v_admin
    )
  );

  RETURN jsonb_build_object(
    'transfer_id', v_trf_id,
    'transfer_number', v_trf_no,
    'from_deposit_name', v_from_label,
    'to_deposit_name', v_to_label,
    'from_balance_after', v_from_after,
    'to_balance_after', v_to_after
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_deposit_transfer(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_deposit_transfer(UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated;

-- 5. Perbarui HAPUS TRANSAKSI v2 agar turut me-rollback deposit_transfers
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
  v_deleted_deposit_transfers INTEGER := 0;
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

  PERFORM 1 FROM public.cash_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.deposit_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.sales WHERE tenant_id = v_tenant_id FOR UPDATE;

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

  -- 5a. Akumulasi delta netto Rekening KAS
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

  -- 5b. Akumulasi delta netto Saldo Digital (POS + Topup + Transfer Antar Saldo Digital)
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

  -- 5c. Akumulasi delta netto Stok Gudang & Stok Toko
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

  -- 5d. Rollback Poin Pelanggan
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
    v_tenant_id,
    v_actor_id,
    'Pengaturan',
    'RESET_TRANSACTIONS_V2',
    'tenant_transactions',
    v_tenant_id::TEXT,
    'Reset transaksi v2 (0019): ' || v_deleted_sales || ' nota POS, ' || v_deleted_topups
      || ' top up & ' || v_deleted_deposit_transfers || ' transfer saldo digital dihapus; delta Deposit='
      || v_deposit_net_delta || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0019',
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

-- 6. Perbarui emura_master_reset_all agar turut membersihkan deposit_transfers sebelum deposit_accounts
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
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan data dari 0.';
  END IF;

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
  DELETE FROM public.deposit_transfers WHERE tenant_id = v_tenant_id;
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
  VALUES (
    v_tenant_id,
    v_actor_id,
    'Master Data',
    'RESET_ALL_FROM_ZERO',
    'tenant_master',
    v_tenant_id::TEXT,
    'Menghapus seluruh transaksi, transfer saldo digital, stok opname, rekap harian, master data, jenis produk custom, dan kode promo dari 0'
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

NOTIFY pgrst, 'reload schema';
