-- EMURA APP — Migrasi 0003: Bootstrap Aman MASTER Pertama, Proteksi Role, & Seed Matriks Izin
-- Catatan Keamanan:
-- 1. Role disimpan di tabel terproteksi public.profiles dan auth.users.raw_app_meta_data (app_metadata).
-- 2. raw_user_meta_data (user_metadata) TIDAK PERNAH dipercaya untuk otorisasi.
-- 3. Tidak ada pembuatan password default; akun bisnistumbuh@gmail.com harus sudah ada di auth.users.
-- 4. Fungsi bootstrap hanya bisa dieksekusi satu kali oleh service_role / postgres, lalu terkunci permanen.

-- 1. Tabel Kunci Status Bootstrap (Tertutup total bagi anon & authenticated)
CREATE TABLE IF NOT EXISTS public.system_bootstrap_state (
  lock_key VARCHAR(32) PRIMARY KEY DEFAULT 'FIRST_MASTER' CHECK (lock_key = 'FIRST_MASTER'),
  is_completed BOOLEAN NOT NULL DEFAULT FALSE,
  bootstrapped_user_id UUID REFERENCES auth.users(id),
  bootstrapped_email TEXT,
  completed_at TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ
);

ALTER TABLE public.system_bootstrap_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_bootstrap_state FROM PUBLIC, anon, authenticated;

INSERT INTO public.system_bootstrap_state (lock_key, is_completed)
VALUES ('FIRST_MASTER', FALSE)
ON CONFLICT (lock_key) DO NOTHING;

-- 2. Pastikan role pada public.profiles & app_metadata tidak bisa dimanipulasi oleh pengguna biasa
CREATE OR REPLACE FUNCTION public.emura_current_role()
RETURNS emura_role
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT p.role
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.id = auth.uid()
    AND p.is_active = TRUE
    AND (
      u.raw_app_meta_data ->> 'emura_role' IS NULL
      OR u.raw_app_meta_data ->> 'emura_role' = p.role::text
    )
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.enforce_profile_role_security()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', TRUE), '');
  v_actor_role emura_role;
BEGIN
  -- Izinkan eksekusi langsung dari postgres superuser atau service_role server-side
  IF current_user IN ('postgres', 'supabase_admin') OR v_jwt_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Pengguna frontend biasa atau anon tidak boleh membuat/mengubah role menjadi MASTER atau mengubah status aktif
  v_actor_role := public.emura_current_role();

  IF v_actor_role IS DISTINCT FROM 'MASTER' THEN
    RAISE EXCEPTION 'Pelanggaran keamanan: hanya MASTER atau proses server-side yang boleh menetapkan profil atau role.';
  END IF;

  -- Sekalipun MASTER, cegah penetapan role MASTER baru tanpa prosedur resmi jika tidak disengaja
  IF TG_OP = 'UPDATE' AND OLD.id = auth.uid() AND NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Perubahan role akun sendiri tidak diizinkan melalui client.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_profile_role_security ON public.profiles;
CREATE TRIGGER trg_enforce_profile_role_security
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_profile_role_security();

-- Kebijakan RLS tambahan: pastikan pengguna terautentikasi aktif selalu dapat membaca profil sendiri
DROP POLICY IF EXISTS "profiles_select_policy" ON public.profiles;
CREATE POLICY "profiles_select_policy" ON public.profiles
  FOR SELECT USING (
    (id = auth.uid() AND is_active = TRUE)
    OR (
      tenant_id = public.emura_current_tenant_id()
      AND public.emura_current_role() IN ('MASTER', 'OWNER')
    )
  );

