-- =============================================================================
-- EMURA APP — Migrasi 0022: Pemisahan Menu Pembelian, Mutasi Stok & Stok Opname
-- 1. RBAC Modul Terpisah: 'mutasi', 'stok_opname', dan 'saldo_digital'
-- 2. Lifecycle Status, Nomor Dokumen Atomik & Audit Trail untuk Mutasi Stok (Gudang -> Toko)
-- 3. Lifecycle Approval, "Belum Diperiksa" (NULL), & Proteksi Konflik Stok Berubah untuk Stok Opname
-- 4. Edit Terkendali & Batal/Hapus Aman dengan Rollback Stok + Jurnal GL + Reset v2
-- 5. Filter Status = 'DIPROSES' di Pergerakan Harian & Reset Transaksi
-- =============================================================================
-- Cara pakai: Jalankan seluruh file SQL ini di Supabase SQL Editor.
-- Non-destruktif & aman dijalankan ulang (idempoten).

-- 1. Kolom Status, Audit & Idempotency pada stock_transfers
ALTER TABLE public.stock_transfers
  ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'DIPROSES',
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120),
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processed_by UUID,
  ADD COLUMN IF NOT EXISTS processed_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_by UUID,
  ADD COLUMN IF NOT EXISTS updated_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID,
  ADD COLUMN IF NOT EXISTS cancelled_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

ALTER TABLE public.stock_transfers
  DROP CONSTRAINT IF EXISTS stock_transfers_status_check;
ALTER TABLE public.stock_transfers
  ADD CONSTRAINT stock_transfers_status_check
  CHECK (status IN ('DRAFT', 'DIPROSES', 'DIBATALKAN'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_transfers_idempotency
  ON public.stock_transfers(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_transfers_status_date
  ON public.stock_transfers(tenant_id, status, transfer_date DESC, created_at DESC);

-- Backfill non-destruktif untuk data lama
UPDATE public.stock_transfers
SET processed_at = COALESCE(processed_at, created_at),
    processed_by = COALESCE(processed_by, created_by),
    processed_by_name = COALESCE(NULLIF(TRIM(processed_by_name), ''), created_by_name, 'Pengguna')
WHERE status = 'DIPROSES'
  AND processed_at IS NULL;

-- Tabel counter sekuensial atomik untuk No. Mutasi (MTS-YYYYMMDD-XXXX)
CREATE TABLE IF NOT EXISTS public.stock_transfer_sequences (
  tenant_id UUID NOT NULL,
  doc_date DATE NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, doc_date)
);

CREATE OR REPLACE FUNCTION public.emura_next_stock_transfer_number(
  p_tenant_id UUID,
  p_doc_date DATE
)
RETURNS VARCHAR(48)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
  v_candidate VARCHAR(48);
  v_date DATE := COALESCE(p_doc_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
BEGIN
  LOOP
    INSERT INTO public.stock_transfer_sequences (tenant_id, doc_date, last_seq)
    VALUES (p_tenant_id, v_date, 1)
    ON CONFLICT (tenant_id, doc_date)
    DO UPDATE SET last_seq = public.stock_transfer_sequences.last_seq + 1
    RETURNING last_seq INTO v_seq;

    v_candidate := 'MTS-' || TO_CHAR(v_date, 'YYYYMMDD') || '-' || LPAD(v_seq::TEXT, 4, '0');
    IF NOT EXISTS (
      SELECT 1 FROM public.stock_transfers
      WHERE tenant_id = p_tenant_id AND transfer_number = v_candidate
    ) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;
END;
$$;

-- 2. Kolom Status, Approval, Snapshot & Audit pada stock_adjustments + Item "Belum Diperiksa"
ALTER TABLE public.stock_adjustments
  ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'DIPROSES',
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120),
  ADD COLUMN IF NOT EXISTS stock_snapshot_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS submitted_by UUID,
  ADD COLUMN IF NOT EXISTS submitted_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by UUID,
  ADD COLUMN IF NOT EXISTS approved_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejected_by UUID,
  ADD COLUMN IF NOT EXISTS rejected_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS rejected_reason TEXT,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processed_by UUID,
  ADD COLUMN IF NOT EXISTS processed_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_by UUID,
  ADD COLUMN IF NOT EXISTS updated_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID,
  ADD COLUMN IF NOT EXISTS cancelled_by_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

ALTER TABLE public.stock_adjustments
  DROP CONSTRAINT IF EXISTS stock_adjustments_status_check;
ALTER TABLE public.stock_adjustments
  ADD CONSTRAINT stock_adjustments_status_check
  CHECK (status IN ('DRAFT', 'MENUNGGU_PERSETUJUAN', 'DISETUJUI', 'DITOLAK', 'DIPROSES', 'DIBATALKAN'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_adjustments_idempotency
  ON public.stock_adjustments(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_status_loc_date
  ON public.stock_adjustments(tenant_id, status, location, adjustment_date DESC, created_at DESC);

ALTER TABLE public.stock_adjustment_items
  ALTER COLUMN actual_qty DROP NOT NULL,
  ALTER COLUMN actual_qty DROP DEFAULT;

ALTER TABLE public.stock_adjustment_items
  ADD COLUMN IF NOT EXISTS status_check VARCHAR(24) NOT NULL DEFAULT 'BELUM_DIPERIKSA',
  ADD COLUMN IF NOT EXISTS snapshot_updated_at TIMESTAMPTZ;

ALTER TABLE public.stock_adjustment_items
  DROP CONSTRAINT IF EXISTS stock_adjustment_items_status_check;
ALTER TABLE public.stock_adjustment_items
  ADD CONSTRAINT stock_adjustment_items_status_check
  CHECK (status_check IN ('BELUM_DIPERIKSA', 'SESUAI', 'KELEBIHAN', 'KEKURANGAN'));

UPDATE public.stock_adjustments
SET processed_at = COALESCE(processed_at, created_at),
    processed_by = COALESCE(processed_by, created_by),
    processed_by_name = COALESCE(NULLIF(TRIM(processed_by_name), ''), created_by_name, 'Pengguna'),
    stock_snapshot_at = COALESCE(stock_snapshot_at, created_at)
WHERE status = 'DIPROSES'
  AND processed_at IS NULL;

UPDATE public.stock_adjustment_items
SET status_check = CASE
    WHEN actual_qty IS NULL THEN 'BELUM_DIPERIKSA'
    WHEN ABS(COALESCE(diff_qty, 0)) < 0.0005 THEN 'SESUAI'
    WHEN diff_qty > 0 THEN 'KELEBIHAN'
    ELSE 'KEKURANGAN'
  END,
  snapshot_updated_at = COALESCE(snapshot_updated_at, created_at);

-- Tabel counter sekuensial atomik untuk No. Opname (OPN-YYYYMMDD-XXXX)
CREATE TABLE IF NOT EXISTS public.stock_adjustment_sequences (
  tenant_id UUID NOT NULL,
  doc_date DATE NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, doc_date)
);

CREATE OR REPLACE FUNCTION public.emura_next_stock_adjustment_number(
  p_tenant_id UUID,
  p_doc_date DATE
)
RETURNS VARCHAR(48)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
  v_candidate VARCHAR(48);
  v_date DATE := COALESCE(p_doc_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
BEGIN
  LOOP
    INSERT INTO public.stock_adjustment_sequences (tenant_id, doc_date, last_seq)
    VALUES (p_tenant_id, v_date, 1)
    ON CONFLICT (tenant_id, doc_date)
    DO UPDATE SET last_seq = public.stock_adjustment_sequences.last_seq + 1
    RETURNING last_seq INTO v_seq;

    v_candidate := 'OPN-' || TO_CHAR(v_date, 'YYYYMMDD') || '-' || LPAD(v_seq::TEXT, 4, '0');
    IF NOT EXISTS (
      SELECT 1 FROM public.stock_adjustments
      WHERE tenant_id = p_tenant_id AND adjustment_number = v_candidate
    ) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;
END;
$$;

-- 3. Perbarui RBAC emura_user_has_module untuk modul 'mutasi', 'stok_opname', 'saldo_digital'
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
    WHEN 'mutasi' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG')
    WHEN 'stok_opname' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG', 'KASIR')
    WHEN 'saldo_digital' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN')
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

-- Perbarui RLS Select Policies untuk stock_transfers & stock_adjustments
DROP POLICY IF EXISTS "stock_transfers_select_policy" ON public.stock_transfers;
CREATE POLICY "stock_transfers_select_policy" ON public.stock_transfers
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_user_has_module('mutasi')
      OR public.emura_user_has_module('pembelian')
      OR public.emura_user_has_module('laporan')
      OR public.emura_user_has_module('rekap_harian')
      OR public.emura_user_can_view_finance()
    )
  );

DROP POLICY IF EXISTS "stock_transfer_items_select_policy" ON public.stock_transfer_items;
CREATE POLICY "stock_transfer_items_select_policy" ON public.stock_transfer_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_user_has_module('mutasi')
      OR public.emura_user_has_module('pembelian')
      OR public.emura_user_has_module('laporan')
      OR public.emura_user_has_module('rekap_harian')
      OR public.emura_user_can_view_finance()
    )
  );

DROP POLICY IF EXISTS "stock_adjustments_select_policy" ON public.stock_adjustments;
CREATE POLICY "stock_adjustments_select_policy" ON public.stock_adjustments
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_user_has_module('stok_opname')
      OR public.emura_user_has_module('pembelian')
      OR public.emura_user_has_module('laporan')
      OR public.emura_user_can_view_finance()
    )
  );

DROP POLICY IF EXISTS "stock_adjustment_items_select_policy" ON public.stock_adjustment_items;
CREATE POLICY "stock_adjustment_items_select_policy" ON public.stock_adjustment_items
  FOR SELECT USING (
    tenant_id = public.emura_current_tenant_id()
    AND (
      public.emura_user_has_module('stok_opname')
      OR public.emura_user_has_module('pembelian')
      OR public.emura_user_has_module('laporan')
      OR public.emura_user_can_view_finance()
    )
  );

-- =============================================================================
-- 4. RPC MUTASI STOK (STRICT GUDANG -> TOKO): DRAFT, PROSES, EDIT, BATAL
-- =============================================================================

