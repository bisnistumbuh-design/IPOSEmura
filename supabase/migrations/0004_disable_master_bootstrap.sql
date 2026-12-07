-- EMURA APP — Migrasi 0004: Hapus / Nonaktifkan Proses Bootstrap Setelah Sukses
-- Jalankan migrasi ini segera setelah bootstrap MASTER pertama diverifikasi berhasil.

UPDATE public.system_bootstrap_state
SET disabled_at = COALESCE(disabled_at, NOW())
WHERE lock_key = 'FIRST_MASTER';

DROP FUNCTION IF EXISTS public.bootstrap_first_master_user(TEXT, TEXT, TEXT);