-- 3. Fungsi Seed Matriks Izin untuk 5 Peran (MASTER, OWNER, ADMIN, KEUANGAN, KASIR)
CREATE OR REPLACE FUNCTION public.seed_default_role_permissions(p_tenant_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entries CONSTANT JSONB := '[
    {"role":"MASTER","module":"dashboard","actions":["VIEW","EXPORT"]},
    {"role":"MASTER","module":"pos","actions":["VIEW","CREATE","EDIT","APPROVE","VOID","EXPORT"]},
    {"role":"MASTER","module":"pembelian","actions":["VIEW","CREATE","EDIT","APPROVE","VOID","EXPORT"]},
    {"role":"MASTER","module":"master","actions":["VIEW","CREATE","EDIT","APPROVE","EXPORT","ADMIN"]},
    {"role":"MASTER","module":"akuntansi","actions":["VIEW","CREATE","EDIT","APPROVE","VOID","EXPORT"]},
    {"role":"MASTER","module":"laporan","actions":["VIEW","EXPORT"]},
    {"role":"MASTER","module":"pelanggan","actions":["VIEW","CREATE","EDIT","APPROVE","EXPORT"]},
    {"role":"MASTER","module":"pengaturan","actions":["VIEW","CREATE","EDIT","APPROVE","ADMIN"]},

    {"role":"OWNER","module":"dashboard","actions":["VIEW","EXPORT"]},
    {"role":"OWNER","module":"pos","actions":["VIEW","CREATE","APPROVE","VOID","EXPORT"]},
    {"role":"OWNER","module":"pembelian","actions":["VIEW","CREATE","APPROVE","VOID","EXPORT"]},
    {"role":"OWNER","module":"master","actions":["VIEW","CREATE","EDIT","APPROVE","EXPORT"]},
    {"role":"OWNER","module":"akuntansi","actions":["VIEW","CREATE","APPROVE","EXPORT"]},
    {"role":"OWNER","module":"laporan","actions":["VIEW","EXPORT"]},
    {"role":"OWNER","module":"pelanggan","actions":["VIEW","CREATE","EDIT","APPROVE","EXPORT"]},
    {"role":"OWNER","module":"pengaturan","actions":["VIEW"]},

    {"role":"ADMIN","module":"dashboard","actions":["VIEW"]},
    {"role":"ADMIN","module":"pos","actions":["VIEW","CREATE","EDIT","EXPORT"]},
    {"role":"ADMIN","module":"pembelian","actions":["VIEW","CREATE","EDIT","EXPORT"]},
    {"role":"ADMIN","module":"master","actions":["VIEW","CREATE","EDIT","EXPORT"]},
    {"role":"ADMIN","module":"laporan","actions":["VIEW","EXPORT"]},
    {"role":"ADMIN","module":"pelanggan","actions":["VIEW","CREATE","EDIT"]},

    {"role":"KEUANGAN","module":"dashboard","actions":["VIEW","EXPORT"]},
    {"role":"KEUANGAN","module":"pos","actions":["VIEW"]},
    {"role":"KEUANGAN","module":"pembelian","actions":["VIEW","APPROVE","EXPORT"]},
    {"role":"KEUANGAN","module":"master","actions":["VIEW"]},
    {"role":"KEUANGAN","module":"akuntansi","actions":["VIEW","CREATE","EDIT","APPROVE","EXPORT"]},
    {"role":"KEUANGAN","module":"laporan","actions":["VIEW","EXPORT"]},
    {"role":"KEUANGAN","module":"pelanggan","actions":["VIEW","EDIT","EXPORT"]},

    {"role":"KASIR","module":"dashboard","actions":["VIEW"]},
    {"role":"KASIR","module":"pos","actions":["VIEW","CREATE"]},
    {"role":"KASIR","module":"laporan","actions":["VIEW"]},
    {"role":"KASIR","module":"pelanggan","actions":["VIEW","CREATE"]}
  ]'::jsonb;
  v_item JSONB;
  v_act TEXT;
BEGIN
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_entries)
  LOOP
    FOR v_act IN SELECT jsonb_array_elements_text(v_item -> 'actions')
    LOOP
      INSERT INTO public.role_permissions (tenant_id, role, module_code, action, allowed)
      VALUES (
        p_tenant_id,
        (v_item ->> 'role')::emura_role,
        v_item ->> 'module',
        v_act::emura_action,
        TRUE
      )
      ON CONFLICT (tenant_id, role, module_code, action)
      DO UPDATE SET allowed = TRUE, updated_at = NOW();
    END LOOP;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_default_role_permissions(UUID) FROM PUBLIC, anon, authenticated;

