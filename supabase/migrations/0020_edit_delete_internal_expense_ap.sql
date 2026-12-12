-- =============================================================================
-- EMURA APP — Migrasi 0020:
-- Fitur Edit & Hapus Terintegrasi Penuh (Otomatis Update Saldo KAS, Saldo Digital,
-- Stok Gudang/Toko, Utang Supplier AP, Jurnal GL, Buku Kas, Laba/Rugi & Neraca)
-- untuk:
--   1. Mutasi Internal (Antar Rekening KAS & Transfer Antar Saldo Digital)
--   2. Biaya & Modal (Biaya Operasional, Biaya Custom, Admin Bank, Prive, Modal)
--   3. Utang Supplier / Faktur Pembelian (Edit/Batal Pelunasan AP & Edit/Hapus Faktur)
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Aman dijalankan ulang (idempoten).

-- 1. Probe versi skema terbaru ('0020')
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
    'version', '0020',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'expense_vcat_fixed', TRUE,
    'deposit_transfer_ready', TRUE,
    'edit_delete_accounting_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete',
      'expense_modal_vcat_fixed',
      'deposit_to_deposit_transfer',
      'edit_delete_internal_transfer',
      'edit_delete_deposit_transfer',
      'edit_delete_expense_modal',
      'edit_delete_supplier_ap_and_purchase'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

-- 2. Upgrade emura_post_internal_transfer (mendukung p_entry_date opsional & akses modul akuntansi)
DROP FUNCTION IF EXISTS public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT, DATE);

CREATE OR REPLACE FUNCTION public.emura_post_internal_transfer(
  p_from_cash_account_id UUID,
  p_to_cash_account_id UUID,
  p_amount NUMERIC,
  p_notes TEXT DEFAULT NULL,
  p_entry_date DATE DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_from RECORD;
  v_to RECORD;
  v_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_entry_date DATE := COALESCE(p_entry_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_ref_id UUID := gen_random_uuid();
  v_ref_no VARCHAR(48);
  v_journal_id UUID;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin melakukan mutasi kas.';
  END IF;
  IF p_from_cash_account_id IS NULL OR p_to_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Rekening sumber dan tujuan wajib dipilih.';
  END IF;
  IF p_from_cash_account_id = p_to_cash_account_id THEN
    RAISE EXCEPTION 'Rekening sumber dan tujuan tidak boleh sama.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal mutasi harus lebih dari Rp0.';
  END IF;

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (p_from_cash_account_id, p_to_cash_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_from FROM public.cash_accounts WHERE id = p_from_cash_account_id AND tenant_id = v_tenant_id;
  SELECT * INTO v_to FROM public.cash_accounts WHERE id = p_to_cash_account_id AND tenant_id = v_tenant_id;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RAISE EXCEPTION 'Rekening KAS tidak ditemukan.';
  END IF;
  IF ROUND(COALESCE(v_from.current_balance, 0), 2) < v_amount THEN
    RAISE EXCEPTION 'Saldo % tidak mencukupi untuk mutasi.', v_from.name;
  END IF;

  UPDATE public.cash_accounts SET current_balance = ROUND(current_balance - v_amount, 2) WHERE id = v_from.id;
  UPDATE public.cash_accounts SET current_balance = ROUND(current_balance + v_amount, 2) WHERE id = v_to.id;

  v_ref_no := 'TRF-' || TO_CHAR(v_entry_date, 'YYYYMMDD') || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));
  INSERT INTO public.journal_entries (
    tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
  ) VALUES (
    v_tenant_id, v_from.store_id, v_entry_date, 'INTERNAL_TRANSFER', v_ref_id, v_ref_no,
    'Mutasi Internal: ' || v_from.name || ' -> ' || v_to.name || COALESCE(' (' || v_clean_notes || ')', ''),
    v_actor_id
  ) RETURNING id INTO v_journal_id;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, CASE v_to.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_to.name, v_amount, 0),
    (v_tenant_id, v_journal_id, CASE v_from.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_from.name, 0, v_amount);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'INTERNAL_TRANSFER', 'journal_entries', v_journal_id::TEXT,
    v_ref_no || ' · Mutasi ' || v_from.name || ' -> ' || v_to.name || ' Rp ' || v_amount);

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT, DATE) TO authenticated;

