-- EMURA APP — Migrasi Tahap 1: Fondasi Tenant, Auth Profile, RBAC, Master Inti & RLS
-- Target: Supabase PostgreSQL 15+
-- Catatan Keuangan: semua nilai uang NUMERIC(18,2), qty NUMERIC(18,3), waktu TIMESTAMPTZ (Asia/Jakarta di UI).
-- Tidak ada migrasi AUTH_PEPPER_V23 atau password plaintext; seluruh akun menggunakan Supabase Auth (auth.users).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Enum Peran & Status
DO $$ BEGIN
  CREATE TYPE emura_role AS ENUM ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE emura_action AS ENUM ('VIEW', 'CREATE', 'EDIT', 'APPROVE', 'VOID', 'EXPORT', 'ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. Organisasi & Toko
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

-- 3. Profil Pengguna (Terhubung ke Supabase Auth)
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

-- 4. Matriks Izin Peran per Modul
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

-- 5. Master Referensi & Produk (FR-100)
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
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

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
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, sku)
);

-- 6. Rekening KAS & Deposit Digital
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

-- 7. Pelanggan & Poin Loyalitas (FR-500)
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(40),
  consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
  points_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

-- 8. Kerangka Transaksi Penjualan, Biaya, Kasir & Jurnal (Untuk Tahap 3–5)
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
  idempotency_key VARCHAR(100) NOT NULL,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, store_id, invoice_number),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  expense_code VARCHAR(48) NOT NULL,
  description TEXT NOT NULL,
  cash_account_id UUID NOT NULL REFERENCES public.cash_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  reference_type VARCHAR(48) NOT NULL,
  reference_id UUID NOT NULL,
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Audit Trail & Idempotency & Backup Registry (Append-Only)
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

-- 10. Fungsi Helper Keamanan & Konteks Tenant (SECURITY DEFINER stabil)
CREATE OR REPLACE FUNCTION public.emura_current_tenant_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id
  FROM public.profiles
  WHERE id = auth.uid() AND is_active = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.emura_current_role()
RETURNS emura_role
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = auth.uid() AND is_active = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.emura_is_active_user()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active = TRUE
  );
$$;

-- 11. Aktifkan Row Level Security (RLS) pada SELURUH tabel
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
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_jobs ENABLE ROW LEVEL SECURITY;

-- 12. Kebijakan RLS Ketat (Isolasi Tenant & Peran)

-- Tenants & Stores: hanya tenant sendiri dan user aktif
DROP POLICY IF EXISTS "tenant_select_own" ON public.tenants;
CREATE POLICY "tenant_select_own" ON public.tenants
  FOR SELECT USING (id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "stores_select_own_tenant" ON public.stores;
CREATE POLICY "stores_select_own_tenant" ON public.stores
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

-- Profiles: user bisa lihat profil sendiri; MASTER & OWNER bisa lihat seluruh tim tenant
DROP POLICY IF EXISTS "profiles_select_policy" ON public.profiles;
CREATE POLICY "profiles_select_policy" ON public.profiles
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      id = auth.uid()
      OR public.emura_current_role() IN ('MASTER', 'OWNER')
    )
  );

DROP POLICY IF EXISTS "profiles_manage_master_only" ON public.profiles;
CREATE POLICY "profiles_manage_master_only" ON public.profiles
  FOR ALL USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() = 'MASTER'
  )
  WITH CHECK (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() = 'MASTER'
  );

-- Role Permissions: lihat per tenant, ubah hanya MASTER
DROP POLICY IF EXISTS "role_permissions_select" ON public.role_permissions;
CREATE POLICY "role_permissions_select" ON public.role_permissions
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "role_permissions_write_master" ON public.role_permissions;
CREATE POLICY "role_permissions_write_master" ON public.role_permissions
  FOR ALL USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() = 'MASTER'
  );

-- Master Data (categories, brands, units, suppliers, products, customers):
DROP POLICY IF EXISTS "products_select_tenant" ON public.products;
CREATE POLICY "products_select_tenant" ON public.products
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "products_write_ops" ON public.products;
CREATE POLICY "products_write_ops" ON public.products
  FOR ALL USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN')
  );