-- 4a. Simpan Draft Mutasi Stok (Tanpa Mengubah Stok Gudang/Toko)
CREATE OR REPLACE FUNCTION public.emura_save_stock_transfer_draft(
  p_transfer_id UUID DEFAULT NULL,
  p_transfer_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_idempotency_key TEXT DEFAULT NULL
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
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_jakarta_date DATE := COALESCE(p_transfer_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_idem VARCHAR(120) := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing RECORD;
  v_trf RECORD;
  v_item JSONB;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_qty_map JSONB := '{}'::jsonb;
  v_total_qty NUMERIC(18,3) := 0;
  v_agg RECORD;
  v_prod RECORD;
  v_transfer_no VARCHAR(48);
  v_transfer_id UUID := p_transfer_id;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('mutasi') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin Mutasi Stok.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang fisik wajib dipilih untuk draft mutasi.';
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT id, transfer_number, total_qty, status INTO v_existing
    FROM public.stock_transfers
    WHERE tenant_id = v_tenant_id AND idempotency_key = v_idem
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'transfer_id', v_existing.id,
        'transfer_number', v_existing.transfer_number,
        'total_qty', v_existing.total_qty,
        'status', v_existing.status
      );
    END IF;
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_actor_name, v_actor_username, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  -- Agregasi qty per produk untuk cegah duplikasi melebihi stok Gudang
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
    v_qty := ROUND(COALESCE((v_item ->> 'qty')::NUMERIC, 0), 3);
    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'Setiap baris mutasi wajib memilih barang fisik.';
    END IF;
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty mutasi harus lebih dari 0.';
    END IF;
    v_qty_map := jsonb_set(
      v_qty_map,
      ARRAY[v_product_id::TEXT],
      to_jsonb(ROUND(COALESCE((v_qty_map ->> v_product_id::TEXT)::NUMERIC, 0) + v_qty, 3))
    );
    v_total_qty := ROUND(v_total_qty + v_qty, 3);
  END LOOP;

  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS total_needed
    FROM jsonb_each_text(v_qty_map)
  LOOP
    SELECT * INTO v_prod FROM public.products
    WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id;
    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_agg.product_id;
    END IF;
    IF COALESCE(v_prod.stock_gudang, 0) <= 0 THEN
      RAISE EXCEPTION 'Stok Gudang % (%) kosong (0).', v_prod.item_name, v_prod.sku;
    END IF;
    IF COALESCE(v_prod.stock_gudang, 0) < v_agg.total_needed THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi (tersedia %, diminta %).',
        v_prod.item_name, COALESCE(v_prod.stock_gudang, 0), v_agg.total_needed;
    END IF;
  END LOOP;

  IF v_transfer_id IS NOT NULL THEN
    SELECT * INTO v_trf
    FROM public.stock_transfers
    WHERE id = v_transfer_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dokumen draft mutasi tidak ditemukan.';
    END IF;
    IF v_trf.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Hanya dokumen berstatus DRAFT yang dapat diperbarui sebagai draft (status saat ini: %).', v_trf.status;
    END IF;

    v_transfer_no := v_trf.transfer_number;
    UPDATE public.stock_transfers
    SET transfer_date = v_jakarta_date,
        notes = NULLIF(TRIM(COALESCE(p_notes, '')), ''),
        total_qty = v_total_qty,
        updated_at = NOW(),
        updated_by = v_actor_id,
        updated_by_name = v_actor_name
    WHERE id = v_transfer_id AND tenant_id = v_tenant_id;

    DELETE FROM public.stock_transfer_items
    WHERE transfer_id = v_transfer_id AND tenant_id = v_tenant_id;
  ELSE
    v_transfer_no := public.emura_next_stock_transfer_number(v_tenant_id, v_jakarta_date);
    INSERT INTO public.stock_transfers (
      tenant_id, store_id, transfer_number, transfer_date, from_location, to_location,
      status, idempotency_key, notes, created_by, created_by_name, created_by_username, created_by_role, total_qty
    ) VALUES (
      v_tenant_id, v_store_id, v_transfer_no, v_jakarta_date, 'GUDANG', 'TOKO',
      'DRAFT', v_idem, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      v_actor_id, v_actor_name, v_actor_username, v_actor_role, v_total_qty
    ) RETURNING id INTO v_transfer_id;
  END IF;

  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS qty_move
    FROM jsonb_each_text(v_qty_map)
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id;
    INSERT INTO public.stock_transfer_items (
      tenant_id, transfer_id, product_id, sku, item_name, qty,
      before_gudang, after_gudang, before_toko, after_toko
    ) VALUES (
      v_tenant_id, v_transfer_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_agg.qty_move,
      COALESCE(v_prod.stock_gudang, 0), COALESCE(v_prod.stock_gudang, 0),
      COALESCE(v_prod.stock_toko, 0), COALESCE(v_prod.stock_toko, 0)
    );
  END LOOP;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Mutasi Stok', 'SAVE_STOCK_TRANSFER_DRAFT', 'stock_transfers', v_transfer_id::TEXT,
    'Draft Mutasi Gudang -> Toko ' || v_transfer_no || ' (' || v_total_qty || ' unit) oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'transfer_id', v_transfer_id,
    'transfer_number', v_transfer_no,
    'total_qty', v_total_qty,
    'status', 'DRAFT'
  );
END;
$$;

-- 4b. Proses Mutasi Stok Atomik (Create+Process langsung ATAU Process dari DRAFT)
CREATE OR REPLACE FUNCTION public.emura_process_stock_transfer(
  p_transfer_id UUID DEFAULT NULL,
  p_transfer_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_items JSONB DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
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
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_jakarta_date DATE := COALESCE(p_transfer_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_idem VARCHAR(120) := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing RECORD;
  v_trf RECORD;
  v_item JSONB;
  v_agg RECORD;
  v_prod RECORD;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_qty_map JSONB := '{}'::jsonb;
  v_total_qty NUMERIC(18,3) := 0;
  v_before_gudang NUMERIC(18,3);
  v_after_gudang NUMERIC(18,3);
  v_before_toko NUMERIC(18,3);
  v_after_toko NUMERIC(18,3);
  v_transfer_no VARCHAR(48);
  v_transfer_id UUID := p_transfer_id;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('mutasi') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk mutasi barang Gudang ke Toko.';
  END IF;

  IF v_idem IS NOT NULL AND v_transfer_id IS NULL THEN
    SELECT id, transfer_number, total_qty, status, created_by_name INTO v_existing
    FROM public.stock_transfers
    WHERE tenant_id = v_tenant_id AND idempotency_key = v_idem
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'transfer_id', v_existing.id,
        'transfer_number', v_existing.transfer_number,
        'total_qty', v_existing.total_qty,
        'status', v_existing.status,
        'created_by_name', COALESCE(v_existing.created_by_name, 'Pengguna')
      );
    END IF;
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_actor_name, v_actor_username, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  IF v_transfer_id IS NOT NULL THEN
    SELECT * INTO v_trf
    FROM public.stock_transfers
    WHERE id = v_transfer_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dokumen mutasi stok tidak ditemukan.';
    END IF;
    IF v_trf.status = 'DIPROSES' THEN
      RETURN jsonb_build_object(
        'transfer_id', v_trf.id,
        'transfer_number', v_trf.transfer_number,
        'total_qty', v_trf.total_qty,
        'status', v_trf.status,
        'created_by_name', COALESCE(v_trf.created_by_name, v_actor_name)
      );
    END IF;
    IF v_trf.status = 'DIBATALKAN' THEN
      RAISE EXCEPTION 'Dokumen mutasi % sudah dibatalkan dan tidak dapat diproses ulang.', v_trf.transfer_number;
    END IF;
    IF v_trf.from_location <> 'GUDANG' OR v_trf.to_location <> 'TOKO' THEN
      RAISE EXCEPTION 'Mutasi stok hanya diperbolehkan dari Gudang ke Toko.';
    END IF;
    v_jakarta_date := COALESCE(p_transfer_date, v_trf.transfer_date, v_jakarta_date);
  END IF;

  IF p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' AND jsonb_array_length(p_items) > 0 THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
      v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
      v_qty := ROUND(COALESCE((v_item ->> 'qty')::NUMERIC, 0), 3);
      IF v_product_id IS NULL THEN RAISE EXCEPTION 'Barang mutasi wajib dipilih.'; END IF;
      IF v_qty <= 0 THEN RAISE EXCEPTION 'Qty mutasi harus lebih dari 0.'; END IF;
      v_qty_map := jsonb_set(
        v_qty_map,
        ARRAY[v_product_id::TEXT],
        to_jsonb(ROUND(COALESCE((v_qty_map ->> v_product_id::TEXT)::NUMERIC, 0) + v_qty, 3))
      );
      v_total_qty := ROUND(v_total_qty + v_qty, 3);
    END LOOP;
  ELSIF v_transfer_id IS NOT NULL THEN
    FOR v_agg IN
      SELECT product_id, ROUND(SUM(qty), 3) AS qty
      FROM public.stock_transfer_items
      WHERE transfer_id = v_transfer_id AND tenant_id = v_tenant_id
      GROUP BY product_id
    LOOP
      v_qty_map := jsonb_set(v_qty_map, ARRAY[v_agg.product_id::TEXT], to_jsonb(v_agg.qty));
      v_total_qty := ROUND(v_total_qty + v_agg.qty, 3);
    END LOOP;
  END IF;

  IF v_total_qty <= 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang fisik dengan qty > 0 wajib dimasukkan untuk mutasi.';
  END IF;

  -- Kunci & validasi stok Gudang secara atomik
  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS total_needed
    FROM jsonb_each_text(v_qty_map)
    ORDER BY key::UUID
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_agg.product_id;
    END IF;
    IF COALESCE(v_prod.stock_gudang, 0) <= 0 THEN
      RAISE EXCEPTION 'Stok Gudang % (%) kosong (0).', v_prod.item_name, v_prod.sku;
    END IF;
    IF COALESCE(v_prod.stock_gudang, 0) < v_agg.total_needed THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi (tersedia %, diminta %).',
        v_prod.item_name, COALESCE(v_prod.stock_gudang, 0), v_agg.total_needed;
    END IF;
  END LOOP;

  IF v_transfer_id IS NULL THEN
    v_transfer_no := public.emura_next_stock_transfer_number(v_tenant_id, v_jakarta_date);
    INSERT INTO public.stock_transfers (
      tenant_id, store_id, transfer_number, transfer_date, from_location, to_location,
      status, idempotency_key, notes,
      created_by, created_by_name, created_by_username, created_by_role,
      processed_at, processed_by, processed_by_name, total_qty
    ) VALUES (
      v_tenant_id, v_store_id, v_transfer_no, v_jakarta_date, 'GUDANG', 'TOKO',
      'DIPROSES', v_idem, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      v_actor_id, v_actor_name, v_actor_username, v_actor_role,
      NOW(), v_actor_id, v_actor_name, v_total_qty
    ) RETURNING id INTO v_transfer_id;
  ELSE
    v_transfer_no := v_trf.transfer_number;
    UPDATE public.stock_transfers
    SET transfer_date = v_jakarta_date,
        notes = COALESCE(NULLIF(TRIM(COALESCE(p_notes, '')), ''), notes),
        status = 'DIPROSES',
        processed_at = NOW(),
        processed_by = v_actor_id,
        processed_by_name = v_actor_name,
        total_qty = v_total_qty
    WHERE id = v_transfer_id AND tenant_id = v_tenant_id;

    DELETE FROM public.stock_transfer_items
    WHERE transfer_id = v_transfer_id AND tenant_id = v_tenant_id;
  END IF;

  FOR v_agg IN
    SELECT key::UUID AS product_id, value::NUMERIC AS qty_move
    FROM jsonb_each_text(v_qty_map)
    ORDER BY key::UUID
  LOOP
    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_agg.product_id AND tenant_id = v_tenant_id;

    v_before_gudang := COALESCE(v_prod.stock_gudang, 0);
    v_before_toko := COALESCE(v_prod.stock_toko, 0);
    v_after_gudang := GREATEST(0, ROUND(v_before_gudang - v_agg.qty_move, 3));
    v_after_toko := ROUND(v_before_toko + v_agg.qty_move, 3);

    INSERT INTO public.stock_transfer_items (
      tenant_id, transfer_id, product_id, sku, item_name, qty,
      before_gudang, after_gudang, before_toko, after_toko
    ) VALUES (
      v_tenant_id, v_transfer_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_agg.qty_move,
      v_before_gudang, v_after_gudang, v_before_toko, v_after_toko
    );

    UPDATE public.products
    SET stock_gudang = v_after_gudang,
        stock_toko = v_after_toko,
        stock_qty = ROUND(v_after_gudang + v_after_toko, 3),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Mutasi Stok', 'STOCK_TRANSFER', 'stock_transfers', v_transfer_id::TEXT,
    'Mutasi Gudang -> Toko ' || v_transfer_no || ' (' || v_total_qty || ' unit) oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'transfer_id', v_transfer_id,
    'transfer_number', v_transfer_no,
    'total_qty', v_total_qty,
    'status', 'DIPROSES',
    'created_by_name', v_actor_name
  );
END;
$$;

