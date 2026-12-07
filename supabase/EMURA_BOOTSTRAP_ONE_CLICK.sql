-- EMURA APP — Script Gabungan Sekali Jalan (Supabase SQL Editor)
-- Mengatasi: "Could not find the table 'public.profiles' in the schema cache"
-- Melakukan secara berurutan & aman:
--   1. Membuat seluruh tabel inti, enum, helper RLS, dan kebijakan Row Level Security.
--   2. Memberikan GRANT SELECT/INSERT/UPDATE/DELETE ke role authenticated + schema usage.
--   3. Memasang trigger anti-eskalasi role & tabel kunci system_bootstrap_state.
--   4. Menjalankan bootstrap satu kali untuk akun bisnistumbuh@gmail.com (yang sudah ada di Auth).
--   5. Menonaktifkan & menghapus fungsi bootstrap setelah selesai.
--   6. Memaksa PostgREST memuat ulang schema cache (NOTIFY pgrst, 'reload schema').

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
  CREATE TYPE emura_role AS ENUM ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TYPE emura_role ADD VALUE IF NOT EXISTS 'GUDANG';

DO $$ BEGIN
  CREATE TYPE emura_action AS ENUM ('VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT', 'ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

BEGIN;

CREATE TABLE IF NOT EXISTS public.tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(32) UNIQUE NOT NULL,
  name VARCHAR(150) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Jakarta',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(150) NOT NULL,
  address TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID REFERENCES public.stores(id) ON DELETE RESTRICT,
  full_name VARCHAR(150) NOT NULL,
  username VARCHAR(80) NOT NULL,
  role emura_role NOT NULL DEFAULT 'KASIR',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, username)
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  role emura_role NOT NULL,
  module_code VARCHAR(64) NOT NULL,
  action emura_action NOT NULL,
  allowed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, role, module_code, action)
);

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(24) NOT NULL,
  name VARCHAR(120) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.brands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(24) NOT NULL,
  name VARCHAR(120) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(24) NOT NULL,
  name VARCHAR(80) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(40),
  address TEXT,
  payment_term_days INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);
ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS payment_term_days INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.products (
  item_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  sku VARCHAR(64) NOT NULL,
  barcode VARCHAR(64),
  item_name VARCHAR(200) NOT NULL,
  product_type VARCHAR(24) NOT NULL DEFAULT 'FISIK' CHECK (product_type IN ('FISIK', 'SALDO_DIGITAL')),
  category_id UUID NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  brand_id UUID REFERENCES public.brands(id) ON DELETE RESTRICT,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  uom_id UUID NOT NULL REFERENCES public.units(id) ON DELETE RESTRICT,
  purchase_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  selling_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  stock_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  minimum_stock NUMERIC(18,3) DEFAULT 0,
  rack_location VARCHAR(64),
  expiry_date DATE,
  warranty_months INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, sku)
);
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS expiry_date DATE,
  ADD COLUMN IF NOT EXISTS warranty_months INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.cash_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  account_type VARCHAR(24) NOT NULL CHECK (account_type IN ('TUNAI', 'BANK', 'EWALLET', 'QRIS')),
  current_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, code)
);

CREATE TABLE IF NOT EXISTS public.deposit_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  provider_name VARCHAR(120) NOT NULL,
  account_name VARCHAR(120) NOT NULL,
  current_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, code)
);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(40),
  customer_level VARCHAR(16) NOT NULL DEFAULT 'BARU' CHECK (customer_level IN ('BARU', 'LOYAL', 'VIP')),
  custom_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (custom_discount_percent >= 0 AND custom_discount_percent <= 100),
  total_paid NUMERIC(18,2) NOT NULL DEFAULT 0,
  receivable_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
  points_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_level VARCHAR(16) NOT NULL DEFAULT 'BARU' CHECK (customer_level IN ('BARU', 'LOYAL', 'VIP')),
  ADD COLUMN IF NOT EXISTS custom_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (custom_discount_percent >= 0 AND custom_discount_percent <= 100),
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

CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  invoice_number VARCHAR(48) NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE RESTRICT,
  payment_status VARCHAR(24) NOT NULL CHECK (payment_status IN ('LUNAS', 'BELUM_DIBAYAR', 'SEBAGIAN', 'VOID')),
  subtotal NUMERIC(18,2) NOT NULL DEFAULT 0,
  discount_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  cogs_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  cashier_name VARCHAR(150),
  cash_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  qris_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  transfer_allocated NUMERIC(18,2) NOT NULL DEFAULT 0,
  receivable_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  change_due NUMERIC(18,2) NOT NULL DEFAULT 0,
  transfer_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, invoice_number),
  UNIQUE (tenant_id, idempotency_key)
);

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

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  expense_code VARCHAR(48) NOT NULL,
  entry_type VARCHAR(24) NOT NULL DEFAULT 'OPERASIONAL',
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  description TEXT NOT NULL,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS entry_type VARCHAR(24) NOT NULL DEFAULT 'OPERASIONAL',
  ADD COLUMN IF NOT EXISTS entry_date DATE NOT NULL DEFAULT CURRENT_DATE;

CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  cashier_id UUID NOT NULL REFERENCES auth.users(id),
  opening_drawer_cash NUMERIC(18,2) NOT NULL DEFAULT 0,
  cash_expenses NUMERIC(18,2) NOT NULL DEFAULT 0,
  cash_transfers_out NUMERIC(18,2) NOT NULL DEFAULT 0,
  counted_physical_cash NUMERIC(18,2),
  variance_amount NUMERIC(18,2),
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'AUDITED')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  invoice_number VARCHAR(48) NOT NULL,
  supplier_invoice_no VARCHAR(80),
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  supplier_name VARCHAR(150) NOT NULL,
  payment_method VARCHAR(24) NOT NULL CHECK (payment_method IN ('KREDIT', 'TUNAI_KAS')),
  cash_account_id UUID REFERENCES public.cash_accounts(id) ON DELETE SET NULL,
  payment_status VARCHAR(24) NOT NULL CHECK (payment_status IN ('LUNAS', 'BELUM_LUNAS')),
  subtotal NUMERIC(18,2) NOT NULL DEFAULT 0,
  other_cost NUMERIC(18,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  remaining_debt NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  purchase_id UUID NOT NULL REFERENCES public.purchases(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  category_code VARCHAR(24),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_cost NUMERIC(18,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  expiry_date DATE,
  warranty_months INTEGER NOT NULL DEFAULT 0,
  warranty_until DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reference_type VARCHAR(48) NOT NULL,
  reference_id UUID NOT NULL,
  reference_number VARCHAR(64),
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS reference_number VARCHAR(64);

CREATE TABLE IF NOT EXISTS public.journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  account_code VARCHAR(24) NOT NULL,
  account_name VARCHAR(150) NOT NULL,
  debit NUMERIC(18,2) NOT NULL DEFAULT 0,
  credit NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.deposit_topups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  topup_number VARCHAR(48) NOT NULL,
  deposit_account_id UUID NOT NULL REFERENCES public.deposit_accounts(id) ON DELETE RESTRICT,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  nominal NUMERIC(18,2) NOT NULL CHECK (nominal > 0),
  admin_fee NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  actor_id UUID REFERENCES auth.users(id),
  module_code VARCHAR(64) NOT NULL,
  action VARCHAR(32) NOT NULL,
  entity_name VARCHAR(64) NOT NULL,
  entity_id TEXT,
  reason TEXT,
  before_data JSONB,
  after_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  request_key VARCHAR(120) NOT NULL,
  actor_id UUID NOT NULL REFERENCES auth.users(id),
  endpoint VARCHAR(100) NOT NULL,
  response_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, request_key)
);

CREATE TABLE IF NOT EXISTS public.backup_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  requested_by UUID NOT NULL REFERENCES auth.users(id),
  checksum_sha256 VARCHAR(128) NOT NULL,
  storage_uri TEXT NOT NULL,
  environment VARCHAR(24) NOT NULL CHECK (environment IN ('STAGING', 'PRODUCTION')),
  status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- Fungsi Keamanan
CREATE OR REPLACE FUNCTION public.emura_current_tenant_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id FROM public.profiles WHERE id = auth.uid() AND is_active = TRUE LIMIT 1;
$$;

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

CREATE OR REPLACE FUNCTION public.emura_is_active_user()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = TRUE);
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
  IF current_user IN ('postgres', 'supabase_admin') OR v_jwt_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  v_actor_role := public.emura_current_role();
  IF v_actor_role IS DISTINCT FROM 'MASTER' THEN
    RAISE EXCEPTION 'Pelanggaran keamanan: hanya MASTER atau proses server-side yang boleh menetapkan profil atau role.';
  END IF;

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