-- 4. Fungsi Bootstrap Satu Kali (Server-Side / Service Role Only)
CREATE OR REPLACE FUNCTION public.bootstrap_first_master_user(
  p_email TEXT DEFAULT 'bisnistumbuh@gmail.com',
  p_tenant_name TEXT DEFAULT 'PT Emura Ritel Nusantara',
  p_store_name TEXT DEFAULT 'EMURA Pusat Jakarta'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_lock RECORD;
  v_user RECORD;
  v_tenant_id UUID;
  v_store_id UUID;
  v_existing_master_count INTEGER;
BEGIN
  IF LOWER(TRIM(COALESCE(p_email, ''))) <> 'bisnistumbuh@gmail.com' THEN
    RAISE EXCEPTION 'Bootstrap awal hanya diizinkan untuk email pemilik terdaftar: bisnistumbuh@gmail.com.';
  END IF;

  -- Kunci baris bootstrap agar tidak terjadi race condition
  SELECT * INTO v_lock
  FROM public.system_bootstrap_state
  WHERE lock_key = 'FIRST_MASTER'
  FOR UPDATE;

  IF v_lock.is_completed OR v_lock.disabled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Proses bootstrap MASTER sudah pernah dijalankan atau telah dinonaktifkan.';
  END IF;

  SELECT COUNT(*) INTO v_existing_master_count
  FROM public.profiles
  WHERE role = 'MASTER';

  IF v_existing_master_count > 0 THEN
    RAISE EXCEPTION 'Akun MASTER sudah ada di tabel profiles. Bootstrap ditolak.';
  END IF;

  -- Cari akun yang SUDAH dibuat di Supabase Authentication (tidak membuat password default)
  SELECT id, email INTO v_user
  FROM auth.users
  WHERE LOWER(email) = LOWER(TRIM(p_email))
  LIMIT 1;

  IF v_user.id IS NULL THEN
    RAISE EXCEPTION 'Akun % belum ditemukan di Supabase Authentication. Buat akun di Supabase Auth terlebih dahulu.', p_email;
  END IF;

  -- Buat tenant & toko utama jika belum ada
  SELECT id INTO v_tenant_id FROM public.tenants WHERE code = 'EMURA-01' LIMIT 1;
  IF v_tenant_id IS NULL THEN
    INSERT INTO public.tenants (code, name, timezone, is_active)
    VALUES ('EMURA-01', p_tenant_name, 'Asia/Jakarta', TRUE)
    RETURNING id INTO v_tenant_id;
  END IF;

  SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id AND code = 'TOKO-01' LIMIT 1;
  IF v_store_id IS NULL THEN
    INSERT INTO public.stores (tenant_id, code, name, is_active)
    VALUES (v_tenant_id, 'TOKO-01', p_store_name, TRUE)
    RETURNING id INTO v_store_id;
  END IF;

  -- Hubungkan auth.users.id ke tabel profiles sebagai MASTER aktif
  INSERT INTO public.profiles (id, tenant_id, store_id, full_name, username, role, is_active)
  VALUES (v_user.id, v_tenant_id, v_store_id, 'Master Sistem', 'master', 'MASTER', TRUE)
  ON CONFLICT (id) DO UPDATE
  SET tenant_id = EXCLUDED.tenant_id,
      store_id = EXCLUDED.store_id,
      full_name = 'Master Sistem',
      username = 'master',
      role = 'MASTER',
      is_active = TRUE,
      updated_at = NOW();

  -- Simpan role di raw_app_meta_data (app_metadata), BUKAN user_metadata
  UPDATE auth.users
  SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
        'emura_role', 'MASTER',
        'tenant_id', v_tenant_id,
        'store_id', v_store_id
      ),
      updated_at = NOW()
  WHERE id = v_user.id;

  -- Seed seluruh izin peran (MASTER, OWNER, ADMIN, KEUANGAN, KASIR)
  PERFORM public.seed_default_role_permissions(v_tenant_id);

  -- Catat jejak audit append-only
  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id,
    v_user.id,
    'Pengaturan',
    'BOOTSTRAP_FIRST_MASTER',
    'profiles',
    v_user.id::text,
    'Bootstrap satu kali pemilik proyek EMURA APP',
    jsonb_build_object(
      'email', v_user.email,
      'username', 'master',
      'full_name', 'Master Sistem',
      'role', 'MASTER',
      'is_active', TRUE
    )
  );

  -- Kunci & nonaktifkan bootstrap secara permanen setelah sukses
  UPDATE public.system_bootstrap_state
  SET is_completed = TRUE,
      bootstrapped_user_id = v_user.id,
      bootstrapped_email = v_user.email,
      completed_at = NOW(),
      disabled_at = NOW()
  WHERE lock_key = 'FIRST_MASTER';

  RETURN jsonb_build_object(
    'status', 'SUCCESS',
    'user_id', v_user.id,
    'email', v_user.email,
    'username', 'master',
    'full_name', 'Master Sistem',
    'role', 'MASTER',
    'tenant_id', v_tenant_id,
    'store_id', v_store_id,
    'bootstrap_locked', TRUE
  );
END;
$$;

-- Cabut seluruh akses client/anon/authenticated; hanya service_role / postgres yang dapat mengeksekusi
REVOKE ALL ON FUNCTION public.bootstrap_first_master_user(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_first_master_user(TEXT, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