-- Wrapper kompatibel untuk pemanggil lama emura_post_stock_transfer
CREATE OR REPLACE FUNCTION public.emura_post_stock_transfer(
  p_transfer_date DATE,
  p_notes TEXT,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  RETURN public.emura_process_stock_transfer(NULL, p_transfer_date, p_notes, p_items, NULL);
END;
$$;

-- 4c. Edit Mutasi Stok (DRAFT bebas edit; DIPROSES hitung delta aman agar Gudang/Toko tidak minus)
CREATE OR REPLACE FUNCTION public.emura_update_stock_transfer(
  p_transfer_id UUID,
  p_transfer_date DATE,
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
  v_actor_name VARCHAR(150);
  v_trf RECORD;
  v_item JSONB;
  v_product_id UUID;
  v_qty NUMERIC(18,3);
  v_new_map JSONB := '{}'::jsonb;
  v_total_qty NUMERIC(18,3) := 0;
  v_rec RECORD;
  v_prod RECORD;
  v_before_g NUMERIC(18,3);
  v_after_g NUMERIC(18,3);
  v_before_t NUMERIC(18,3);
  v_after_t NUMERIC(18,3);
  v_old_qty NUMERIC(18,3);
  v_new_qty NUMERIC(18,3);
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('mutasi') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin mengedit Mutasi Stok.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang fisik wajib ada dalam dokumen mutasi.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  SELECT * INTO v_trf
  FROM public.stock_transfers
  WHERE id = p_transfer_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen mutasi stok tidak ditemukan.';
  END IF;
  IF v_trf.status = 'DIBATALKAN' THEN
    RAISE EXCEPTION 'Dokumen mutasi % sudah dibatalkan dan tidak dapat diedit.', v_trf.transfer_number;
  END IF;

  IF v_trf.status = 'DRAFT' THEN
    RETURN public.emura_save_stock_transfer_draft(
      p_transfer_id,
      COALESCE(p_transfer_date, v_trf.transfer_date),
      p_notes,
      p_items,
      NULL
    );
  END IF;

  -- Status = DIPROSES -> hitung delta netto per produk
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
    v_qty := ROUND(COALESCE((v_item ->> 'qty')::NUMERIC, 0), 3);
    IF v_product_id IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Setiap baris mutasi wajib memilih barang dan qty > 0.';
    END IF;
    v_new_map := jsonb_set(
      v_new_map,
      ARRAY[v_product_id::TEXT],
      to_jsonb(ROUND(COALESCE((v_new_map ->> v_product_id::TEXT)::NUMERIC, 0) + v_qty, 3))
    );
    v_total_qty := ROUND(v_total_qty + v_qty, 3);
  END LOOP;

  -- Kunci semua produk yang terlibat (item lama + item baru)
  PERFORM 1
  FROM public.products
  WHERE tenant_id = v_tenant_id
    AND item_id IN (
      SELECT product_id FROM public.stock_transfer_items WHERE transfer_id = v_trf.id AND tenant_id = v_tenant_id
      UNION
      SELECT key::UUID FROM jsonb_each_text(v_new_map)
    )
  ORDER BY item_id
  FOR UPDATE;

  -- Validasi kelayakan stok Gudang & Toko setelah penyesuaian delta
  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.old_qty), 3) AS old_q,
           ROUND(SUM(d.new_qty), 3) AS new_q,
           pr.item_name,
           pr.product_type,
           COALESCE(pr.stock_gudang, 0) AS stock_gudang,
           COALESCE(pr.stock_toko, 0) AS stock_toko
    FROM (
      SELECT sti.product_id, sti.qty AS old_qty, 0::NUMERIC AS new_qty
      FROM public.stock_transfer_items sti
      WHERE sti.transfer_id = v_trf.id AND sti.tenant_id = v_tenant_id
      UNION ALL
      SELECT key::UUID AS product_id, 0::NUMERIC AS old_qty, value::NUMERIC AS new_qty
      FROM jsonb_each_text(v_new_map)
    ) d
    JOIN public.products pr ON pr.item_id = d.product_id AND pr.tenant_id = v_tenant_id
    GROUP BY d.product_id, pr.item_name, pr.product_type, pr.stock_gudang, pr.stock_toko
  LOOP
    IF v_rec.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Hanya barang fisik yang boleh dimutasikan (% bukan barang fisik).', v_rec.item_name;
    END IF;
    IF ROUND(v_rec.stock_gudang + v_rec.old_q - v_rec.new_q, 3) < -0.0005 THEN
      RAISE EXCEPTION 'Stok Gudang % tidak mencukupi untuk revisi mutasi (Gudang saat ini %, sebelumnya dimutasi %, diminta baru %).',
        v_rec.item_name, v_rec.stock_gudang, v_rec.old_q, v_rec.new_q;
    END IF;
    IF ROUND(v_rec.stock_toko - v_rec.old_q + v_rec.new_q, 3) < -0.0005 THEN
      RAISE EXCEPTION 'Stok Toko % hanya tersisa %, tidak dapat mengurangi mutasi dari % ke % karena sebagian stok sudah terjual di kasir.',
        v_rec.item_name, v_rec.stock_toko, v_rec.old_q, v_rec.new_q;
    END IF;
  END LOOP;

  -- Terapkan perubahan stok Gudang & Toko
  FOR v_rec IN
    SELECT d.product_id,
           ROUND(SUM(d.old_qty), 3) AS old_q,
           ROUND(SUM(d.new_qty), 3) AS new_q
    FROM (
      SELECT sti.product_id, sti.qty AS old_qty, 0::NUMERIC AS new_qty
      FROM public.stock_transfer_items sti
      WHERE sti.transfer_id = v_trf.id AND sti.tenant_id = v_tenant_id
      UNION ALL
      SELECT key::UUID AS product_id, 0::NUMERIC AS old_qty, value::NUMERIC AS new_qty
      FROM jsonb_each_text(v_new_map)
    ) d
    GROUP BY d.product_id
    HAVING ABS(SUM(d.old_qty) - SUM(d.new_qty)) >= 0.0005
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id;
    v_after_g := GREATEST(0, ROUND(COALESCE(v_prod.stock_gudang, 0) + v_rec.old_q - v_rec.new_q, 3));
    v_after_t := GREATEST(0, ROUND(COALESCE(v_prod.stock_toko, 0) - v_rec.old_q + v_rec.new_q, 3));
    UPDATE public.products
    SET stock_gudang = v_after_g,
        stock_toko = v_after_t,
        stock_qty = ROUND(v_after_g + v_after_t, 3),
        updated_by = v_actor_id,
        updated_at = NOW()
    WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;
  END LOOP;

  -- Simpan ulang rincian item dengan snapshot baru yang akurat
  DELETE FROM public.stock_transfer_items WHERE transfer_id = v_trf.id AND tenant_id = v_tenant_id;

  FOR v_rec IN
    SELECT key::UUID AS product_id, value::NUMERIC AS new_qty
    FROM jsonb_each_text(v_new_map)
    ORDER BY key::UUID
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id;
    v_after_g := COALESCE(v_prod.stock_gudang, 0);
    v_after_t := COALESCE(v_prod.stock_toko, 0);
    v_before_g := ROUND(v_after_g + v_rec.new_qty, 3);
    v_before_t := GREATEST(0, ROUND(v_after_t - v_rec.new_qty, 3));

    INSERT INTO public.stock_transfer_items (
      tenant_id, transfer_id, product_id, sku, item_name, qty,
      before_gudang, after_gudang, before_toko, after_toko
    ) VALUES (
      v_tenant_id, v_trf.id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_rec.new_qty,
      v_before_g, v_after_g, v_before_t, v_after_t
    );
  END LOOP;

  UPDATE public.stock_transfers
  SET transfer_date = COALESCE(p_transfer_date, v_trf.transfer_date),
      notes = NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      total_qty = v_total_qty,
      updated_at = NOW(),
      updated_by = v_actor_id,
      updated_by_name = v_actor_name
  WHERE id = v_trf.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Mutasi Stok', 'UPDATE_STOCK_TRANSFER', 'stock_transfers', v_trf.id::TEXT,
    'Edit Mutasi ' || v_trf.transfer_number || ' menjadi ' || v_total_qty || ' unit oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'transfer_id', v_trf.id,
    'transfer_number', v_trf.transfer_number,
    'total_qty', v_total_qty,
    'status', v_trf.status
  );
END;
$$;

-- 4d. Batalkan / Hapus Aman Mutasi Stok (Soft Cancel DIBATALKAN + Rollback Stok jika DIPROSES)
CREATE OR REPLACE FUNCTION public.emura_cancel_stock_transfer(
  p_transfer_id UUID,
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
  v_actor_name VARCHAR(150);
  v_trf RECORD;
  v_rec RECORD;
  v_reason TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Dibatalkan oleh pengguna');
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('mutasi') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak: akun Anda tidak memiliki izin membatalkan Mutasi Stok.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  SELECT * INTO v_trf
  FROM public.stock_transfers
  WHERE id = p_transfer_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen mutasi stok tidak ditemukan.';
  END IF;
  IF v_trf.status = 'DIBATALKAN' THEN
    RAISE EXCEPTION 'Dokumen mutasi % sudah berstatus DIBATALKAN.', v_trf.transfer_number;
  END IF;

  IF v_trf.status = 'DIPROSES' THEN
    IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG') THEN
      RAISE EXCEPTION 'Hanya Master, Owner, Admin, atau Staf Gudang yang dapat membatalkan mutasi yang sudah diproses.';
    END IF;

    -- Kunci produk dan pastikan stok Toko cukup untuk ditarik kembali ke Gudang
    FOR v_rec IN
      SELECT sti.product_id, ROUND(SUM(sti.qty), 3) AS total_qty,
             pr.item_name, COALESCE(pr.stock_gudang, 0) AS stock_gudang, COALESCE(pr.stock_toko, 0) AS stock_toko
      FROM public.stock_transfer_items sti
      JOIN public.products pr ON pr.item_id = sti.product_id AND pr.tenant_id = v_tenant_id
      WHERE sti.transfer_id = v_trf.id AND sti.tenant_id = v_tenant_id AND pr.product_type = 'FISIK'
      GROUP BY sti.product_id, pr.item_name, pr.stock_gudang, pr.stock_toko
      ORDER BY sti.product_id
      FOR UPDATE OF pr
    LOOP
      IF v_rec.stock_toko + 0.0005 < v_rec.total_qty THEN
        RAISE EXCEPTION 'Tidak dapat membatalkan mutasi %: stok Toko % hanya tersisa % (dibutuhkan % untuk dikembalikan ke Gudang karena sebagian sudah terjual).',
          v_trf.transfer_number, v_rec.item_name, v_rec.stock_toko, v_rec.total_qty;
      END IF;
    END LOOP;

    -- Kembalikan stok dari Toko ke Gudang
    FOR v_rec IN
      SELECT sti.product_id, ROUND(SUM(sti.qty), 3) AS total_qty
      FROM public.stock_transfer_items sti
      WHERE sti.transfer_id = v_trf.id AND sti.tenant_id = v_tenant_id
      GROUP BY sti.product_id
    LOOP
      UPDATE public.products
      SET stock_gudang = ROUND(COALESCE(stock_gudang, 0) + v_rec.total_qty, 3),
          stock_toko = GREATEST(0, ROUND(COALESCE(stock_toko, 0) - v_rec.total_qty, 3)),
          stock_qty = ROUND(COALESCE(stock_gudang, 0) + v_rec.total_qty, 3)
            + GREATEST(0, ROUND(COALESCE(stock_toko, 0) - v_rec.total_qty, 3)),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id AND product_type = 'FISIK';
    END LOOP;
  END IF;

  UPDATE public.stock_transfers
  SET status = 'DIBATALKAN',
      cancelled_at = NOW(),
      cancelled_by = v_actor_id,
      cancelled_by_name = v_actor_name,
      cancel_reason = v_reason
  WHERE id = v_trf.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Mutasi Stok', 'CANCEL_STOCK_TRANSFER', 'stock_transfers', v_trf.id::TEXT,
    'Batalkan Mutasi ' || v_trf.transfer_number || ' (sebelumnya ' || v_trf.status || '): ' || v_reason
  );

  RETURN jsonb_build_object(
    'transfer_id', v_trf.id,
    'transfer_number', v_trf.transfer_number,
    'status', 'DIBATALKAN'
  );
END;
$$;

-- =============================================================================
-- 5. RPC STOK OPNAME: DRAFT, SUBMIT APPROVAL, REVIEW, RESYNC, PROSES & BATAL
-- =============================================================================