-- Aktifkan RLS
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposit_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_discount_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_jobs ENABLE ROW LEVEL SECURITY;

-- Kebijakan RLS Idempoten
DROP POLICY IF EXISTS "tenant_select_own" ON public.tenants;
CREATE POLICY "tenant_select_own" ON public.tenants
  FOR SELECT USING (id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "stores_select_own_tenant" ON public.stores;
CREATE POLICY "stores_select_own_tenant" ON public.stores
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "profiles_select_policy" ON public.profiles;
CREATE POLICY "profiles_select_policy" ON public.profiles
  FOR SELECT USING (
    (id = auth.uid() AND is_active = TRUE)
    OR (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER'))
  );

DROP POLICY IF EXISTS "profiles_manage_master_only" ON public.profiles;
CREATE POLICY "profiles_manage_master_only" ON public.profiles
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() = 'MASTER')
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() = 'MASTER');

DROP POLICY IF EXISTS "role_permissions_select" ON public.role_permissions;
CREATE POLICY "role_permissions_select" ON public.role_permissions
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "role_permissions_write_master" ON public.role_permissions;
CREATE POLICY "role_permissions_write_master" ON public.role_permissions
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() = 'MASTER');

DROP POLICY IF EXISTS "products_select_tenant" ON public.products;
CREATE POLICY "products_select_tenant" ON public.products
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "products_write_ops" ON public.products;
CREATE POLICY "products_write_ops" ON public.products
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "categories_select_tenant" ON public.categories;
CREATE POLICY "categories_select_tenant" ON public.categories FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "categories_write_ops" ON public.categories;
CREATE POLICY "categories_write_ops" ON public.categories
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "brands_select_tenant" ON public.brands;
CREATE POLICY "brands_select_tenant" ON public.brands FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "brands_write_ops" ON public.brands;
CREATE POLICY "brands_write_ops" ON public.brands
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "units_select_tenant" ON public.units;
CREATE POLICY "units_select_tenant" ON public.units FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "units_write_ops" ON public.units;
CREATE POLICY "units_write_ops" ON public.units
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "suppliers_select_tenant" ON public.suppliers;
CREATE POLICY "suppliers_select_tenant" ON public.suppliers FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "suppliers_write_ops" ON public.suppliers;
CREATE POLICY "suppliers_write_ops" ON public.suppliers
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG'));

DROP POLICY IF EXISTS "customers_select_tenant" ON public.customers;
CREATE POLICY "customers_select_tenant" ON public.customers FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "customers_write_ops" ON public.customers;
CREATE POLICY "customers_write_ops" ON public.customers
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'));

DROP POLICY IF EXISTS "customer_discount_rules_select_tenant" ON public.customer_discount_rules;
CREATE POLICY "customer_discount_rules_select_tenant" ON public.customer_discount_rules FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "customer_discount_rules_write_ops" ON public.customer_discount_rules;
CREATE POLICY "customer_discount_rules_write_ops" ON public.customer_discount_rules
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'));

DROP POLICY IF EXISTS "cash_accounts_select_restricted" ON public.cash_accounts;
CREATE POLICY "cash_accounts_select_restricted" ON public.cash_accounts
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN'));
DROP POLICY IF EXISTS "cash_accounts_write_finance" ON public.cash_accounts;
CREATE POLICY "cash_accounts_write_finance" ON public.cash_accounts
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "deposit_accounts_select_tenant" ON public.deposit_accounts;
CREATE POLICY "deposit_accounts_select_tenant" ON public.deposit_accounts FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "deposit_accounts_write_finance" ON public.deposit_accounts;
CREATE POLICY "deposit_accounts_write_finance" ON public.deposit_accounts
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "sales_select_policy" ON public.sales;
CREATE POLICY "sales_select_policy" ON public.sales
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN') OR created_by = auth.uid()));

DROP POLICY IF EXISTS "sale_items_select_policy" ON public.sale_items;
CREATE POLICY "sale_items_select_policy" ON public.sale_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
      OR EXISTS (SELECT 1 FROM public.sales s WHERE s.id = sale_items.sale_id AND s.created_by = auth.uid())
    )
  );

DROP POLICY IF EXISTS "expenses_select_finance" ON public.expenses;
CREATE POLICY "expenses_select_finance" ON public.expenses
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "journal_select_finance" ON public.journal_entries;
CREATE POLICY "journal_select_finance" ON public.journal_entries
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposit_topups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "purchases_select_policy" ON public.purchases;
CREATE POLICY "purchases_select_policy" ON public.purchases
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG'));

DROP POLICY IF EXISTS "purchase_items_select_policy" ON public.purchase_items;
CREATE POLICY "purchase_items_select_policy" ON public.purchase_items
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG'));

DROP POLICY IF EXISTS "journal_lines_select_finance" ON public.journal_lines;
CREATE POLICY "journal_lines_select_finance" ON public.journal_lines
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN'));

DROP POLICY IF EXISTS "deposit_topups_select_policy" ON public.deposit_topups;
CREATE POLICY "deposit_topups_select_policy" ON public.deposit_topups
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG'));

DROP POLICY IF EXISTS "cash_sessions_select_policy" ON public.cash_sessions;
CREATE POLICY "cash_sessions_select_policy" ON public.cash_sessions
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN') OR cashier_id = auth.uid()));

DROP POLICY IF EXISTS "audit_select_leadership" ON public.audit_events;
CREATE POLICY "audit_select_leadership" ON public.audit_events
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() IN ('MASTER', 'OWNER'));

