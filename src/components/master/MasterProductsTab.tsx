import React, { useMemo, useState } from 'react';
import { FolderPlus, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import {
  useEmuraData,
  type ProductCategoryInput,
  type ProductInput,
} from '../../context/EmuraDataContext';
import type {
  ProductCategoryRecord,
  ProductItem,
  ProductLifecycleType,
  ProductType,
} from '../../types/emura';
import { formatNumberId, formatRupiah } from '../../utils/formatters';
import {
  getExpiryStatus,
  normalizeCategoryCode,
  resolveProductLifecycleType,
  resolveProductStocks,
  summarizeStockTransfersByProduct,
} from '../../utils/purchaseAndAccounting';
import {
  canManageCatalogAndSuppliers,
  canManageStockTransfer,
  canViewCostAndProfit,
} from '../../utils/rbac';

const EMPTY_PRODUCT_FORM: ProductInput = {
  sku: '',
  barcode: '',
  name: '',
  jenisProduk: '',
  productType: 'FISIK',
  categoryCode: 'PRD',
  categoryName: 'Perdana',
  depositAccountId: '',
  depositAccountName: '',
  brandName: '',
  unitName: 'PCS',
  supplierName: '',
  purchasePrice: 0,
  sellingPrice: 0,
  stockQty: 0,
  stockGudang: 0,
  stockToko: 0,
  minimumStock: 5,
  rackLocation: '',
  expiryDate: '',
  warrantyMonths: 0,
  isActive: true,
};

const EMPTY_CATEGORY_FORM: ProductCategoryInput = {
  code: '',
  name: '',
  jenisProduk: '',
  productType: 'FISIK',
  lifecycleType: 'NONE',
  isActive: true,
  description: '',
};

const LIFECYCLE_LABELS: Record<ProductLifecycleType, string> = {
  NONE: 'Tanpa Masa Aktif / Garansi',
  EXPIRY: 'Pelacakan Masa Aktif',
  WARRANTY: 'Pelacakan Masa Garansi',
};

export function MasterProductsTab() {
  const { user } = useAuth();
  const {
    productKinds,
    products,
    productCategories,
    depositAccounts,
    suppliers,
    stockTransfers,
    currentUserOverride,
    canAccessModule,
    addProductKind,
    deleteProductKind,
    addProduct,
    updateProduct,
    deleteProduct,
    addProductCategory,
    updateProductCategory,
    deleteProductCategory,
  } = useEmuraData();

  const [query, setQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ProductInput>(EMPTY_PRODUCT_FORM);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Kelola Kategori & Jenis Produk Custom
  const [catPanelOpen, setCatPanelOpen] = useState(false);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catForm, setCatForm] = useState<ProductCategoryInput>(EMPTY_CATEGORY_FORM);
  const [catSubmitting, setCatSubmitting] = useState(false);
  const [catFeedback, setCatFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState<string | null>(null);
  const [newKindName, setNewKindName] = useState('');
  const [newKindMode, setNewKindMode] = useState<ProductType>('FISIK');
  const [kindSubmitting, setKindSubmitting] = useState(false);

  const canManage = user
    ? canManageCatalogAndSuppliers(user.role) || canAccessModule('master')
    : false;
  const canSeeCost = user ? canViewCostAndProfit(user.role, currentUserOverride) : false;

  const activeDepositAccounts = useMemo(
    () => depositAccounts.filter((d) => d.isActive !== false),
    [depositAccounts]
  );

  const activeCategories = useMemo(() => {
    const seen = new Set<string>();
    const list: ProductCategoryRecord[] = [];
    for (const cat of productCategories) {
      if (!cat.isActive) continue;
      const codeKey = normalizeCategoryCode(cat.code);
      if (seen.has(codeKey)) continue;
      seen.add(codeKey);
      list.push(cat);
    }
    return list;
  }, [productCategories]);

  const productCountByCatCode = useMemo(() => {
    const counts = new Map<string, number>();
    for (const prod of products) {
      const key = normalizeCategoryCode(prod.categoryCode);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [products]);

  const transferSummaryByProduct = useMemo(
    () => summarizeStockTransfersByProduct(stockTransfers),
    [stockTransfers]
  );

  const stockAggregateTotals = useMemo(() => {
    let gudang = 0;
    let toko = 0;
    let mutated = 0;
    for (const p of products) {
      if (p.productType === 'FISIK') {
        const s = resolveProductStocks(p);
        gudang += s.stockGudang;
        toko += s.stockToko;
      }
      mutated += transferSummaryByProduct.get(p.id)?.totalMutatedQty ?? 0;
    }
    return {
      gudang: Math.round(gudang * 1000) / 1000,
      toko: Math.round(toko * 1000) / 1000,
      mutated: Math.round(mutated * 1000) / 1000,
    };
  }, [products, transferSummaryByProduct]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.sku.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.jenisProduk ?? '').toLowerCase().includes(q) ||
        p.brandName.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q) ||
        (p.depositAccountName ?? '').toLowerCase().includes(q)
    );
  }, [products, query]);

  const currentLifecycle = useMemo(
    () =>
      resolveProductLifecycleType(
        form.categoryCode,
        form.categoryName,
        form.productType,
        productCategories
      ),
    [form.categoryCode, form.categoryName, form.productType, productCategories]
  );

  const openAdd = () => {
    const defaultCat = activeCategories[0];
    const defaultType: ProductType = defaultCat?.productType ?? 'FISIK';
    setEditingId(null);
    setForm({
      ...EMPTY_PRODUCT_FORM,
      jenisProduk: defaultCat?.jenisProduk ?? '',
      categoryCode: defaultCat?.code ?? 'PRD',
      categoryName: defaultCat?.name ?? 'Perdana',
      productType: defaultType,
      depositAccountId: defaultType === 'SALDO_DIGITAL' ? activeDepositAccounts[0]?.id ?? '' : '',
      depositAccountName:
        defaultType === 'SALDO_DIGITAL' ? activeDepositAccounts[0]?.accountName ?? '' : '',
      unitName: defaultType === 'SALDO_DIGITAL' ? 'TRX' : 'PCS',
      supplierName: suppliers[0]?.name ?? '',
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (item: ProductItem) => {
    const { stockGudang, stockToko, stockTotal } = resolveProductStocks(item);
    setEditingId(item.id);
    setForm({
      sku: item.sku,
      barcode: item.barcode,
      name: item.name,
      jenisProduk: item.jenisProduk ?? '',
      productType: item.productType,
      categoryCode: item.categoryCode,
      categoryName: item.categoryName,
      depositAccountId: item.depositAccountId ?? '',
      depositAccountName: item.depositAccountName ?? '',
      brandName: item.brandName,
      unitName: item.unitName,
      supplierName: item.supplierName === '-' ? '' : item.supplierName,
      purchasePrice: item.purchasePrice,
      sellingPrice: item.sellingPrice,
      stockQty: item.productType === 'SALDO_DIGITAL' ? 0 : stockTotal,
      stockGudang: item.productType === 'FISIK' ? stockGudang : 0,
      stockToko: item.productType === 'FISIK' ? stockToko : 0,
      minimumStock: item.productType === 'FISIK' ? item.minimumStock : 0,
      rackLocation: item.productType === 'FISIK' && item.rackLocation !== '-' ? item.rackLocation : '',
      expiryDate: item.expiryDate ?? '',
      warrantyMonths: item.warrantyMonths ?? 0,
      isActive: item.isActive,
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const handleSelectCategory = (rawCode: string) => {
    const code = normalizeCategoryCode(rawCode);
    const chosen = productCategories.find((c) => normalizeCategoryCode(c.code) === code);
    const nextType: ProductType =
      chosen?.productType ?? (code === 'SLD' ? 'SALDO_DIGITAL' : 'FISIK');
    const nextLifecycle: ProductLifecycleType =
      chosen?.lifecycleType ??
      resolveProductLifecycleType(code, chosen?.name ?? '', nextType, productCategories);

    setForm((f) => {
      const nextDepId =
        nextType === 'SALDO_DIGITAL'
          ? f.depositAccountId || activeDepositAccounts[0]?.id || ''
          : '';
      const nextDepName =
        nextType === 'SALDO_DIGITAL'
          ? activeDepositAccounts.find((d) => d.id === nextDepId)?.accountName ??
            f.depositAccountName ??
            ''
          : '';
      return {
        ...f,
        categoryCode: chosen?.code ?? code,
        categoryName: chosen?.name ?? f.categoryName,
        jenisProduk: f.jenisProduk?.trim() ? f.jenisProduk : chosen?.jenisProduk ?? '',
        productType: nextType,
        depositAccountId: nextDepId,
        depositAccountName: nextDepName,
        unitName: nextType === 'SALDO_DIGITAL' ? 'TRX' : f.unitName === 'TRX' ? 'PCS' : f.unitName,
        expiryDate: nextLifecycle === 'EXPIRY' ? f.expiryDate : '',
        warrantyMonths: nextLifecycle === 'WARRANTY' ? f.warrantyMonths : 0,
      };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const chosenDep =
      form.productType === 'SALDO_DIGITAL'
        ? activeDepositAccounts.find((d) => d.id === form.depositAccountId) ??
          depositAccounts.find((d) => d.id === form.depositAccountId)
        : undefined;

    const payload: ProductInput =
      form.productType === 'FISIK'
        ? {
            ...form,
            depositAccountId: null,
            depositAccountName: '',
            stockGudang: Math.max(0, form.stockGudang ?? 0),
            stockToko: Math.max(0, form.stockToko ?? 0),
            stockQty: Math.max(0, (form.stockGudang ?? 0) + (form.stockToko ?? 0)),
          }
        : {
            ...form,
            depositAccountId: chosenDep?.id || form.depositAccountId || null,
            depositAccountName: chosenDep?.accountName || form.depositAccountName || '',
            unitName: form.unitName.trim() || 'TRX',
            stockGudang: 0,
            stockToko: 0,
            stockQty: 0,
            minimumStock: 0,
            rackLocation: '-',
            expiryDate: '',
            warrantyMonths: 0,
          };
    const res = editingId ? await updateProduct(editingId, payload) : await addProduct(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    const res = await deleteProduct(id);
    setSubmitting(false);
    setConfirmDeleteId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleEditCategory = (cat: ProductCategoryRecord) => {
    setEditingCatId(cat.id);
    setCatForm({
      code: cat.code,
      name: cat.name,
      jenisProduk: cat.jenisProduk ?? '',
      productType: cat.productType,
      lifecycleType: cat.productType === 'SALDO_DIGITAL' ? 'NONE' : cat.lifecycleType,
      isActive: cat.isActive,
      description: cat.description ?? '',
    });
    setCatFeedback(null);
  };

  const handleCancelCategoryEdit = () => {
    setEditingCatId(null);
    setCatForm(EMPTY_CATEGORY_FORM);
    setCatFeedback(null);
  };

  const handleCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCatSubmitting(true);
    setCatFeedback(null);
    const payload: ProductCategoryInput = {
      ...catForm,
      code: normalizeCategoryCode(catForm.code),
      name: catForm.name.trim(),
      jenisProduk: catForm.jenisProduk?.trim() || undefined,
      lifecycleType: catForm.productType === 'SALDO_DIGITAL' ? 'NONE' : catForm.lifecycleType,
    };
    const res = editingCatId
      ? await updateProductCategory(editingCatId, payload)
      : await addProductCategory(payload);
    setCatSubmitting(false);
    setCatFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setEditingCatId(null);
      setCatForm(EMPTY_CATEGORY_FORM);
    }
  };

  const handleDeleteCategory = async (id: string) => {
    setCatSubmitting(true);
    const res = await deleteProductCategory(id);
    setCatSubmitting(false);
    setConfirmDeleteCatId(null);
    setCatFeedback({ ok: res.ok, text: res.message });
  };

  const handleAddKind = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKindName.trim()) return;
    setKindSubmitting(true);
    setCatFeedback(null);
    const res = await addProductKind({
      name: newKindName.trim(),
      stockMode: newKindMode,
      isActive: true,
    });
    setKindSubmitting(false);
    setCatFeedback({ ok: res.ok, text: res.message });
    if (res.ok) setNewKindName('');
  };

  return (
    <div className="space-y-4">
      <datalist id="custom-jenis-produk-datalist">
        {productKinds.map((k) => (
          <option key={k.id} value={k.name} />
        ))}
      </datalist>
      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Panel Kelola Kategori Produk Custom (Anti-Duplikasi) */}
      {catPanelOpen && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Kategori Produk Custom ({productCategories.length} kategori aktif/nonaktif)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Kelola kategori produk secara custom. Kode &amp; nama kategori dijaga unik agar tidak ada kategori duplikat di Master, Pembelian, maupun Kasir POS.
              </p>
            </div>
            <button
              type="button"
              aria-label="Tutup kelola kategori"
              onClick={() => setCatPanelOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {catFeedback && (
            <div
              role="status"
              className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
                catFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {catFeedback.text}
            </div>
          )}

          {canManage && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-[#0B5B43]">
                    Jenis Produk Custom ({productKinds.length} tersimpan)
                  </div>
                  <p className="text-[11px] text-slate-600">
                    Jenis Produk kosong secara default dan diisi bebas sesuai kebutuhan toko Anda (tidak terkunci).
                  </p>
                </div>
              </div>
              <form onSubmit={handleAddKind} className="flex flex-wrap items-center gap-2">
                <input
                  id="new-kind-name"
                  type="text"
                  aria-label="Nama Jenis Produk Custom"
                  value={newKindName}
                  onChange={(e) => setNewKindName(e.target.value)}
                  placeholder="Isi Jenis Produk custom (misal: Aksesoris HP / Paket Data)"
                  className="h-9 flex-1 min-w-[220px] rounded-lg border border-slate-200 bg-white px-3 focus:border-[#0B5B43] focus:outline-none"
                />
                <select
                  aria-label="Mekanisme stok untuk jenis produk"
                  value={newKindMode}
                  onChange={(e) => setNewKindMode(e.target.value as ProductType)}
                  className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
                >
                  <option value="FISIK">Stok Fisik</option>
                  <option value="SALDO_DIGITAL">Saldo Digital</option>
                </select>
                <button
                  type="submit"
                  disabled={kindSubmitting || !newKindName.trim()}
                  className="h-9 rounded-lg bg-[#0B5B43] px-3.5 font-semibold text-white hover:bg-[#084432] disabled:opacity-50"
                >
                  {kindSubmitting ? 'Menyimpan...' : 'Tambah Jenis Produk'}
                </button>
              </form>
              {productKinds.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {productKinds.map((kind) => (
                    <span
                      key={kind.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-800"
                    >
                      <span>{kind.name}</span>
                      <span className="font-mono text-[10px] text-slate-500">
                        ({kind.stockMode === 'SALDO_DIGITAL' ? 'Deposit' : 'Fisik'})
                      </span>
                      <button
                        type="button"
                        aria-label={`Hapus jenis produk ${kind.name}`}
                        onClick={async () => {
                          const res = await deleteProductKind(kind.id);
                          setCatFeedback({ ok: res.ok, text: res.message });
                        }}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {canManage && (
            <form
              onSubmit={handleCategorySubmit}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3 text-xs"
            >
              <div className="font-bold text-slate-800">
                {editingCatId ? 'Edit Kategori Produk' : 'Tambah Kategori Produk Custom'}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <div>
                  <label htmlFor="cat-code" className="block font-semibold text-slate-700">
                    Kode Singkat *
                  </label>
                  <input
                    id="cat-code"
                    type="text"
                    required
                    maxLength={12}
                    value={catForm.code}
                    onChange={(e) =>
                      setCatForm((f) => ({ ...f, code: normalizeCategoryCode(e.target.value) }))
                    }
                    placeholder="Misal: EWL / KBL"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono uppercase focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cat-name" className="block font-semibold text-slate-700">
                    Nama Kategori *
                  </label>
                  <input
                    id="cat-name"
                    type="text"
                    required
                    value={catForm.name}
                    onChange={(e) => setCatForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Misal: Kabel & Charger"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cat-jenis" className="block font-semibold text-slate-700">
                    Jenis Produk (Custom)
                  </label>
                  <input
                    id="cat-jenis"
                    type="text"
                    list="custom-jenis-produk-datalist"
                    value={catForm.jenisProduk ?? ''}
                    onChange={(e) => setCatForm((f) => ({ ...f, jenisProduk: e.target.value }))}
                    placeholder="Isi bebas jenis produk..."
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cat-type" className="block font-semibold text-slate-700">
                    Mekanisme Stok
                  </label>
                  <select
                    id="cat-type"
                    value={catForm.productType}
                    onChange={(e) => {
                      const nextType = e.target.value as ProductType;
                      setCatForm((f) => ({
                        ...f,
                        productType: nextType,
                        lifecycleType: nextType === 'SALDO_DIGITAL' ? 'NONE' : f.lifecycleType,
                      }));
                    }}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
                  >
                    <option value="FISIK">FISIK (Stok Gudang &amp; Toko)</option>
                    <option value="SALDO_DIGITAL">SALDO_DIGITAL (Saldo Deposit)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cat-lifecycle" className="block font-semibold text-slate-700">
                    Pelacakan Masa Aktif / Garansi
                  </label>
                  <select
                    id="cat-lifecycle"
                    disabled={catForm.productType === 'SALDO_DIGITAL'}
                    value={catForm.productType === 'SALDO_DIGITAL' ? 'NONE' : catForm.lifecycleType}
                    onChange={(e) =>
                      setCatForm((f) => ({
                        ...f,
                        lifecycleType: e.target.value as ProductLifecycleType,
                      }))
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 disabled:bg-slate-100 disabled:text-slate-500 focus:border-[#0B5B43] focus:outline-none"
                  >
                    <option value="NONE">Tanpa Masa Aktif / Garansi</option>
                    <option value="EXPIRY">Masa Aktif (Perdana / Voucher)</option>
                    <option value="WARRANTY">Masa Garansi (Aksesoris / Unit)</option>
                  </select>
                </div>
                <div className="flex items-end gap-2">
                  <button
                    type="submit"
                    disabled={catSubmitting}
                    className="h-9 flex-1 rounded-lg bg-[#0B5B43] px-3 font-semibold text-white hover:bg-[#084432] disabled:opacity-50"
                  >
                    {catSubmitting ? 'Menyimpan...' : editingCatId ? 'Update' : 'Simpan Kategori'}
                  </button>
                  {editingCatId && (
                    <button
                      type="button"
                      onClick={handleCancelCategoryEdit}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      Batal
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  id="cat-desc"
                  type="text"
                  value={catForm.description ?? ''}
                  onChange={(e) => setCatForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Keterangan singkat kategori (opsional)"
                  className="h-8 flex-1 min-w-[220px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-[#0B5B43] focus:outline-none"
                />
                <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={catForm.isActive}
                    onChange={(e) => setCatForm((f) => ({ ...f, isActive: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
                  />
                  <span>Aktif di Pilihan &amp; POS</span>
                </label>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Kode</th>
                  <th className="px-3 py-2.5 font-semibold">Nama Kategori</th>
                  <th className="px-3 py-2.5 font-semibold">Jenis Produk</th>
                  <th className="px-3 py-2.5 font-semibold">Pelacakan</th>
                  <th className="px-3 py-2.5 font-semibold text-right">SKU Terhubung</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  {canManage && <th className="px-3 py-2.5 font-semibold text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {productCategories.map((cat) => {
                  const usedCount = productCountByCatCode.get(normalizeCategoryCode(cat.code)) ?? 0;
                  return (
                    <tr key={cat.id} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2 font-mono font-bold text-slate-900">{cat.code}</td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-900">{cat.name}</div>
                        {cat.description && (
                          <div className="text-[11px] text-slate-500">{cat.description}</div>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900">
                          {cat.jenisProduk?.trim() || '-'}
                        </div>
                        <span
                          className={`mt-0.5 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            cat.productType === 'SALDO_DIGITAL'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-emerald-100 text-[#0B5B43]'
                          }`}
                        >
                          {cat.productType === 'SALDO_DIGITAL' ? 'Saldo Deposit' : 'Fisik'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {LIFECYCLE_LABELS[cat.lifecycleType]}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{usedCount}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                            cat.isActive
                              ? 'bg-emerald-100 text-[#0B5B43]'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {cat.isActive ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      {canManage && (
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {confirmDeleteCatId === cat.id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteCategory(cat.id)}
                                className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                              >
                                Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteCatId(null)}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px]"
                              >
                                Batal
                              </button>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Edit kategori ${cat.code}`}
                                onClick={() => handleEditCategory(cat)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Hapus kategori ${cat.code}`}
                                disabled={usedCount > 0}
                                title={
                                  usedCount > 0
                                    ? 'Kategori masih dipakai SKU barang'
                                    : 'Hapus kategori'
                                }
                                onClick={() => setConfirmDeleteCatId(cat.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingId ? 'Edit Data SKU Barang' : 'Tambah SKU Barang / Saldo Digital Baru'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form barang"
              onClick={() => setFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="prd-sku" className="block font-semibold text-slate-700">
                Kode SKU *
              </label>
              <input
                id="prd-sku"
                type="text"
                required
                value={form.sku}
                onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
                placeholder="Misal: PRD-TSEL-15GB"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prd-barcode" className="block font-semibold text-slate-700">
                Barcode
              </label>
              <input
                id="prd-barcode"
                type="text"
                value={form.barcode}
                onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value }))}
                placeholder="Opsional"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="prd-name" className="block font-semibold text-slate-700">
                Nama Produk / Paket Saldo *
              </label>
              <input
                id="prd-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Nama lengkap produk atau paket saldo"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prd-cat" className="block font-semibold text-slate-700">
                Kategori Produk *
              </label>
              <select
                id="prd-cat"
                value={normalizeCategoryCode(form.categoryCode)}
                onChange={(e) => handleSelectCategory(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                {activeCategories.map((cat) => (
                  <option key={cat.id} value={normalizeCategoryCode(cat.code)}>
                    {cat.code} · {cat.name}
                  </option>
                ))}
                {!activeCategories.some(
                  (c) => normalizeCategoryCode(c.code) === normalizeCategoryCode(form.categoryCode)
                ) && (
                  <option value={normalizeCategoryCode(form.categoryCode)}>
                    {normalizeCategoryCode(form.categoryCode)} · {form.categoryName}
                  </option>
                )}
              </select>
            </div>

            <div>
              <label htmlFor="prd-jenis" className="block font-semibold text-slate-700">
                Jenis Produk (Custom)
              </label>
              <input
                id="prd-jenis"
                type="text"
                list="custom-jenis-produk-datalist"
                value={form.jenisProduk ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, jenisProduk: e.target.value }))}
                placeholder="Isi bebas (mis. Aksesoris / HP / Kuota)"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prd-type" className="block font-semibold text-slate-700">
                Mekanisme Stok / Deposit
              </label>
              <select
                id="prd-type"
                value={form.productType}
                onChange={(e) => {
                  const nextType = e.target.value as ProductType;
                  setForm((f) => ({
                    ...f,
                    productType: nextType,
                    depositAccountId:
                      nextType === 'SALDO_DIGITAL'
                        ? f.depositAccountId || activeDepositAccounts[0]?.id || ''
                        : '',
                  }));
                }}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="FISIK">FISIK (Stok Gudang &amp; Toko)</option>
                <option value="SALDO_DIGITAL">SALDO_DIGITAL (Harga Modal &amp; Jual saja)</option>
              </select>
            </div>

            <div>
              <label htmlFor="prd-brand" className="block font-semibold text-slate-700">
                Brand / Operator
              </label>
              <input
                id="prd-brand"
                type="text"
                value={form.brandName}
                onChange={(e) => setForm((f) => ({ ...f, brandName: e.target.value }))}
                placeholder="TELKOMSEL / PLN / ROBOT"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prd-supplier" className="block font-semibold text-slate-700">
                {form.productType === 'SALDO_DIGITAL' ? 'Provider / Supplier' : 'Supplier Utama'}
              </label>
              <select
                id="prd-supplier"
                value={form.supplierName}
                onChange={(e) => setForm((f) => ({ ...f, supplierName: e.target.value }))}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="">-- Pilih Supplier (Opsional) --</option>
                {suppliers.map((sup) => (
                  <option key={sup.id} value={sup.name}>
                    {sup.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prd-buy" className="block font-semibold text-slate-700">
                {form.productType === 'SALDO_DIGITAL'
                  ? 'Harga Modal Saldo (Rp) *'
                  : 'Harga Modal / Beli (Rp)'}
              </label>
              <input
                id="prd-buy"
                type="number"
                min={0}
                value={form.purchasePrice}
                onChange={(e) =>
                  setForm((f) => ({ ...f, purchasePrice: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prd-sell" className="block font-semibold text-slate-700">
                Harga Jual (Rp) *
              </label>
              <input
                id="prd-sell"
                type="number"
                min={0}
                required
                value={form.sellingPrice}
                onChange={(e) =>
                  setForm((f) => ({ ...f, sellingPrice: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            {form.productType === 'SALDO_DIGITAL' ? (
              <div className="sm:col-span-2">
                <label htmlFor="prd-deposit-acc" className="block font-semibold text-[#0B5B43]">
                  Akun Deposit Sumber Default (Integrasi POS)
                </label>
                <select
                  id="prd-deposit-acc"
                  value={form.depositAccountId ?? ''}
                  onChange={(e) => {
                    const dep = depositAccounts.find((d) => d.id === e.target.value);
                    setForm((f) => ({
                      ...f,
                      depositAccountId: e.target.value,
                      depositAccountName: dep?.accountName ?? '',
                    }));
                  }}
                  className="mt-1 h-9 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                >
                  {activeDepositAccounts.length === 0 ? (
                    <option value="">-- Belum ada Akun Deposit aktif --</option>
                  ) : (
                    <>
                      <option value="">-- Pilih Akun Deposit Saat Transaksi --</option>
                      {activeDepositAccounts.map((dep) => (
                        <option key={dep.id} value={dep.id}>
                          {dep.provider} — {dep.accountName} (Saldo: {formatRupiah(dep.balance)})
                        </option>
                      ))}
                    </>
                  )}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  Penjualan Saldo Digital tidak memakai stok barang. Saat dijual di Kasir POS, saldo Akun Deposit terpilih otomatis dipotong sebesar Harga Modal.
                </p>
              </div>
            ) : (
              <>
                <div>
                  <span className="block font-semibold text-slate-700">
                    Stok Gudang &amp; Toko (Total: {(form.stockGudang ?? 0) + (form.stockToko ?? 0)})
                  </span>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <div>
                      <input
                        id="prd-stock-gudang"
                        aria-label="Stok Gudang"
                        type="number"
                        min={0}
                        value={form.stockGudang ?? 0}
                        onChange={(e) => {
                          const nextG = Math.max(0, Number(e.target.value) || 0);
                          setForm((f) => ({
                            ...f,
                            stockGudang: nextG,
                            stockQty: nextG + (f.stockToko ?? 0),
                          }));
                        }}
                        placeholder="Gudang"
                        className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                      />
                      <span className="mt-0.5 block text-[10px] text-slate-500">Gudang</span>
                    </div>
                    <div>
                      <input
                        id="prd-stock-toko"
                        aria-label="Stok Toko (POS)"
                        type="number"
                        min={0}
                        value={form.stockToko ?? 0}
                        onChange={(e) => {
                          const nextT = Math.max(0, Number(e.target.value) || 0);
                          setForm((f) => ({
                            ...f,
                            stockToko: nextT,
                            stockQty: (f.stockGudang ?? 0) + nextT,
                          }));
                        }}
                        placeholder="Toko"
                        className="h-9 w-full rounded-lg border border-emerald-200 bg-emerald-50/30 px-2.5 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                      />
                      <span className="mt-0.5 block text-[10px] text-[#0B5B43]">Toko (Kasir)</span>
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="prd-unit" className="block font-semibold text-slate-700">
                    Satuan / Rak
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="prd-unit"
                      type="text"
                      value={form.unitName}
                      onChange={(e) => setForm((f) => ({ ...f, unitName: e.target.value }))}
                      placeholder="PCS"
                      className="h-9 w-20 rounded-lg border border-slate-200 px-2.5 font-mono focus:border-[#0B5B43] focus:outline-none"
                    />
                    <input
                      id="prd-rack"
                      type="text"
                      aria-label="Lokasi Rak"
                      value={form.rackLocation}
                      onChange={(e) => setForm((f) => ({ ...f, rackLocation: e.target.value }))}
                      placeholder="RAK-A1"
                      className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5 font-mono focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                </div>

                {currentLifecycle === 'EXPIRY' && (
                  <div>
                    <label htmlFor="prd-expiry" className="block font-semibold text-[#0B5B43]">
                      Masa Aktif ({form.categoryName})
                    </label>
                    <input
                      id="prd-expiry"
                      type="date"
                      value={form.expiryDate ?? ''}
                      onChange={(e) => setForm((f) => ({ ...f, expiryDate: e.target.value }))}
                      className="mt-1 h-9 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                )}

                {currentLifecycle === 'WARRANTY' && (
                  <div>
                    <label htmlFor="prd-warranty" className="block font-semibold text-amber-800">
                      Masa Garansi ({form.categoryName}) (Bulan)
                    </label>
                    <input
                      id="prd-warranty"
                      type="number"
                      min={0}
                      max={60}
                      value={form.warrantyMonths ?? 0}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          warrantyMonths: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                        }))
                      }
                      placeholder="Misal: 12"
                      className="mt-1 h-9 w-full rounded-lg border border-amber-200 bg-amber-50/40 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Status SKU Aktif di Kasir POS</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan SKU Produk'}
              </button>
            </div>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Katalog SKU Produk ({products.length} item)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Barang fisik memisahkan stok <strong>Gudang</strong> &amp; <strong>Toko</strong>; produk <strong>Saldo Digital</strong> terhubung ke Akun Deposit (hanya Harga Modal &amp; Harga Jual).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Cari SKU atau nama barang"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari SKU / nama..."
                className="h-9 w-48 rounded-lg border border-slate-200 pl-8 pr-3 text-xs focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setCatPanelOpen((v) => !v)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap ${
                catPanelOpen
                  ? 'border-[#0B5B43] bg-emerald-50 text-[#0B5B43]'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Kategori Custom ({productCategories.length})</span>
            </button>

            {canManage && (
              <button
                type="button"
                onClick={openAdd}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah SKU Barang</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-slate-700">
            <span>
              Stok Toko (Siap POS):{' '}
              <strong className="text-[#0B5B43]">{formatNumberId(stockAggregateTotals.toko)}</strong>
            </span>
            <span>
              Stok Gudang:{' '}
              <strong className="text-slate-900">{formatNumberId(stockAggregateTotals.gudang)}</strong>
            </span>
            <span>
              Total Dimutasikan ke Toko:{' '}
              <strong className="text-amber-800">{formatNumberId(stockAggregateTotals.mutated)}</strong>
            </span>
          </div>
          {canAccessModule('pembelian') && user && canManageStockTransfer(user.role) && (
            <Link
              to="/mutasi"
              className="font-semibold text-[#0B5B43] hover:underline whitespace-nowrap"
            >
              Kelola Mutasi Gudang → Toko
            </Link>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">SKU</th>
                <th className="px-4 py-3 font-semibold">Nama Item</th>
                <th className="px-4 py-3 font-semibold">Kategori / Supplier</th>
                <th className="px-4 py-3 font-semibold">Masa Aktif / Garansi</th>
                {canSeeCost && <th className="px-4 py-3 font-semibold text-right">Harga Modal</th>}
                <th className="px-4 py-3 font-semibold text-right">Harga Jual</th>
                <th className="px-4 py-3 font-semibold text-right">Stok / Sumber Deposit</th>
                {canManage && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Tidak ada SKU barang yang cocok dengan pencarian.
                  </td>
                </tr>
              ) : (
                filtered.map((item) => {
                  const lifecycleKind = resolveProductLifecycleType(
                    item.categoryCode,
                    item.categoryName,
                    item.productType,
                    productCategories
                  );
                  const expiryInfo =
                    lifecycleKind === 'EXPIRY' ? getExpiryStatus(item.expiryDate) : null;
                  const { stockGudang, stockToko, stockTotal } = resolveProductStocks(item);
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {item.sku}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{item.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {item.brandName || '-'} · {item.isActive ? 'Aktif' : 'Nonaktif'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        <div className="font-medium text-slate-800">
                          {item.categoryName}{' '}
                          <span className="font-mono text-[10px] text-slate-400">
                            ({item.categoryCode})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {item.jenisProduk ? `Jenis: ${item.jenisProduk} · ` : ''}
                          {item.supplierName}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {item.productType === 'SALDO_DIGITAL' ? (
                          <span className="text-[11px] text-slate-400">Saldo Digital (Non-Stok)</span>
                        ) : lifecycleKind === 'EXPIRY' && expiryInfo ? (
                          <span
                            className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              expiryInfo.status === 'KEDALUWARSA'
                                ? 'bg-rose-100 text-rose-800'
                                : expiryInfo.status === 'SEGERA_KEDALUWARSA'
                                ? 'bg-amber-100 text-amber-800'
                                : expiryInfo.status === 'AKTIF'
                                ? 'bg-emerald-100 text-[#0B5B43]'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {expiryInfo.status === 'TANPA_TANGGAL'
                              ? 'Masa Aktif: -'
                              : expiryInfo.label}
                          </span>
                        ) : lifecycleKind === 'WARRANTY' ? (
                          <span
                            className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              item.warrantyMonths && item.warrantyMonths > 0
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {item.warrantyMonths && item.warrantyMonths > 0
                              ? `Garansi ${item.warrantyMonths} Bulan`
                              : 'Tanpa Garansi'}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Fisik Umum</span>
                        )}
                      </td>
                      {canSeeCost && (
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatRupiah(item.purchasePrice)}
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatRupiah(item.sellingPrice)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {item.productType === 'SALDO_DIGITAL' ? (
                          <div>
                            <span className="inline-block rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                              {item.depositAccountName || 'Pilih Deposit di POS'}
                            </span>
                          </div>
                        ) : (
                          <div>
                            <div className="font-bold text-[#0B5B43]">
                              Toko: {formatNumberId(stockToko)} {item.unitName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Gudang: {formatNumberId(stockGudang)} · Tot: {formatNumberId(stockTotal)}
                            </div>
                            {(transferSummaryByProduct.get(item.id)?.totalMutatedQty ?? 0) > 0 && (
                              <div className="text-[10px] font-semibold text-amber-800">
                                Mutasi ke Toko:{' '}
                                {formatNumberId(
                                  transferSummaryByProduct.get(item.id)?.totalMutatedQty ?? 0
                                )}{' '}
                                {item.unitName}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      {canManage && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {confirmDeleteId === item.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleDelete(item.id)}
                                className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                              >
                                Ya, Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                              >
                                Batal
                              </button>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Edit SKU ${item.sku}`}
                                onClick={() => openEdit(item)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Hapus SKU ${item.sku}`}
                                onClick={() => setConfirmDeleteId(item.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