-- 5a. Simpan Draft Stok Opname (mendukung actual_qty NULL -> BELUM_DIPERIKSA)
CREATE OR REPLACE FUNCTION public.emura_save_stock_adjustment_draft(
  p_adjustment_id UUID DEFAULT NULL,
  p_adjustment_date DATE DEFAULT NULL,
  p_location TEXT DEFAULT 'TOKO',
  p_notes TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_idempotency_key TEXT DEFAULT NULL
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
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_location VARCHAR(16) := UPPER(TRIM(COALESCE(p_location, '')));
  v_jakarta_date DATE := COALESCE(p_adjustment_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_idem VARCHAR(120) := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing RECORD;
  v_adj RECORD;
  v_item JSONB;
  v_seen_ids UUID[] := ARRAY[]::UUID[];
  v_product_id UUID;
  v_raw_actual TEXT;
  v_actual_qty NUMERIC(18,3);
  v_system_qty NUMERIC(18,3);
  v_diff_qty NUMERIC(18,3);
  v_unit_cost NUMERIC(18,2);
  v_value_delta NUMERIC(18,2);
  v_status_check VARCHAR(24);
  v_reason TEXT;
  v_prod RECORD;
  v_total_plus_qty NUMERIC(18,3) := 0;
  v_total_minus_qty NUMERIC(18,3) := 0;
  v_net_value_delta NUMERIC(18,2) := 0;
  v_adj_no VARCHAR(48);
  v_adj_id UUID := p_adjustment_id;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('stok_opname') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk menyimpan draft Stok Opname.';
  END IF;
  IF v_location NOT IN ('GUDANG', 'TOKO') THEN
    RAISE EXCEPTION 'Lokasi Stok Opname harus GUDANG atau TOKO (terpisah).';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang fisik wajib dimasukkan pada daftar Stok Opname.';
  END IF;

  IF v_idem IS NOT NULL AND v_adj_id IS NULL THEN
    SELECT id, adjustment_number, status INTO v_existing
    FROM public.stock_adjustments
    WHERE tenant_id = v_tenant_id AND idempotency_key = v_idem
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'adjustment_id', v_existing.id,
        'adjustment_number', v_existing.adjustment_number,
        'status', v_existing.status
      );
    END IF;
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_actor_name, v_actor_username, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  IF v_adj_id IS NOT NULL THEN
    SELECT * INTO v_adj
    FROM public.stock_adjustments
    WHERE id = v_adj_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
    END IF;
    IF v_adj.status NOT IN ('DRAFT', 'DITOLAK', 'MENUNGGU_PERSETUJUAN', 'DISETUJUI') THEN
      RAISE EXCEPTION 'Dokumen Opname berstatus % tidak dapat diedit sebagai draft.', v_adj.status;
    END IF;
    v_adj_no := v_adj.adjustment_number;

    UPDATE public.stock_adjustments
    SET adjustment_date = v_jakarta_date,
        location = v_location,
        notes = NULLIF(TRIM(COALESCE(p_notes, '')), ''),
        status = 'DRAFT',
        stock_snapshot_at = v_now,
        updated_at = v_now,
        updated_by = v_actor_id,
        updated_by_name = v_actor_name
    WHERE id = v_adj_id AND tenant_id = v_tenant_id;

    DELETE FROM public.stock_adjustment_items
    WHERE adjustment_id = v_adj_id AND tenant_id = v_tenant_id;
  ELSE
    v_adj_no := public.emura_next_stock_adjustment_number(v_tenant_id, v_jakarta_date);
    INSERT INTO public.stock_adjustments (
      tenant_id, store_id, adjustment_number, adjustment_date, location,
      status, idempotency_key, stock_snapshot_at, notes,
      total_plus_qty, total_minus_qty, net_value_delta,
      created_by, created_by_name, created_by_username, created_by_role
    ) VALUES (
      v_tenant_id, v_store_id, v_adj_no, v_jakarta_date, v_location,
      'DRAFT', v_idem, v_now, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      0, 0, 0,
      v_actor_id, v_actor_name, v_actor_username, v_actor_role
    ) RETURNING id INTO v_adj_id;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'Barang Stok Opname wajib dipilih.';
    END IF;
    IF v_product_id = ANY(v_seen_ids) THEN
      RAISE EXCEPTION 'Barang terduplikasi pada daftar Stok Opname.';
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_product_id);

    SELECT * INTO v_prod
    FROM public.products
    WHERE item_id = v_product_id AND tenant_id = v_tenant_id;
    IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
      RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_product_id;
    END IF;

    v_system_qty := CASE WHEN v_location = 'GUDANG'
      THEN COALESCE(v_prod.stock_gudang, 0)
      ELSE COALESCE(v_prod.stock_toko, 0)
    END;
    v_unit_cost := ROUND(GREATEST(COALESCE(v_prod.purchase_price, 0), 0), 2);
    v_reason := NULLIF(TRIM(COALESCE(v_item ->> 'reason', '')), '');
    v_raw_actual := NULLIF(TRIM(COALESCE(v_item ->> 'actual_qty', '')), '');

    IF v_raw_actual IS NULL THEN
      v_actual_qty := NULL;
      v_diff_qty := 0;
      v_value_delta := 0;
      v_status_check := 'BELUM_DIPERIKSA';
    ELSE
      v_actual_qty := ROUND(v_raw_actual::NUMERIC, 3);
      IF v_actual_qty < 0 THEN
        RAISE EXCEPTION 'Stok fisik aktual untuk % tidak boleh negatif.', v_prod.item_name;
      END IF;
      v_diff_qty := ROUND(v_actual_qty - v_system_qty, 3);
      v_value_delta := ROUND(v_diff_qty * v_unit_cost, 2);
      IF ABS(v_diff_qty) < 0.0005 THEN
        v_diff_qty := 0;
        v_value_delta := 0;
        v_status_check := 'SESUAI';
      ELSIF v_diff_qty > 0 THEN
        v_status_check := 'KELEBIHAN';
        v_total_plus_qty := ROUND(v_total_plus_qty + v_diff_qty, 3);
        v_net_value_delta := ROUND(v_net_value_delta + v_value_delta, 2);
      ELSE
        v_status_check := 'KEKURANGAN';
        v_total_minus_qty := ROUND(v_total_minus_qty + ABS(v_diff_qty), 3);
        v_net_value_delta := ROUND(v_net_value_delta + v_value_delta, 2);
      END IF;
    END IF;

    INSERT INTO public.stock_adjustment_items (
      tenant_id, adjustment_id, product_id, sku, item_name, location,
      system_qty, actual_qty, diff_qty, unit_cost, value_delta, reason, status_check, snapshot_updated_at
    ) VALUES (
      v_tenant_id, v_adj_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_location,
      v_system_qty, v_actual_qty, v_diff_qty, v_unit_cost, v_value_delta, v_reason, v_status_check, v_now
    );
  END LOOP;

  UPDATE public.stock_adjustments
  SET total_plus_qty = v_total_plus_qty,
      total_minus_qty = v_total_minus_qty,
      net_value_delta = v_net_value_delta
  WHERE id = v_adj_id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'SAVE_OPNAME_DRAFT', 'stock_adjustments', v_adj_id::TEXT,
    'Simpan Draft Opname ' || v_adj_no || ' [' || v_location || '] oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj_id,
    'adjustment_number', v_adj_no,
    'status', 'DRAFT',
    'total_plus_qty', v_total_plus_qty,
    'total_minus_qty', v_total_minus_qty,
    'net_value_delta', v_net_value_delta
  );
END;
$$;

-- 5b. Ajukan Persetujuan Stok Opname (DRAFT/DITOLAK -> MENUNGGU_PERSETUJUAN)
CREATE OR REPLACE FUNCTION public.emura_submit_stock_adjustment_approval(
  p_adjustment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_actor_name VARCHAR(150);
  v_adj RECORD;
  v_checked_count INTEGER := 0;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('stok_opname') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk mengajukan persetujuan Stok Opname.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  SELECT * INTO v_adj
  FROM public.stock_adjustments
  WHERE id = p_adjustment_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
  END IF;
  IF v_adj.status NOT IN ('DRAFT', 'DITOLAK') THEN
    RAISE EXCEPTION 'Dokumen Opname % berstatus % dan tidak dapat diajukan ulang.', v_adj.adjustment_number, v_adj.status;
  END IF;

  SELECT COUNT(*) INTO v_checked_count
  FROM public.stock_adjustment_items
  WHERE adjustment_id = v_adj.id AND tenant_id = v_tenant_id AND actual_qty IS NOT NULL;
  IF v_checked_count = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang harus sudah diisi jumlah stok fisiknya (tidak boleh semua Belum Diperiksa).';
  END IF;

  UPDATE public.stock_adjustments
  SET status = 'MENUNGGU_PERSETUJUAN',
      submitted_at = NOW(),
      submitted_by = v_actor_id,
      submitted_by_name = v_actor_name
  WHERE id = v_adj.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'SUBMIT_OPNAME_APPROVAL', 'stock_adjustments', v_adj.id::TEXT,
    'Ajukan persetujuan Stok Opname ' || v_adj.adjustment_number || ' [' || v_adj.location || '] oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj.id,
    'adjustment_number', v_adj.adjustment_number,
    'status', 'MENUNGGU_PERSETUJUAN'
  );
END;
$$;

-- 5c. Review Approval Stok Opname (Setujui / Tolak oleh MASTER, OWNER, ADMIN)
CREATE OR REPLACE FUNCTION public.emura_review_stock_adjustment(
  p_adjustment_id UUID,
  p_decision TEXT,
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
  v_actor_name VARCHAR(150);
  v_decision VARCHAR(24) := UPPER(TRIM(COALESCE(p_decision, '')));
  v_reason TEXT := NULLIF(TRIM(COALESCE(p_reason, '')), '');
  v_adj RECORD;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER, OWNER, atau ADMIN yang berwenang menyetujui atau menolak Stok Opname.';
  END IF;
  IF v_decision NOT IN ('DISETUJUI', 'DITOLAK') THEN
    RAISE EXCEPTION 'Keputusan review harus DISETUJUI atau DITOLAK.';
  END IF;
  IF v_decision = 'DITOLAK' AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Alasan penolakan wajib diisi saat menolak dokumen Stok Opname.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Approver');

  SELECT * INTO v_adj
  FROM public.stock_adjustments
  WHERE id = p_adjustment_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
  END IF;
  IF v_adj.status <> 'MENUNGGU_PERSETUJUAN' THEN
    RAISE EXCEPTION 'Dokumen Opname % berstatus %, hanya MENUNGGU_PERSETUJUAN yang dapat direview.',
      v_adj.adjustment_number, v_adj.status;
  END IF;

  IF v_decision = 'DISETUJUI' THEN
    UPDATE public.stock_adjustments
    SET status = 'DISETUJUI',
        approved_at = NOW(),
        approved_by = v_actor_id,
        approved_by_name = v_actor_name
    WHERE id = v_adj.id AND tenant_id = v_tenant_id;
  ELSE
    UPDATE public.stock_adjustments
    SET status = 'DITOLAK',
        rejected_at = NOW(),
        rejected_by = v_actor_id,
        rejected_by_name = v_actor_name,
        rejected_reason = v_reason
    WHERE id = v_adj.id AND tenant_id = v_tenant_id;
  END IF;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'REVIEW_OPNAME_' || v_decision, 'stock_adjustments', v_adj.id::TEXT,
    'Opname ' || v_adj.adjustment_number || ' -> ' || v_decision || ' oleh ' || v_actor_name || COALESCE(' (' || v_reason || ')', '')
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj.id,
    'adjustment_number', v_adj.adjustment_number,
    'status', v_decision
  );
END;
$$;