DROP POLICY IF EXISTS "audit_events_insert_tenant" ON public.audit_events;
CREATE POLICY "audit_events_insert_tenant" ON public.audit_events
  FOR INSERT WITH CHECK (tenant_id = public.emura_current_tenant_id() AND actor_id = auth.uid());

DROP POLICY IF EXISTS "backup_master_only" ON public.backup_jobs;
CREATE POLICY "backup_master_only" ON public.backup_jobs
  FOR ALL USING (tenant_id = public.emura_current_tenant_id() AND public.emura_current_role() = 'MASTER');

DROP POLICY IF EXISTS "idempotency_own" ON public.idempotency_keys;
CREATE POLICY "idempotency_own" ON public.idempotency_keys
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND actor_id = auth.uid());

-- Grant ke role authenticated
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON
  public.tenants, public.stores, public.profiles, public.role_permissions,
  public.categories, public.brands, public.units, public.suppliers, public.products,
  public.cash_accounts, public.deposit_accounts, public.customers, public.customer_discount_rules,
  public.sales, public.sale_items, public.purchases, public.purchase_items,
  public.expenses, public.cash_sessions, public.journal_entries, public.journal_lines, public.deposit_topups,
  public.audit_events, public.idempotency_keys, public.backup_jobs
TO authenticated;

GRANT INSERT, UPDATE, DELETE ON
  public.profiles, public.role_permissions, public.products, public.backup_jobs,
  public.categories, public.brands, public.units, public.suppliers,
  public.deposit_accounts, public.cash_accounts, public.customers, public.customer_discount_rules
TO authenticated;
GRANT INSERT ON public.audit_events TO authenticated;

-- RPC Manajemen Pengguna Aplikasi (Hanya MASTER)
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
  SELECT p.id, u.email::TEXT, p.username, p.full_name, p.role,
         COALESCE(s.name, 'EMURA Pusat Jakarta')::VARCHAR AS store_name, p.is_active, p.created_at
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
  SELECT id, email INTO v_target_user FROM auth.users WHERE LOWER(email) = LOWER(TRIM(p_email)) LIMIT 1;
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
  SET full_name = TRIM(p_full_name), username = LOWER(TRIM(p_username)), role = p_role, is_active = p_is_active, updated_at = NOW();
  UPDATE auth.users
  SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('emura_role', p_role::TEXT, 'tenant_id', v_tenant_id, 'store_id', v_store_id),
      updated_at = NOW()
  WHERE id = v_target_user.id;
  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data)
  VALUES (v_tenant_id, v_actor_id, 'Master Data', 'UPSERT_APP_USER', 'profiles', v_target_user.id::TEXT, 'Menetapkan profil dan level akun pengguna aplikasi',
          jsonb_build_object('email', v_target_user.email, 'username', LOWER(TRIM(p_username)), 'role', p_role::TEXT, 'is_active', p_is_active));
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
  UPDATE auth.users SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) - 'emura_role', updated_at = NOW() WHERE id = p_user_id;
  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Master Data', 'DELETE_APP_USER', 'profiles', p_user_id::TEXT, 'Menghapus profil pengguna aplikasi oleh MASTER');
END;
$$;

REVOKE ALL ON FUNCTION public.emura_master_list_users() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_upsert_user(TEXT, TEXT, TEXT, emura_role, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_delete_user(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_master_list_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_upsert_user(TEXT, TEXT, TEXT, emura_role, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_delete_user(UUID) TO authenticated;

-- Seed Matriks Izin 5 Peran & Eksekusi Bootstrap Satu Kali untuk bisnistumbuh@gmail.com
DO $$
DECLARE
  v_lock RECORD;
  v_user RECORD;
  v_tenant_id UUID;
  v_store_id UUID;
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
    {"role":"KASIR","module":"pelanggan","actions":["VIEW","CREATE"]},
    {"role":"GUDANG","module":"dashboard","actions":["VIEW"]},
    {"role":"GUDANG","module":"pembelian","actions":["VIEW","CREATE","EDIT"]},
    {"role":"GUDANG","module":"master","actions":["VIEW","CREATE","EDIT"]},
    {"role":"GUDANG","module":"laporan","actions":["VIEW"]}
  ]'::jsonb;
  v_item JSONB;
  v_act TEXT;
BEGIN
  SELECT * INTO v_lock FROM public.system_bootstrap_state WHERE lock_key = 'FIRST_MASTER' FOR UPDATE;

  IF NOT v_lock.is_completed THEN
    SELECT id, email INTO v_user FROM auth.users WHERE LOWER(email) = 'bisnistumbuh@gmail.com' LIMIT 1;
    IF v_user.id IS NULL THEN
      RAISE EXCEPTION 'Akun bisnistumbuh@gmail.com belum ditemukan di Supabase Authentication. Buat akun di Authentication -> Users terlebih dahulu.';
    END IF;

    SELECT id INTO v_tenant_id FROM public.tenants WHERE code = 'EMURA-01' LIMIT 1;
    IF v_tenant_id IS NULL THEN
      INSERT INTO public.tenants (code, name, timezone, is_active)
      VALUES ('EMURA-01', 'PT Emura Ritel Nusantara', 'Asia/Jakarta', TRUE)
      RETURNING id INTO v_tenant_id;
    END IF;

    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id AND code = 'TOKO-01' LIMIT 1;
    IF v_store_id IS NULL THEN
      INSERT INTO public.stores (tenant_id, code, name, is_active)
      VALUES (v_tenant_id, 'TOKO-01', 'EMURA Pusat Jakarta', TRUE)
      RETURNING id INTO v_store_id;
    END IF;

    INSERT INTO public.profiles (id, tenant_id, store_id, full_name, username, role, is_active)
    VALUES (v_user.id, v_tenant_id, v_store_id, 'Master Sistem', 'master', 'MASTER', TRUE)
    ON CONFLICT (id) DO UPDATE
    SET full_name = 'Master Sistem', username = 'master', role = 'MASTER', is_active = TRUE, updated_at = NOW();

    UPDATE auth.users
    SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
          'emura_role', 'MASTER',
          'tenant_id', v_tenant_id,
          'store_id', v_store_id
        ),
        updated_at = NOW()
    WHERE id = v_user.id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_entries)
    LOOP
      FOR v_act IN SELECT jsonb_array_elements_text(v_item -> 'actions')
      LOOP
        INSERT INTO public.role_permissions (tenant_id, role, module_code, action, allowed)
        VALUES (v_tenant_id, (v_item ->> 'role')::emura_role, v_item ->> 'module', v_act::emura_action, TRUE)
        ON CONFLICT (tenant_id, role, module_code, action) DO UPDATE SET allowed = TRUE, updated_at = NOW();
      END LOOP;
    END LOOP;

    INSERT INTO public.audit_events (
      tenant_id, actor_id, module_code, action, entity_name, entity_id, reason, after_data
    ) VALUES (
      v_tenant_id, v_user.id, 'Pengaturan', 'BOOTSTRAP_FIRST_MASTER', 'profiles', v_user.id::text,
      'Bootstrap satu kali pemilik proyek EMURA APP',
      jsonb_build_object('email', v_user.email, 'username', 'master', 'full_name', 'Master Sistem', 'role', 'MASTER', 'is_active', TRUE)
    );

    UPDATE public.system_bootstrap_state
    SET is_completed = TRUE,
        bootstrapped_user_id = v_user.id,
        bootstrapped_email = v_user.email,
        completed_at = NOW(),
        disabled_at = NOW()
    WHERE lock_key = 'FIRST_MASTER';
  END IF;

  FOR v_tenant_id IN SELECT id FROM public.tenants LOOP
    INSERT INTO public.role_permissions (tenant_id, role, module_code, action, allowed)
    VALUES
      (v_tenant_id, 'GUDANG', 'dashboard', 'VIEW', TRUE),
      (v_tenant_id, 'GUDANG', 'pembelian', 'VIEW', TRUE),
      (v_tenant_id, 'GUDANG', 'pembelian', 'CREATE', TRUE),
      (v_tenant_id, 'GUDANG', 'pembelian', 'EDIT', TRUE),
      (v_tenant_id, 'GUDANG', 'master', 'VIEW', TRUE),
      (v_tenant_id, 'GUDANG', 'master', 'CREATE', TRUE),
      (v_tenant_id, 'GUDANG', 'master', 'EDIT', TRUE),
      (v_tenant_id, 'GUDANG', 'laporan', 'VIEW', TRUE)
    ON CONFLICT (tenant_id, role, module_code, action) DO UPDATE SET allowed = TRUE, updated_at = NOW();
  END LOOP;
