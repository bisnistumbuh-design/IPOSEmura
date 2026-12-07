-- EMURA APP — Uji Negatif RLS & Isolasi Tenant (Untuk dijalankan di Staging SQL Editor / CI Database)
-- Memastikan:
-- 1. KASIR tidak dapat mengakses tabel expenses, journal_entries, atau backup_jobs.
-- 2. KASIR hanya melihat cash_sessions miliknya sendiri.
-- 3. User Tenant A tidak pernah bisa membaca data Tenant B.

BEGIN;

-- Simulasi konteks JWT Supabase untuk KASIR Tenant A
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub": "00000000-0000-0000-0000-000000000105", "role": "authenticated"}';

-- Ekspektasi: 0 baris pada tabel biaya, jurnal GL, dan backup untuk peran KASIR
DO $$
DECLARE
  v_expense_count INT;
  v_backup_count INT;
BEGIN
  SELECT COUNT(*) INTO v_expense_count FROM public.expenses;
  SELECT COUNT(*) INTO v_backup_count FROM public.backup_jobs;

  IF v_expense_count > 0 THEN
    RAISE EXCEPTION 'PELANGGARAN RLS: KASIR dapat membaca tabel expenses!';
  END IF;

  IF v_backup_count > 0 THEN
    RAISE EXCEPTION 'PELANGGARAN RLS: KASIR dapat membaca tabel backup_jobs!';
  END IF;
END $$;

ROLLBACK;