-- 5d. Sinkron Ulang Snapshot Stok Sistem saat Terjadi Konflik Stok Berubah
CREATE OR REPLACE FUNCTION public.emura_resync_stock_adjustment_snapshot(
  p_adjustment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_actor_name VARCHAR(150);
  v_adj RECORD;
  v_item RECORD;
  v_sys NUMERIC(18,3);
  v_diff NUMERIC(18,3);
  v_val NUMERIC(18,2);
  v_status_check VARCHAR(24);
  v_plus NUMERIC(18,3) := 0;
  v_minus NUMERIC(18,3) := 0;
  v_net_val NUMERIC(18,2) := 0;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('stok_opname') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk sinkronisasi snapshot Stok Opname.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  SELECT * INTO v_adj
  FROM public.stock_adjustments
  WHERE id = p_adjustment_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
  END IF;
  IF v_adj.status IN ('DIPROSES', 'DIBATALKAN') THEN
    RAISE EXCEPTION 'Dokumen berstatus % tidak dapat disinkron ulang.', v_adj.status;
  END IF;

  FOR v_item IN
    SELECT sai.*, pr.stock_gudang, pr.stock_toko, pr.purchase_price
    FROM public.stock_adjustment_items sai
    JOIN public.products pr ON pr.item_id = sai.product_id AND pr.tenant_id = v_tenant_id
    WHERE sai.adjustment_id = v_adj.id AND sai.tenant_id = v_tenant_id
    FOR UPDATE OF pr
  LOOP
    v_sys := CASE WHEN v_adj.location = 'GUDANG'
      THEN COALESCE(v_item.stock_gudang, 0)
      ELSE COALESCE(v_item.stock_toko, 0)
    END;

    IF v_item.actual_qty IS NULL THEN
      v_diff := 0;
      v_val := 0;
      v_status_check := 'BELUM_DIPERIKSA';
    ELSE
      v_diff := ROUND(v_item.actual_qty - v_sys, 3);
      v_val := ROUND(v_diff * ROUND(GREATEST(COALESCE(v_item.purchase_price, 0), 0), 2), 2);
      IF ABS(v_diff) < 0.0005 THEN
        v_diff := 0;
        v_val := 0;
        v_status_check := 'SESUAI';
      ELSIF v_diff > 0 THEN
        v_status_check := 'KELEBIHAN';
        v_plus := ROUND(v_plus + v_diff, 3);
        v_net_val := ROUND(v_net_val + v_val, 2);
      ELSE
        v_status_check := 'KEKURANGAN';
        v_minus := ROUND(v_minus + ABS(v_diff), 3);
        v_net_val := ROUND(v_net_val + v_val, 2);
      END IF;
    END IF;

    UPDATE public.stock_adjustment_items
    SET system_qty = v_sys,
        diff_qty = v_diff,
        unit_cost = ROUND(GREATEST(COALESCE(v_item.purchase_price, 0), 0), 2),
        value_delta = v_val,
        status_check = v_status_check,
        snapshot_updated_at = v_now
    WHERE id = v_item.id AND tenant_id = v_tenant_id;
  END LOOP;

  UPDATE public.stock_adjustments
  SET total_plus_qty = v_plus,
      total_minus_qty = v_minus,
      net_value_delta = v_net_val,
      stock_snapshot_at = v_now,
      updated_at = v_now,
      updated_by = v_actor_id,
      updated_by_name = v_actor_name
  WHERE id = v_adj.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'RESYNC_OPNAME_SNAPSHOT', 'stock_adjustments', v_adj.id::TEXT,
    'Sinkron ulang snapshot stok sistem Opname ' || v_adj.adjustment_number || ' oleh ' || v_actor_name
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj.id,
    'adjustment_number', v_adj.adjustment_number,
    'stock_snapshot_at', v_now,
    'total_plus_qty', v_plus,
    'total_minus_qty', v_minus,
    'net_value_delta', v_net_val
  );
END;
$$;

