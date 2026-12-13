import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type {
  ProductItem,
  PurchasePaymentMethod,
  PurchaseRecord,
  StockLocation,
} from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { searchPosProductsPaged } from '../utils/posCalculator';
import {
  buildPurchaseJournalLines,
  calculatePurchaseSummary,
  computeWarrantyUntil,
  getExpiryStatus,
  resolveProductLifecycleType,
  resolveProductStocks,
} from '../utils/purchaseAndAccounting';
import {
  canManageFinanceAccounts,
  canPerformAction,
  canViewFullCashAccounts,
} from '../utils/rbac';

interface PurchaseDraftLine {
  rowKey: string;
  productId: string;
  codeQuery: string;
  qty: string;
  unitCost: string;
  expiryDate: string;
  warrantyMonths: string;
  warrantyUntil: string;
}

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function createDraftKey(): string {
  return `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyDraftLine(): PurchaseDraftLine {
  return {
    rowKey: createDraftKey(),
    productId: '',
    codeQuery: '',
    qty: '1',
    unitCost: '0',
    expiryDate: '',
    warrantyMonths: '0',
    warrantyUntil: '',
  };
}

export function PembelianPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    suppliers,
    cashAccounts,
    products,
    productCategories,
    purchases,
    journalEntries,
    currentUserOverride,
    canAccessModule,
    canViewSensitiveFinance,
    submitPurchase,
    updatePurchase,
    deletePurchase,
    payPurchaseDebt,
    cancelPurchaseApPayment,
    updatePurchaseApPayment,
  } = useEmuraData();

  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // State Form Pembelian Barang
  const [editingPurchaseId, setEditingPurchaseId] = useState<string | null>(null);
  const [confirmDeletePurchaseId, setConfirmDeletePurchaseId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => getTodayLocalYmd());
  const [targetLocation, setTargetLocation] = useState<StockLocation>('GUDANG');
  const [paymentMethod, setPaymentMethod] = useState<PurchasePaymentMethod>('TUNAI_KAS');
  const [cashAccountId, setCashAccountId] = useState('');
  const [otherCostInput, setOtherCostInput] = useState('0');
  const [notes, setNotes] = useState('');
  const [draftLines, setDraftLines] = useState<PurchaseDraftLine[]>([]);
  const [openDropdownRowKey, setOpenDropdownRowKey] = useState<string | null>(null);
  const [dropdownHighlightIdx, setDropdownHighlightIdx] = useState(0);
  const [dropdownRect, setDropdownRect] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const codeInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const dropdownPortalRef = useRef<HTMLDivElement | null>(null);

  // State Pelunasan Utang Supplier
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settleCashId, setSettleCashId] = useState('');
  const [editingApPaymentId, setEditingApPaymentId] = useState<string | null>(null);
  const [editApCashId, setEditApCashId] = useState('');
  const [editApDate, setEditApDate] = useState(() => getTodayLocalYmd());
  const [confirmCancelApId, setConfirmCancelApId] = useState<string | null>(null);

  // Redirect legacy query links (?tab=mutasi, ?tab=deposit) to dedicated routes
  useEffect(() => {
    const queryTab = searchParams.get('tab');
    const queryMode = searchParams.get('mode');
    if (queryTab === 'mutasi') {
      if (queryMode === 'opname') {
        navigate('/stok-opname', { replace: true });
      } else {
        const nextParams = new URLSearchParams();
        const productId = searchParams.get('productId');
        const sku = searchParams.get('sku');
        if (productId) nextParams.set('productId', productId);
        if (sku) nextParams.set('sku', sku);
        const qs = nextParams.toString();
        navigate(qs ? `/mutasi?${qs}` : '/mutasi', { replace: true });
      }
      return;
    }
    if (queryTab === 'deposit') {
      navigate(queryMode === 'transfer' ? '/saldo-digital?mode=transfer' : '/saldo-digital', {
        replace: true,
      });
    }
  }, [searchParams, navigate]);

  const physicalProducts = useMemo(
    () => products.filter((p) => p.productType === 'FISIK' && p.isActive),
    [products]
  );

  useEffect(() => {
    if (!supplierId && suppliers.length > 0) {
      setSupplierId(suppliers[0].id);
    }
  }, [suppliers, supplierId]);

  useEffect(() => {
    if (!cashAccountId && cashAccounts.length > 0) {
      setCashAccountId(cashAccounts[0].id);
    }
    if (!settleCashId && cashAccounts.length > 0) {
      setSettleCashId(cashAccounts[0].id);
    }
  }, [cashAccounts, cashAccountId, settleCashId]);

  useEffect(() => {
    if (draftLines.length === 0 && physicalProducts.length > 0) {
      setDraftLines([createEmptyDraftLine()]);
    }
  }, [physicalProducts.length, draftLines.length]);

  const allPhysicalProducts = useMemo(
    () => products.filter((p) => p.productType === 'FISIK'),
    [products]
  );

  const selectablePurchaseProducts = useMemo(() => {
    const editingPurchase = editingPurchaseId
      ? purchases.find((p) => p.id === editingPurchaseId)
      : undefined;
    if (!editingPurchase) return physicalProducts;
    const activeIds = new Set(physicalProducts.map((p) => p.id));
    const extras = editingPurchase.items
      .map((it) => allPhysicalProducts.find((p) => p.id === it.productId))
      .filter((p): p is NonNullable<typeof p> => Boolean(p && !activeIds.has(p.id)));
    return extras.length > 0 ? [...physicalProducts, ...extras] : physicalProducts;
  }, [editingPurchaseId, purchases, physicalProducts, allPhysicalProducts]);

  const searchablePurchaseProducts = useMemo(
    () => selectablePurchaseProducts.map((p) => (p.isActive ? p : { ...p, isActive: true })),
    [selectablePurchaseProducts]
  );

  const productLookup = useMemo(
    () => new Map(allPhysicalProducts.map((p) => [p.id, p])),
    [allPhysicalProducts]
  );

  const updateDropdownPosition = useCallback((rowKey: string) => {
    const inputEl = codeInputRefs.current[rowKey];
    if (!inputEl) {
      setDropdownRect(null);
      return;
    }
    const rect = inputEl.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 340);
    const maxAllowedLeft = Math.max(12, window.innerWidth - minWidth - 12);
    setDropdownRect({
      top: rect.bottom + 4,
      left: Math.min(rect.left, maxAllowedLeft),
      width: Math.min(minWidth, window.innerWidth - 24),
    });
  }, []);

  useEffect(() => {
    if (!openDropdownRowKey) {
      setDropdownRect(null);
      return;
    }
    updateDropdownPosition(openDropdownRowKey);

    const handleReposition = () => {
      updateDropdownPosition(openDropdownRowKey);
    };
    const handlePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      const inputEl = codeInputRefs.current[openDropdownRowKey];
      const portalEl = dropdownPortalRef.current;
      if (inputEl && target && inputEl.contains(target)) return;
      if (portalEl && target && portalEl.contains(target)) return;
      setOpenDropdownRowKey(null);
    };

    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [openDropdownRowKey, updateDropdownPosition]);

  const activeDropdownRow = useMemo(
    () => (openDropdownRowKey ? draftLines.find((r) => r.rowKey === openDropdownRowKey) ?? null : null),
    [openDropdownRowKey, draftLines]
  );

  const activeDropdownMatches = useMemo(() => {
    if (!activeDropdownRow) return [] as ProductItem[];
    const q = activeDropdownRow.codeQuery.trim();
    if (!q) return [] as ProductItem[];
    return searchPosProductsPaged(searchablePurchaseProducts, q, { offset: 0, limit: 15 }).items;
  }, [activeDropdownRow, searchablePurchaseProducts]);

  const parsedLines = useMemo(
    () =>
      draftLines.map((row) => {
        const product = row.productId ? productLookup.get(row.productId) : undefined;
        const qty = Math.max(0, Number(row.qty) || 0);
        const unitCost = Math.max(0, Number(row.unitCost) || 0);
        const lifecycleKind = product
          ? resolveProductLifecycleType(
              product.categoryCode,
              product.categoryName,
              product.productType,
              productCategories
            )
          : 'NONE';
        const warrantyMonths = Math.max(0, Math.floor(Number(row.warrantyMonths) || 0));
        const warrantyUntil =
          row.warrantyUntil.trim() ||
          (lifecycleKind === 'WARRANTY' && warrantyMonths > 0
            ? computeWarrantyUntil(purchaseDate, warrantyMonths)
            : '');

        return {
          ...row,
          product,
          qty,
          unitCost,
          lineTotal: qty * unitCost,
          lifecycleKind,
          warrantyMonths,
          warrantyUntil,
        };
      }),
    [draftLines, productLookup, purchaseDate, productCategories]
  );

  const summary = useMemo(
    () => calculatePurchaseSummary(parsedLines, Number(otherCostInput) || 0),
    [parsedLines, otherCostInput]
  );

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === supplierId),
    [suppliers, supplierId]
  );

  const selectedCashAccount = useMemo(
    () => cashAccounts.find((c) => c.id === cashAccountId),
    [cashAccounts, cashAccountId]
  );

  const journalPreview = useMemo(
    () =>
      buildPurchaseJournalLines({
        idPrefix: 'preview',
        subtotal: summary.subtotal,
        otherCost: summary.otherCost,
        grandTotal: summary.grandTotal,
        supplierName: selectedSupplier?.name ?? 'Supplier',
        paymentMethod,
        cashAccount: paymentMethod === 'TUNAI_KAS' ? selectedCashAccount ?? null : null,
      }),
    [summary, selectedSupplier, paymentMethod, selectedCashAccount]
  );

  const totalOutstandingDebt = useMemo(
    () => purchases.reduce((sum, p) => sum + p.remainingDebt, 0),
    [purchases]
  );

  const expiringAlertsCount = useMemo(
    () =>
      physicalProducts.filter((p) => {
        if (
          resolveProductLifecycleType(
            p.categoryCode,
            p.categoryName,
            p.productType,
            productCategories
          ) !== 'EXPIRY'
        ) {
          return false;
        }
        const st = getExpiryStatus(p.expiryDate);
        return st.status === 'KEDALUWARSA' || st.status === 'SEGERA_KEDALUWARSA';
      }).length,
    [physicalProducts, productCategories]
  );

  const editingPurchaseRecord = useMemo(
    () => (editingPurchaseId ? purchases.find((p) => p.id === editingPurchaseId) ?? null : null),
    [editingPurchaseId, purchases]
  );

  if (!user || !canAccessModule('pembelian')) {
    return (
      <AccessDeniedView
        moduleName="Pembelian dan Penerimaan Barang Supplier"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, GUDANG"
      />
    );
  }

  const canCreatePurchase =
    currentUserOverride?.moduleAccess?.pembelian === true ||
    canPerformAction(user.role, 'pembelian', 'CREATE');
  const canSelectDate = ['MASTER', 'OWNER', 'ADMIN'].includes(user.role);
  const canSettleDebt =
    canManageFinanceAccounts(user.role) ||
    canPerformAction(user.role, 'pembelian', 'APPROVE') ||
    canViewSensitiveFinance();
  const showCashBalances = canViewFullCashAccounts(user.role) || canViewSensitiveFinance();
  const canOpenMutasi = canAccessModule('mutasi');
  const canOpenSaldoDigital = canAccessModule('saldo_digital') || canAccessModule('akuntansi');

  const handleAddLine = () => {
    if (physicalProducts.length === 0) return;
    setDraftLines((prev) => [...prev, createEmptyDraftLine()]);
  };

  const handlePickSearchProduct = (rowKey: string, prod: ProductItem) => {
    const lifecycle = resolveProductLifecycleType(
      prod.categoryCode,
      prod.categoryName,
      prod.productType,
      productCategories
    );
    const defaultWarrantyUntil =
      lifecycle === 'WARRANTY' && (prod.warrantyMonths ?? 0) > 0
        ? computeWarrantyUntil(purchaseDate, prod.warrantyMonths ?? 0)
        : '';
    setDraftLines((prev) =>
      prev.map((row) =>
        row.rowKey === rowKey
          ? {
              ...row,
              productId: prod.id,
              codeQuery: prod.sku,
              unitCost: String(prod.purchasePrice || 0),
              expiryDate: row.expiryDate || (prod.expiryDate ?? ''),
              warrantyMonths: String(prod.warrantyMonths ?? 0),
              warrantyUntil: row.warrantyUntil || defaultWarrantyUntil,
            }
          : row
      )
    );
    setOpenDropdownRowKey(null);
    setDropdownHighlightIdx(0);
  };

  const handleCodeInputChanged = (rowKey: string, val: string) => {
    const trimmed = val.trim();
    setDraftLines((prev) =>
      prev.map((row) => {
        if (row.rowKey !== rowKey) return row;
        if (!trimmed) {
          return {
            ...row,
            codeQuery: val,
            productId: '',
            unitCost: '0',
            expiryDate: '',
            warrantyMonths: '0',
            warrantyUntil: '',
          };
        }
        const currentProd = row.productId ? productLookup.get(row.productId) : undefined;
        const keepCurrent =
          currentProd && currentProd.sku.trim().toLowerCase() === trimmed.toLowerCase();
        return {
          ...row,
          codeQuery: val,
          productId: keepCurrent ? row.productId : '',
        };
      })
    );
    setDropdownHighlightIdx(0);
    if (trimmed) {
      setOpenDropdownRowKey(rowKey);
    } else {
      setOpenDropdownRowKey(null);
    }
  };

  const handleCodeInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: Pick<PurchaseDraftLine, 'rowKey' | 'codeQuery'>
  ) => {
    const isDropdownOpen =
      openDropdownRowKey === row.rowKey && row.codeQuery.trim().length > 0;

    if (e.key === 'ArrowDown') {
      if (isDropdownOpen && activeDropdownMatches.length > 0) {
        e.preventDefault();
        setDropdownHighlightIdx((prev) => (prev + 1) % activeDropdownMatches.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      if (isDropdownOpen && activeDropdownMatches.length > 0) {
        e.preventDefault();
        setDropdownHighlightIdx((prev) =>
          (prev - 1 + activeDropdownMatches.length) % activeDropdownMatches.length
        );
      }
      return;
    }
    if (e.key === 'Escape') {
      if (isDropdownOpen) {
        e.preventDefault();
        setOpenDropdownRowKey(null);
      }
      return;
    }
    if (e.key === 'Enter') {
      const q = row.codeQuery.trim();
      if (!q) return;
      if (isDropdownOpen && activeDropdownMatches.length > 0) {
        e.preventDefault();
        const picked =
          activeDropdownMatches[
            Math.min(dropdownHighlightIdx, activeDropdownMatches.length - 1)
          ];
        if (picked) handlePickSearchProduct(row.rowKey, picked);
        return;
      }
      const exact = searchablePurchaseProducts.find(
        (p) => p.sku.trim().toLowerCase() === q.toLowerCase() || p.barcode.trim().toLowerCase() === q.toLowerCase()
      );
      if (exact) {
        e.preventDefault();
        handlePickSearchProduct(row.rowKey, exact);
      }
    }
  };

  const handleUpdateLineField = (
    rowKey: string,
    field: keyof Omit<PurchaseDraftLine, 'rowKey' | 'productId' | 'codeQuery'>,
    value: string
  ) => {
    setDraftLines((prev) =>
      prev.map((row) => (row.rowKey === rowKey ? { ...row, [field]: value } : row))
    );
  };

  const handleRemoveLine = (rowKey: string) => {
    if (openDropdownRowKey === rowKey) {
      setOpenDropdownRowKey(null);
    }
    setDraftLines((prev) => (prev.length > 1 ? prev.filter((r) => r.rowKey !== rowKey) : prev));
  };

  const resetPurchaseForm = () => {
    setEditingPurchaseId(null);
    setOpenDropdownRowKey(null);
    if (suppliers.length > 0) setSupplierId(suppliers[0].id);
    setSupplierInvoiceNo('');
    setPurchaseDate(getTodayLocalYmd());
    setTargetLocation('GUDANG');
    setPaymentMethod('TUNAI_KAS');
    if (cashAccounts.length > 0) setCashAccountId(cashAccounts[0].id);
    setOtherCostInput('0');
    setNotes('');
    setDraftLines(physicalProducts.length > 0 ? [createEmptyDraftLine()] : []);
  };

  const handleStartEditPurchase = (pur: PurchaseRecord) => {
    setFeedback(null);
    setOpenDropdownRowKey(null);
    setConfirmDeletePurchaseId(null);
    setSettlingId(null);
    setEditingApPaymentId(null);
    setConfirmCancelApId(null);
    setEditingPurchaseId(pur.id);
    setSupplierId(pur.supplierId);
    setSupplierInvoiceNo(pur.supplierInvoiceNo === '-' ? '' : pur.supplierInvoiceNo);
    setPurchaseDate(pur.purchaseDate);
    setTargetLocation(pur.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG');
    setPaymentMethod(pur.paymentMethod);
    if (pur.cashAccountId) {
      setCashAccountId(pur.cashAccountId);
    } else if (cashAccounts.length > 0) {
      setCashAccountId(cashAccounts[0].id);
    }
    setOtherCostInput(String(pur.otherCost || 0));
    setNotes(pur.notes ?? '');
    setDraftLines(
      pur.items.map((it) => {
        const prod = productLookup.get(it.productId);
        return {
          rowKey: createDraftKey(),
          productId: it.productId,
          codeQuery: prod?.sku ?? it.sku ?? '',
          qty: String(it.qty),
          unitCost: String(it.unitCost),
          expiryDate: it.expiryDate ?? '',
          warrantyMonths: String(it.warrantyMonths ?? 0),
          warrantyUntil: it.warrantyUntil ?? '',
        };
      })
    );
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const missingIdx = draftLines.findIndex((row) => !row.productId.trim());
    if (missingIdx >= 0) {
      setFeedback({
        ok: false,
        text: `Pilih barang fisik dari daftar Kode Barang pada baris ke-${missingIdx + 1}.`,
      });
      return;
    }

    setSubmitting(true);

    const payload = {
      supplierId,
      supplierInvoiceNo,
      purchaseDate,
      targetLocation,
      paymentMethod,
      cashAccountId: paymentMethod === 'TUNAI_KAS' ? cashAccountId : null,
      otherCost: Number(otherCostInput) || 0,
      notes,
      items: draftLines.map((row) => ({
        productId: row.productId,
        qty: Number(row.qty) || 0,
        unitCost: Number(row.unitCost) || 0,
        expiryDate: row.expiryDate.trim() || undefined,
        warrantyMonths: Math.max(0, Math.floor(Number(row.warrantyMonths) || 0)),
        warrantyUntil: row.warrantyUntil.trim() || undefined,
      })),
    };

    const res = editingPurchaseId
      ? await updatePurchase(editingPurchaseId, payload)
      : await submitPurchase(payload);

    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });

    if (res.ok) {
      if (editingPurchaseId) {
        resetPurchaseForm();
      } else {
        setSupplierInvoiceNo('');
        setOtherCostInput('0');
        setNotes('');
        setDraftLines(physicalProducts.length > 0 ? [createEmptyDraftLine()] : []);
      }
    }
  };

  const handleDeletePurchase = async (purchaseId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deletePurchase(purchaseId);
    setSubmitting(false);
    setConfirmDeletePurchaseId(null);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok && editingPurchaseId === purchaseId) {
      resetPurchaseForm();
    }
  };

  const handleSettleDebt = async (purchaseId: string) => {
    if (!settleCashId) return;
    setSubmitting(true);
    const res = await payPurchaseDebt(purchaseId, settleCashId);
    setSubmitting(false);
    setSettlingId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleStartEditApPayment = (pur: PurchaseRecord) => {
    setFeedback(null);
    setSettlingId(null);
    setConfirmCancelApId(null);
    setConfirmDeletePurchaseId(null);
    const apJournal = journalEntries.find(
      (j) => j.referenceType === 'AP_PAYMENT' && j.referenceId === pur.id
    );
    setEditingApPaymentId(pur.id);
    setEditApCashId(pur.cashAccountId ?? cashAccounts[0]?.id ?? '');
    setEditApDate(apJournal?.entryDate ?? getTodayLocalYmd());
  };

  const handleSaveEditApPayment = async (purchaseId: string) => {
    if (!editApCashId) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await updatePurchaseApPayment(purchaseId, editApCashId, editApDate);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setEditingApPaymentId(null);
    }
  };

  const handleCancelApPayment = async (purchaseId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await cancelPurchaseApPayment(purchaseId);
    setSubmitting(false);
    setConfirmCancelApId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pembelian dan Penerimaan Barang Supplier
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Catat faktur pembelian barang fisik, tentukan tujuan penerimaan stok ke <strong>Gudang</strong> atau <strong>Toko</strong>, pantau harga beli, serta kelola utang supplier (AP).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canOpenMutasi && (
            <Link
              to="/mutasi"
              className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Mutasi Stok →
            </Link>
          )}
          {canOpenSaldoDigital && (
            <Link
              to="/saldo-digital"
              className="inline-flex h-9 items-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
            >
              Beli Saldo Digital →
            </Link>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Ringkasan Pembelian */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Faktur Pembelian</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
            {formatNumberId(purchases.length)} Faktur
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Total nilai: {formatRupiah(purchases.reduce((s, p) => s + p.grandTotal, 0))}
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Utang Supplier (AP) Berjalan</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
            {formatRupiah(totalOutstandingDebt)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {purchases.filter((p) => p.remainingDebt > 0).length} faktur belum lunas
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">
            Status Masa Aktif &amp; Garansi
          </span>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(physicalProducts.length)} SKU Fisik
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {expiringAlertsCount > 0
              ? `${expiringAlertsCount} Perdana/Voucher mendekati atau lewat masa aktif`
              : 'Semua stok Perdana & Voucher aman'}
          </span>
        </div>
      </div>

      {(suppliers.length === 0 || physicalProducts.length === 0) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-bold">Data Master Pembelian Belum Lengkap</p>
            <p className="mt-0.5 text-amber-900">
              {suppliers.length === 0 ? 'Tambahkan minimal 1 Supplier. ' : ''}
              {physicalProducts.length === 0
                ? 'Tambahkan minimal 1 SKU Barang Fisik (Perdana, Voucher Data, atau Aksesoris).'
                : ''}
            </p>
          </div>
          <Link
            to="/master"
            className="rounded-lg bg-[#0B5B43] px-3.5 py-2 font-semibold text-white hover:bg-[#084432] whitespace-nowrap"
          >
            Buka Master Data
          </Link>
        </div>
      )}

      {/* Form Faktur Pembelian Barang */}
      <form
        onSubmit={handleSubmitPurchase}
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingPurchaseRecord
                ? `Edit Faktur Pembelian (${editingPurchaseRecord.invoiceNumber})`
                : 'Form Pembelian Barang Fisik'}
            </h2>
            {editingPurchaseRecord && (
              <p className="mt-0.5 text-xs text-slate-500">
                Mengubah faktur akan otomatis menyesuaikan stok Gudang/Toko, utang AP/rekening KAS, dan Jurnal GL terkait.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {editingPurchaseRecord && (
              <button
                type="button"
                onClick={resetPurchaseForm}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Batal Edit</span>
              </button>
            )}
            {canCreatePurchase && physicalProducts.length > 0 && (
              <button
                type="button"
                onClick={handleAddLine}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#0B5B43] px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah Baris Barang</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-5 text-xs">
          <div>
            <label htmlFor="po-supplier" className="block font-semibold text-slate-700">
              Supplier ({suppliers.length}) *
            </label>
            <select
              id="po-supplier"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium focus:border-[#0B5B43] focus:outline-none"
            >
              {suppliers.length === 0 ? (
                <option value="">-- Belum ada supplier --</option>
              ) : (
                suppliers.map((sup) => (
                  <option key={sup.id} value={sup.id}>
                    {sup.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="po-sup-inv" className="block font-semibold text-slate-700">
              No. Faktur Supplier
            </label>
            <input
              id="po-sup-inv"
              type="text"
              value={supplierInvoiceNo}
              onChange={(e) => setSupplierInvoiceNo(e.target.value)}
              placeholder="Misal: SJ-2026-089"
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs focus:border-[#0B5B43] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="po-date" className="block font-semibold text-slate-700">
              Tanggal Pembelian *
            </label>
            <input
              id="po-date"
              type="date"
              required
              disabled={!canSelectDate}
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
            />
            {!canSelectDate && (
              <span className="mt-0.5 block text-[10px] text-slate-400">
                Tanggal otomatis sesuai hari ini.
              </span>
            )}
          </div>

          <div>
            <label htmlFor="po-location" className="block font-semibold text-[#0B5B43]">
              Lokasi Masuk Stok *
            </label>
            <select
              id="po-location"
              value={targetLocation}
              onChange={(e) => setTargetLocation(e.target.value as StockLocation)}
              className="mt-1.5 h-10 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 text-xs font-bold text-[#0B5B43] focus:border-[#0B5B43] focus:outline-none"
            >
              <option value="GUDANG">Masuk Stok GUDANG</option>
              <option value="TOKO">Langsung Masuk Stok TOKO (POS)</option>
            </select>
          </div>

          <div>
            <label htmlFor="po-payment-method" className="block font-semibold text-slate-700">
              Metode Pembayaran *
            </label>
            <select
              id="po-payment-method"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as PurchasePaymentMethod)}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold focus:border-[#0B5B43] focus:outline-none"
            >
              <option value="TUNAI_KAS">Cash</option>
              <option value="KREDIT">Kredit</option>
            </select>
          </div>
        </div>

        {targetLocation === 'GUDANG' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-950">
            <span>
              Stok masuk <strong>Gudang</strong> perlu dimutasi ke <strong>Toko</strong> sebelum dijual di Kasir POS.
            </span>
            {canOpenMutasi && (
              <Link
                to="/mutasi"
                className="font-bold text-[#0B5B43] hover:underline whitespace-nowrap"
              >
                Mutasi Stok →
              </Link>
            )}
          </div>
        )}

        {paymentMethod === 'TUNAI_KAS' && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 text-xs">
            <label htmlFor="po-kas" className="block font-semibold text-[#0B5B43]">
              Pilih Rekening KAS Pembayaran *
            </label>
            <select
              id="po-kas"
              value={cashAccountId}
              onChange={(e) => setCashAccountId(e.target.value)}
              className="mt-1.5 h-10 w-full max-w-md rounded-lg border border-emerald-200 bg-white px-3 text-xs font-medium"
            >
              {cashAccounts.length === 0 ? (
                <option value="">Belum ada rekening KAS di Master Data</option>
              ) : (
                cashAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                    {showCashBalances ? ` (Saldo: ${formatRupiah(acc.balance)})` : ''}
                  </option>
                ))
              )}
            </select>
          </div>
        )}

        {/* Tabel Item Pembelian */}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="min-w-[170px] px-3 py-2.5 font-semibold">Kode Barang</th>
                <th className="min-w-[340px] px-3 py-2.5 font-semibold">SKU Barang Fisik</th>
                <th className="w-24 px-3 py-2.5 font-semibold text-right">Qty</th>
                <th className="w-36 px-3 py-2.5 font-semibold text-right">Harga Beli (Rp)</th>
                <th className="w-44 px-3 py-2.5 font-semibold">
                  Masa Aktif / Masa Garansi
                </th>
                <th className="w-32 px-3 py-2.5 font-semibold text-right">Subtotal</th>
                <th className="w-12 px-3 py-2.5 text-center font-semibold">Hapus</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {parsedLines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Belum ada barang fisik tersedia. Tambahkan SKU Perdana, Voucher Data, atau Aksesoris pada Master Data.
                  </td>
                </tr>
              ) : (
                parsedLines.map((line, idx) => {
                  const stocks = line.product ? resolveProductStocks(line.product) : null;
                  const isExpiry = line.lifecycleKind === 'EXPIRY';
                  const activeDateValue = isExpiry ? line.expiryDate : line.warrantyUntil;
                  return (
                    <tr key={line.rowKey} className="align-top hover:bg-slate-50/50">
                      <td className="px-3 py-2.5">
                        <div className="relative">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                            aria-hidden="true"
                          />
                          <input
                            ref={(el) => {
                              codeInputRefs.current[line.rowKey] = el;
                            }}
                            aria-label={`Kode barang baris ${idx + 1}`}
                            type="text"
                            autoComplete="off"
                            value={line.codeQuery}
                            onFocus={() => {
                              if (line.codeQuery.trim() && !line.product) {
                                setOpenDropdownRowKey(line.rowKey);
                                setDropdownHighlightIdx(0);
                              }
                            }}
                            onChange={(e) => handleCodeInputChanged(line.rowKey, e.target.value)}
                            onKeyDown={(e) => handleCodeInputKeyDown(e, line)}
                            placeholder="Ketik kode / nama barang"
                            className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 font-mono text-xs text-slate-900 placeholder:font-sans focus:border-[#0B5B43] focus:outline-none"
                          />
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <input
                            aria-label={`SKU barang fisik baris ${idx + 1}`}
                            type="text"
                            readOnly
                            disabled
                            tabIndex={-1}
                            value={line.product?.name ?? ''}
                            placeholder="Otomatis terisi saat barang dipilih"
                            className="h-9 min-w-[170px] flex-1 cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:outline-none"
                          />
                          <div
                            aria-label={`Status stok gudang dan toko baris ${idx + 1}`}
                            className={`inline-flex h-9 shrink-0 items-center rounded-lg border px-2.5 font-mono text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                              line.product && stocks
                                ? 'border-emerald-200 bg-emerald-50/50 text-[#0B5B43]'
                                : 'border-slate-200 bg-slate-50 text-slate-400'
                            }`}
                          >
                            {line.product && stocks
                              ? `Gudang: ${formatNumberId(stocks.stockGudang)} · Toko: ${formatNumberId(
                                  stocks.stockToko
                                )} ${line.product.unitName}`
                              : 'Gudang: - · Toko: -'}
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <input
                          aria-label={`Qty pembelian baris ${idx + 1}`}
                          type="number"
                          min={1}
                          step="1"
                          value={line.qty}
                          onChange={(e) => handleUpdateLineField(line.rowKey, 'qty', e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                        />
                      </td>

                      <td className="px-3 py-2.5">
                        <input
                          aria-label={`Harga beli baris ${idx + 1}`}
                          type="number"
                          min={0}
                          value={line.unitCost}
                          onChange={(e) =>
                            handleUpdateLineField(line.rowKey, 'unitCost', e.target.value)
                          }
                          className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                        />
                      </td>

                      <td className="px-3 py-2.5">
                        <input
                          aria-label={`Masa aktif atau masa garansi baris ${idx + 1}`}
                          title={
                            isExpiry
                              ? 'Masa Aktif Habis (Wajib diisi)'
                              : 'Tanggal Masa Garansi / Masa Aktif Habis'
                          }
                          type="date"
                          required={isExpiry}
                          value={activeDateValue}
                          onChange={(e) =>
                            handleUpdateLineField(
                              line.rowKey,
                              isExpiry ? 'expiryDate' : 'warrantyUntil',
                              e.target.value
                            )
                          }
                          className={`h-9 w-full rounded-lg border px-2.5 font-mono text-xs focus:border-[#0B5B43] focus:outline-none ${
                            isExpiry
                              ? 'border-emerald-200 bg-emerald-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        />
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(line.lineTotal)}
                      </td>

                      <td className="px-3 py-2.5 text-center">
                        <button
                          type="button"
                          aria-label={`Hapus baris pembelian ${idx + 1}`}
                          disabled={parsedLines.length <= 1}
                          onClick={() => handleRemoveLine(line.rowKey)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {openDropdownRowKey &&
          activeDropdownRow &&
          activeDropdownRow.codeQuery.trim().length > 0 &&
          dropdownRect &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={dropdownPortalRef}
              role="listbox"
              aria-label="Daftar pilihan barang fisik"
              style={{
                position: 'fixed',
                top: dropdownRect.top,
                left: dropdownRect.left,
                width: dropdownRect.width,
                zIndex: 60,
              }}
              className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100"
            >
              {activeDropdownMatches.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-slate-500">
                  Tidak ada barang fisik cocok untuk &ldquo;{activeDropdownRow.codeQuery.trim()}&rdquo;.
                </div>
              ) : (
                activeDropdownMatches.map((prod, mIdx) => {
                  const st = resolveProductStocks(prod);
                  const highlighted =
                    mIdx === Math.min(dropdownHighlightIdx, activeDropdownMatches.length - 1);
                  return (
                    <button
                      key={prod.id}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      onMouseDown={(ev) => ev.preventDefault()}
                      onClick={() => handlePickSearchProduct(activeDropdownRow.rowKey, prod)}
                      className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${
                        highlighted ? 'bg-emerald-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">{prod.name}</div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {prod.sku} · Gudang: {formatNumberId(st.stockGudang)} · Toko:{' '}
                          {formatNumberId(st.stockToko)} {prod.unitName}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] font-semibold text-[#0B5B43] tabular-nums">
                        {formatRupiah(prod.purchasePrice)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>,
            document.body
          )}

        {/* Biaya Lain, Catatan & Pratinjau Pembukuan GL */}
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-6 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="po-other-cost" className="block font-semibold text-slate-700">
                  Ongkir / Biaya Lain Pembelian (Rp)
                </label>
                <input
                  id="po-other-cost"
                  type="number"
                  min={0}
                  value={otherCostInput}
                  onChange={(e) => setOtherCostInput(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="po-notes" className="block font-semibold text-slate-700">
                  Catatan Pembelian
                </label>
                <input
                  id="po-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Opsional, misal batch masuk gudang utama"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-600">Tujuan Masuk Stok</span>
                <span className="font-mono font-bold text-[#0B5B43]">
                  {targetLocation === 'TOKO' ? 'STOK TOKO (POS)' : 'STOK GUDANG'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">
                  Subtotal Barang ({formatNumberId(summary.totalQty)} unit)
                </span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatRupiah(summary.subtotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Ongkir / Biaya Lain</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatRupiah(summary.otherCost)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold">
                <span className="text-slate-900">Grand Total Faktur Pembelian</span>
                <span className="font-mono text-[#0B5B43] tabular-nums">
                  {formatRupiah(summary.grandTotal)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3 lg:col-span-6 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">
                Pratinjau Dampak Pembukuan (Jurnal GL Otomatis)
              </h3>
              <span
                className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                  journalPreview.isBalanced
                    ? 'bg-emerald-100 text-[#0B5B43]'
                    : 'bg-rose-100 text-rose-700'
                }`}
              >
                {journalPreview.isBalanced ? 'Seimbang (D = K)' : 'Belum Seimbang'}
              </span>
            </div>

            {journalPreview.lines.length === 0 ? (
              <p className="text-slate-500">
                Masukkan Qty &amp; Harga Beli untuk melihat pratinjau jurnal debit-kredit.
              </p>
            ) : (
              <div className="space-y-1.5">
                {journalPreview.lines.map((jl) => (
                  <div
                    key={jl.id}
                    className="flex items-center justify-between rounded bg-white px-2.5 py-1.5 border border-slate-200"
                  >
                    <span className="font-medium text-slate-800">
                      {jl.accountCode} · {jl.accountName}
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        jl.debit > 0 ? 'text-[#0B5B43]' : 'text-[#F99B17]'
                      }`}
                    >
                      {jl.debit > 0
                        ? `D ${formatRupiah(jl.debit)}`
                        : `K ${formatRupiah(jl.credit)}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
              {editingPurchaseRecord && (
                <button
                  type="button"
                  onClick={resetPurchaseForm}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Batal Edit</span>
                </button>
              )}
              <button
                type="submit"
                disabled={
                  submitting ||
                  !canCreatePurchase ||
                  suppliers.length === 0 ||
                  selectablePurchaseProducts.length === 0
                }
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {submitting
                    ? 'Menyimpan...'
                    : editingPurchaseRecord
                      ? 'Simpan Perubahan Faktur'
                      : 'Simpan Faktur Pembelian'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Riwayat Faktur Pembelian */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 p-5">
          <h2 className="text-base font-bold text-slate-900">
            Riwayat Faktur Pembelian, Lokasi Masuk &amp; Utang Supplier
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">No. Faktur &amp; Lokasi</th>
                <th className="px-4 py-3 font-semibold">Supplier</th>
                <th className="min-w-[260px] px-4 py-3 font-semibold">
                  Item Dibeli, Masa Aktif &amp; Garansi
                </th>
                <th className="px-4 py-3 font-semibold text-right">Total Faktur</th>
                <th className="px-4 py-3 font-semibold">Pembayaran &amp; Status</th>
                <th className="px-4 py-3 font-semibold text-right">Pelunasan AP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchases.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Belum ada faktur pembelian barang yang disimpan.
                  </td>
                </tr>
              ) : (
                purchases.map((pur) => (
                  <tr key={pur.id} className="align-top hover:bg-slate-50/60">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900">
                          {pur.invoiceNumber}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            pur.targetLocation === 'TOKO'
                              ? 'bg-emerald-100 text-[#0B5B43]'
                              : 'bg-slate-200 text-slate-800'
                          }`}
                        >
                          {pur.targetLocation ?? 'GUDANG'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Tgl: {pur.purchaseDate} · Ref: {pur.supplierInvoiceNo}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {formatJakartaDateTime(pur.createdAt)}
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{pur.supplierName}</div>
                      <div className="text-[11px] text-slate-500">Oleh: {pur.createdBy}</div>
                    </td>

                    <td className="px-4 py-3 space-y-1.5">
                      {pur.items.map((item) => (
                        <div
                          key={item.id}
                          className="rounded border border-slate-200 bg-slate-50/80 px-2.5 py-1.5"
                        >
                          <div className="flex justify-between gap-2 font-medium text-slate-900">
                            <span>{item.itemName}</span>
                            <span className="font-mono font-bold tabular-nums whitespace-nowrap">
                              {formatNumberId(item.qty)} × {formatRupiah(item.unitCost)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-2 text-[11px]">
                            {item.expiryDate && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono font-semibold text-[#0B5B43]">
                                Masa Aktif: {item.expiryDate}
                              </span>
                            )}
                            {(item.warrantyUntil ||
                              (item.warrantyMonths !== undefined && item.warrantyMonths > 0)) && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono font-semibold text-amber-900">
                                Masa Garansi
                                {item.warrantyMonths && item.warrantyMonths > 0
                                  ? ` (${item.warrantyMonths} bln)`
                                  : ''}
                                {item.warrantyUntil ? `: s.d. ${item.warrantyUntil}` : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </td>

                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRupiah(pur.grandTotal)}
                      {pur.otherCost > 0 && (
                        <div className="text-[11px] font-normal text-slate-500">
                          Termasuk biaya lain {formatRupiah(pur.otherCost)}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold ${
                          pur.paymentStatus === 'LUNAS'
                            ? 'bg-emerald-100 text-[#0B5B43]'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {pur.paymentStatus === 'LUNAS' ? 'LUNAS' : 'BELUM LUNAS (AP)'}
                      </span>
                      <div className="mt-1 text-[11px] text-slate-600">
                        {pur.cashAccountName}
                      </div>
                      {pur.remainingDebt > 0 && (
                        <div className="font-mono text-[11px] font-bold text-rose-700">
                          Sisa Utang: {formatRupiah(pur.remainingDebt)}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        {pur.remainingDebt > 0 ? (
                          canSettleDebt ? (
                            settlingId === pur.id ? (
                              <div className="inline-flex flex-col items-end gap-1.5">
                                <select
                                  aria-label={`Pilih KAS pelunasan ${pur.invoiceNumber}`}
                                  value={settleCashId}
                                  onChange={(e) => setSettleCashId(e.target.value)}
                                  className="h-8 rounded border border-slate-200 bg-white px-2 text-[11px]"
                                >
                                  {cashAccounts.map((acc) => (
                                    <option key={acc.id} value={acc.id}>
                                      {acc.name}
                                      {showCashBalances ? ` (${formatRupiah(acc.balance)})` : ''}
                                    </option>
                                  ))}
                                </select>
                                <div className="flex gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleSettleDebt(pur.id)}
                                    disabled={submitting}
                                    className="rounded bg-[#0B5B43] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#084432] whitespace-nowrap"
                                  >
                                    Konfirmasi Bayar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setSettlingId(null)}
                                    className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                                  >
                                    Batal
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setSettlingId(pur.id);
                                  setConfirmDeletePurchaseId(null);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#F99B17] px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-[#e18910] whitespace-nowrap shrink-0"
                              >
                                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Lunasi Utang</span>
                              </button>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-400">Otorisasi Keuangan</span>
                          )
                        ) : editingApPaymentId === pur.id ? (
                          <div className="inline-flex flex-col items-end gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2">
                            <select
                              aria-label={`Ubah KAS pelunasan ${pur.invoiceNumber}`}
                              value={editApCashId}
                              onChange={(e) => setEditApCashId(e.target.value)}
                              className="h-8 rounded border border-slate-200 bg-white px-2 text-[11px]"
                            >
                              {cashAccounts.map((acc) => (
                                <option key={acc.id} value={acc.id}>
                                  {acc.name}
                                  {showCashBalances ? ` (${formatRupiah(acc.balance)})` : ''}
                                </option>
                              ))}
                            </select>
                            <input
                              aria-label={`Tanggal pelunasan ${pur.invoiceNumber}`}
                              type="date"
                              value={editApDate}
                              onChange={(e) => setEditApDate(e.target.value)}
                              className="h-8 rounded border border-slate-200 bg-white px-2 font-mono text-[11px]"
                            />
                            <div className="flex gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveEditApPayment(pur.id)}
                                disabled={submitting}
                                className="rounded bg-[#0B5B43] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#084432] whitespace-nowrap"
                              >
                                Simpan Bayar
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingApPaymentId(null)}
                                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                              >
                                Batal
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {pur.paymentMethod === 'KREDIT' && canSettleDebt ? (
                              confirmCancelApId === pur.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleCancelApPayment(pur.id)}
                                    disabled={submitting}
                                    className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                                  >
                                    Ya, Batal Lunas
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmCancelApId(null)}
                                    className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                                  >
                                    Batal
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditApPayment(pur)}
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                  >
                                    Edit Bayar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmCancelApId(pur.id);
                                      setConfirmDeletePurchaseId(null);
                                    }}
                                    className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                                  >
                                    Batal Lunas
                                  </button>
                                </>
                              )
                            ) : (
                              <span className="text-[11px] font-medium text-emerald-700">Lunas</span>
                            )}
                          </div>
                        )}

                        {canCreatePurchase &&
                          settlingId !== pur.id &&
                          editingApPaymentId !== pur.id &&
                          confirmCancelApId !== pur.id && (
                            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                              {confirmDeletePurchaseId === pur.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleDeletePurchase(pur.id)}
                                    disabled={submitting}
                                    className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                                  >
                                    Ya, Hapus
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeletePurchaseId(null)}
                                    className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                                  >
                                    Batal
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditPurchase(pur)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                  >
                                    <Pencil className="h-3 w-3" aria-hidden="true" />
                                    <span>Edit Faktur</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeletePurchaseId(pur.id)}
                                    className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                                  >
                                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    <span>Hapus</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