END $$;

-- RPC Pembelian Barang, Pelunasan AP, Top Up Deposit, Mutasi Kas, Biaya/Modal, POS, & Reset Master Data
CREATE OR REPLACE FUNCTION public.emura_post_purchase(
  p_supplier_id UUID,
  p_supplier_invoice_no TEXT,
  p_purchase_date DATE,
  p_payment_method TEXT,
  p_cash_account_id UUID,
  p_other_cost NUMERIC,
  p_notes TEXT,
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
  v_supplier RECORD;
  v_cash RECORD;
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
  v_other_cost NUMERIC(18,2) := GREATEST(0, COALESCE(p_other_cost, 0));
  v_grand_total NUMERIC(18,2) := 0;
  v_payment_method VARCHAR(24) := UPPER(COALESCE(p_payment_method, 'KREDIT'));
  v_payment_status VARCHAR(24);
  v_invoice_number VARCHAR(48);
  v_purchase_id UUID;
  v_journal_id UUID;
  v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG') THEN RAISE EXCEPTION 'Akses ditolak untuk mencatat pembelian barang.'; END IF;
  IF v_payment_method NOT IN ('KREDIT', 'TUNAI_KAS') THEN RAISE EXCEPTION 'Metode pembayaran pembelian tidak valid.'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'Minimal 1 item barang wajib dimasukkan.'; END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id = p_supplier_id AND tenant_id = v_tenant_id AND is_active = TRUE;
  IF v_supplier.id IS NULL THEN RAISE EXCEPTION 'Supplier aktif tidak ditemukan.'; END IF;

  SELECT store_id INTO v_store_id FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty pembelian harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_prod.item_id IS NULL OR v_prod.product_type <> 'FISIK' THEN RAISE EXCEPTION 'Produk fisik tidak ditemukan.'; END IF;
    v_subtotal := v_subtotal + ROUND(v_qty * v_unit_cost, 2);
  END LOOP;

  v_grand_total := ROUND(v_subtotal + v_other_cost, 2);
  IF v_grand_total <= 0 THEN RAISE EXCEPTION 'Grand total pembelian harus lebih dari 0.'; END IF;

  IF v_payment_method = 'TUNAI_KAS' THEN
    SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_cash.id IS NULL THEN RAISE EXCEPTION 'Rekening KAS pembayaran wajib dipilih.'; END IF;
    IF v_cash.current_balance < v_grand_total THEN RAISE EXCEPTION 'Saldo % tidak mencukupi.', v_cash.name; END IF;
    UPDATE public.cash_accounts SET current_balance = current_balance - v_grand_total WHERE id = v_cash.id AND tenant_id = v_tenant_id;
    v_payment_status := 'LUNAS';
  ELSE
    v_payment_status := 'BELUM_LUNAS';
  END IF;

  v_invoice_number := 'PO-' || TO_CHAR(COALESCE(p_purchase_date, CURRENT_DATE), 'YYYYMMDD') || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));
  INSERT INTO public.purchases (
    tenant_id, store_id, invoice_number, supplier_invoice_no, purchase_date, supplier_id, supplier_name,
    payment_method, cash_account_id, payment_status, subtotal, other_cost, grand_total, paid_amount, remaining_debt, notes, created_by
  ) VALUES (
    v_tenant_id, v_store_id, v_invoice_number, NULLIF(TRIM(COALESCE(p_supplier_invoice_no, '')), ''),
    COALESCE(p_purchase_date, CURRENT_DATE), v_supplier.id, v_supplier.name, v_payment_method,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_cash.id ELSE NULL END, v_payment_status,
    v_subtotal, v_other_cost, v_grand_total,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN v_grand_total ELSE 0 END,
    CASE WHEN v_payment_method = 'TUNAI_KAS' THEN 0 ELSE v_grand_total END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id
  ) RETURNING id INTO v_purchase_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    v_unit_cost := GREATEST(0, COALESCE((v_item ->> 'unit_cost')::NUMERIC, 0));
    v_line_total := ROUND(v_qty * v_unit_cost, 2);
    v_expiry := NULLIF(TRIM(COALESCE(v_item ->> 'expiry_date', '')), '')::DATE;
    v_warranty_months := GREATEST(0, COALESCE((v_item ->> 'warranty_months')::INTEGER, 0));
    v_warranty_until := NULLIF(TRIM(COALESCE(v_item ->> 'warranty_until', '')), '')::DATE;
    IF v_warranty_months > 0 AND v_warranty_until IS NULL THEN
      v_warranty_until := (COALESCE(p_purchase_date, CURRENT_DATE) + (v_warranty_months || ' months')::INTERVAL)::DATE;
    END IF;
    SELECT p.*, c.code AS cat_code INTO v_prod FROM public.products p LEFT JOIN public.categories c ON c.id = p.category_id WHERE p.item_id = v_product_id AND p.tenant_id = v_tenant_id;
    INSERT INTO public.purchase_items (tenant_id, purchase_id, product_id, sku, item_name, category_code, qty, unit_cost, line_total, expiry_date, warranty_months, warranty_until)
    VALUES (v_tenant_id, v_purchase_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.cat_code, v_qty, v_unit_cost, v_line_total, v_expiry, v_warranty_months, v_warranty_until);
    UPDATE public.products
    SET stock_qty = stock_qty + v_qty, purchase_price = v_unit_cost, supplier_id = COALESCE(supplier_id, v_supplier.id),
        expiry_date = COALESCE(v_expiry, expiry_date),
        warranty_months = CASE WHEN v_warranty_months > 0 THEN v_warranty_months ELSE warranty_months END,
        updated_by = v_actor_id, updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_store_id, COALESCE(p_purchase_date, CURRENT_DATE), 'PURCHASE', v_purchase_id, v_invoice_number, 'Pembelian Barang ' || v_invoice_number || ' dari ' || v_supplier.name, v_actor_id)
  RETURNING id INTO v_journal_id;
  IF v_subtotal > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', v_subtotal, 0);
  END IF;
  IF v_other_cost > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '5102', 'Biaya Angkut & Lain Pembelian', v_other_cost, 0);
  END IF;
  IF v_payment_method = 'KREDIT' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_supplier.name || ')', 0, v_grand_total);
  ELSE
    v_cash_gl_code := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_grand_total);
  END IF;
  RETURN jsonb_build_object('purchase_id', v_purchase_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_pay_purchase_ap(p_purchase_id UUID, p_cash_account_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
  v_pur RECORD; v_cash RECORD; v_journal_id UUID; v_cash_gl_code VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN RAISE EXCEPTION 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat melunasi utang supplier.'; END IF;
  SELECT * INTO v_pur FROM public.purchases WHERE id = p_purchase_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_pur.id IS NULL OR v_pur.remaining_debt <= 0 THEN RAISE EXCEPTION 'Faktur tidak memiliki sisa utang.'; END IF;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL OR v_cash.current_balance < v_pur.remaining_debt THEN RAISE EXCEPTION 'Saldo KAS tidak mencukupi.'; END IF;
  UPDATE public.cash_accounts SET current_balance = current_balance - v_pur.remaining_debt WHERE id = v_cash.id;
  UPDATE public.purchases SET payment_status = 'LUNAS', cash_account_id = v_cash.id, paid_amount = grand_total, remaining_debt = 0 WHERE id = v_pur.id;
  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_pur.store_id, CURRENT_DATE, 'AP_PAYMENT', v_pur.id, 'AP-' || v_pur.invoice_number, 'Pelunasan Utang ' || v_pur.invoice_number || ' via ' || v_cash.name, v_actor_id)
  RETURNING id INTO v_journal_id;
  v_cash_gl_code := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES
    (v_tenant_id, v_journal_id, '2101', 'Utang Supplier (' || v_pur.supplier_name || ')', v_pur.remaining_debt, 0),
    (v_tenant_id, v_journal_id, v_cash_gl_code, v_cash.name, 0, v_pur.remaining_debt);
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_post_deposit_topup(p_deposit_account_id UUID, p_cash_account_id UUID, p_nominal NUMERIC, p_admin_fee NUMERIC, p_notes TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
  v_dep RECORD; v_cash RECORD; v_nominal NUMERIC(18,2) := GREATEST(0, COALESCE(p_nominal, 0)); v_admin NUMERIC(18,2) := GREATEST(0, COALESCE(p_admin_fee, 0));
  v_total_out NUMERIC(18,2) := ROUND(v_nominal + v_admin, 2); v_topup_no VARCHAR(48); v_topup_id UUID; v_journal_id UUID; v_cash_gl VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN') THEN RAISE EXCEPTION 'Akses ditolak untuk Top Up Deposit.'; END IF;
  IF v_nominal <= 0 THEN RAISE EXCEPTION 'Nominal harus lebih dari 0.'; END IF;
  SELECT * INTO v_dep FROM public.deposit_accounts WHERE id = p_deposit_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_dep.id IS NULL OR v_cash.id IS NULL OR v_cash.current_balance < v_total_out THEN RAISE EXCEPTION 'Saldo KAS tidak mencukupi atau akun tidak ditemukan.'; END IF;
  v_topup_no := 'DEP-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');
  UPDATE public.deposit_accounts SET current_balance = current_balance + v_nominal WHERE id = v_dep.id;
  UPDATE public.cash_accounts SET current_balance = current_balance - v_total_out WHERE id = v_cash.id;
  INSERT INTO public.deposit_topups (tenant_id, store_id, topup_number, deposit_account_id, cash_account_id, nominal, admin_fee, notes, created_by)
  VALUES (v_tenant_id, v_cash.store_id, v_topup_no, v_dep.id, v_cash.id, v_nominal, v_admin, NULLIF(TRIM(COALESCE(p_notes, '')), ''), v_actor_id) RETURNING id INTO v_topup_id;
  IF v_admin > 0 THEN
    INSERT INTO public.expenses (tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by)
    VALUES (v_tenant_id, v_cash.store_id, 'ADM-' || v_topup_no, 'ADMIN_BANK', CURRENT_DATE, 'Biaya Admin Top Up ' || v_dep.provider_name, v_cash.id, v_admin, v_actor_id);
  END IF;
  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_cash.store_id, CURRENT_DATE, 'DEPOSIT_TOPUP', v_topup_id, v_topup_no, 'Top Up Deposit ' || v_dep.account_name, v_actor_id) RETURNING id INTO v_journal_id;
  v_cash_gl := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit (' || v_dep.provider_name || ')', v_nominal, 0);
  IF v_admin > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '6105', 'Beban Admin Bank Top Up Deposit', v_admin, 0); END IF;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, 0, v_total_out);
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_post_internal_transfer(p_from_cash_account_id UUID, p_to_cash_account_id UUID, p_amount NUMERIC, p_notes TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
  v_from RECORD; v_to RECORD; v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0)); v_journal_id UUID; v_ref_no VARCHAR(48);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN RAISE EXCEPTION 'Akses ditolak untuk mutasi kas.'; END IF;
  IF p_from_cash_account_id = p_to_cash_account_id OR v_amount <= 0 THEN RAISE EXCEPTION 'Mutasi internal tidak valid.'; END IF;
  SELECT * INTO v_from FROM public.cash_accounts WHERE id = p_from_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  SELECT * INTO v_to FROM public.cash_accounts WHERE id = p_to_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_from.id IS NULL OR v_to.id IS NULL OR v_from.current_balance < v_amount THEN RAISE EXCEPTION 'Saldo sumber tidak mencukupi.'; END IF;
  UPDATE public.cash_accounts SET current_balance = current_balance - v_amount WHERE id = v_from.id;
  UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_to.id;
  v_ref_no := 'TRF-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');
  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_from.store_id, CURRENT_DATE, 'INTERNAL_TRANSFER', gen_random_uuid(), v_ref_no, 'Mutasi Internal: ' || v_from.name || ' -> ' || v_to.name, v_actor_id) RETURNING id INTO v_journal_id;
  INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES
    (v_tenant_id, v_journal_id, CASE v_to.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_to.name, v_amount, 0),
    (v_tenant_id, v_journal_id, CASE v_from.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END, v_from.name, 0, v_amount);
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_post_expense(p_entry_type TEXT, p_description TEXT, p_cash_account_id UUID, p_amount NUMERIC, p_entry_date DATE)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
  v_cash RECORD; v_type VARCHAR(24) := UPPER(COALESCE(p_entry_type, 'OPERASIONAL')); v_amount NUMERIC(18,2) := GREATEST(0, COALESCE(p_amount, 0));
  v_exp_code VARCHAR(48); v_exp_id UUID; v_journal_id UUID; v_cash_gl VARCHAR(16);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN') THEN RAISE EXCEPTION 'Akses ditolak untuk mencatat biaya/modal.'; END IF;
  IF v_type NOT IN ('OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL') OR v_amount <= 0 THEN RAISE EXCEPTION 'Data biaya/modal tidak valid.'; END IF;
  SELECT * INTO v_cash FROM public.cash_accounts WHERE id = p_cash_account_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF v_cash.id IS NULL OR (v_type <> 'MODAL' AND v_cash.current_balance < v_amount) THEN RAISE EXCEPTION 'Saldo KAS tidak mencukupi.'; END IF;
  IF v_type = 'MODAL' THEN UPDATE public.cash_accounts SET current_balance = current_balance + v_amount WHERE id = v_cash.id;
  ELSE UPDATE public.cash_accounts SET current_balance = current_balance - v_amount WHERE id = v_cash.id; END IF;
  v_exp_code := (CASE v_type WHEN 'MODAL' THEN 'MDL-' WHEN 'PRIVE' THEN 'PRV-' ELSE 'BOP-' END) || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS');
  INSERT INTO public.expenses (tenant_id, store_id, expense_code, entry_type, entry_date, description, cash_account_id, amount, created_by)
  VALUES (v_tenant_id, v_cash.store_id, v_exp_code, v_type, COALESCE(p_entry_date, CURRENT_DATE), TRIM(p_description), v_cash.id, v_amount, v_actor_id) RETURNING id INTO v_exp_id;
  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_cash.store_id, COALESCE(p_entry_date, CURRENT_DATE), CASE WHEN v_type IN ('MODAL', 'PRIVE') THEN 'CAPITAL' ELSE 'EXPENSE' END, v_exp_id, v_exp_code, v_type || ': ' || TRIM(p_description), v_actor_id) RETURNING id INTO v_journal_id;
  v_cash_gl := CASE v_cash.account_type WHEN 'TUNAI' THEN '1101' WHEN 'QRIS' THEN '1104' WHEN 'EWALLET' THEN '1105' ELSE '1102' END;
  IF v_type = 'MODAL' THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, v_amount, 0), (v_tenant_id, v_journal_id, '3101', 'Modal Pemilik', 0, v_amount);
  ELSE
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES
      (v_tenant_id, v_journal_id, CASE v_type WHEN 'PRIVE' THEN '3201' WHEN 'ADMIN_BANK' THEN '6105' ELSE '6101' END, v_type || ': ' || TRIM(p_description), v_amount, 0),
      (v_tenant_id, v_journal_id, v_cash_gl, v_cash.name, 0, v_amount);
  END IF;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_post_pos_sale(
  p_customer_id UUID, p_is_unpaid BOOLEAN, p_cash_allocated NUMERIC, p_qris_allocated NUMERIC, p_transfer_allocated NUMERIC,
  p_transfer_account_id UUID, p_change_due NUMERIC, p_discount_total NUMERIC, p_idempotency_key TEXT, p_items JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
  v_store_id UUID; v_cashier_name VARCHAR(150); v_existing_sale RECORD; v_customer RECORD; v_item JSONB; v_prod RECORD;
  v_product_id UUID; v_qty NUMERIC(18,3); v_disc_unit NUMERIC(18,2); v_net_unit NUMERIC(18,2); v_line_total NUMERIC(18,2);
  v_subtotal NUMERIC(18,2) := 0; v_phys_cogs NUMERIC(18,2) := 0; v_dig_cogs NUMERIC(18,2) := 0; v_cogs_total NUMERIC(18,2) := 0;
  v_discount_total NUMERIC(18,2) := GREATEST(0, COALESCE(p_discount_total, 0)); v_grand_total NUMERIC(18,2) := 0;
  v_cash_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_cash_allocated, 0)); v_qris_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_qris_allocated, 0)); v_transfer_alloc NUMERIC(18,2) := GREATEST(0, COALESCE(p_transfer_allocated, 0));
  v_paid_total NUMERIC(18,2) := 0; v_receivable NUMERIC(18,2) := 0; v_payment_status VARCHAR(24); v_invoice_number VARCHAR(48);
  v_sale_id UUID; v_journal_id UUID; v_safe_transfer_acc UUID := NULL; v_transfer_acc_name VARCHAR(120) := 'Bank Transfer';
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'KASIR') THEN RAISE EXCEPTION 'Akses ditolak untuk transaksi POS.'; END IF;
  SELECT id, invoice_number, grand_total INTO v_existing_sale FROM public.sales WHERE tenant_id = v_tenant_id AND idempotency_key = TRIM(p_idempotency_key) LIMIT 1;
  IF v_existing_sale.id IS NOT NULL THEN RETURN jsonb_build_object('sale_id', v_existing_sale.id, 'invoice_number', v_existing_sale.invoice_number, 'grand_total', v_existing_sale.grand_total); END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'Keranjang transaksi POS masih kosong.'; END IF;
  SELECT store_id, full_name INTO v_store_id, v_cashier_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_store_id IS NULL THEN SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1; END IF;
  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF v_customer.id IS NULL THEN RAISE EXCEPTION 'Data pelanggan tidak ditemukan.'; END IF;
  END IF;
  IF COALESCE(p_is_unpaid, FALSE) AND (v_customer.id IS NULL OR v_customer.code = 'UMUM') THEN RAISE EXCEPTION 'Mode Belum Dibayar wajib memilih pelanggan terdaftar selain UMUM.'; END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID; v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty item harus lebih dari 0.'; END IF;
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id AND is_active = TRUE FOR UPDATE;
    IF v_prod.item_id IS NULL THEN RAISE EXCEPTION 'Produk tidak ditemukan atau nonaktif.'; END IF;
    IF v_prod.product_type = 'FISIK' AND v_prod.stock_qty < v_qty THEN RAISE EXCEPTION 'Stok % tidak mencukupi.', v_prod.item_name; END IF;
    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_qty, 2);
    IF v_prod.product_type = 'FISIK' THEN v_phys_cogs := v_phys_cogs + ROUND(v_prod.purchase_price * v_qty, 2); ELSE v_dig_cogs := v_dig_cogs + ROUND(v_prod.purchase_price * v_qty, 2); END IF;
  END LOOP;
  v_cogs_total := ROUND(v_phys_cogs + v_dig_cogs, 2);
  v_grand_total := GREATEST(0, ROUND(v_subtotal - v_discount_total, 2));
  IF COALESCE(p_is_unpaid, FALSE) THEN
    v_cash_alloc := 0; v_qris_alloc := 0; v_transfer_alloc := 0; v_receivable := v_grand_total; v_payment_status := 'BELUM_DIBAYAR';
  ELSE
    v_paid_total := v_cash_alloc + v_qris_alloc + v_transfer_alloc;
    IF v_paid_total + 0.01 < v_grand_total THEN RAISE EXCEPTION 'Nominal pembayaran kurang dari total tagihan nota.'; END IF;
    v_receivable := 0; v_payment_status := 'LUNAS';
  END IF;
  IF p_transfer_account_id IS NOT NULL THEN SELECT id, name INTO v_safe_transfer_acc, v_transfer_acc_name FROM public.cash_accounts WHERE id = p_transfer_account_id AND tenant_id = v_tenant_id LIMIT 1; END IF;
  v_invoice_number := 'INV-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS') || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 4));
  INSERT INTO public.sales (tenant_id, store_id, invoice_number, customer_id, payment_status, subtotal, discount_total, grand_total, cogs_total, idempotency_key, created_by, cashier_name, cash_allocated, qris_allocated, transfer_allocated, receivable_amount, change_due, transfer_account_id)
  VALUES (v_tenant_id, v_store_id, v_invoice_number, p_customer_id, v_payment_status, v_subtotal, v_discount_total, v_grand_total, v_cogs_total, TRIM(p_idempotency_key), v_actor_id, COALESCE(v_cashier_name, 'Kasir'), v_cash_alloc, v_qris_alloc, v_transfer_alloc, v_receivable, GREATEST(0, COALESCE(p_change_due, 0)), v_safe_transfer_acc)
  RETURNING id INTO v_sale_id;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item ->> 'product_id')::UUID; v_qty := COALESCE((v_item ->> 'qty')::NUMERIC, 0); v_disc_unit := GREATEST(0, COALESCE((v_item ->> 'discount_per_unit')::NUMERIC, 0));
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    v_net_unit := GREATEST(0, v_prod.selling_price - v_disc_unit); v_line_total := ROUND(v_net_unit * v_qty, 2);
    INSERT INTO public.sale_items (tenant_id, sale_id, product_id, sku, item_name, product_type, qty, unit_price, purchase_price, line_total)
    VALUES (v_tenant_id, v_sale_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_prod.product_type, v_qty, v_net_unit, v_prod.purchase_price, v_line_total);
    IF v_prod.product_type = 'FISIK' THEN UPDATE public.products SET stock_qty = GREATEST(0, stock_qty - v_qty), updated_by = v_actor_id, updated_at = NOW() WHERE item_id = v_prod.item_id; END IF;
  END LOOP;
  IF v_cash_alloc > 0 THEN UPDATE public.cash_accounts SET current_balance = current_balance + v_cash_alloc WHERE id = (SELECT id FROM public.cash_accounts WHERE tenant_id = v_tenant_id AND account_type = 'TUNAI' AND is_active = TRUE ORDER BY created_at LIMIT 1); END IF;
  IF v_qris_alloc > 0 THEN UPDATE public.cash_accounts SET current_balance = current_balance + v_qris_alloc WHERE id = (SELECT id FROM public.cash_accounts WHERE tenant_id = v_tenant_id AND account_type = 'QRIS' AND is_active = TRUE ORDER BY created_at LIMIT 1); END IF;
  IF v_transfer_alloc > 0 AND v_safe_transfer_acc IS NOT NULL THEN UPDATE public.cash_accounts SET current_balance = current_balance + v_transfer_alloc WHERE id = v_safe_transfer_acc AND tenant_id = v_tenant_id; END IF;
  IF v_customer.id IS NOT NULL THEN
    UPDATE public.customers SET total_paid = total_paid + (v_cash_alloc + v_qris_alloc + v_transfer_alloc), receivable_balance = receivable_balance + v_receivable, points_balance = points_balance + FLOOR((v_cash_alloc + v_qris_alloc + v_transfer_alloc) / 10000) WHERE id = v_customer.id;
  END IF;
  INSERT INTO public.journal_entries (tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by)
  VALUES (v_tenant_id, v_store_id, CURRENT_DATE, 'POS_SALE', v_sale_id, v_invoice_number, 'Penjualan POS ' || v_invoice_number || ' (' || v_payment_status || ')', v_actor_id) RETURNING id INTO v_journal_id;
  IF v_cash_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1101', 'Kas Laci Tunai Toko', v_cash_alloc, 0); END IF;
  IF v_qris_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1104', 'QRIS Settlement Emura', v_qris_alloc, 0); END IF;
  IF v_transfer_alloc > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1102', COALESCE(v_transfer_acc_name, 'Bank Transfer'), v_transfer_alloc, 0); END IF;
  IF v_receivable > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1201', 'Piutang Pelanggan (Belum Dibayar)', v_receivable, 0); END IF;
  IF (v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable) > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '4101', 'Pendapatan Penjualan Ritel', 0, v_cash_alloc + v_qris_alloc + v_transfer_alloc + v_receivable);
  END IF;
  IF v_cogs_total > 0 THEN
    INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '5101', 'Harga Pokok Penjualan (HPP)', v_cogs_total, 0);
    IF v_phys_cogs > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang', 0, v_phys_cogs); END IF;
    IF v_dig_cogs > 0 THEN INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit) VALUES (v_tenant_id, v_journal_id, '1302', 'Saldo Deposit Digital', 0, v_dig_cogs); END IF;
  END IF;
  RETURN jsonb_build_object('sale_id', v_sale_id, 'invoice_number', v_invoice_number, 'grand_total', v_grand_total);
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_master_reset_all()
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor_id UUID := auth.uid(); v_tenant_id UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN RAISE EXCEPTION 'Sesi pengguna tidak valid.'; END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan Master Data.'; END IF;
  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  DELETE FROM public.journal_lines WHERE tenant_id = v_tenant_id;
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
  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (v_tenant_id, v_actor_id, 'Master Data', 'RESET_ALL_MASTER', 'tenant_master', v_tenant_id::TEXT, 'Menghapus keseluruhan master data, pembelian, deposit, dan jurnal untuk entri ulang dari awal');
  RETURN TRUE;
