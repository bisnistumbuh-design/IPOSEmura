-- EMURA APP — Migrasi 0005: Master Data CRUD Terintegrasi, 3 Level Pelanggan & Diskon, dan Peran GUDANG
-- Aman dijalankan ulang (idempoten) pada Supabase SQL Editor setelah 0001/0003 atau EMURA_BOOTSTRAP_ONE_CLICK.sql.

ALTER TYPE emura_role ADD VALUE IF NOT EXISTS 'GUDANG';

ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS payment_term_days INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_level VARCHAR(16) NOT NULL DEFAULT 'BARU'
    CHECK (customer_level IN ('BARU', 'LOYAL', 'VIP')),
  ADD COLUMN IF NOT EXISTS custom_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (custom_discount_percent >= 0 AND custom_discount_percent <= 100),
  ADD COLUMN IF NOT EXISTS total_paid NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS receivable_balance NUMERIC(18,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.customer_discount_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  customer_level VARCHAR(16) NOT NULL CHECK (customer_level IN ('BARU', 'LOYAL', 'VIP')),
  rule_name VARCHAR(120) NOT NULL,
  discount_type VARCHAR(16) NOT NULL DEFAULT 'PERCENT' CHECK (discount_type IN ('PERCENT', 'NOMINAL')),
  discount_value NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_spend NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (min_spend >= 0),
  max_discount_amount NUMERIC(18,2),
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.customer_discount_rules ENABLE ROW LEVEL SECURITY;

-- Kebijakan RLS CRUD Master Data
DROP POLICY IF EXISTS "categories_write_ops" ON public.categories;
CREATE POLICY "categories_write_ops" ON public.categories
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "brands_write_ops" ON public.brands;
CREATE POLICY "brands_write_ops" ON public.brands
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "units_write_ops" ON public.units;
CREATE POLICY "units_write_ops" ON public.units
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "suppliers_write_ops" ON public.suppliers;
CREATE POLICY "suppliers_write_ops" ON public.suppliers
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "products_write_ops" ON public.products;
CREATE POLICY "products_write_ops" ON public.products
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "deposit_accounts_write_finance" ON public.deposit_accounts;
CREATE POLICY "deposit_accounts_write_finance" ON public.deposit_accounts
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "cash_accounts_write_finance" ON public.cash_accounts;
CREATE POLICY "cash_accounts_write_finance" ON public.cash_accounts
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "customers_write_ops" ON public.customers;
CREATE POLICY "customers_write_ops" ON public.customers
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'));

DROP POLICY IF EXISTS "customer_discount_rules_select_tenant" ON public.customer_discount_rules;
CREATE POLICY "customer_discount_rules_select_tenant" ON public.customer_discount_rules
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "customer_discount_rules_write_ops" ON public.customer_discount_rules;
CREATE POLICY "customer_discount_rules_write_ops" ON public.customer_discount_rules
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'));

DROP POLICY IF EXISTS "audit_events_insert_tenant" ON public.audit_events;
CREATE POLICY "audit_events_insert_tenant" ON public.audit_events
  FOR INSERT WITH CHECK (tenant_id = public.emura_current_tenant_id() AND actor_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.categories, public.brands, public.units, public.suppliers,
  public.deposit_accounts, public.cash_accounts, public.customers,
  public.customer_discount_rules
TO authenticated;

GRANT INSERT ON public.audit_events TO authenticated;

-- RPC Manajemen Pengguna Aplikasi (Hanya MASTER, verifikasi ketat di server DB)
CREATE OR REPLACE FUNCTION public.emura_master_list_users()
RETURNS TABLE (
  id UUID,
  email TEXT,
  username VARCHAR,
  full_name VARCHAR,
  role emura_role,
  store_name VARCHAR,
  is_active BOOLEAN,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_tenant UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
BEGIN
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat melihat daftar akun pengguna.';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    u.email::TEXT,
    p.username,
    p.full_name,
    p.role,
    COALESCE(s.name, 'EMURA Pusat Jakarta')::VARCHAR AS store_name,
    p.is_active,
    p.created_at
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  LEFT JOIN public.stores s ON s.id = p.store_id
  WHERE p.tenant_id = v_tenant
  ORDER BY p.created_at ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_master_upsert_user(
  p_email TEXT,
  p_full_name TEXT,
  p_username TEXT,
  p_role emura_role,
  p_is_active BOOLEAN DEFAULT TRUE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_actor_role emura_role := public.emura_current_role();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_store_id UUID;
  v_target_user RECORD;
BEGIN
  IF v_actor_role IS DISTINCT FROM 'MASTER' THEN
    RAISE EXCEPTION 'Pelanggaran keamanan: hanya MASTER yang boleh menambah atau mengubah level akun pengguna.';
  END IF;

  SELECT id, email INTO v_target_user
  FROM auth.users
  WHERE LOWER(email) = LOWER(TRIM(p_email))
  LIMIT 1;

  IF v_target_user.id IS NULL THEN
    RAISE EXCEPTION 'Email % belum terdaftar di Supabase Authentication (auth.users).', p_email;
  END IF;

  IF v_target_user.id = v_actor_id AND p_role IS DISTINCT FROM 'MASTER' THEN
    RAISE EXCEPTION 'Akun MASTER aktif tidak boleh menurunkan level dirinya sendiri.';
  END IF;

  SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;

  INSERT INTO public.profiles (id, tenant_id, store_id, full_name, username, role, is_active)
  VALUES (v_target_user.id, v_tenant_id, v_store_id, TRIM(p_full_name), LOWER(TRIM(p_username)), p_role, p_is_active)
  ON CONFLICT (id) DO UPDATE
  SET full_name = TRIM(p_full_name),
      username = LOWER(TRIM(p_username)),
      role = p_role,
      is_active = p_is_active,
      updated_at = NOW();

  UPDATE auth.users
  SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
        'emura_role', p_role::TEXT,
        'tenant_id', v_tenant_id,
        'store_id', v_store_id
      ),
      updated_at = NOW()
  WHERE id = v_target_user.id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
  ) VALUES (
    v_tenant_id, v_actor_id, 'Master Data', 'UPSERT_APP_USER', 'profiles', v_target_user.id::TEXT,
    'Menetapkan profil dan level akun pengguna aplikasi',
    jsonb_build_object('email', v_target_user.email, 'username', LOWER(TRIM(p_username)), 'role', p_role::TEXT, 'is_active', p_is_active)
  );

  RETURN v_target_user.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_master_delete_user(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_actor_role emura_role := public.emura_current_role();
  v_tenant_id UUID := public.emura_current_tenant_id();
BEGIN
  IF v_actor_role IS DISTINCT FROM 'MASTER' THEN
    RAISE EXCEPTION 'Pelanggaran keamanan: hanya MASTER yang boleh menghapus akun pengguna.';
  END IF;

  IF p_user_id = v_actor_id THEN
    RAISE EXCEPTION 'Akun MASTER yang sedang login tidak dapat menghapus dirinya sendiri.';
  END IF;

  DELETE FROM public.profiles WHERE id = p_user_id AND tenant_id = v_tenant_id;

  UPDATE auth.users
  SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) - 'emura_role',
      updated_at = NOW()
  WHERE id = p_user_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Master Data', 'DELETE_APP_USER', 'profiles', p_user_id::TEXT,
    'Menghapus profil pengguna aplikasi oleh MASTER'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.emura_master_list_users() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_upsert_user(TEXT, TEXT, TEXT, emura_role, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_delete_user(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_master_list_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_upsert_user(TEXT, TEXT, TEXT, emura_role, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_delete_user(UUID) TO authenticated;

-- Seed aturan diskon default 3 level & izin GUDANG untuk tenant aktif
DO $$
DECLARE
  v_tenant RECORD;
BEGIN
  FOR v_tenant IN SELECT id FROM public.tenants LOOP
    INSERT INTO public.customer_discount_rules (tenant_id, customer_level, rule_name, discount_type, discount_value, min_spend, max_discount_amount, description)
    SELECT v_tenant.id, 'BARU', 'Promo Pelanggan Baru', 'PERCENT', 2, 50000, 10000, 'Diskon 2% untuk transaksi minimal Rp50.000'
    WHERE NOT EXISTS (SELECT 1 FROM public.customer_discount_rules WHERE tenant_id = v_tenant.id AND customer_level = 'BARU');

    INSERT INTO public.customer_discount_rules (tenant_id, customer_level, rule_name, discount_type, discount_value, min_spend, max_discount_amount, description)
    SELECT v_tenant.id, 'LOYAL', 'Benefit Member Loyal', 'PERCENT', 5, 50000, 35000, 'Diskon 5% otomatis untuk member Loyal'
    WHERE NOT EXISTS (SELECT 1 FROM public.customer_discount_rules WHERE tenant_id = v_tenant.id AND customer_level = 'LOYAL');

    INSERT INTO public.customer_discount_rules (tenant_id, customer_level, rule_name, discount_type, discount_value, min_spend, max_discount_amount, description)
    SELECT v_tenant.id, 'VIP', 'Prioritas Pelanggan VIP', 'PERCENT', 8, 0, 150000, 'Diskon 8% tanpa minimal belanja untuk VIP'
    WHERE NOT EXISTS (SELECT 1 FROM public.customer_discount_rules WHERE tenant_id = v_tenant.id AND customer_level = 'VIP');

    INSERT INTO public.role_permissions (tenant_id, role, module_code, action, allowed)
    VALUES
      (v_tenant.id, 'GUDANG', 'dashboard', 'VIEW', TRUE),
      (v_tenant.id, 'GUDANG', 'pembelian', 'VIEW', TRUE),
      (v_tenant.id, 'GUDANG', 'pembelian', 'CREATE', TRUE),
      (v_tenant.id, 'GUDANG', 'pembelian', 'EDIT', TRUE),
      (v_tenant.id, 'GUDANG', 'master', 'VIEW', TRUE),
      (v_tenant.id, 'GUDANG', 'master', 'CREATE', TRUE),
      (v_tenant.id, 'GUDANG', 'master', 'EDIT', TRUE),
      (v_tenant.id, 'GUDANG', 'laporan', 'VIEW', TRUE)
    ON CONFLICT (tenant_id, role, module_code, action) DO UPDATE SET allowed = TRUE, updated_at = NOW();
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