-- 5e. Proses Penyesuaian Stok Opname (Atomik, Proteksi Stale-Stock, Idempoten, Posting GL)
CREATE OR REPLACE FUNCTION public.emura_process_stock_adjustment(
  p_adjustment_id UUID DEFAULT NULL,
  p_adjustment_date DATE DEFAULT NULL,
  p_location TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_items JSONB DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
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
  v_actor_name VARCHAR(150);
  v_actor_username VARCHAR(80);
  v_actor_role VARCHAR(24);
  v_location VARCHAR(16) := UPPER(TRIM(COALESCE(p_location, '')));
  v_jakarta_date DATE := COALESCE(p_adjustment_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_idem VARCHAR(120) := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing RECORD;
  v_adj RECORD;
  v_item JSONB;
  v_row RECORD;
  v_seen_ids UUID[] := ARRAY[]::UUID[];
  v_product_id UUID;
  v_raw_actual TEXT;
  v_actual_qty NUMERIC(18,3);
  v_system_qty NUMERIC(18,3);
  v_live_qty NUMERIC(18,3);
  v_diff_qty NUMERIC(18,3);
  v_unit_cost NUMERIC(18,2);
  v_value_delta NUMERIC(18,2);
  v_status_check VARCHAR(24);
  v_reason TEXT;
  v_prod RECORD;
  v_after_gudang NUMERIC(18,3);
  v_after_toko NUMERIC(18,3);
  v_total_plus_qty NUMERIC(18,3) := 0;
  v_total_minus_qty NUMERIC(18,3) := 0;
  v_total_gain_val NUMERIC(18,2) := 0;
  v_total_loss_val NUMERIC(18,2) := 0;
  v_net_value_delta NUMERIC(18,2) := 0;
  v_changed_count INTEGER := 0;
  v_adj_no VARCHAR(48);
  v_adj_id UUID := p_adjustment_id;
  v_journal_id UUID;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;

  SELECT store_id, full_name, username, role::TEXT
  INTO v_store_id, v_actor_name, v_actor_username, v_actor_role
  FROM public.profiles
  WHERE id = v_actor_id AND tenant_id = v_tenant_id
  LIMIT 1;
  IF v_store_id IS NULL THEN
    SELECT id INTO v_store_id FROM public.stores WHERE tenant_id = v_tenant_id ORDER BY created_at LIMIT 1;
  END IF;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  IF COALESCE(UPPER(v_actor_role), '') NOT IN ('MASTER', 'OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER, OWNER, atau ADMIN yang dapat memproses Penyesuaian Stok Opname. Gunakan Ajukan Persetujuan.';
  END IF;
  IF NOT (public.emura_user_has_module('stok_opname') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk memproses Stok Opname.';
  END IF;

  IF v_idem IS NOT NULL AND v_adj_id IS NULL THEN
    SELECT id, adjustment_number, status, net_value_delta INTO v_existing
    FROM public.stock_adjustments
    WHERE tenant_id = v_tenant_id AND idempotency_key = v_idem
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'adjustment_id', v_existing.id,
        'adjustment_number', v_existing.adjustment_number,
        'status', v_existing.status,
        'net_value_delta', v_existing.net_value_delta
      );
    END IF;
  END IF;

  IF v_adj_id IS NOT NULL THEN
    SELECT * INTO v_adj
    FROM public.stock_adjustments
    WHERE id = v_adj_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
    END IF;
    IF v_adj.status = 'DIPROSES' THEN
      RETURN jsonb_build_object(
        'adjustment_id', v_adj.id,
        'adjustment_number', v_adj.adjustment_number,
        'status', 'DIPROSES',
        'net_value_delta', v_adj.net_value_delta
      );
    END IF;
    IF v_adj.status = 'DIBATALKAN' THEN
      RAISE EXCEPTION 'Dokumen Opname % sudah dibatalkan.', v_adj.adjustment_number;
    END IF;
    IF v_adj.status = 'DITOLAK' THEN
      RAISE EXCEPTION 'Dokumen Opname % berstatus DITOLAK. Edit ulang terlebih dahulu sebelum memproses.', v_adj.adjustment_number;
    END IF;

    v_location := v_adj.location;
    v_jakarta_date := COALESCE(p_adjustment_date, v_adj.adjustment_date, v_jakarta_date);
    v_adj_no := v_adj.adjustment_number;

    -- Kunci produk terlibat & deteksi Stale-Stock Conflict terhadap snapshot tersimpan
    FOR v_row IN
      SELECT sai.*, pr.item_name AS live_name, pr.stock_gudang, pr.stock_toko, pr.purchase_price, pr.product_type
      FROM public.stock_adjustment_items sai
      JOIN public.products pr ON pr.item_id = sai.product_id AND pr.tenant_id = v_tenant_id
      WHERE sai.adjustment_id = v_adj.id AND sai.tenant_id = v_tenant_id
        AND sai.actual_qty IS NOT NULL
      ORDER BY sai.product_id
      FOR UPDATE OF pr
    LOOP
      IF v_row.product_type <> 'FISIK' THEN
        RAISE EXCEPTION 'Produk % bukan barang fisik.', v_row.live_name;
      END IF;
      v_live_qty := CASE WHEN v_location = 'GUDANG'
        THEN COALESCE(v_row.stock_gudang, 0)
        ELSE COALESCE(v_row.stock_toko, 0)
      END;
      IF ABS(v_live_qty - COALESCE(v_row.system_qty, 0)) >= 0.0005 THEN
        RAISE EXCEPTION 'Konflik Stok Berubah untuk % (%): stok sistem saat opname %, kini %. Klik Sinkron Ulang Stok Sistem terlebih dahulu.',
          v_row.live_name, v_row.sku, v_row.system_qty, v_live_qty;
      END IF;
    END LOOP;

    -- Terapkan stok hanya untuk item yang sudah diperiksa & berselisih
    FOR v_row IN
      SELECT sai.*, pr.stock_gudang, pr.stock_toko, pr.purchase_price
      FROM public.stock_adjustment_items sai
      JOIN public.products pr ON pr.item_id = sai.product_id AND pr.tenant_id = v_tenant_id
      WHERE sai.adjustment_id = v_adj.id AND sai.tenant_id = v_tenant_id
        AND sai.actual_qty IS NOT NULL
      ORDER BY sai.id
    LOOP
      v_system_qty := CASE WHEN v_location = 'GUDANG'
        THEN COALESCE(v_row.stock_gudang, 0)
        ELSE COALESCE(v_row.stock_toko, 0)
      END;
      v_actual_qty := v_row.actual_qty;
      v_diff_qty := ROUND(v_actual_qty - v_system_qty, 3);
      v_unit_cost := ROUND(GREATEST(COALESCE(v_row.purchase_price, 0), 0), 2);
      v_value_delta := ROUND(v_diff_qty * v_unit_cost, 2);

      IF ABS(v_diff_qty) < 0.0005 THEN
        UPDATE public.stock_adjustment_items
        SET diff_qty = 0, value_delta = 0, unit_cost = v_unit_cost, status_check = 'SESUAI'
        WHERE id = v_row.id AND tenant_id = v_tenant_id;
        CONTINUE;
      END IF;

      v_status_check := CASE WHEN v_diff_qty > 0 THEN 'KELEBIHAN' ELSE 'KEKURANGAN' END;
      v_reason := COALESCE(NULLIF(TRIM(COALESCE(v_row.reason, '')), ''),
        CASE WHEN v_diff_qty < 0 THEN 'Stok Minus Opname' ELSE 'Stok Lebih Opname' END);

      UPDATE public.stock_adjustment_items
      SET diff_qty = v_diff_qty,
          unit_cost = v_unit_cost,
          value_delta = v_value_delta,
          reason = v_reason,
          status_check = v_status_check
      WHERE id = v_row.id AND tenant_id = v_tenant_id;

      v_after_gudang := CASE WHEN v_location = 'GUDANG' THEN v_actual_qty ELSE COALESCE(v_row.stock_gudang, 0) END;
      v_after_toko := CASE WHEN v_location = 'TOKO' THEN v_actual_qty ELSE COALESCE(v_row.stock_toko, 0) END;

      UPDATE public.products
      SET stock_gudang = v_after_gudang,
          stock_toko = v_after_toko,
          stock_qty = ROUND(v_after_gudang + v_after_toko, 3),
          updated_by = v_actor_id,
          updated_at = v_now
      WHERE item_id = v_row.product_id AND tenant_id = v_tenant_id;

      IF v_diff_qty > 0 THEN
        v_total_plus_qty := ROUND(v_total_plus_qty + v_diff_qty, 3);
        v_total_gain_val := ROUND(v_total_gain_val + v_value_delta, 2);
      ELSE
        v_total_minus_qty := ROUND(v_total_minus_qty + ABS(v_diff_qty), 3);
        v_total_loss_val := ROUND(v_total_loss_val + ABS(v_value_delta), 2);
      END IF;
      v_changed_count := v_changed_count + 1;
    END LOOP;

    IF v_changed_count = 0 THEN
      RAISE EXCEPTION 'Tidak ada selisih stok untuk disesuaikan (semua barang sesuai stok sistem atau belum diperiksa).';
    END IF;

    v_net_value_delta := ROUND(v_total_gain_val - v_total_loss_val, 2);

    UPDATE public.stock_adjustments
    SET status = 'DIPROSES',
        total_plus_qty = v_total_plus_qty,
        total_minus_qty = v_total_minus_qty,
        net_value_delta = v_net_value_delta,
        approved_at = COALESCE(approved_at, v_now),
        approved_by = COALESCE(approved_by, v_actor_id),
        approved_by_name = COALESCE(approved_by_name, v_actor_name),
        processed_at = v_now,
        processed_by = v_actor_id,
        processed_by_name = v_actor_name
    WHERE id = v_adj.id AND tenant_id = v_tenant_id;
  ELSE
    -- Create + Process langsung oleh MASTER/OWNER/ADMIN
    IF v_location NOT IN ('GUDANG', 'TOKO') THEN
      RAISE EXCEPTION 'Lokasi stok opname tidak valid (wajib GUDANG atau TOKO).';
    END IF;
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Minimal 1 barang dipilih untuk penyesuaian stok opname.';
    END IF;

    v_adj_no := public.emura_next_stock_adjustment_number(v_tenant_id, v_jakarta_date);

    INSERT INTO public.stock_adjustments (
      tenant_id, store_id, adjustment_number, adjustment_date, location,
      status, idempotency_key, stock_snapshot_at, notes,
      total_plus_qty, total_minus_qty, net_value_delta,
      created_by, created_by_name, created_by_username, created_by_role,
      approved_at, approved_by, approved_by_name,
      processed_at, processed_by, processed_by_name
    ) VALUES (
      v_tenant_id, v_store_id, v_adj_no, v_jakarta_date, v_location,
      'DIPROSES', v_idem, v_now, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      0, 0, 0,
      v_actor_id, v_actor_name, v_actor_username, v_actor_role,
      v_now, v_actor_id, v_actor_name,
      v_now, v_actor_id, v_actor_name
    ) RETURNING id INTO v_adj_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
      v_product_id := NULLIF(TRIM(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
      IF v_product_id IS NULL THEN
        RAISE EXCEPTION 'Barang stok opname wajib dipilih.';
      END IF;
      IF v_product_id = ANY(v_seen_ids) THEN
        RAISE EXCEPTION 'Barang terduplikasi pada daftar stok opname.';
      END IF;
      v_seen_ids := array_append(v_seen_ids, v_product_id);

      v_raw_actual := NULLIF(TRIM(COALESCE(v_item ->> 'actual_qty', '')), '');
      IF v_raw_actual IS NULL THEN
        CONTINUE;
      END IF;
      v_actual_qty := ROUND(v_raw_actual::NUMERIC, 3);
      IF v_actual_qty < 0 THEN
        RAISE EXCEPTION 'Jumlah stok fisik opname tidak boleh negatif.';
      END IF;

      SELECT * INTO v_prod
      FROM public.products
      WHERE item_id = v_product_id AND tenant_id = v_tenant_id
      FOR UPDATE;
      IF NOT FOUND OR v_prod.product_type <> 'FISIK' THEN
        RAISE EXCEPTION 'Barang fisik % tidak ditemukan.', v_product_id;
      END IF;

      v_system_qty := CASE WHEN v_location = 'GUDANG'
        THEN COALESCE(v_prod.stock_gudang, 0)
        ELSE COALESCE(v_prod.stock_toko, 0)
      END;

      -- Cek stale stock jika frontend mengirimkan expected_system_qty
      IF (v_item ? 'expected_system_qty') AND NULLIF(TRIM(COALESCE(v_item ->> 'expected_system_qty', '')), '') IS NOT NULL THEN
        IF ABS(v_system_qty - (v_item ->> 'expected_system_qty')::NUMERIC) >= 0.0005 THEN
          RAISE EXCEPTION 'Konflik Stok Berubah untuk % (%): stok sistem berubah dari % menjadi %. Muat ulang stok sistem terlebih dahulu.',
            v_prod.item_name, v_prod.sku, (v_item ->> 'expected_system_qty')::NUMERIC, v_system_qty;
        END IF;
      END IF;

      v_diff_qty := ROUND(v_actual_qty - v_system_qty, 3);
      IF ABS(v_diff_qty) < 0.0005 THEN
        CONTINUE;
      END IF;

      v_unit_cost := ROUND(GREATEST(COALESCE(v_prod.purchase_price, 0), 0), 2);
      v_value_delta := ROUND(v_diff_qty * v_unit_cost, 2);
      v_after_gudang := CASE WHEN v_location = 'GUDANG' THEN v_actual_qty ELSE COALESCE(v_prod.stock_gudang, 0) END;
      v_after_toko := CASE WHEN v_location = 'TOKO' THEN v_actual_qty ELSE COALESCE(v_prod.stock_toko, 0) END;
      v_status_check := CASE WHEN v_diff_qty > 0 THEN 'KELEBIHAN' ELSE 'KEKURANGAN' END;
      v_reason := NULLIF(TRIM(COALESCE(v_item ->> 'reason', '')), '');
      IF v_reason IS NULL THEN
        v_reason := CASE WHEN v_diff_qty < 0 THEN 'Stok Minus Opname' ELSE 'Stok Lebih Opname' END;
      END IF;

      INSERT INTO public.stock_adjustment_items (
        tenant_id, adjustment_id, product_id, sku, item_name, location,
        system_qty, actual_qty, diff_qty, unit_cost, value_delta, reason, status_check, snapshot_updated_at
      ) VALUES (
        v_tenant_id, v_adj_id, v_prod.item_id, v_prod.sku, v_prod.item_name, v_location,
        v_system_qty, v_actual_qty, v_diff_qty, v_unit_cost, v_value_delta, v_reason, v_status_check, v_now
      );

      UPDATE public.products
      SET stock_gudang = v_after_gudang,
          stock_toko = v_after_toko,
          stock_qty = ROUND(v_after_gudang + v_after_toko, 3),
          updated_by = v_actor_id,
          updated_at = v_now
      WHERE item_id = v_prod.item_id AND tenant_id = v_tenant_id;

      IF v_diff_qty > 0 THEN
        v_total_plus_qty := ROUND(v_total_plus_qty + v_diff_qty, 3);
        v_total_gain_val := ROUND(v_total_gain_val + v_value_delta, 2);
      ELSE
        v_total_minus_qty := ROUND(v_total_minus_qty + ABS(v_diff_qty), 3);
        v_total_loss_val := ROUND(v_total_loss_val + ABS(v_value_delta), 2);
      END IF;
      v_changed_count := v_changed_count + 1;
    END LOOP;

    IF v_changed_count = 0 THEN
      RAISE EXCEPTION 'Tidak ada selisih stok (Stok Fisik Opname sama dengan Stok Sistem atau Belum Diperiksa).';
    END IF;

    v_net_value_delta := ROUND(v_total_gain_val - v_total_loss_val, 2);

    UPDATE public.stock_adjustments
    SET total_plus_qty = v_total_plus_qty,
        total_minus_qty = v_total_minus_qty,
        net_value_delta = v_net_value_delta
    WHERE id = v_adj_id AND tenant_id = v_tenant_id;
  END IF;

  -- Posting Jurnal Akuntansi Otomatis (STOCK_OPNAME)
  IF v_total_loss_val > 0 OR v_total_gain_val > 0 THEN
    INSERT INTO public.journal_entries (
      tenant_id, store_id, entry_date, reference_type, reference_id, reference_number, description, created_by
    ) VALUES (
      v_tenant_id, v_store_id, v_jakarta_date, 'STOCK_OPNAME', v_adj_id, v_adj_no,
      'Penyesuaian Stok Opname ' || v_location || ' (' || v_changed_count || ' SKU: +' || v_total_plus_qty || ' / -' || v_total_minus_qty || ' unit)',
      v_actor_id
    ) RETURNING id INTO v_journal_id;

    IF v_total_loss_val > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES
        (v_tenant_id, v_journal_id, '5102', 'Beban Selisih / Penyusutan Stok Opname (' || v_location || ')', v_total_loss_val, 0),
        (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang (' || v_location || ')', 0, v_total_loss_val);
    END IF;

    IF v_total_gain_val > 0 THEN
      INSERT INTO public.journal_lines (tenant_id, journal_entry_id, account_code, account_name, debit, credit)
      VALUES
        (v_tenant_id, v_journal_id, '1301', 'Persediaan Barang Dagang (' || v_location || ')', v_total_gain_val, 0),
        (v_tenant_id, v_journal_id, '4109', 'Pendapatan Penyesuaian Stok Opname (' || v_location || ')', 0, v_total_gain_val);
    END IF;
  END IF;

  INSERT INTO public.audit_events (tenant_id, actor_id, module_code, action, entity_name, entity_id, reason)
  VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'STOCK_OPNAME', 'stock_adjustments', v_adj_id::TEXT,
    'Stok Opname ' || v_adj_no || ' [' || v_location || ']: ' || v_changed_count || ' SKU (+' || v_total_plus_qty || ' / -' || v_total_minus_qty || ' unit) oleh ' || v_actor_name || COALESCE(' (' || v_actor_role || ')', '')
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj_id,
    'adjustment_number', v_adj_no,
    'status', 'DIPROSES',
    'changed_count', v_changed_count,
    'net_value_delta', v_net_value_delta
  );
END;
$$;

-- Wrapper kompatibel untuk pemanggil lama emura_post_stock_adjustment
CREATE OR REPLACE FUNCTION public.emura_post_stock_adjustment(
  p_adjustment_date DATE,
  p_location TEXT,
  p_notes TEXT,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  RETURN public.emura_process_stock_adjustment(NULL, p_adjustment_date, p_location, p_notes, p_items, NULL);
END;
$$;

-- 5f. Batalkan / Hapus Aman Stok Opname (Rollback Stok & Hapus Jurnal GL jika sudah DIPROSES)
CREATE OR REPLACE FUNCTION public.emura_cancel_stock_adjustment(
  p_adjustment_id UUID,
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
  v_actor_name VARCHAR(150);
  v_adj RECORD;
  v_rec RECORD;
  v_live_qty NUMERIC(18,3);
  v_after_gudang NUMERIC(18,3);
  v_after_toko NUMERIC(18,3);
  v_reason TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Dibatalkan oleh pengguna');
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF NOT (public.emura_user_has_module('stok_opname') OR public.emura_user_has_module('pembelian')) THEN
    RAISE EXCEPTION 'Akses ditolak untuk membatalkan Stok Opname.';
  END IF;

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id AND tenant_id = v_tenant_id LIMIT 1;
  v_actor_name := COALESCE(NULLIF(TRIM(v_actor_name), ''), 'Pengguna');

  SELECT * INTO v_adj
  FROM public.stock_adjustments
  WHERE id = p_adjustment_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dokumen Stok Opname tidak ditemukan.';
  END IF;
  IF v_adj.status = 'DIBATALKAN' THEN
    RAISE EXCEPTION 'Dokumen Opname % sudah berstatus DIBATALKAN.', v_adj.adjustment_number;
  END IF;

  IF v_adj.status = 'DIPROSES' THEN
    IF v_role NOT IN ('MASTER', 'OWNER', 'ADMIN') THEN
      RAISE EXCEPTION 'Hanya MASTER, OWNER, atau ADMIN yang berwenang membatalkan Stok Opname yang sudah diproses.';
    END IF;

    -- Kunci & validasi stok tidak menjadi negatif saat membalik diff_qty
    FOR v_rec IN
      SELECT sai.product_id, ROUND(SUM(COALESCE(sai.diff_qty, 0)), 3) AS total_diff,
             pr.item_name, COALESCE(pr.stock_gudang, 0) AS stock_gudang, COALESCE(pr.stock_toko, 0) AS stock_toko
      FROM public.stock_adjustment_items sai
      JOIN public.products pr ON pr.item_id = sai.product_id AND pr.tenant_id = v_tenant_id
      WHERE sai.adjustment_id = v_adj.id AND sai.tenant_id = v_tenant_id AND pr.product_type = 'FISIK'
        AND sai.actual_qty IS NOT NULL AND ABS(COALESCE(sai.diff_qty, 0)) >= 0.0005
      GROUP BY sai.product_id, pr.item_name, pr.stock_gudang, pr.stock_toko
      ORDER BY sai.product_id
      FOR UPDATE OF pr
    LOOP
      v_live_qty := CASE WHEN v_adj.location = 'GUDANG' THEN v_rec.stock_gudang ELSE v_rec.stock_toko END;
      IF ROUND(v_live_qty - v_rec.total_diff, 3) < -0.0005 THEN
        RAISE EXCEPTION 'Tidak dapat membatalkan Opname %: stok % di % saat ini %, membalik selisih +% akan membuat stok minus.',
          v_adj.adjustment_number, v_rec.item_name, v_adj.location, v_live_qty, v_rec.total_diff;
      END IF;
    END LOOP;

    -- Kembalikan stok
    FOR v_rec IN
      SELECT sai.product_id, ROUND(SUM(COALESCE(sai.diff_qty, 0)), 3) AS total_diff,
             COALESCE(pr.stock_gudang, 0) AS stock_gudang, COALESCE(pr.stock_toko, 0) AS stock_toko
      FROM public.stock_adjustment_items sai
      JOIN public.products pr ON pr.item_id = sai.product_id AND pr.tenant_id = v_tenant_id
      WHERE sai.adjustment_id = v_adj.id AND sai.tenant_id = v_tenant_id AND pr.product_type = 'FISIK'
        AND sai.actual_qty IS NOT NULL AND ABS(COALESCE(sai.diff_qty, 0)) >= 0.0005
      GROUP BY sai.product_id, pr.stock_gudang, pr.stock_toko
    LOOP
      v_after_gudang := CASE WHEN v_adj.location = 'GUDANG'
        THEN GREATEST(0, ROUND(v_rec.stock_gudang - v_rec.total_diff, 3))
        ELSE v_rec.stock_gudang END;
      v_after_toko := CASE WHEN v_adj.location = 'TOKO'
        THEN GREATEST(0, ROUND(v_rec.stock_toko - v_rec.total_diff, 3))
        ELSE v_rec.stock_toko END;

      UPDATE public.products
      SET stock_gudang = v_after_gudang,
          stock_toko = v_after_toko,
          stock_qty = ROUND(v_after_gudang + v_after_toko, 3),
          updated_by = v_actor_id,
          updated_at = NOW()
      WHERE item_id = v_rec.product_id AND tenant_id = v_tenant_id;
    END LOOP;

    -- Hapus Jurnal GL terkait Opname ini
    DELETE FROM public.journal_lines
    WHERE tenant_id = v_tenant_id
      AND journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE tenant_id = v_tenant_id AND reference_type = 'STOCK_OPNAME' AND reference_id = v_adj.id
      );
    DELETE FROM public.journal_entries
    WHERE tenant_id = v_tenant_id AND reference_type = 'STOCK_OPNAME' AND reference_id = v_adj.id;
  ELSE
    -- Draft / Menunggu / Disetujui / Ditolak: pembuat atau MASTER/OWNER/ADMIN bisa membatalkan
    IF v_adj.created_by <> v_actor_id AND v_role NOT IN ('MASTER', 'OWNER', 'ADMIN') THEN
      RAISE EXCEPTION 'Hanya pembuat dokumen atau MASTER/OWNER/ADMIN yang berwenang membatalkan draft Opname ini.';
    END IF;
  END IF;

  UPDATE public.stock_adjustments
  SET status = 'DIBATALKAN',
      cancelled_at = NOW(),
      cancelled_by = v_actor_id,
      cancelled_by_name = v_actor_name,
      cancel_reason = v_reason
  WHERE id = v_adj.id AND tenant_id = v_tenant_id;

  INSERT INTO public.audit_events (
    tenant_id, actor_id, module_code, action, entity_name, entity_id, reason
  ) VALUES (
    v_tenant_id, v_actor_id, 'Stok Opname', 'CANCEL_STOCK_OPNAME', 'stock_adjustments', v_adj.id::TEXT,
    'Batalkan Opname ' || v_adj.adjustment_number || ' (sebelumnya ' || v_adj.status || '): ' || v_reason
  );

  RETURN jsonb_build_object(
    'adjustment_id', v_adj.id,
    'adjustment_number', v_adj.adjustment_number,
    'status', 'DIBATALKAN'
  );
END;
$$;

-- =============================================================================
-- 6. PERBARUI PERGERAKAN LAPORAN HARIAN & RESET TRANSAKSI V2 (FILTER STATUS = DIPROSES)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.emura_get_daily_operational_movements(
  p_recap_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_tenant_id UUID := public.emura_current_tenant_id();
  v_role emura_role := public.emura_current_role();
  v_target_date DATE := COALESCE(p_recap_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
  v_dep_rows JSONB := '[]'::jsonb;
  v_prod_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role = 'GUDANG' OR NOT public.emura_user_has_module('rekap_harian') THEN
    RAISE EXCEPTION 'Akses ditolak: Anda tidak memiliki izin membuka Laporan Pendapatan Harian.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
  INTO v_dep_rows
  FROM (
    SELECT jsonb_build_object(
      'deposit_account_id', da.id,
      'in_on_date', ROUND(COALESCE(top_on.amt, 0) + COALESCE(trf_in_on.amt, 0), 2),
      'in_after_date', ROUND(COALESCE(top_after.amt, 0) + COALESCE(trf_in_after.amt, 0), 2),
      'sold_on_date_all', ROUND(COALESCE(sale_on.amt, 0), 2),
      'sold_after_date_all', ROUND(COALESCE(sale_after.amt, 0), 2),
      'adj_on_date', ROUND(COALESCE(trf_out_on.amt, 0) + COALESCE(aud_on.amt, 0), 2),
      'adj_after_date', ROUND(COALESCE(trf_out_after.amt, 0) + COALESCE(aud_after.amt, 0), 2)
    ) AS row_obj
    FROM public.deposit_accounts da
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN (created_at AT TIME ZONE 'Asia/Jakarta')::DATE = v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
      FROM public.deposit_topups
      WHERE tenant_id = v_tenant_id
      GROUP BY deposit_account_id
    ) top_on ON top_on.deposit_account_id = da.id
    LEFT JOIN (
      SELECT deposit_account_id,
             SUM(CASE WHEN (created_at AT TIME ZONE 'Asia/Jakarta')::DATE > v_target_date THEN GREATEST(0, COALESCE(nominal, 0)) ELSE 0 END) AS amt
      FROM public.deposit_topups
      WHERE tenant_id = v_tenant_id
      GROUP BY deposit_account_id
    ) top_after ON top_after.deposit_account_id = da.id
    LEFT JOIN (
      SELECT to_deposit_account_id AS dep_id,
             SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date THEN GREATEST(0, COALESCE(amount, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY to_deposit_account_id
    ) trf_in_on ON trf_in_on.dep_id = da.id
    LEFT JOIN (
      SELECT to_deposit_account_id AS dep_id,
             SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date THEN GREATEST(0, COALESCE(amount, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY to_deposit_account_id
    ) trf_in_after ON trf_in_after.dep_id = da.id
    LEFT JOIN (
      SELECT from_deposit_account_id AS dep_id,
             -SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date THEN GREATEST(0, COALESCE(amount, 0)) + GREATEST(0, COALESCE(admin_fee, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY from_deposit_account_id
    ) trf_out_on ON trf_out_on.dep_id = da.id
    LEFT JOIN (
      SELECT from_deposit_account_id AS dep_id,
             -SUM(CASE WHEN COALESCE(transfer_date, (created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date THEN GREATEST(0, COALESCE(amount, 0)) + GREATEST(0, COALESCE(admin_fee, 0)) ELSE 0 END) AS amt
      FROM public.deposit_transfers
      WHERE tenant_id = v_tenant_id
      GROUP BY from_deposit_account_id
    ) trf_out_after ON trf_out_after.dep_id = da.id
    LEFT JOIN (
      SELECT COALESCE(si.deposit_account_id, pr.deposit_account_id) AS dep_id,
             SUM(
               GREATEST(
                 ROUND(GREATEST(0, COALESCE(si.purchase_price, 0)) * GREATEST(0, COALESCE(si.qty, 0)), 2),
                 CASE
                   WHEN si.deposit_opening_balance IS NOT NULL
                    AND si.deposit_closing_balance IS NOT NULL
                    AND si.deposit_opening_balance > si.deposit_closing_balance
                   THEN ROUND(si.deposit_opening_balance - si.deposit_closing_balance, 2)
                   ELSE 0
                 END
               )
             ) AS amt
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      GROUP BY COALESCE(si.deposit_account_id, pr.deposit_account_id)
    ) sale_on ON sale_on.dep_id = da.id
    LEFT JOIN (
      SELECT COALESCE(si.deposit_account_id, pr.deposit_account_id) AS dep_id,
             SUM(
               GREATEST(
                 ROUND(GREATEST(0, COALESCE(si.purchase_price, 0)) * GREATEST(0, COALESCE(si.qty, 0)), 2),
                 CASE
                   WHEN si.deposit_opening_balance IS NOT NULL
                    AND si.deposit_closing_balance IS NOT NULL
                    AND si.deposit_opening_balance > si.deposit_closing_balance
                   THEN ROUND(si.deposit_opening_balance - si.deposit_closing_balance, 2)
                   ELSE 0
                 END
               )
             ) AS amt
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      GROUP BY COALESCE(si.deposit_account_id, pr.deposit_account_id)
    ) sale_after ON sale_after.dep_id = da.id
    LEFT JOIN (
      SELECT entity_id::UUID AS dep_id,
             SUM(COALESCE((after_data ->> 'delta')::NUMERIC, 0)) AS amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE = v_target_date
      GROUP BY entity_id
    ) aud_on ON aud_on.dep_id = da.id
    LEFT JOIN (
      SELECT entity_id::UUID AS dep_id,
             SUM(COALESCE((after_data ->> 'delta')::NUMERIC, 0)) AS amt
      FROM public.audit_events
      WHERE tenant_id = v_tenant_id
        AND action = 'ADJUST_DEPOSIT_BALANCE'
        AND entity_name = 'deposit_accounts'
        AND (created_at AT TIME ZONE 'Asia/Jakarta')::DATE > v_target_date
      GROUP BY entity_id
    ) aud_after ON aud_after.dep_id = da.id
    WHERE da.tenant_id = v_tenant_id
  ) t;

  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
  INTO v_prod_rows
  FROM (
    SELECT jsonb_build_object(
      'product_id', pr.item_id,
      'purchased_toko_on_date', ROUND(COALESCE(pur_on.toko_qty, 0), 3),
      'purchased_toko_after_date', ROUND(COALESCE(pur_after.toko_qty, 0), 3),
      'purchased_gudang_on_date', ROUND(COALESCE(pur_on.gudang_qty, 0), 3),
      'sold_on_date_all', ROUND(COALESCE(sal_on.qty, 0), 3),
      'sold_after_date_all', ROUND(COALESCE(sal_after.qty, 0), 3),
      'transfer_toko_on_date', ROUND(COALESCE(trf_on.toko_delta, 0), 3),
      'transfer_toko_after_date', ROUND(COALESCE(trf_after.toko_delta, 0), 3),
      'opname_toko_on_date', ROUND(COALESCE(opn_on.toko_delta, 0), 3),
      'opname_toko_after_date', ROUND(COALESCE(opn_after.toko_delta, 0), 3),
      'reward_on_date', ROUND(COALESCE(rwd_on.qty, 0), 3),
      'reward_after_date', ROUND(COALESCE(rwd_after.qty, 0), 3)
    ) AS row_obj
    FROM public.products pr
    LEFT JOIN (
      SELECT pi.product_id,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS toko_qty,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'GUDANG' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS gudang_qty
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
        AND COALESCE(p.purchase_date, (p.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY pi.product_id
    ) pur_on ON pur_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT pi.product_id,
             SUM(CASE WHEN COALESCE(p.target_location, 'GUDANG') = 'TOKO' THEN GREATEST(0, COALESCE(pi.qty, 0)) ELSE 0 END) AS toko_qty
      FROM public.purchase_items pi
      JOIN public.purchases p ON p.id = pi.purchase_id AND p.tenant_id = pi.tenant_id
      WHERE pi.tenant_id = v_tenant_id
        AND COALESCE(p.purchase_date, (p.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY pi.product_id
    ) pur_after ON pur_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT si.product_id, SUM(GREATEST(0, COALESCE(si.qty, 0))) AS qty
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY si.product_id
    ) sal_on ON sal_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT si.product_id, SUM(GREATEST(0, COALESCE(si.qty, 0))) AS qty
      FROM public.sale_items si
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND si.product_type = 'FISIK'
        AND si.product_id IS NOT NULL
        AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY si.product_id
    ) sal_after ON sal_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT sti.product_id,
             SUM(
               (CASE WHEN st.to_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
               - (CASE WHEN st.from_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
             ) AS toko_delta
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
        AND COALESCE(st.transfer_date, (st.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY sti.product_id
    ) trf_on ON trf_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT sti.product_id,
             SUM(
               (CASE WHEN st.to_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
               - (CASE WHEN st.from_location = 'TOKO' THEN GREATEST(0, COALESCE(sti.qty, 0)) ELSE 0 END)
             ) AS toko_delta
      FROM public.stock_transfer_items sti
      JOIN public.stock_transfers st ON st.id = sti.transfer_id AND st.tenant_id = sti.tenant_id
      WHERE sti.tenant_id = v_tenant_id
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
        AND COALESCE(st.transfer_date, (st.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY sti.product_id
    ) trf_after ON trf_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
        AND sai.location = 'TOKO'
        AND COALESCE(sa.adjustment_date, (sa.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY sai.product_id
    ) opn_on ON opn_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT sai.product_id, SUM(COALESCE(sai.diff_qty, 0)) AS toko_delta
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
        AND sai.location = 'TOKO'
        AND COALESCE(sa.adjustment_date, (sa.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY sai.product_id
    ) opn_after ON opn_after.product_id = pr.item_id
    LEFT JOIN (
      SELECT rr.product_id, SUM(GREATEST(0, COALESCE(rr.qty, 0))) AS qty
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
        AND rr.reward_type = 'HADIAH_BARANG'
        AND rr.product_id IS NOT NULL
        AND COALESCE(rr.redemption_date, (rr.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) = v_target_date
      GROUP BY rr.product_id
    ) rwd_on ON rwd_on.product_id = pr.item_id
    LEFT JOIN (
      SELECT rr.product_id, SUM(GREATEST(0, COALESCE(rr.qty, 0))) AS qty
      FROM public.reward_redemptions rr
      WHERE rr.tenant_id = v_tenant_id
        AND rr.reward_type = 'HADIAH_BARANG'
        AND rr.product_id IS NOT NULL
        AND COALESCE(rr.redemption_date, (rr.created_at AT TIME ZONE 'Asia/Jakarta')::DATE) > v_target_date
      GROUP BY rr.product_id
    ) rwd_after ON rwd_after.product_id = pr.item_id
    WHERE pr.tenant_id = v_tenant_id
      AND pr.product_type = 'FISIK'
  ) t;

  RETURN jsonb_build_object(
    'recap_date', v_target_date,
    'deposit_accounts', v_dep_rows,
    'physical_products', v_prod_rows
  );
END;
$$;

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
  v_default_qris_id UUID;
  v_default_trf_id UUID;
  v_rec RECORD;
  v_cash_accounts_updated INTEGER := 0;
  v_deposit_accounts_updated INTEGER := 0;
  v_products_updated INTEGER := 0;
  v_cash_net_delta NUMERIC(18,2) := 0;
  v_deposit_net_delta NUMERIC(18,2) := 0;
  v_deleted_sales INTEGER := 0;
  v_deleted_topups INTEGER := 0;
  v_deleted_deposit_transfers INTEGER := 0;
BEGIN
  IF v_actor_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Sesi pengguna tidak valid.';
  END IF;
  IF v_role NOT IN ('MASTER', 'OWNER') THEN
    RAISE EXCEPTION 'Akses ditolak: hanya MASTER atau OWNER yang dapat mereset data transaksi.';
  END IF;

  PERFORM 1 FROM public.cash_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.deposit_accounts WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.products WHERE tenant_id = v_tenant_id FOR UPDATE;
  PERFORM 1 FROM public.customers WHERE tenant_id = v_tenant_id FOR UPDATE;

  SELECT COUNT(*) INTO v_deleted_sales FROM public.sales WHERE tenant_id = v_tenant_id;
  SELECT COUNT(*) INTO v_deleted_topups FROM public.deposit_topups WHERE tenant_id = v_tenant_id;
  SELECT COUNT(*) INTO v_deleted_deposit_transfers FROM public.deposit_transfers WHERE tenant_id = v_tenant_id;

  SELECT id INTO v_default_qris_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type = 'QRIS' AND is_active = TRUE
  ORDER BY created_at ASC LIMIT 1;

  SELECT id INTO v_default_trf_id
  FROM public.cash_accounts
  WHERE tenant_id = v_tenant_id AND account_type IN ('BANK', 'EWALLET') AND is_active = TRUE
  ORDER BY created_at ASC LIMIT 1;

  -- 1. Delta netto rekening KAS
  FOR v_rec IN
    SELECT acc_id, ROUND(SUM(delta_amt), 2) AS net_delta
    FROM (
      SELECT s.cash_account_id AS acc_id, -s.cash_allocated AS delta_amt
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

  -- 2. Delta netto Saldo Digital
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
      JOIN public.sales s ON s.id = si.sale_id AND s.tenant_id = si.tenant_id
      LEFT JOIN public.products pr ON pr.item_id = si.product_id AND pr.tenant_id = si.tenant_id
      WHERE si.tenant_id = v_tenant_id
        AND s.payment_status <> 'VOID'
        AND (si.product_type = 'SALDO_DIGITAL' OR pr.product_type = 'SALDO_DIGITAL' OR si.sku = 'DEP-DIRECT')
      UNION ALL
      SELECT dt.deposit_account_id AS dep_id, -GREATEST(0, COALESCE(dt.nominal, 0)) AS delta_amt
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

  -- 3. Delta netto Stok Gudang & Toko (hanya mutasi & opname berstatus DIPROSES)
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
        AND COALESCE(st.status, 'DIPROSES') = 'DIPROSES'
      UNION ALL
      SELECT sai.product_id,
             CASE WHEN sai.location = 'GUDANG' THEN -COALESCE(sai.diff_qty, 0) ELSE 0 END AS delta_gudang,
             CASE WHEN sai.location = 'TOKO' THEN -COALESCE(sai.diff_qty, 0) ELSE 0 END AS delta_toko
      FROM public.stock_adjustment_items sai
      JOIN public.stock_adjustments sa ON sa.id = sai.adjustment_id AND sa.tenant_id = sai.tenant_id
      WHERE sai.tenant_id = v_tenant_id
        AND COALESCE(sa.status, 'DIPROSES') = 'DIPROSES'
        AND sai.actual_qty IS NOT NULL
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

  -- 4. Rollback Poin Pelanggan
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

  -- 5. Hapus seluruh transaksi & urutan nomor dokumen transaksi
  DELETE FROM public.daily_deposit_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_stock_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cash_expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cashier_recaps WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_sequences WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_sequences WHERE tenant_id = v_tenant_id;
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
    v_tenant_id, v_actor_id, 'Pengaturan', 'RESET_TRANSACTIONS_V2', 'tenant_transactions', v_tenant_id::TEXT,
    'Reset transaksi v2 (0022): ' || v_deleted_sales || ' nota POS, ' || v_deleted_topups
      || ' top up & ' || v_deleted_deposit_transfers || ' transfer saldo digital dihapus; delta Deposit='
      || v_deposit_net_delta || ', delta KAS=' || v_cash_net_delta
      || ', produk disesuaikan=' || v_products_updated
  );

  RETURN jsonb_build_object(
    'reset_version', '0022',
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

  DELETE FROM public.daily_deposit_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_stock_checks WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cash_expenses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.daily_cashier_recaps WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sale_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchase_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.purchases WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustments WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_adjustment_sequences WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_items WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.stock_transfer_sequences WHERE tenant_id = v_tenant_id;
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
    'Menghapus seluruh transaksi, mutasi stok, stok opname, pemeriksaan harian, master data, dan kode promo dari 0'
  );

  RETURN TRUE;
END;
$$;

-- 7. Perbarui Probe Versi Skema ('0022')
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
    'version', '0022',
    'reset_v2_ready', TRUE,
    'deposit_balance_adjust_ready', TRUE,
    'penjualan_ready', TRUE,
    'expense_vcat_fixed', TRUE,
    'deposit_transfer_ready', TRUE,
    'edit_delete_accounting_ready', TRUE,
    'edit_delete_integrated_ready', TRUE,
    'daily_operational_report_ready', TRUE,
    'mutasi_opname_separated_ready', TRUE,
    'features', jsonb_build_array(
      'versioned_reset_v2',
      'hardened_deposit_rollback',
      'audited_deposit_balance_adjustment',
      'penjualan_module_and_delete',
      'fixed_expense_modal_vcat_and_deposit_transfers',
      'edit_delete_internal_expense_ap_purchase',
      'daily_operational_report_checks_and_shift_lock',
      'separated_mutasi_stok_and_opname_workflow'
    )
  );
END;
$$;

-- 8. Grants & Permissions
REVOKE ALL ON FUNCTION public.emura_next_stock_transfer_number(UUID, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emura_next_stock_adjustment_number(UUID, DATE) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.emura_save_stock_transfer_draft(UUID, DATE, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_save_stock_transfer_draft(UUID, DATE, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_process_stock_transfer(UUID, DATE, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_process_stock_transfer(UUID, DATE, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_stock_transfer(DATE, TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_update_stock_transfer(UUID, DATE, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_update_stock_transfer(UUID, DATE, TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_cancel_stock_transfer(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_cancel_stock_transfer(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_save_stock_adjustment_draft(UUID, DATE, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_save_stock_adjustment_draft(UUID, DATE, TEXT, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_submit_stock_adjustment_approval(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_submit_stock_adjustment_approval(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_review_stock_adjustment(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_review_stock_adjustment(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_resync_stock_adjustment_snapshot(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_resync_stock_adjustment_snapshot(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_process_stock_adjustment(UUID, DATE, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_process_stock_adjustment(UUID, DATE, TEXT, TEXT, JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_post_stock_adjustment(DATE, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_post_stock_adjustment(DATE, TEXT, TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_cancel_stock_adjustment(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_cancel_stock_adjustment(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_get_daily_operational_movements(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_daily_operational_movements(DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.emura_reset_transactions_only_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_reset_transactions_only_v2() TO authenticated;

REVOKE ALL ON FUNCTION public.emura_master_reset_all() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_master_reset_all() TO authenticated;

REVOKE ALL ON FUNCTION public.emura_get_schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emura_get_schema_version() TO authenticated;

NOTIFY pgrst, 'reload schema';