DROP POLICY IF EXISTS "categories_select_tenant" ON public.categories;
CREATE POLICY "categories_select_tenant" ON public.categories
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "brands_select_tenant" ON public.brands;
CREATE POLICY "brands_select_tenant" ON public.brands
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "units_select_tenant" ON public.units;
CREATE POLICY "units_select_tenant" ON public.units
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "suppliers_select_tenant" ON public.suppliers;
CREATE POLICY "suppliers_select_tenant" ON public.suppliers
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

DROP POLICY IF EXISTS "customers_select_tenant" ON public.customers;
CREATE POLICY "customers_select_tenant" ON public.customers
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

-- Rekening KAS & Deposit: KASIR tidak boleh melihat seluruh rekening kas/saldo master tanpa izin keuangan/pimpinan
DROP POLICY IF EXISTS "cash_accounts_select_restricted" ON public.cash_accounts;
CREATE POLICY "cash_accounts_select_restricted" ON public.cash_accounts
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
  );

DROP POLICY IF EXISTS "deposit_accounts_select_tenant" ON public.deposit_accounts;
CREATE POLICY "deposit_accounts_select_tenant" ON public.deposit_accounts
  FOR SELECT USING (tenant_id = public.emura_current_tenant_id());

-- Sales: KASIR hanya melihat nota miliknya sendiri; peran lain lihat satu tenant
DROP POLICY IF EXISTS "sales_select_policy" ON public.sales;
CREATE POLICY "sales_select_policy" ON public.sales
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_current_role() IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
      OR created_by = auth.uid()
    )
  );

-- Expenses (Biaya Usaha) & Journal Entries (GL): KASIR & ADMIN dilarang keras melihat/mengubah biaya & GL
DROP POLICY IF EXISTS "expenses_select_finance" ON public.expenses;
CREATE POLICY "expenses_select_finance" ON public.expenses
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN')
  );

DROP POLICY IF EXISTS "journal_select_finance" ON public.journal_entries;
CREATE POLICY "journal_select_finance" ON public.journal_entries
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN')
  );

-- Cash Sessions (Laporan Kasir Harian): KASIR hanya melihat shift miliknya sendiri
DROP POLICY IF EXISTS "cash_sessions_select_policy" ON public.cash_sessions;
CREATE POLICY "cash_sessions_select_policy" ON public.cash_sessions
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_current_role() IN ('MASTER', 'OWNER', 'KEUANGAN')
      OR cashier_id = auth.uid()
    )
  );

-- Audit Events & Backup Jobs: hanya MASTER & OWNER (Backup hanya MASTER)
DROP POLICY IF EXISTS "audit_select_leadership" ON public.audit_events;
CREATE POLICY "audit_select_leadership" ON public.audit_events
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() IN ('MASTER', 'OWNER')
  );

DROP POLICY IF EXISTS "backup_master_only" ON public.backup_jobs;
CREATE POLICY "backup_master_only" ON public.backup_jobs
  FOR ALL USING (
    tenant_id = public.emura_current_tenant_id()
    AND public.emura_current_role() = 'MASTER'
  );

-- Idempotency keys: user aktif hanya melihat key miliknya
DROP POLICY IF EXISTS "idempotency_own" ON public.idempotency_keys;
CREATE POLICY "idempotency_own" ON public.idempotency_keys
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND actor_id = auth.uid()
  );

-- 13. Hak Akses Skema untuk Role Terautentikasi & Reload Schema Cache PostgREST
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON
  public.tenants,
  public.stores,
  public.profiles,
  public.role_permissions,
  public.categories,
  public.brands,
  public.units,
  public.suppliers,
  public.products,
  public.cash_accounts,
  public.deposit_accounts,
  public.customers,
  public.sales,
  public.expenses,
  public.cash_sessions,
  public.journal_entries,
  public.audit_events,
  public.idempotency_keys,
  public.backup_jobs
TO authenticated;

GRANT INSERT, UPDATE, DELETE ON
  public.profiles,
  public.role_permissions,
  public.products,
  public.backup_jobs
TO authenticated;

NOTIFY pgrst, 'reload schema';