END;
$$;

-- =========================================================================
-- SINKRONISASI TAHAP V2 (0008): Gudang/Toko, Biaya Custom, Piutang & Poin,
-- Ceklist Hak Akses per Akun, Reset 2 Mode, & Restore Backup JSON Lokal
-- =========================================================================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS stock_gudang NUMERIC(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stock_toko NUMERIC(18,3) NOT NULL DEFAULT 0;

UPDATE public.products
SET stock_toko = GREATEST(0, stock_qty), stock_gudang = 0
WHERE stock_gudang = 0 AND stock_toko = 0 AND stock_qty > 0;

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS target_location VARCHAR(16) NOT NULL DEFAULT 'GUDANG';
ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_target_location_check;
ALTER TABLE public.purchases ADD CONSTRAINT purchases_target_location_check CHECK (target_location IN ('GUDANG', 'TOKO'));

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  transfer_number VARCHAR(48) NOT NULL,
  transfer_date DATE NOT NULL DEFAULT CURRENT_DATE,
  from_location VARCHAR(16) NOT NULL DEFAULT 'GUDANG' CHECK (from_location IN ('GUDANG', 'TOKO')),
  to_location VARCHAR(16) NOT NULL DEFAULT 'TOKO' CHECK (to_location IN ('GUDANG', 'TOKO')),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, transfer_number)
);

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  transfer_id UUID NOT NULL REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  sku VARCHAR(64) NOT NULL,
  item_name VARCHAR(200) NOT NULL,
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.custom_expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  account_code VARCHAR(16) NOT NULL DEFAULT '6109',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS custom_category_id UUID REFERENCES public.custom_expense_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS custom_category_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS account_code VARCHAR(16);