-- 3. Edit & Hapus Mutasi Internal Antar Rekening KAS
CREATE OR REPLACE FUNCTION public.emura_update_internal_transfer(
  p_journal_id UUID,
  p_from_cash_account_id UUID,
  p_to_cash_account_id UUID,
  p_amount NUMERIC,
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
  v_je RECORD;
  v_old_from_name TEXT;
  v_old_to_name TEXT;
  v_old_amount NUMERIC(18,2) := 0;
  v_old_from_id UUID;
  v_old_to_id UUID;
  v_new_from RECORD;
  v_new_to RECORD;
  v_new_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_entry_date DATE;
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit mutasi kas.';
  END IF;
  IF p_from_cash_account_id IS NULL OR p_to_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Rekening sumber dan tujuan wajib dipilih.';
  END IF;
  IF p_from_cash_account_id = p_to_cash_account_id THEN
    RAISE EXCEPTION 'Rekening sumber dan rekening tujuan tidak boleh sama.';
  END IF;
  IF v_new_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal mutasi harus lebih dari Rp0.';
  END IF;

  SELECT * INTO v_je
  FROM public.journal_entries
  WHERE id = p_journal_id
    AND tenant_id = v_tenant_id
    AND reference_type = 'INTERNAL_TRANSFER'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan mutasi internal KAS tidak ditemukan.';
  END IF;

  SELECT account_name, COALESCE(credit, 0)
  INTO v_old_from_name, v_old_amount
  FROM public.journal_lines
  WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id AND credit > 0
  ORDER BY created_at ASC LIMIT 1;

  SELECT account_name
  INTO v_old_to_name
  FROM public.journal_lines
  WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id AND debit > 0
  ORDER BY created_at ASC LIMIT 1;

  IF v_old_amount <= 0 THEN
    SELECT COALESCE(debit, 0) INTO v_old_amount
    FROM public.journal_lines
    WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id AND debit > 0
    LIMIT 1;
  END IF;
  v_old_amount := ROUND(COALESCE(v_old_amount, 0), 2);

  IF v_old_from_name IS NOT NULL THEN
    SELECT id INTO v_old_from_id
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND LOWER(TRIM(name)) = LOWER(TRIM(v_old_from_name))
    LIMIT 1;
  END IF;
  IF v_old_to_name IS NOT NULL THEN
    SELECT id INTO v_old_to_id
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND LOWER(TRIM(name)) = LOWER(TRIM(v_old_to_name))
    LIMIT 1;
  END IF;

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_old_from_id, v_old_to_id, p_from_cash_account_id, p_to_cash_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_new_from FROM public.cash_accounts WHERE id = p_from_cash_account_id AND tenant_id = v_tenant_id;
  SELECT * INTO v_new_to FROM public.cash_accounts WHERE id = p_to_cash_account_id AND tenant_id = v_tenant_id;
  IF v_new_from.id IS NULL OR v_new_to.id IS NULL THEN
    RAISE EXCEPTION 'Rekening KAS baru tidak ditemukan.';
  END IF;

  -- Validasi saldo akhir tidak negatif
  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, c.name AS acc_name, c.current_balance
    FROM (
      VALUES
        (v_old_from_id, v_old_amount),
        (v_old_to_id, -v_old_amount),
        (v_new_from.id, -v_new_amount),
        (v_new_to.id, v_new_amount)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts c ON c.id = d.acc_id AND c.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, c.name, c.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembaruan mutasi ini.',
        v_rec.acc_name, v_rec.current_balance;
    END IF;
  END LOOP;

  -- Terapkan delta neto
  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_old_from_id, v_old_amount),
        (v_old_to_id, -v_old_amount),
        (v_new_from.id, -v_new_amount),
        (v_new_to.id, v_new_amount)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  v_entry_date := COALESCE(p_entry_date, v_je.entry_date);

  UPDATE public.journal_entries
  SET entry_date = v_entry_date,
      description = 'Mutasi Internal: ' || v_new_from.name || ' -> ' || v_new_to.name || COALESCE(' (' || v_clean_notes || ')', '')
  WHERE id = v_je.id AND tenant_id = v_tenant_id;

  DELETE FROM public.journal_lines WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_je.id, CASE v_new_to.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_new_to.name, v_new_amount, 0),
    (v_tenant_id, v_je.id, CASE v_new_from.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_new_from.name, 0, v_new_amount);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'UPDATE_INTERNAL_TRANSFER', 'journal_entries', v_je.id::TEXT,
    'Edit mutasi ' || COALESCE(v_je.reference_number, '') || ': ' || v_new_from.name || ' -> ' || v_new_to.name || ' Rp ' || v_new_amount);

  RETURN jsonb_build_object('journal_id', v_je.id, 'reference_number', v_je.reference_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_delete_internal_transfer(
  p_journal_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_je RECORD;
  v_from_name TEXT;
  v_to_name TEXT;
  v_amount NUMERIC(18,2) := 0;
  v_from_acc RECORD;
  v_to_acc RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin menghapus mutasi kas.';
  END IF;

  SELECT * INTO v_je
  FROM public.journal_entries
  WHERE id = p_journal_id
    AND tenant_id = v_tenant_id
    AND reference_type = 'INTERNAL_TRANSFER'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan mutasi internal KAS tidak ditemukan.';
  END IF;

  SELECT account_name, COALESCE(credit, 0)
  INTO v_from_name, v_amount
  FROM public.journal_lines
  WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id AND credit > 0
  ORDER BY created_at ASC LIMIT 1;

  SELECT account_name
  INTO v_to_name
  FROM public.journal_lines
  WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id AND debit > 0
  ORDER BY created_at ASC LIMIT 1;

  v_amount := ROUND(COALESCE(v_amount, 0), 2);

  IF v_from_name IS NOT NULL THEN
    SELECT * INTO v_from_acc
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND LOWER(TRIM(name)) = LOWER(TRIM(v_from_name))
    FOR UPDATE;
  END IF;
  IF v_to_name IS NOT NULL THEN
    SELECT * INTO v_to_acc
    FROM public.cash_accounts
    WHERE tenant_id = v_tenant_id AND LOWER(TRIM(name)) = LOWER(TRIM(v_to_name))
    FOR UPDATE;
  END IF;

  IF v_to_acc.id IS NOT NULL AND v_amount > 0 AND ROUND(COALESCE(v_to_acc.current_balance, 0), 2) < v_amount THEN
    RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk membatalkan mutasi masuk Rp %.',
      v_to_acc.name, v_to_acc.current_balance, v_amount;
  END IF;

  IF v_from_acc.id IS NOT NULL AND v_amount > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_amount, 2)
    WHERE id = v_from_acc.id AND tenant_id = v_tenant_id;
  END IF;
  IF v_to_acc.id IS NOT NULL AND v_amount > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(GREATEST(0, COALESCE(current_balance, 0) - v_amount), 2)
    WHERE id = v_to_acc.id AND tenant_id = v_tenant_id;
  END IF;

  DELETE FROM public.journal_lines WHERE journal_entry_id = v_je.id AND tenant_id = v_tenant_id;
  DELETE FROM public.journal_entries WHERE id = v_je.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'DELETE_INTERNAL_TRANSFER', 'journal_entries', v_je.id::TEXT,
    'Hapus mutasi internal ' || COALESCE(v_je.reference_number, '') || ' Rp ' || v_amount);

  RETURN jsonb_build_object('deleted', TRUE, 'reference_number', v_je.reference_number);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_update_internal_transfer(UUID, UUID, UUID, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_internal_transfer(UUID, UUID, UUID, NUMERIC, TEXT, DATE) TO authenticated;
REVOKE ALL ON FUNCTION public.emura_delete_internal_transfer(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_internal_transfer(UUID) TO authenticated;

-- 4. Edit & Hapus Transfer Antar Saldo Digital
CREATE OR REPLACE FUNCTION public.emura_update_deposit_transfer(
  p_transfer_id UUID,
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
  v_trf RECORD;
  v_from RECORD;
  v_to RECORD;
  v_old_amount NUMERIC(18,2);
  v_old_total_out NUMERIC(18,2);
  v_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_admin NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_admin_fee, 0)), 2);
  v_total_out NUMERIC(18,2);
  v_entry_date DATE;
  v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_from_label TEXT;
  v_to_label TEXT;
  v_journal_id UUID;
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit transfer antar saldo digital.';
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

  SELECT * INTO v_trf
  FROM public.deposit_transfers
  WHERE id = p_transfer_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data transfer antar saldo digital tidak ditemukan.';
  END IF;

  v_old_amount := ROUND(COALESCE(v_trf.amount, 0), 2);
  v_old_total_out := ROUND(v_old_amount + COALESCE(v_trf.admin_fee, 0), 2);

  PERFORM 1
  FROM public.deposit_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_trf.from_deposit_account_id, v_trf.to_deposit_account_id, p_from_deposit_account_id, p_to_deposit_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_from FROM public.deposit_accounts WHERE id = p_from_deposit_account_id AND tenant_id = v_tenant_id;
  SELECT * INTO v_to FROM public.deposit_accounts WHERE id = p_to_deposit_account_id AND tenant_id = v_tenant_id;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RAISE EXCEPTION 'Akun saldo digital sumber atau tujuan tidak ditemukan.';
  END IF;

  FOR v_rec IN
    SELECT d.dep_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, da.provider_name, da.account_name, da.current_balance
    FROM (
      VALUES
        (v_trf.from_deposit_account_id, v_old_total_out),
        (v_trf.to_deposit_account_id, -v_old_amount),
        (v_from.id, -v_total_out),
        (v_to.id, v_amount)
    ) AS d(dep_id, delta_amt)
    JOIN public.deposit_accounts da ON da.id = d.dep_id AND da.tenant_id = v_tenant_id
    WHERE d.dep_id IS NOT NULL
    GROUP BY d.dep_id, da.provider_name, da.account_name, da.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembaruan transfer ini.',
        COALESCE(NULLIF(TRIM(v_rec.provider_name), ''), v_rec.account_name), v_rec.current_balance;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.dep_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_trf.from_deposit_account_id, v_old_total_out),
        (v_trf.to_deposit_account_id, -v_old_amount),
        (v_from.id, -v_total_out),
        (v_to.id, v_amount)
    ) AS d(dep_id, delta_amt)
    WHERE d.dep_id IS NOT NULL
    GROUP BY d.dep_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.dep_id AND tenant_id = v_tenant_id;
  END LOOP;

  v_from_label := CASE
    WHEN TRIM(COALESCE(v_from.provider_name, '')) <> '' AND TRIM(v_from.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_from.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_from.provider_name)
    ELSE COALESCE(NULLIF(TRIM(v_from.account_name), ''), v_from.code)
  END;

  v_to_label := CASE
    WHEN TRIM(COALESCE(v_to.provider_name, '')) <> '' AND TRIM(v_to.provider_name) !~ '^[0-9]+$'
      AND LOWER(TRIM(v_to.provider_name)) NOT IN ('0', '-', 'none', 'null', 'n/a')
      THEN TRIM(v_to.provider_name)
    ELSE COALESCE(NULLIF(TRIM(v_to.account_name), ''), v_to.code)
  END;

  v_entry_date := COALESCE(p_entry_date, v_trf.transfer_date);

  UPDATE public.deposit_transfers
  SET transfer_date = v_entry_date,
      from_deposit_account_id = v_from.id,
      from_deposit_name = v_from_label,
      to_deposit_account_id = v_to.id,
      to_deposit_name = v_to_label,
      amount = v_amount,
      admin_fee = v_admin,
      notes = v_clean_notes
  WHERE id = v_trf.id AND tenant_id = v_tenant_id;

  SELECT id INTO v_journal_id
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_type = 'DEPOSIT_TRANSFER'
    AND reference_id = v_trf.id
  LIMIT 1;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = v_entry_date,
        description = 'Transfer Saldo Digital: ' || v_from_label || ' -> ' || v_to_label || COALESCE(' (' || v_clean_notes || ')', '')
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;

    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_trf.store_id, v_entry_date, 'DEPOSIT_TRANSFER', v_trf.id, v_trf.transfer_number,
      'Transfer Saldo Digital: ' || v_from_label || ' -> ' || v_to_label || COALESCE(' (' || v_clean_notes || ')', ''),
      v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_to_label || ')', v_amount, 0);

  IF v_admin > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Transfer Saldo Digital (' || v_from_label || ' -> ' || v_to_label || ')', v_admin, 0);
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_from_label || ')', 0, v_total_out);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'UPDATE_DEPOSIT_TRANSFER', 'deposit_transfers', v_trf.id::TEXT,
    'Edit transfer saldo digital ' || v_trf.transfer_number || ': ' || v_from_label || ' -> ' || v_to_label || ' Rp ' || v_amount);

  RETURN jsonb_build_object('transfer_id', v_trf.id, 'transfer_number', v_trf.transfer_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_delete_deposit_transfer(
  p_transfer_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_trf RECORD;
  v_from RECORD;
  v_to RECORD;
  v_amount NUMERIC(18,2);
  v_total_out NUMERIC(18,2);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin menghapus transfer antar saldo digital.';
  END IF;

  SELECT * INTO v_trf
  FROM public.deposit_transfers
  WHERE id = p_transfer_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data transfer antar saldo digital tidak ditemukan.';
  END IF;

  v_amount := ROUND(COALESCE(v_trf.amount, 0), 2);
  v_total_out := ROUND(v_amount + COALESCE(v_trf.admin_fee, 0), 2);

  PERFORM 1
  FROM public.deposit_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_trf.from_deposit_account_id, v_trf.to_deposit_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_from FROM public.deposit_accounts WHERE id = v_trf.from_deposit_account_id AND tenant_id = v_tenant_id;
  SELECT * INTO v_to FROM public.deposit_accounts WHERE id = v_trf.to_deposit_account_id AND tenant_id = v_tenant_id;

  IF v_to.id IS NOT NULL AND ROUND(COALESCE(v_to.current_balance, 0), 2) < v_amount THEN
    RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk membatalkan transfer masuk Rp %.',
      v_trf.to_deposit_name, v_to.current_balance, v_amount;
  END IF;

  IF v_from.id IS NOT NULL THEN
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_total_out, 2)
    WHERE id = v_from.id AND tenant_id = v_tenant_id;
  END IF;

  IF v_to.id IS NOT NULL THEN
    UPDATE public.deposit_accounts
    SET current_balance = ROUND(GREATEST(0, COALESCE(current_balance, 0) - v_amount), 2)
    WHERE id = v_to.id AND tenant_id = v_tenant_id;
  END IF;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'DEPOSIT_TRANSFER' AND reference_id = v_trf.id
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'DEPOSIT_TRANSFER' AND reference_id = v_trf.id;

  DELETE FROM public.deposit_transfers WHERE id = v_trf.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'DELETE_DEPOSIT_TRANSFER', 'deposit_transfers', v_trf.id::TEXT,
    'Hapus transfer saldo digital ' || v_trf.transfer_number || ' Rp ' || v_amount);

  RETURN jsonb_build_object('deleted', TRUE, 'transfer_number', v_trf.transfer_number);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_update_deposit_transfer(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_deposit_transfer(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated;
REVOKE ALL ON FUNCTION public.emura_delete_deposit_transfer(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_deposit_transfer(UUID) TO authenticated;

-- 5. Edit & Hapus Biaya & Modal (public.expenses + journal_entries/lines)
CREATE OR REPLACE FUNCTION public.emura_update_expense(
  p_expense_id UUID,
  p_entry_type TEXT,
  p_description TEXT,
  p_cash_account_id UUID,
  p_amount NUMERIC,
  p_entry_date DATE,
  p_custom_category_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_exp RECORD;
  v_new_cash RECORD;
  v_cat_id UUID := NULL;
  v_cat_name VARCHAR(120) := NULL;
  v_cat_acc_code VARCHAR(16) := NULL;
  v_type VARCHAR(24) := UPPER(TRIM(COALESCE(p_entry_type, 'OPERASIONAL')));
  v_new_amount NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_amount, 0)), 2);
  v_old_amount NUMERIC(18,2);
  v_entry_date DATE;
  v_clean_desc TEXT := TRIM(COALESCE(p_description, ''));
  v_type_label TEXT;
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
  v_gl_code VARCHAR(16);
  v_gl_name VARCHAR(200);
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak untuk mengedit biaya/modal.';
  END IF;
  IF v_type NOT IN ('OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL', 'CUSTOM') THEN
    RAISE EXCEPTION 'Jenis transaksi biaya/modal tidak valid.';
  END IF;
  IF v_new_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal transaksi harus lebih dari Rp0.';
  END IF;
  IF LENGTH(v_clean_desc) = 0 THEN
    RAISE EXCEPTION 'Keterangan transaksi wajib diisi.';
  END IF;
  IF p_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Rekening KAS wajib dipilih.';
  END IF;

  SELECT * INTO v_exp
  FROM public.expenses
  WHERE id = p_expense_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan biaya / modal tidak ditemukan.';
  END IF;

  IF v_exp.expense_code LIKE 'ADM-DEP-%'
     OR EXISTS (
       SELECT 1 FROM public.deposit_topups dt
       WHERE dt.tenant_id = v_tenant_id AND v_exp.expense_code = 'ADM-' || dt.topup_number
     )
  THEN
    RAISE EXCEPTION 'Biaya admin top up deposit (%) terhubung otomatis ke Top Up Deposit dan tidak dapat diubah terpisah.', v_exp.expense_code;
  END IF;

  IF v_type = 'CUSTOM' THEN
    IF p_custom_category_id IS NULL THEN
      RAISE EXCEPTION 'Pilih kategori biaya custom terlebih dahulu.';
    END IF;
    SELECT id, name, account_code
    INTO v_cat_id, v_cat_name, v_cat_acc_code
    FROM public.custom_expense_categories
    WHERE id = p_custom_category_id AND tenant_id = v_tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Kategori biaya custom tidak ditemukan.';
    END IF;
  END IF;

  v_old_amount := ROUND(COALESCE(v_exp.amount, 0), 2);
  v_entry_date := COALESCE(p_entry_date, v_exp.entry_date);

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND id IN (v_exp.cash_account_id, p_cash_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_new_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rekening KAS tidak ditemukan.';
  END IF;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, ca.name AS acc_name, ca.current_balance
    FROM (
      VALUES
        (v_exp.cash_account_id, CASE WHEN v_exp.entry_type = 'MODAL' THEN -v_old_amount ELSE v_old_amount END),
        (v_new_cash.id, CASE WHEN v_type = 'MODAL' THEN v_new_amount ELSE -v_new_amount END)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts ca ON ca.id = d.acc_id AND ca.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, ca.name, ca.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembaruan transaksi kas ini.',
        v_rec.acc_name, v_rec.current_balance;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_exp.cash_account_id, CASE WHEN v_exp.entry_type = 'MODAL' THEN -v_old_amount ELSE v_old_amount END),
        (v_new_cash.id, CASE WHEN v_type = 'MODAL' THEN v_new_amount ELSE -v_new_amount END)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  v_type_label := CASE v_type
    WHEN 'MODAL' THEN 'Setoran Modal'
    WHEN 'PRIVE' THEN 'Prive Pemilik'
    WHEN 'ADMIN_BANK' THEN 'Beban Admin Bank'
    WHEN 'CUSTOM' THEN COALESCE(v_cat_name, 'Biaya Custom')
    ELSE 'Beban Operasional'
  END;

  UPDATE public.expenses
  SET entry_type = v_type,
      custom_category_id = v_cat_id,
      custom_category_name = v_cat_name,
      account_code = CASE WHEN v_type = 'CUSTOM' THEN COALESCE(v_cat_acc_code, '6109') ELSE NULL END,
      entry_date = v_entry_date,
      description = v_clean_desc,
      cash_account_id = v_new_cash.id,
      amount = v_new_amount
  WHERE id = v_exp.id AND tenant_id = v_tenant_id;

  SELECT id INTO v_journal_id
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_id = v_exp.id
    AND reference_type IN ('EXPENSE', 'CAPITAL')
  LIMIT 1;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = v_entry_date,
        reference_type = CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END,
        description = v_type_label || ': ' || v_clean_desc || ' (' || v_new_cash.name || ')'
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;
    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_exp.store_id, v_entry_date,
      CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END,
      v_exp.id, v_exp.expense_code,
      v_type_label || ': ' || v_clean_desc || ' (' || v_new_cash.name || ')',
      v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

  v_cash_gl := CASE v_new_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  IF v_type = 'MODAL' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES
      (v_tenant_id, v_journal_id, v_cash_gl, v_new_cash.name, v_new_amount, 0),
      (v_tenant_id, v_journal_id, '3101', 'Modal Pemilik (' || v_clean_desc || ')', 0, v_new_amount);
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
      (v_tenant_id, v_journal_id, v_gl_code, v_gl_name, v_new_amount, 0),
      (v_tenant_id, v_journal_id, v_cash_gl, v_new_cash.name, 0, v_new_amount);
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'UPDATE_' || v_type, 'expenses', v_exp.id::TEXT,
    'Edit ' || v_exp.expense_code || ' · ' || v_type_label || ': ' || v_clean_desc || ' Rp ' || v_new_amount);

  RETURN jsonb_build_object('expense_id', v_exp.id, 'expense_code', v_exp.expense_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_delete_expense(
  p_expense_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_exp RECORD;
  v_cash RECORD;
  v_amount NUMERIC(18,2);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT public.emura_user_has_module('akuntansi') THEN
    RAISE EXCEPTION 'Akses ditolak untuk menghapus biaya/modal.';
  END IF;

  SELECT * INTO v_exp
  FROM public.expenses
  WHERE id = p_expense_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan biaya / modal tidak ditemukan.';
  END IF;

  IF v_exp.expense_code LIKE 'ADM-DEP-%'
     OR EXISTS (
       SELECT 1 FROM public.deposit_topups dt
       WHERE dt.tenant_id = v_tenant_id AND v_exp.expense_code = 'ADM-' || dt.topup_number
     )
  THEN
    RAISE EXCEPTION 'Biaya admin top up deposit (%) terhubung otomatis ke Top Up Deposit dan tidak dapat dihapus terpisah.', v_exp.expense_code;
  END IF;

  v_amount := ROUND(COALESCE(v_exp.amount, 0), 2);

  IF v_exp.cash_account_id IS NOT NULL THEN
    SELECT * INTO v_cash
    FROM public.cash_accounts
    WHERE id = v_exp.cash_account_id AND tenant_id = v_tenant_id
    FOR UPDATE;
  END IF;

  IF v_exp.entry_type = 'MODAL' THEN
    IF v_cash.id IS NOT NULL AND ROUND(COALESCE(v_cash.current_balance, 0), 2) < v_amount THEN
      RAISE EXCEPTION 'Saldo % (Rp %) lebih kecil dari setoran modal Rp % yang akan dihapus.',
        v_cash.name, v_cash.current_balance, v_amount;
    END IF;
    IF v_cash.id IS NOT NULL THEN
      UPDATE public.cash_accounts
      SET current_balance = ROUND(GREATEST(0, COALESCE(current_balance, 0) - v_amount), 2)
      WHERE id = v_cash.id AND tenant_id = v_tenant_id;
    END IF;
  ELSE
    IF v_cash.id IS NOT NULL THEN
      UPDATE public.cash_accounts
      SET current_balance = ROUND(COALESCE(current_balance, 0) + v_amount, 2)
      WHERE id = v_cash.id AND tenant_id = v_tenant_id;
    END IF;
  END IF;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id
        AND reference_id = v_exp.id
        AND reference_type IN ('EXPENSE', 'CAPITAL')
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_id = v_exp.id
    AND reference_type IN ('EXPENSE', 'CAPITAL');

  DELETE FROM public.expenses WHERE id = v_exp.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'DELETE_EXPENSE', 'expenses', v_exp.id::TEXT,
    'Hapus ' || v_exp.expense_code || ' (' || v_exp.entry_type || ') Rp ' || v_amount);

  RETURN jsonb_build_object('deleted', TRUE, 'expense_code', v_exp.expense_code);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_update_expense(UUID, TEXT, TEXT, UUID, NUMERIC, DATE, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_expense(UUID, TEXT, TEXT, UUID, NUMERIC, DATE, UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.emura_delete_expense(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_expense(UUID) TO authenticated;

-- 6. Edit & Batal Pelunasan Utang Supplier (AP_PAYMENT)
CREATE OR REPLACE FUNCTION public.emura_cancel_purchase_ap_payment(
  p_purchase_id UUID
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
  v_pur RECORD;
  v_paid NUMERIC(18,2);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (v_role IN ('MASTER', 'OWNER', 'KEUANGAN') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin membatalkan pelunasan utang supplier.';
  END IF;

  SELECT * INTO v_pur
  FROM public.purchases
  WHERE id = p_purchase_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktur pembelian supplier tidak ditemukan.';
  END IF;
  IF v_pur.payment_method <> 'KREDIT' OR v_pur.payment_status <> 'LUNAS' THEN
    RAISE EXCEPTION 'Hanya pelunasan faktur Kredit berstatus LUNAS yang dapat dibatalkan.';
  END IF;

  v_paid := ROUND(GREATEST(COALESCE(v_pur.paid_amount, 0), COALESCE(v_pur.grand_total, 0)), 2);

  IF v_pur.cash_account_id IS NOT NULL AND v_paid > 0 THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_paid, 2)
    WHERE id = v_pur.cash_account_id AND tenant_id = v_tenant_id;
  END IF;

  UPDATE public.purchases
  SET payment_status = 'BELUM_LUNAS',
      cash_account_id = NULL,
      paid_amount = 0,
      remaining_debt = grand_total
  WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'CANCEL_AP_PAYMENT', 'purchases', v_pur.id::TEXT,
    'Batalkan pelunasan utang ' || v_pur.invoice_number || ' Rp ' || v_paid);

  RETURN jsonb_build_object('purchase_id', v_pur.id, 'invoice_number', v_pur.invoice_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_update_purchase_ap_payment(
  p_purchase_id UUID,
  p_cash_account_id UUID,
  p_payment_date DATE DEFAULT NULL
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
  v_pur RECORD;
  v_new_cash RECORD;
  v_paid NUMERIC(18,2);
  v_journal_id UUID;
  v_pay_date DATE;
  v_cash_gl VARCHAR(16);
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (v_role IN ('MASTER', 'OWNER', 'KEUANGAN') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit pelunasan utang supplier.';
  END IF;
  IF p_cash_account_id IS NULL THEN
    RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.';
  END IF;

  SELECT * INTO v_pur
  FROM public.purchases
  WHERE id = p_purchase_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktur pembelian supplier tidak ditemukan.';
  END IF;
  IF v_pur.payment_method <> 'KREDIT' OR v_pur.payment_status <> 'LUNAS' THEN
    RAISE EXCEPTION 'Edit pelunasan hanya berlaku untuk faktur Kredit berstatus LUNAS.';
  END IF;

  v_paid := ROUND(GREATEST(COALESCE(v_pur.paid_amount, 0), COALESCE(v_pur.grand_total, 0)), 2);

  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND id IN (v_pur.cash_account_id, p_cash_account_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_new_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rekening KAS pembayaran tidak ditemukan.';
  END IF;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, ca.name AS acc_name, ca.current_balance
    FROM (
      VALUES
        (v_pur.cash_account_id, v_paid),
        (v_new_cash.id, -v_paid)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts ca ON ca.id = d.acc_id AND ca.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, ca.name, ca.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pelunasan Rp %.',
        v_rec.acc_name, v_rec.current_balance, v_paid;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_pur.cash_account_id, v_paid),
        (v_new_cash.id, -v_paid)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  UPDATE public.purchases
  SET cash_account_id = v_new_cash.id
  WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  SELECT id, entry_date INTO v_journal_id, v_pay_date
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id
  LIMIT 1;

  v_pay_date := COALESCE(p_payment_date, v_pay_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_cash_gl := CASE v_new_cash.account_type
    WHEN 'TUNAI' THEN '1101'
    WHEN 'QRIS' THEN '1104'
    WHEN 'EWALLET' THEN '1105'
    ELSE '1102'
  END;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = v_pay_date,
        description = 'Pelunasan Utang ' || v_pur.invoice_number || ' (' || v_pur.supplier_name || ') via ' || v_new_cash.name
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;
    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_pur.store_id, v_pay_date, 'AP_PAYMENT', v_pur.id, 'AP-' || v_pur.invoice_number,
      'Pelunasan Utang ' || v_pur.invoice_number || ' (' || v_pur.supplier_name || ') via ' || v_new_cash.name,
      v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
  VALUES
    (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_pur.supplier_name || ')', v_paid, 0),
    (v_tenant_id, v_journal_id, v_cash_gl, v_new_cash.name, 0, v_paid);

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Akuntansi', 'UPDATE_AP_PAYMENT', 'purchases', v_pur.id::TEXT,
    'Edit pelunasan utang ' || v_pur.invoice_number || ' ke ' || v_new_cash.name);

  RETURN jsonb_build_object('purchase_id', v_pur.id, 'invoice_number', v_pur.invoice_number);
END;
$$;

REVOKE ALL ON FUNCTION public.emura_cancel_purchase_ap_payment(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_cancel_purchase_ap_payment(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.emura_update_purchase_ap_payment(UUID, UUID, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_purchase_ap_payment(UUID, UUID, DATE) TO authenticated;

-- 7. Edit & Hapus Faktur Pembelian / Utang Supplier (Roll-back & Sinkronisasi Stok Gudang/Toko, KAS, AP & GL)
CREATE OR REPLACE FUNCTION public.emura_delete_purchase(
  p_purchase_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_pur RECORD;
  v_loc VARCHAR(16);
  v_rec RECORD;
  v_avail NUMERIC(18,3);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin menghapus faktur pembelian/utang.';
  END IF;

  SELECT * INTO v_pur
  FROM public.purchases
  WHERE id = p_purchase_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktur pembelian supplier tidak ditemukan.';
  END IF;

  v_loc := UPPER(COALESCE(v_pur.target_location, 'GUDANG'));

  FOR v_rec IN
    SELECT pi.product_id, ROUND(SUM(pi.qty), 3) AS total_qty, pr.item_name, pr.stock_gudang, pr.stock_toko
    FROM public.purchase_items pi
    JOIN public.products pr ON pr.item_id = pi.product_id AND pr.tenant_id = v_tenant_id
    WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id AND pr.product_type = 'FISIK'
    GROUP BY pi.product_id, pr.item_name, pr.stock_gudang, pr.stock_toko
    ORDER BY pi.product_id
    FOR UPDATE OF pr
  LOOP
    v_avail := CASE WHEN v_loc = 'TOKO' THEN COALESCE(v_rec.stock_toko, 0) ELSE COALESCE(v_rec.stock_gudang, 0) END;
    IF v_avail + 0.0005 < v_rec.total_qty THEN
      RAISE EXCEPTION 'Stok % di % hanya tersisa %, tidak mencukupi untuk menghapus pembelian % unit (sebagian stok sudah terjual/dimutasi).',
        v_rec.item_name, v_loc, v_avail, v_rec.total_qty;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT pi.product_id, ROUND(SUM(pi.qty), 3) AS total_qty
    FROM public.purchase_items pi
    WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id
    GROUP BY pi.product_id
  LOOP
    UPDATE public.products
    SET stock_gudang = CASE WHEN v_loc = 'GUDANG' THEN GREATEST(0, ROUND(stock_gudang - v_rec.total_qty, 3)) ELSE stock_gudang END,
        stock_toko = CASE WHEN v_loc = 'TOKO' THEN GREATEST(0, ROUND(stock_toko - v_rec.total_qty, 3)) ELSE stock_toko END,
        stock_qty = (CASE WHEN v_loc = 'GUDANG' THEN GREATEST(0, ROUND(stock_gudang - v_rec.total_qty, 3)) ELSE stock_gudang END)
          + (CASE WHEN v_loc = 'TOKO' THEN GREATEST(0, ROUND(stock_toko - v_rec.total_qty, 3)) ELSE stock_toko END),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id AND product_type = 'FISIK';
  END LOOP;

  IF COALESCE(v_pur.paid_amount, 0) > 0 AND v_pur.cash_account_id IS NOT NULL THEN
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_pur.paid_amount, 2)
    WHERE id = v_pur.cash_account_id AND tenant_id = v_tenant_id;
  END IF;

  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id
        AND reference_id = v_pur.id
        AND reference_type IN ('PURCHASE', 'AP_PAYMENT')
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id
    AND reference_id = v_pur.id
    AND reference_type IN ('PURCHASE', 'AP_PAYMENT');

  DELETE FROM public.purchase_items WHERE purchase_id = v_pur.id AND tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pembelian', 'DELETE_PURCHASE', 'purchases', v_pur.id::TEXT,
    'Hapus faktur ' || v_pur.invoice_number || ' (' || v_pur.supplier_name || ') Rp ' || v_pur.grand_total);

  RETURN jsonb_build_object('deleted', TRUE, 'invoice_number', v_pur.invoice_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_update_purchase(
  p_purchase_id UUID,
  p_supplier_id UUID,
  p_supplier_invoice_no TEXT,
  p_purchase_date DATE,
  p_payment_method TEXT,
  p_cash_account_id UUID,
  p_other_cost NUMERIC,
  p_notes TEXT,
  p_items JSONB,
  p_target_location TEXT DEFAULT 'GUDANG'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_pur RECORD;
  v_supplier RECORD;
  v_new_cash RECORD;
  v_item JSONB;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_unit_cost NUMERIC(18,2);
  v_line_total NUMERIC(18,2);
  v_expiry DATE;
  v_warranty_months INTEGER;
  v_warranty_until DATE;
  v_subtotal NUMERIC(18,2) := 0;
  v_other_cost NUMERIC(18,2) := ROUND(GREATEST(0, COALESCE(p_other_cost, 0)), 2);
  v_grand_total NUMERIC(18,2) := 0;
  v_payment_method VARCHAR(24) := UPPER(COALESCE(p_payment_method, 'KREDIT'));
  v_old_loc VARCHAR(16);
  v_new_loc VARCHAR(16) := UPPER(COALESCE(p_target_location, 'GUDANG'));
  v_payment_status VARCHAR(24);
  v_journal_id UUID;
  v_cash_gl VARCHAR(16);
  v_rec RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('pembelian') OR public.emura_user_has_module('akuntansi')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit faktur pembelian/utang.';
  END IF;
  IF v_new_loc NOT IN ('GUDANG', 'TOKO') THEN
    RAISE EXCEPTION 'Lokasi masuk pembelian harus GUDANG atau TOKO.';
  END IF;
  IF v_payment_method NOT IN ('KREDIT', 'TUNAI_KAS') THEN
    RAISE EXCEPTION 'Metode pembayaran pembelian tidak valid.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 item barang wajib dimasukkan.';
  END IF;

  SELECT * INTO v_pur
  FROM public.purchases
  WHERE id = p_purchase_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktur pembelian supplier tidak ditemukan.';
  END IF;
  v_old_loc := UPPER(COALESCE(v_pur.target_location, 'GUDANG'));

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = p_supplier_id AND tenant_id = v_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier tidak ditemukan.';
  END IF;

  -- Validasi item baru & hitung subtotal
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Produk fisik % tidak ditemukan.', v_product_id;
    END IF;
    v_subtotal := v_subtotal + ROUND(v_qty * v_unit_cost, 2);
  END LOOP;

  v_grand_total := ROUND(v_subtotal + v_other_cost, 2);
  IF v_grand_total <= 0 THEN
    RAISE EXCEPTION 'Grand total pembelian harus lebih dari Rp0.';
  END IF;

  -- Kunci semua produk terkait (item lama + item baru) terurut UUID
  PERFORM 1
  FROM public.products
  WHERE tenant_id = v_tenant_id
    AND item_id IN (
      SELECT product_id FROM public.purchase_items WHERE purchase_id = v_pur.id AND tenant_id = v_tenant_id
      UNION
      SELECT (x ->> 'product_id')::UUID FROM jsonb_array_elements(p_items) AS x
    )
  ORDER BY item_id
  FOR UPDATE;

  -- Validasi stok akhir Gudang & Toko >= 0
  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.g_delta), 3) AS net_g,
           ROUND(SUM(d.t_delta), 3) AS net_t,
           pr.item_name,
           pr.stock_gudang,
           pr.stock_toko
    FROM (
      SELECT pi.product_id,
             CASE WHEN v_old_loc = 'GUDANG' THEN -pi.qty ELSE 0 END AS g_delta,
             CASE WHEN v_old_loc = 'TOKO' THEN -pi.qty ELSE 0 END AS t_delta
      FROM public.purchase_items pi
      WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id
      UNION ALL
      SELECT (x ->> 'product_id')::UUID AS product_id,
             CASE WHEN v_new_loc = 'GUDANG' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS g_delta,
             CASE WHEN v_new_loc = 'TOKO' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS t_delta
      FROM jsonb_array_elements(p_items) AS x
    ) d
    JOIN public.products pr ON pr.item_id = d.product_id AND pr.tenant_id = v_tenant_id
    WHERE pr.product_type = 'FISIK'
    GROUP BY d.product_id, pr.item_name, pr.stock_gudang, pr.stock_toko
  LOOP
    IF COALESCE(v_rec.stock_gudang, 0) + v_rec.net_g < -0.0005 THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi untuk penyesuaian faktur ini (tersisa %).',
        v_rec.item_name, v_rec.stock_gudang;
    END IF;
    IF COALESCE(v_rec.stock_toko, 0) + v_rec.net_t < -0.0005 THEN
      RAISE EXCEPTION 'Stok Toko % tidak mencukupi untuk penyesuaian faktur ini (tersisa %).',
        v_rec.item_name, v_rec.stock_toko;
    END IF;
  END LOOP;

  -- Kunci & validasi rekening KAS terkait
  PERFORM 1
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id
    AND id IN (v_pur.cash_account_id, CASE WHEN v_payment_method = 'TUNAI_KAS' THEN p_cash_account_id ELSE NULL END)
  ORDER BY id
  FOR UPDATE;

  IF v_payment_method = 'TUNAI_KAS' THEN
    SELECT * INTO v_new_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.';
    END IF;
  END IF;

  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta, ca.name AS acc_name, ca.current_balance
    FROM (
      VALUES
        (v_pur.cash_account_id, ROUND(GREATEST(0, COALESCE(v_pur.paid_amount, 0)), 2)),
        (CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_new_cash.id ELSE NULL END, -v_grand_total)
    ) AS d(acc_id, delta_amt)
    JOIN public.cash_accounts ca ON ca.id = d.acc_id AND ca.tenant_id = v_tenant_id
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id, ca.name, ca.current_balance
  LOOP
    IF ROUND(COALESCE(v_rec.current_balance, 0) + v_rec.net_delta, 2) < 0 THEN
      RAISE EXCEPTION 'Saldo % (Rp %) tidak mencukupi untuk pembayaran Rp %.',
        v_rec.acc_name, v_rec.current_balance, v_grand_total;
    END IF;
  END LOOP;

  -- Terapkan delta KAS
  FOR v_rec IN
    SELECT d.acc_id, ROUND(SUM(d.delta_amt), 2) AS net_delta
    FROM (
      VALUES
        (v_pur.cash_account_id, ROUND(GREATEST(0, COALESCE(v_pur.paid_amount, 0)), 2)),
        (CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_new_cash.id ELSE NULL END, -v_grand_total)
    ) AS d(acc_id, delta_amt)
    WHERE d.acc_id IS NOT NULL
    GROUP BY d.acc_id
    HAVING ABS(SUM(d.delta_amt)) >= 0.005
  LOOP
    UPDATE public.cash_accounts
    SET current_balance = ROUND(COALESCE(current_balance, 0) + v_rec.net_delta, 2)
    WHERE id = v_rec.acc_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- Terapkan delta stok Gudang & Toko
  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.g_delta), 3) AS net_g,
           ROUND(SUM(d.t_delta), 3) AS net_t
    FROM (
      SELECT pi.product_id,
             CASE WHEN v_old_loc = 'GUDANG' THEN -pi.qty ELSE 0 END AS g_delta,
             CASE WHEN v_old_loc = 'TOKO' THEN -pi.qty ELSE 0 END AS t_delta
      FROM public.purchase_items pi
      WHERE pi.purchase_id = v_pur.id AND pi.tenant_id = v_tenant_id
      UNION ALL
      SELECT (x ->> 'product_id')::UUID AS product_id,
             CASE WHEN v_new_loc = 'GUDANG' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS g_delta,
             CASE WHEN v_new_loc = 'TOKO' THEN COALESCE((x ->> 'qty')::NUMERIC, 0) ELSE 0 END AS t_delta
      FROM jsonb_array_elements(p_items) AS x
    ) d
    GROUP BY d.product_id
    HAVING ABS(SUM(d.g_delta)) >= 0.0005 OR ABS(SUM(d.t_delta)) >= 0.0005
  LOOP
    UPDATE public.products
    SET stock_gudang = GREATEST(0, ROUND(stock_gudang + v_rec.net_g, 3)),
        stock_toko = GREATEST(0, ROUND(stock_toko + v_rec.net_t, 3)),
        stock_qty = GREATEST(0, ROUND(stock_gudang + v_rec.net_g, 3))
          + GREATEST(0, ROUND(stock_toko + v_rec.net_t, 3)),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id AND product_type = 'FISIK';
  END LOOP;

  v_payment_status := CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 'LUNAS' ELSE 'BELUM_LUNAS' END;

  UPDATE public.purchases
  SET supplier_invoice_no = NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
      purchase_date = COALESCE(p_purchase_date, v_pur.purchase_date),
      supplier_id = v_supplier.id,
      supplier_name = v_supplier.name,
      target_location = v_new_loc,
      payment_method = v_payment_method,
      cash_account_id = CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_new_cash.id ELSE NULL END,
      payment_status = v_payment_status,
      subtotal = v_subtotal,
      other_cost = v_other_cost,
      grand_total = v_grand_total,
      paid_amount = CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_grand_total ELSE 0 END,
      remaining_debt = CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 0 ELSE v_grand_total END,
      notes = NULLIF(TRIM(COALESCE(p_notes, '')), '')
  WHERE id = v_pur.id AND tenant_id = v_tenant_id;

  DELETE FROM public.purchase_items WHERE purchase_id = v_pur.id AND tenant_id = v_tenant_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    v_line_total := ROUND(v_qty * v_unit_cost, 2);
    v_expiry := NULLIF(TRIM(COALESCE(v_item ->> 'expiry_date', '')), '')::DATE;
    v_warranty_months := GREATEST(0, COALESCE((v_item ->> 'warranty_months')::INTEGER, 0));
    v_warranty_until := NULLIF(TRIM(COALESCE(v_item ->> 'warranty_until', '')), '')::DATE;
    IF v_warranty_months > 0 AND v_warranty_until IS NULL THEN
      v_warranty_until := (COALESCE(p_purchase_date, v_pur.purchase_date) + (v_warranty_months || ' months')::INTERVAL)::DATE;
    END IF;

    SELECT p.*, c.code AS cat_code INTO v_prod
    FROM public.products p LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE p.item_id = v_product_id AND p.tenant_id = v_tenant_id;

    INSERT INTO public.purchase_items (
      tenant_id, purchase_id, product_id, sku, item_name, category_code,
      qty, unit_cost, line_total, expiry_date, warranty_months, warranty_until
    ) VALUES (
      v_tenant_id, v_pur.id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.cat_code,
      v_qty, v_unit_cost, v_line_total, v_expiry, v_warranty_months, v_warranty_until
    );

    UPDATE public.products
    SET purchase_price = v_unit_cost,
        expiry_date = COALESCE(v_expiry, expiry_date),
        warranty_months = CASE WHEN v_warranty_months > 0 THEN v_warranty_months ELSE warranty_months END,
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- Bersihkan jurnal AP_PAYMENT jika sebelumnya Kredit -> Lunas lalu faktur diedit
  DELETE FROM public.journal_lines
  WHERE tenant_id = v_tenant_id
    AND journal_entry_id IN (
      SELECT id FROM public.journal_entries
      WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id
    );
  DELETE FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'AP_PAYMENT' AND reference_id = v_pur.id;

  SELECT id INTO v_journal_id
  FROM public.journal_entries
  WHERE tenant_id = v_tenant_id AND reference_type = 'PURCHASE' AND reference_id = v_pur.id
  LIMIT 1;

  IF v_journal_id IS NOT NULL THEN
    UPDATE public.journal_entries
    SET entry_date = COALESCE(p_purchase_date, v_pur.purchase_date),
        description = 'Pembelian [' || v_new_loc || '] ' || v_pur.invoice_number || ' dari ' || v_supplier.name
    WHERE id = v_journal_id AND tenant_id = v_tenant_id;
    DELETE FROM public.journal_lines WHERE journal_entry_id = v_journal_id AND tenant_id = v_tenant_id;
  ELSE
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_pur.store_id, COALESCE(p_purchase_date, v_pur.purchase_date), 'PURCHASE', v_pur.id, v_pur.invoice_number,
      'Pembelian [' || v_new_loc || '] ' || v_pur.invoice_number || ' dari ' || v_supplier.name, v_actor_id
    ) RETURNING id INTO v_journal_id;
  END IF;

  IF v_subtotal > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', v_subtotal, 0);
  END IF;
  IF v_other_cost > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '5102', 'Biaya Angkut & Lain Pembelian', v_other_cost, 0);
  END IF;
  IF v_payment_method = 'KREDIT' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_supplier.name || ')', 0, v_grand_total);
  ELSE
    v_cash_gl := CASE v_new_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
    VALUES (v_tenant_id, v_journal_id, v_cash_gl, v_new_cash.name, 0, v_grand_total);
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Pembelian', 'UPDATE_PURCHASE', 'purchases', v_pur.id::TEXT,
    'Edit faktur ' || v_pur.invoice_number || ' (' || v_supplier.name || ') Rp ' || v_grand_total);

  RETURN jsonb_build_object(
    'purchase_id', v_pur.id,
    'invoice_number', v_pur.invoice_number,
    'grand_total', v_grand_total,
    'target_location', v_new_loc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_delete_purchase(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_delete_purchase(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.emura_update_purchase(UUID, UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_purchase(UUID, UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