CREATE TABLE IF NOT EXISTS public.customer_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  payment_number VARCHAR(48) NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_name VARCHAR(150) NOT NULL,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  cash_account_name VARCHAR(120) NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  points_earned NUMERIC(18,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, payment_number)
);

CREATE TABLE IF NOT EXISTS public.reward_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  redemption_number VARCHAR(48) NOT NULL,
  redemption_date DATE NOT NULL DEFAULT CURRENT_DATE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_name VARCHAR(150) NOT NULL,
  reward_type VARCHAR(24) NOT NULL CHECK (reward_type IN ('DISKON_TAGIHAN', 'HADIAH_BARANG')),
  points_used NUMERIC(18,2) NOT NULL CHECK (points_used > 0),
  discount_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  voucher_code VARCHAR(48),
  product_id UUID,
  product_sku VARCHAR(64),
  product_name VARCHAR(200),
  qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, redemption_number)
);

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS reward_redemption_id UUID REFERENCES public.reward_redemptions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reward_discount_amount NUMERIC(18,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module_access JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensitive_finance_allowed BOOLEAN,
  updated_by UUID REFERENCES auth.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE OR REPLACE FUNCTION public.emura_user_has_module(p_module TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_uid UUID := auth.uid(); v_tenant UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role(); v_override JSONB;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR v_role IS NULL THEN RETURN FALSE; END IF;
  IF v_role = 'MASTER' AND p_module = 'pengaturan' THEN RETURN TRUE; END IF;
  SELECT module_access INTO v_override FROM public.user_permission_overrides WHERE tenant_id = v_tenant AND user_id = v_uid LIMIT 1;
  IF v_override IS NOT NULL AND v_override ? p_module THEN RETURN COALESCE((v_override ->> p_module)::BOOLEAN, FALSE); END IF;
  RETURN CASE p_module
    WHEN 'dashboard' THEN TRUE
    WHEN 'pos' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pembelian' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'master' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'GUDANG')
    WHEN 'akuntansi' THEN v_role IN ('MASTER', 'OWNER', 'KEUANGAN')
    WHEN 'laporan' THEN TRUE
    WHEN 'pelanggan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')
    WHEN 'pengaturan' THEN v_role IN ('MASTER', 'OWNER')
    ELSE FALSE
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.emura_user_can_view_finance()
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_uid UUID := auth.uid(); v_tenant UUID := public.emura_current_tenant_id(); v_role emura_role := public.emura_current_role(); v_flag BOOLEAN;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR v_role IS NULL THEN RETURN FALSE; END IF;
  SELECT sensitive_finance_allowed INTO v_flag FROM public.user_permission_overrides WHERE tenant_id = v_tenant AND user_id = v_uid LIMIT 1;
  IF v_flag IS NOT NULL THEN RETURN v_flag; END IF;
  RETURN v_role IN ('MASTER', 'OWNER', 'KEUANGAN');
END;
$$;

ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stock_transfers_select_policy" ON public.stock_transfers;
CREATE POLICY "stock_transfers_select_policy" ON public.stock_transfers FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('pembelian'));
DROP POLICY IF EXISTS "stock_transfer_items_select_policy" ON public.stock_transfer_items;
CREATE POLICY "stock_transfer_items_select_policy" ON public.stock_transfer_items FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('pembelian'));
DROP POLICY IF EXISTS "custom_expense_categories_select_policy" ON public.custom_expense_categories;
CREATE POLICY "custom_expense_categories_select_policy" ON public.custom_expense_categories FOR SELECT USING (tenant_id = public.emura_current_tenant_id());
DROP POLICY IF EXISTS "customer_payments_select_policy" ON public.customer_payments;
CREATE POLICY "customer_payments_select_policy" ON public.customer_payments FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_user_has_module('pelanggan') OR public.emura_user_can_view_finance()));
DROP POLICY IF EXISTS "reward_redemptions_select_policy" ON public.reward_redemptions;
CREATE POLICY "reward_redemptions_select_policy" ON public.reward_redemptions FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (public.emura_user_has_module('pelanggan') OR public.emura_user_has_module('pos')));
DROP POLICY IF EXISTS "user_permission_overrides_select_policy" ON public.user_permission_overrides;
CREATE POLICY "user_permission_overrides_select_policy" ON public.user_permission_overrides FOR SELECT USING (tenant_id = public.emura_current_tenant_id() AND (user_id = auth.uid() OR public.emura_current_role() IN ('MASTER', 'OWNER')));

GRANT SELECT ON public.stock_transfers, public.stock_transfer_items, public.custom_expense_categories, public.customer_payments, public.reward_redemptions, public.user_permission_overrides TO authenticated;

REVOKE ALL ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_pay_purchase_ap(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.emura_user_has_module(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_user_can_view_finance() TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_pos_sale(UUID, BOOLEAN, NUMERIC, NUMERIC, NUMERIC, UUID, NUMERIC, NUMERIC, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_purchase(UUID, TEXT, DATE, TEXT, UUID, NUMERIC, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_pay_purchase_ap(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_deposit_topup(UUID, UUID, NUMERIC, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_internal_transfer(UUID, UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

-- =========================================================================
-- SINKRONISASI 0009: Kategori Produk Custom & Integrasi Saldo Digital Deposit
-- =========================================================================
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS product_type VARCHAR(24) NOT NULL DEFAULT 'FISIK' CHECK (product_type IN ('FISIK', 'SALDO_DIGITAL')),
  ADD COLUMN IF NOT EXISTS lifecycle_type VARCHAR(16) NOT NULL DEFAULT 'NONE' CHECK (lifecycle_type IN ('NONE', 'EXPIRY', 'WARRANTY')),
  ADD COLUMN IF NOT EXISTS description TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_tenant_norm_name
  ON public.categories (tenant_id, LOWER(TRIM(name)));

DROP POLICY IF EXISTS "categories_insert_policy" ON public.categories;
CREATE POLICY "categories_insert_policy" ON public.categories FOR INSERT
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));
DROP POLICY IF EXISTS "categories_update_policy" ON public.categories;
CREATE POLICY "categories_update_policy" ON public.categories FOR UPDATE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'))
  WITH CHECK (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));
DROP POLICY IF EXISTS "categories_delete_policy" ON public.categories;
CREATE POLICY "categories_delete_policy" ON public.categories FOR DELETE
  USING (tenant_id = public.emura_current_tenant_id() AND public.emura_user_has_module('master'));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.categories TO authenticated;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS deposit_account_id UUID REFERENCES public.deposit_accounts(id) ON DELETE SET NULL;

ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS deposit_account_id UUID REFERENCES public.deposit_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deposit_account_name VARCHAR(150);

-- Pastikan fungsi bootstrap tidak tersisa aktif
DROP FUNCTION IF EXISTS public.bootstrap_first_master_user(TEXT, TEXT, TEXT);

COMMIT;

-- Wajib: segarkan schema cache PostgREST agar public.profiles langsung ditemukan
NOTIFY pgrst, 'reload schema';

