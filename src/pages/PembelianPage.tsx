import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type {
  DepositTransferRecord,
  PurchasePaymentMethod,
  PurchaseRecord,
  StockLocation,
} from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import {
  aggregateAndValidateStockAdjustments,
  aggregateStockTransferItems,
  buildDepositTopupJournalLines,
  buildDepositTransferJournalLines,
  buildPurchaseJournalLines,
  buildStockAdjustmentJournalLines,
  calculatePurchaseSummary,
  computeWarrantyUntil,
  formatDepositDropdownLabel,
  getExpiryStatus,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
  resolveProductStocks,
} from '../utils/purchaseAndAccounting';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';
import {
  canManageFinanceAccounts,
  canManageStockTransfer,
  canPerformAction,
  canViewFullCashAccounts,
} from '../utils/rbac';

interface PurchaseDraftLine {
  rowKey: string;
  productId: string;
  qty: string;
  unitCost: string;
  expiryDate: string;
  warrantyMonths: string;
}

interface TransferDraftLine {
  rowKey: string;
  productId: string;
  qty: string;
}

interface OpnameDraftLine {
  rowKey: string;
  productId: string;
  actualQty: string;
  reason: string;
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

export function PembelianPage({
  initialTab,
}: {
  initialTab?: 'barang' | 'mutasi' | 'deposit';
}) {
  const { user } = useAuth();
  const {
    suppliers,
    cashAccounts,
    depositAccounts,
    products,
    productCategories,
    purchases,
    stockTransfers,
    stockAdjustments,
    depositTopups,
    depositTransfers,
    journalEntries,
    currentUserOverride,
    canAccessModule,
    canViewSensitiveFinance,
    submitPurchase,
    updatePurchase,
    deletePurchase,
    submitStockTransfer,
    submitStockAdjustment,
    payPurchaseDebt,
    cancelPurchaseApPayment,
    updatePurchaseApPayment,
    submitDepositTopup,
    submitDepositTransfer,
    updateDepositTransfer,
    deleteDepositTransfer,
  } = useEmuraData();

  const [searchParams, setSearchParams] = useSearchParams();
  const initialQueryTab = searchParams.get('tab');
  const [tab, setTab] = useState<'barang' | 'mutasi' | 'deposit'>(() => {
    if (initialQueryTab === 'mutasi' || initialQueryTab === 'deposit' || initialQueryTab === 'barang') {
      return initialQueryTab;
    }
    return initialTab ?? 'barang';
  });
  const [mutasiMode, setMutasiMode] = useState<'transfer' | 'opname'>(() =>
    searchParams.get('mode') === 'opname' ? 'opname' : 'transfer'
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // State Form Pembelian Barang
  const [editingPurchaseId, setEditingPurchaseId] = useState<string | null>(null);
  const [confirmDeletePurchaseId, setConfirmDeletePurchaseId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => getTodayLocalYmd());
  const [targetLocation, setTargetLocation] = useState<StockLocation>('GUDANG');
  const [paymentMethod, setPaymentMethod] = useState<PurchasePaymentMethod>('KREDIT');
  const [cashAccountId, setCashAccountId] = useState('');
  const [otherCostInput, setOtherCostInput] = useState('0');
  const [notes, setNotes] = useState('');
  const [draftLines, setDraftLines] = useState<PurchaseDraftLine[]>([]);

  // State Mutasi Barang (Gudang -> Toko)
  const [transferDate, setTransferDate] = useState(() => getTodayLocalYmd());
  const [transferNotes, setTransferNotes] = useState('');
  const [transferLines, setTransferLines] = useState<TransferDraftLine[]>([]);
  const [transferHistoryQuery, setTransferHistoryQuery] = useState('');

  // State Penyesuaian Stok (Stok Opname)
  const [opnameDate, setOpnameDate] = useState(() => getTodayLocalYmd());
  const [opnameLocation, setOpnameLocation] = useState<StockLocation>('TOKO');
  const [opnameNotes, setOpnameNotes] = useState('');
  const [opnameLines, setOpnameLines] = useState<OpnameDraftLine[]>([]);
  const [opnameHistoryQuery, setOpnameHistoryQuery] = useState('');

  // State Pelunasan Utang Supplier
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settleCashId, setSettleCashId] = useState('');
  const [editingApPaymentId, setEditingApPaymentId] = useState<string | null>(null);
  const [editApCashId, setEditApCashId] = useState('');
  const [editApDate, setEditApDate] = useState(() => getTodayLocalYmd());
  const [confirmCancelApId, setConfirmCancelApId] = useState<string | null>(null);

  // State Form Top Up Deposit & Transfer Antar Saldo Digital
  const [depositMode, setDepositMode] = useState<'topup' | 'transfer'>(() =>
    searchParams.get('mode') === 'transfer' && searchParams.get('tab') === 'deposit'
      ? 'transfer'
      : 'topup'
  );
  const [depositAccountId, setDepositAccountId] = useState('');
  const [topupCashId, setTopupCashId] = useState('');
  const [nominalDeposit, setNominalDeposit] = useState('500000');
  const [biayaBank, setBiayaBank] = useState('2500');
  const [topupNotes, setTopupNotes] = useState('');

  const [editingDepTransferId, setEditingDepTransferId] = useState<string | null>(null);
  const [confirmDeleteDepTransferId, setConfirmDeleteDepTransferId] = useState<string | null>(null);
  const [fromDepId, setFromDepId] = useState('');
  const [toDepId, setToDepId] = useState('');
  const [depTransferAmount, setDepTransferAmount] = useState('100000');
  const [depTransferAdminFee, setDepTransferAdminFee] = useState('0');
  const [depTransferDate, setDepTransferDate] = useState(() => getTodayLocalYmd());
  const [depTransferNotes, setDepTransferNotes] = useState('');

  const physicalProducts = useMemo(
    () => products.filter((p) => p.productType === 'FISIK' && p.isActive),
    [products]
  );

  const warehouseProducts = useMemo(
    () =>
      physicalProducts.filter((p) => {
        const { stockGudang } = resolveProductStocks(p);
        return stockGudang > 0;
      }),
    [physicalProducts]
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
    if (!topupCashId && cashAccounts.length > 0) {
      const bankAcc = cashAccounts.find((c) => c.type === 'BANK') ?? cashAccounts[0];
      setTopupCashId(bankAcc.id);
    }
  }, [cashAccounts, cashAccountId, settleCashId, topupCashId]);

  useEffect(() => {
    if (!depositAccountId && depositAccounts.length > 0) {
      setDepositAccountId(depositAccounts[0].id);
    }
    if (depositAccounts.length > 0) {
      if (!fromDepId || !depositAccounts.some((d) => d.id === fromDepId)) {
        setFromDepId(depositAccounts[0].id);
      }
      if (!toDepId || !depositAccounts.some((d) => d.id === toDepId)) {
        setToDepId(depositAccounts[1]?.id ?? depositAccounts[0].id);
      }
    }
  }, [depositAccounts, depositAccountId, fromDepId, toDepId]);

  useEffect(() => {
    if (draftLines.length === 0 && physicalProducts.length > 0) {
      const first = physicalProducts[0];
      setDraftLines([
        {
          rowKey: createDraftKey(),
          productId: first.id,
          qty: '10',
          unitCost: String(first.purchasePrice || 0),
          expiryDate: first.expiryDate ?? '',
          warrantyMonths: String(first.warrantyMonths ?? 0),
        },
      ]);
    }
  }, [physicalProducts, draftLines.length]);

  useEffect(() => {
    const queryTab = searchParams.get('tab');
    if (queryTab === 'mutasi' || queryTab === 'deposit' || queryTab === 'barang') {
      setTab(queryTab);
    } else if (initialTab) {
      setTab(initialTab);
    }
    const queryMode = searchParams.get('mode');
    if (queryTab === 'deposit' && (queryMode === 'topup' || queryMode === 'transfer')) {
      setDepositMode(queryMode);
    } else if (queryMode === 'opname') {
      setMutasiMode('opname');
    } else if (queryMode === 'transfer') {
      setMutasiMode('transfer');
    }
  }, [searchParams, initialTab]);

  useEffect(() => {
    if (physicalProducts.length === 0) {
      if (opnameLines.length > 0) setOpnameLines([]);
      return;
    }
    const validIds = new Set(physicalProducts.map((p) => p.id));
    setOpnameLines((prev) => {
      if (prev.length === 0) {
        const first = physicalProducts[0];
        const stocks = resolveProductStocks(first);
        const sysQty = opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
        return [
          {
            rowKey: createDraftKey(),
            productId: first.id,
            actualQty: String(sysQty),
            reason: '',
          },
        ];
      }
      const cleaned = prev.filter((row) => validIds.has(row.productId));
      if (cleaned.length > 0) return cleaned;
      const first = physicalProducts[0];
      const stocks = resolveProductStocks(first);
      const sysQty = opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
      return [
        {
          rowKey: createDraftKey(),
          productId: first.id,
          actualQty: String(sysQty),
          reason: '',
        },
      ];
    });
  }, [physicalProducts, opnameLocation, opnameLines.length]);

  useEffect(() => {
    if (warehouseProducts.length === 0) {
      if (transferLines.length > 0) setTransferLines([]);
      return;
    }
    const validIds = new Set(warehouseProducts.map((p) => p.id));
    const requestedProductId = searchParams.get('productId');
    const requestedSku = searchParams.get('sku')?.trim().toUpperCase();
    const preferred =
      (requestedProductId && validIds.has(requestedProductId)
        ? warehouseProducts.find((p) => p.id === requestedProductId)
        : undefined) ??
      (requestedSku
        ? warehouseProducts.find((p) => p.sku.toUpperCase() === requestedSku)
        : undefined) ??
      warehouseProducts[0];

    setTransferLines((prev) => {
      if (prev.length === 0) {
        return [{ rowKey: createDraftKey(), productId: preferred.id, qty: '1' }];
      }
      const cleaned = prev.filter((row) => validIds.has(row.productId));
      if (cleaned.length === prev.length) return prev;
      if (cleaned.length === 0) {
        return [{ rowKey: createDraftKey(), productId: preferred.id, qty: '1' }];
      }
      return cleaned;
    });
  }, [warehouseProducts, searchParams, transferLines.length]);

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

  const productLookup = useMemo(
    () => new Map(allPhysicalProducts.map((p) => [p.id, p])),
    [allPhysicalProducts]
  );

  const parsedLines = useMemo(
    () =>
      draftLines.map((row) => {
        const product = productLookup.get(row.productId);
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
          lifecycleKind === 'WARRANTY' && warrantyMonths > 0
            ? computeWarrantyUntil(purchaseDate, warrantyMonths)
            : '';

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

  const selectedTopupDeposit = useMemo(
    () => depositAccounts.find((d) => d.id === depositAccountId) ?? null,
    [depositAccounts, depositAccountId]
  );
  const selectedTopupCash = useMemo(
    () => cashAccounts.find((c) => c.id === topupCashId) ?? null,
    [cashAccounts, topupCashId]
  );

  const topupJournalPreview = useMemo(
    () =>
      buildDepositTopupJournalLines({
        idPrefix: 'topup-preview',
        depositLabel: selectedTopupDeposit
          ? resolveDepositBalanceName(selectedTopupDeposit)
          : 'Saldo Deposit',
        cashAccount: selectedTopupCash,
        nominal: Math.max(0, Number(nominalDeposit) || 0),
        adminFee: Math.max(0, Number(biayaBank) || 0),
      }),
    [selectedTopupDeposit, selectedTopupCash, nominalDeposit, biayaBank]
  );

  const selectedFromDep = useMemo(
    () => depositAccounts.find((d) => d.id === fromDepId) ?? null,
    [depositAccounts, fromDepId]
  );
  const selectedToDep = useMemo(
    () => depositAccounts.find((d) => d.id === toDepId) ?? null,
    [depositAccounts, toDepId]
  );
  const depTransferAmtNum = Math.max(0, Number(depTransferAmount) || 0);
  const depTransferAdminNum = Math.max(0, Number(depTransferAdminFee) || 0);
  const depTransferTotalOut = depTransferAmtNum + depTransferAdminNum;
  const depTransferJournalPreview = useMemo(
    () =>
      buildDepositTransferJournalLines({
        idPrefix: 'dep-transfer-preview',
        fromDepositLabel: selectedFromDep
          ? resolveDepositBalanceName(selectedFromDep)
          : 'Saldo Sumber',
        toDepositLabel: selectedToDep
          ? resolveDepositBalanceName(selectedToDep)
          : 'Saldo Tujuan',
        amount: depTransferAmtNum,
        adminFee: depTransferAdminNum,
      }),
    [selectedFromDep, selectedToDep, depTransferAmtNum, depTransferAdminNum]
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

  const transferStats = useMemo(() => {
    const totalUnitsMutated = stockTransfers.reduce(
      (sum, tr) =>
        sum +
        (typeof tr.totalQty === 'number' && tr.totalQty > 0
          ? tr.totalQty
          : tr.items.reduce((s, it) => s + it.qty, 0)),
      0
    );
    const totalWarehouseUnits = warehouseProducts.reduce(
      (sum, p) => sum + resolveProductStocks(p).stockGudang,
      0
    );
    return {
      totalDocs: stockTransfers.length,
      totalUnitsMutated: Math.round(totalUnitsMutated * 1000) / 1000,
      totalWarehouseUnits: Math.round(totalWarehouseUnits * 1000) / 1000,
      warehouseSkuCount: warehouseProducts.length,
    };
  }, [stockTransfers, warehouseProducts]);

  const transferValidationPreview = useMemo(() => {
    if (transferLines.length === 0) {
      return aggregateStockTransferItems([], products);
    }
    return aggregateStockTransferItems(
      transferLines.map((l) => ({
        productId: l.productId,
        qty: Number(l.qty) || 0,
      })),
      products
    );
  }, [transferLines, products]);

  const filteredStockTransfers = useMemo(() => {
    const q = transferHistoryQuery.trim().toLowerCase();
    if (!q) return stockTransfers;
    return stockTransfers.filter((tr) => {
      if (
        tr.transferNumber.toLowerCase().includes(q) ||
        tr.transferDate.toLowerCase().includes(q) ||
        tr.createdBy.toLowerCase().includes(q) ||
        (tr.createdByUsername ?? '').toLowerCase().includes(q) ||
        tr.notes.toLowerCase().includes(q)
      ) {
        return true;
      }
      return tr.items.some(
        (it) => it.sku.toLowerCase().includes(q) || it.itemName.toLowerCase().includes(q)
      );
    });
  }, [stockTransfers, transferHistoryQuery]);

  const opnameValidationPreview = useMemo(() => {
    if (opnameLines.length === 0) {
      return aggregateAndValidateStockAdjustments(opnameLocation, [], products);
    }
    return aggregateAndValidateStockAdjustments(
      opnameLocation,
      opnameLines.map((l) => ({
        productId: l.productId,
        actualQty: l.actualQty === '' ? -1 : Number(l.actualQty),
        reason: l.reason,
      })),
      products
    );
  }, [opnameLines, opnameLocation, products]);

  const opnameJournalPreview = useMemo(() => {
    if (!opnameValidationPreview.ok) {
      return { lines: [], totalDebit: 0, totalCredit: 0, isBalanced: true };
    }
    return buildStockAdjustmentJournalLines({
      idPrefix: 'opname-preview',
      location: opnameLocation,
      totalGainValue: opnameValidationPreview.totalGainValue,
      totalLossValue: opnameValidationPreview.totalLossValue,
    });
  }, [opnameValidationPreview, opnameLocation]);

  const opnameStats = useMemo(() => {
    let totalPlusUnits = 0;
    let totalMinusUnits = 0;
    let totalGainVal = 0;
    let totalLossVal = 0;
    for (const adj of stockAdjustments) {
      totalPlusUnits += adj.totalPlusQty;
      totalMinusUnits += adj.totalMinusQty;
      for (const it of adj.items) {
        if (it.valueDelta > 0) totalGainVal += it.valueDelta;
        else if (it.valueDelta < 0) totalLossVal += Math.abs(it.valueDelta);
      }
    }
    return {
      totalDocs: stockAdjustments.length,
      totalPlusUnits: Math.round(totalPlusUnits * 1000) / 1000,
      totalMinusUnits: Math.round(totalMinusUnits * 1000) / 1000,
      netValueDelta: totalGainVal - totalLossVal,
    };
  }, [stockAdjustments]);

  const filteredStockAdjustments = useMemo(() => {
    const q = opnameHistoryQuery.trim().toLowerCase();
    if (!q) return stockAdjustments;
    return stockAdjustments.filter((adj) => {
      if (
        adj.adjustmentNumber.toLowerCase().includes(q) ||
        adj.adjustmentDate.toLowerCase().includes(q) ||
        adj.location.toLowerCase().includes(q) ||
        adj.createdBy.toLowerCase().includes(q) ||
        (adj.createdByUsername ?? '').toLowerCase().includes(q) ||
        adj.notes.toLowerCase().includes(q)
      ) {
        return true;
      }
      return adj.items.some(
        (it) =>
          it.sku.toLowerCase().includes(q) ||
          it.itemName.toLowerCase().includes(q) ||
          (it.reason ?? '').toLowerCase().includes(q)
      );
    });
  }, [stockAdjustments, opnameHistoryQuery]);

  if (!user || !canAccessModule('pembelian')) {
    return (
      <AccessDeniedView
        moduleName="Pembelian Barang, Mutasi Stok & Top Up Deposit"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, GUDANG"
      />
    );
  }

  const canUseStockTransfer = canManageStockTransfer(user.role);
  const requestedMutasiRoute =
    tab === 'mutasi' || initialTab === 'mutasi' || searchParams.get('tab') === 'mutasi';
  if (!canUseStockTransfer && requestedMutasiRoute) {
    return (
      <AccessDeniedView
        moduleName="Mutasi Barang & Penyesuaian Stok (Stok Opname)"
        currentRole={user.role}
        allowedRolesHint="Semua peran kecuali Kasir dan Keuangan (MASTER, OWNER, ADMIN, GUDANG)"
      />
    );
  }

  const canCreatePurchase =
    currentUserOverride?.moduleAccess?.pembelian === true ||
    canPerformAction(user.role, 'pembelian', 'CREATE');
  const canSettleDebt =
    canManageFinanceAccounts(user.role) ||
    canPerformAction(user.role, 'pembelian', 'APPROVE') ||
    canViewSensitiveFinance();
  const showCashBalances = canViewFullCashAccounts(user.role) || canViewSensitiveFinance();

  const handleAddLine = () => {
    const usedIds = new Set(draftLines.map((l) => l.productId));
    const candidate = physicalProducts.find((p) => !usedIds.has(p.id)) ?? physicalProducts[0];
    if (!candidate) return;
    setDraftLines((prev) => [
      ...prev,
      {
        rowKey: createDraftKey(),
        productId: candidate.id,
        qty: '1',
        unitCost: String(candidate.purchasePrice || 0),
        expiryDate: candidate.expiryDate ?? '',
        warrantyMonths: String(candidate.warrantyMonths ?? 0),
      },
    ]);
  };

  const handleSelectLineProduct = (rowKey: string, nextProductId: string) => {
    const prod = productLookup.get(nextProductId);
    setDraftLines((prev) =>
      prev.map((row) =>
        row.rowKey === rowKey
          ? {
              ...row,
              productId: nextProductId,
              unitCost: String(prod?.purchasePrice ?? 0),
              expiryDate: prod?.expiryDate ?? '',
              warrantyMonths: String(prod?.warrantyMonths ?? 0),
            }
          : row
      )
    );
  };

  const handleUpdateLineField = (
    rowKey: string,
    field: keyof Omit<PurchaseDraftLine, 'rowKey' | 'productId'>,
    value: string
  ) => {
    setDraftLines((prev) =>
      prev.map((row) => (row.rowKey === rowKey ? { ...row, [field]: value } : row))
    );
  };

  const handleRemoveLine = (rowKey: string) => {
    setDraftLines((prev) => (prev.length > 1 ? prev.filter((r) => r.rowKey !== rowKey) : prev));
  };

  const editingPurchaseRecord = useMemo(
    () => (editingPurchaseId ? purchases.find((p) => p.id === editingPurchaseId) ?? null : null),
    [editingPurchaseId, purchases]
  );

  const resetPurchaseForm = () => {
    setEditingPurchaseId(null);
    if (suppliers.length > 0) setSupplierId(suppliers[0].id);
    setSupplierInvoiceNo('');
    setPurchaseDate(getTodayLocalYmd());
    setTargetLocation('GUDANG');
    setPaymentMethod('KREDIT');
    if (cashAccounts.length > 0) setCashAccountId(cashAccounts[0].id);
    setOtherCostInput('0');
    setNotes('');
    if (physicalProducts.length > 0) {
      const first = physicalProducts[0];
      setDraftLines([
        {
          rowKey: createDraftKey(),
          productId: first.id,
          qty: '10',
          unitCost: String(first.purchasePrice || 0),
          expiryDate: first.expiryDate ?? '',
          warrantyMonths: String(first.warrantyMonths ?? 0),
        },
      ]);
    }
  };

  const handleStartEditPurchase = (pur: PurchaseRecord) => {
    setFeedback(null);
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
      pur.items.map((it) => ({
        rowKey: createDraftKey(),
        productId: it.productId,
        qty: String(it.qty),
        unitCost: String(it.unitCost),
        expiryDate: it.expiryDate ?? '',
        warrantyMonths: String(it.warrantyMonths ?? 0),
      }))
    );
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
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

  // Handler Mutasi Gudang -> Toko
  const handleAddTransferLine = () => {
    const used = new Set(transferLines.map((l) => l.productId));
    const candidate = warehouseProducts.find((p) => !used.has(p.id)) ?? warehouseProducts[0];
    if (!candidate) return;
    setTransferLines((prev) => [
      ...prev,
      { rowKey: createDraftKey(), productId: candidate.id, qty: '1' },
    ]);
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);

    const res = await submitStockTransfer({
      transferDate,
      notes: transferNotes,
      items: transferLines.map((l) => ({
        productId: l.productId,
        qty: Math.max(0, Number(l.qty) || 0),
      })),
    });

    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setTransferNotes('');
    }
  };

  const handleExportTransfers = (format: 'csv' | 'xlsx') => {
    const headers = [
      'No. Mutasi',
      'Tanggal Mutasi',
      'Waktu Dicatat (WIB)',
      'Dari Lokasi',
      'Ke Lokasi',
      'Total Unit',
      'Rincian Barang & Stok (Sebelum -> Sesudah)',
      'Akun Pelaksana',
      'Username',
      'Peran',
      'Catatan',
    ];
    const rows: SpreadsheetCell[][] = filteredStockTransfers.map((tr) => {
      const totalQty =
        typeof tr.totalQty === 'number' && tr.totalQty > 0
          ? tr.totalQty
          : tr.items.reduce((s, it) => s + it.qty, 0);
      const detail = tr.items
        .map((it) => {
          const snap =
            typeof it.beforeGudang === 'number' &&
            typeof it.afterGudang === 'number' &&
            typeof it.beforeToko === 'number' &&
            typeof it.afterToko === 'number'
              ? ` [Gudang ${it.beforeGudang}->${it.afterGudang}, Toko ${it.beforeToko}->${it.afterToko}]`
              : '';
          return `${it.sku} ${it.itemName} (${it.qty} unit)${snap}`;
        })
        .join('; ');
      return [
        tr.transferNumber,
        tr.transferDate,
        formatJakartaDateTime(tr.createdAt),
        tr.fromLocation,
        tr.toLocation,
        totalQty,
        detail,
        tr.createdBy,
        tr.createdByUsername ?? '-',
        tr.createdByRole ?? '-',
        tr.notes || '-',
      ];
    });
    const base = `emura_mutasi_gudang_ke_toko_${getTodayLocalYmd()}`;
    if (format === 'csv') {
      downloadCsvFile(`${base}.csv`, headers, rows);
    } else {
      downloadXlsxFile(`${base}.xlsx`, [{ name: 'Mutasi Gudang ke Toko', headers, rows }]);
    }
    setFeedback({
      ok: true,
      text: `Ekspor ${format.toUpperCase()} Riwayat Mutasi Gudang → Toko berhasil diunduh (${filteredStockTransfers.length} dokumen).`,
    });
  };

  // Handler Penyesuaian Stok (Stok Opname)
  const handleChangeOpnameLocation = (nextLocation: StockLocation) => {
    setOpnameLocation(nextLocation);
    setOpnameLines((prev) =>
      prev.map((row) => {
        const prod = productLookup.get(row.productId);
        if (!prod) return row;
        const stocks = resolveProductStocks(prod);
        const sysQty = nextLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
        return { ...row, actualQty: String(sysQty) };
      })
    );
  };

  const handleAddOpnameLine = () => {
    const used = new Set(opnameLines.map((l) => l.productId));
    const candidate = physicalProducts.find((p) => !used.has(p.id)) ?? physicalProducts[0];
    if (!candidate) return;
    const stocks = resolveProductStocks(candidate);
    const sysQty = opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
    setOpnameLines((prev) => [
      ...prev,
      {
        rowKey: createDraftKey(),
        productId: candidate.id,
        actualQty: String(sysQty),
        reason: '',
      },
    ]);
  };

  const handleLoadAllPhysicalForOpname = () => {
    if (physicalProducts.length === 0) return;
    setOpnameLines(
      physicalProducts.map((p) => {
        const stocks = resolveProductStocks(p);
        const sysQty = opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
        return {
          rowKey: createDraftKey(),
          productId: p.id,
          actualQty: String(sysQty),
          reason: '',
        };
      })
    );
  };

  const handleSubmitOpname = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);

    const res = await submitStockAdjustment({
      adjustmentDate: opnameDate,
      location: opnameLocation,
      notes: opnameNotes,
      items: opnameLines.map((l) => ({
        productId: l.productId,
        actualQty: l.actualQty === '' ? -1 : Number(l.actualQty),
        reason: l.reason,
      })),
    });

    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setOpnameNotes('');
      const first = physicalProducts[0];
      if (first) {
        const stocks = resolveProductStocks(first);
        const nextSys = opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
        setOpnameLines([
          {
            rowKey: createDraftKey(),
            productId: first.id,
            actualQty: String(nextSys),
            reason: '',
          },
        ]);
      }
    }
  };

  const handleExportOpname = (format: 'csv' | 'xlsx') => {
    const headers = [
      'No. Opname',
      'Tanggal Opname',
      'Waktu Dicatat (WIB)',
      'Lokasi',
      'Stok Lebih (+)',
      'Stok Minus (-)',
      'Dampak Nilai HPP (Rp)',
      'Rincian SKU (Sistem -> Fisik | Selisih)',
      'Pelaksana',
      'Username',
      'Peran',
      'Catatan',
    ];
    const rows: SpreadsheetCell[][] = filteredStockAdjustments.map((adj) => {
      const detail = adj.items
        .map((it) => {
          const sign = it.diffQty > 0 ? `+${it.diffQty}` : `${it.diffQty}`;
          return `${it.sku} ${it.itemName} (${it.systemQty}->${it.actualQty} | ${sign}${
            it.reason ? ` · ${it.reason}` : ''
          })`;
        })
        .join('; ');
      return [
        adj.adjustmentNumber,
        adj.adjustmentDate,
        formatJakartaDateTime(adj.createdAt),
        adj.location,
        adj.totalPlusQty,
        adj.totalMinusQty,
        adj.netValueDelta,
        detail,
        adj.createdBy,
        adj.createdByUsername ?? '-',
        adj.createdByRole ?? '-',
        adj.notes || '-',
      ];
    });
    const base = `emura_stok_opname_${getTodayLocalYmd()}`;
    if (format === 'csv') {
      downloadCsvFile(`${base}.csv`, headers, rows);
    } else {
      downloadXlsxFile(`${base}.xlsx`, [{ name: 'Penyesuaian Stok Opname', headers, rows }]);
    }
    setFeedback({
      ok: true,
      text: `Ekspor ${format.toUpperCase()} Riwayat Stok Opname berhasil diunduh (${filteredStockAdjustments.length} dokumen).`,
    });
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

  const handleTopupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const res = await submitDepositTopup({
      depositAccountId,
      cashAccountId: topupCashId,
      nominal: Number(nominalDeposit) || 0,
      adminFee: Number(biayaBank) || 0,
      notes: topupNotes,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setTopupNotes('');
    }
  };

  const resetDepTransferForm = () => {
    setEditingDepTransferId(null);
    setDepTransferAmount('100000');
    setDepTransferAdminFee('0');
    setDepTransferDate(getTodayLocalYmd());
    setDepTransferNotes('');
  };

  const handleStartEditDepTransfer = (trf: DepositTransferRecord) => {
    setFeedback(null);
    setConfirmDeleteDepTransferId(null);
    setEditingDepTransferId(trf.id);
    setFromDepId(trf.fromDepositAccountId);
    setToDepId(trf.toDepositAccountId);
    setDepTransferAmount(String(trf.amount));
    setDepTransferAdminFee(String(trf.adminFee || 0));
    setDepTransferDate(trf.transferDate);
    setDepTransferNotes(trf.notes ?? '');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleDepositTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const payload = {
      fromDepositAccountId: fromDepId,
      toDepositAccountId: toDepId,
      amount: Number(depTransferAmount) || 0,
      adminFee: Number(depTransferAdminFee) || 0,
      transferDate: depTransferDate,
      notes: depTransferNotes,
    };
    const res = editingDepTransferId
      ? await updateDepositTransfer(editingDepTransferId, payload)
      : await submitDepositTransfer(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      resetDepTransferForm();
    }
  };

  const handleDeleteDepTransfer = async (transferId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deleteDepositTransfer(transferId);
    setSubmitting(false);
    setConfirmDeleteDepTransferId(null);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok && editingDepTransferId === transferId) {
      resetDepTransferForm();
    }
  };

  const nominalNum = Math.max(0, Number(nominalDeposit) || 0);
  const adminNum = Math.max(0, Number(biayaBank) || 0);
  const totalKasKeluar = nominalNum + adminNum;

  return (
    <div className="space-y-6">
      {/* Header & Tabs */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pembelian Barang, Mutasi Stok &amp; Deposit
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Pilih barang masuk ke <strong>Gudang</strong> atau <strong>Toko</strong>, mutasikan stok Gudang → Toko, dan kelola Top Up Deposit.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setTab('barang');
              setSearchParams({ tab: 'barang' }, { replace: true });
            }}
            className={`rounded-md px-3 py-2 text-xs font-semibold whitespace-nowrap ${
              tab === 'barang' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Pembelian Barang ({purchases.length})
          </button>
          {canUseStockTransfer && (
            <button
              type="button"
              onClick={() => {
                setTab('mutasi');
                setSearchParams({ tab: 'mutasi' }, { replace: true });
              }}
              className={`rounded-md px-3 py-2 text-xs font-semibold whitespace-nowrap ${
                tab === 'mutasi' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Mutasi &amp; Opname Stok ({stockTransfers.length + stockAdjustments.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTab('deposit');
              setSearchParams({ tab: 'deposit' }, { replace: true });
            }}
            className={`rounded-md px-3 py-2 text-xs font-semibold whitespace-nowrap ${
              tab === 'deposit' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Saldo Digital &amp; Transfer ({depositTopups.length + depositTransfers.length})
          </button>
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

      {tab === 'barang' && (
        <div className="space-y-6">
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
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {editingPurchaseRecord
                    ? `Edit Faktur Pembelian (${editingPurchaseRecord.invoiceNumber})`
                    : 'Form Pembelian Barang Fisik'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {editingPurchaseRecord
                    ? 'Mengubah faktur akan otomatis menyesuaikan stok Gudang/Toko, utang AP/rekening KAS, dan Jurnal GL terkait.'
                    : 'Pilih tujuan masuk stok (Gudang atau langsung Toko), isi Masa Aktif (Perdana/Voucher) atau Masa Garansi (Aksesoris).'}
                </p>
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
                <button
                  type="button"
                  onClick={() => setTab('deposit')}
                  className="inline-flex h-9 items-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                >
                  Beli Saldo Digital →
                </button>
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

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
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
                        {sup.code} — {sup.name}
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
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs focus:border-[#0B5B43] focus:outline-none"
                />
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
                  <option value="KREDIT">Kredit (Utang Supplier / AP)</option>
                  <option value="TUNAI_KAS">Bayar Langsung via KAS</option>
                </select>
              </div>
            </div>

            {targetLocation === 'GUDANG' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
                <span>
                  Stok yang masuk ke <strong>Gudang</strong> tidak dapat dijual langsung di Kasir POS sebelum dilakukan{' '}
                  <strong>Mutasi Gudang → Toko</strong>.
                </span>
                {canUseStockTransfer && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('mutasi');
                      setSearchParams({ tab: 'mutasi' }, { replace: true });
                    }}
                    className="font-bold text-[#0B5B43] hover:underline whitespace-nowrap"
                  >
                    Buka Mutasi Gudang → Toko
                  </button>
                )}
              </div>
            )}

            {paymentMethod === 'TUNAI_KAS' && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3.5 text-xs">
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
                    <th className="min-w-[210px] px-3 py-3 font-semibold">SKU Barang Fisik</th>
                    <th className="w-24 px-3 py-3 font-semibold text-right">Qty</th>
                    <th className="w-36 px-3 py-3 font-semibold text-right">Harga Beli (Rp)</th>
                    <th className="min-w-[220px] px-3 py-3 font-semibold">
                      Masa Aktif / Masa Garansi
                    </th>
                    <th className="w-36 px-3 py-3 font-semibold text-right">Subtotal</th>
                    <th className="w-14 px-3 py-3 text-center font-semibold">Hapus</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedLines.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Belum ada barang fisik tersedia. Tambahkan SKU Perdana, Voucher Data, atau Aksesoris pada Master Data.
                      </td>
                    </tr>
                  ) : (
                    parsedLines.map((line, idx) => {
                      const stocks = line.product ? resolveProductStocks(line.product) : null;
                      return (
                        <tr key={line.rowKey} className="align-top hover:bg-slate-50/50">
                          <td className="px-3 py-2.5">
                            <select
                              aria-label={`Pilih SKU baris ${idx + 1}`}
                              value={line.productId}
                              onChange={(e) => handleSelectLineProduct(line.rowKey, e.target.value)}
                              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                            >
                              {selectablePurchaseProducts.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.sku} — {p.name} ({p.categoryName})
                                </option>
                              ))}
                            </select>
                            {line.product && stocks && (
                              <div className="mt-1 text-[11px] text-slate-500">
                                Gudang: {formatNumberId(stocks.stockGudang)} · Toko:{' '}
                                {formatNumberId(stocks.stockToko)} {line.product.unitName}
                              </div>
                            )}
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
                            {line.lifecycleKind === 'EXPIRY' && (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0B5B43]">
                                  <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>Masa Aktif ({line.product?.categoryName}) *</span>
                                </div>
                                <input
                                  aria-label={`Masa aktif baris ${idx + 1}`}
                                  type="date"
                                  required
                                  value={line.expiryDate}
                                  onChange={(e) =>
                                    handleUpdateLineField(line.rowKey, 'expiryDate', e.target.value)
                                  }
                                  className="h-9 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-2.5 font-mono text-xs focus:border-[#0B5B43] focus:outline-none"
                                />
                              </div>
                            )}

                            {line.lifecycleKind === 'WARRANTY' && (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
                                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>Masa Garansi (Bulan)</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <input
                                    aria-label={`Masa garansi bulan baris ${idx + 1}`}
                                    type="number"
                                    min={0}
                                    max={60}
                                    value={line.warrantyMonths}
                                    onChange={(e) =>
                                      handleUpdateLineField(
                                        line.rowKey,
                                        'warrantyMonths',
                                        e.target.value
                                      )
                                    }
                                    className="h-9 w-20 rounded-lg border border-amber-200 bg-amber-50/40 px-2.5 text-right font-mono text-xs tabular-nums focus:border-[#0B5B43] focus:outline-none"
                                  />
                                  <span className="text-[11px] text-slate-600">
                                    {line.warrantyUntil
                                      ? `bln · s.d. ${line.warrantyUntil}`
                                      : 'bulan'}
                                  </span>
                                </div>
                              </div>
                            )}

                            {line.lifecycleKind === 'NONE' && (
                              <span className="text-[11px] text-slate-400">Stok fisik umum</span>
                            )}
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
                                <span>
                                  {item.sku} — {item.itemName}
                                </span>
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
                                {item.warrantyMonths !== undefined && item.warrantyMonths > 0 && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono font-semibold text-amber-900">
                                    Garansi: {item.warrantyMonths} bln
                                    {item.warrantyUntil ? ` (s.d. ${item.warrantyUntil})` : ''}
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
                                          {acc.name} ({formatRupiah(acc.balance)})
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
                                      {acc.name} ({formatRupiah(acc.balance)})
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
      )}

      {tab === 'mutasi' && canUseStockTransfer && (
        <div className="space-y-6">
          {/* Sub-mode Switcher: Mutasi Gudang -> Toko vs Penyesuaian Stok (Stok Opname) */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {mutasiMode === 'transfer'
                  ? 'Mutasi Barang (Gudang → Toko)'
                  : 'Penyesuaian Stok (Stok Opname Fisik vs Sistem)'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {mutasiMode === 'transfer'
                  ? 'Pindahkan stok Gudang ke Stok Toko agar siap dijual di Kasir POS.'
                  : 'Sesuaikan stok Gudang atau Toko berdasarkan hasil hitung fisik; selisih minus/lebih otomatis memengaruhi persediaan, GL, dan Laba/Rugi.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMutasiMode('transfer');
                  setSearchParams({ tab: 'mutasi', mode: 'transfer' }, { replace: true });
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                  mutasiMode === 'transfer'
                    ? 'bg-[#0B5B43] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mutasi Gudang → Toko ({stockTransfers.length})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMutasiMode('opname');
                  setSearchParams({ tab: 'mutasi', mode: 'opname' }, { replace: true });
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                  mutasiMode === 'opname'
                    ? 'bg-[#0B5B43] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Penyesuaian Stok / Stok Opname ({stockAdjustments.length})</span>
              </button>
            </div>
          </div>

          {mutasiMode === 'transfer' ? (
            <>
              {/* Ringkasan Mutasi Gudang -> Toko */}
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">Dokumen Mutasi Tercatat</span>
                  <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                    {formatNumberId(transferStats.totalDocs)} Dokumen
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Audit lengkap kapan, berapa, dan oleh akun mana
                  </span>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">
                    Total Unit Dimutasikan ke Toko
                  </span>
                  <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                    {formatNumberId(transferStats.totalUnitsMutated)} Unit
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Akumulasi perpindahan Gudang → Stok Toko
                  </span>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">
                    Stok Tersedia di Gudang Saat Ini
                  </span>
                  <div className="mt-2 font-mono text-xl font-bold text-amber-700 tabular-nums">
                    {formatNumberId(transferStats.totalWarehouseUnits)} Unit
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Tersebar di {formatNumberId(transferStats.warehouseSkuCount)} SKU fisik siap dimutasi
                  </span>
                </div>
              </div>

          <form
            onSubmit={handleSubmitTransfer}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Formulir Mutasi Barang (Gudang → Toko)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Penjualan POS hanya boleh menggunakan <strong>Stok Toko</strong>. Pindahkan stok dari Gudang ke Toko di sini agar siap dijual.
                </p>
              </div>
              {warehouseProducts.length > 0 && canCreatePurchase && (
                <button
                  type="button"
                  onClick={handleAddTransferLine}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#0B5B43] px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tambah Baris Mutasi</span>
                </button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2 text-xs">
              <div>
                <label htmlFor="mut-date" className="block font-semibold text-slate-700">
                  Tanggal Mutasi *
                </label>
                <input
                  id="mut-date"
                  type="date"
                  required
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="mut-notes" className="block font-semibold text-slate-700">
                  Catatan / Keterangan Mutasi
                </label>
                <input
                  id="mut-notes"
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="Misal: Pengisian etalase depan shift pagi"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            </div>

            {warehouseProducts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
                Belum ada barang fisik dengan stok Gudang &gt; 0. Catat pembelian masuk Gudang terlebih dahulu.
              </div>
            ) : (
              <>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-3 font-semibold">SKU Barang di Gudang</th>
                        <th className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                          Stok Gudang
                        </th>
                        <th className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                          Stok Toko
                        </th>
                        <th className="w-40 px-3 py-3 font-semibold text-right whitespace-nowrap">
                          Qty Pindah
                        </th>
                        <th className="px-3 py-3 font-semibold whitespace-nowrap">
                          Pratinjau Dampak Stok
                        </th>
                        <th className="w-16 px-3 py-3 text-center font-semibold">Hapus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {transferLines.map((row, idx) => {
                        const prod = productLookup.get(row.productId);
                        const stocks = prod
                          ? resolveProductStocks(prod)
                          : { stockGudang: 0, stockToko: 0 };
                        const rowQty = Math.max(0, Number(row.qty) || 0);
                        const nextGudang = Math.max(
                          0,
                          Math.round((stocks.stockGudang - rowQty) * 1000) / 1000
                        );
                        const nextToko = Math.round((stocks.stockToko + rowQty) * 1000) / 1000;
                        const exceedsRow = rowQty > stocks.stockGudang;

                        return (
                          <tr key={row.rowKey} className="align-middle">
                            <td className="px-3 py-2.5">
                              <select
                                aria-label={`SKU Mutasi baris ${idx + 1}`}
                                value={row.productId}
                                onChange={(e) =>
                                  setTransferLines((prev) =>
                                    prev.map((l) =>
                                      l.rowKey === row.rowKey
                                        ? { ...l, productId: e.target.value }
                                        : l
                                    )
                                  )
                                }
                                className="h-9 w-full min-w-[230px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium focus:border-[#0B5B43] focus:outline-none"
                              >
                                {warehouseProducts.map((p) => {
                                  const st = resolveProductStocks(p);
                                  return (
                                    <option key={p.id} value={p.id}>
                                      {p.sku} — {p.name} (Gudang: {st.stockGudang} · Toko:{' '}
                                      {st.stockToko})
                                    </option>
                                  );
                                })}
                              </select>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                              {formatNumberId(stocks.stockGudang)} {prod?.unitName ?? ''}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B5B43] tabular-nums whitespace-nowrap">
                              {formatNumberId(stocks.stockToko)} {prod?.unitName ?? ''}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center justify-end gap-1.5">
                                <input
                                  aria-label={`Qty mutasi baris ${idx + 1}`}
                                  type="number"
                                  min={0.001}
                                  step="any"
                                  max={Math.max(0.001, stocks.stockGudang)}
                                  value={row.qty}
                                  onChange={(e) =>
                                    setTransferLines((prev) =>
                                      prev.map((l) =>
                                        l.rowKey === row.rowKey ? { ...l, qty: e.target.value } : l
                                      )
                                    )
                                  }
                                  className={`h-9 w-24 rounded-lg border px-2.5 text-right font-mono tabular-nums focus:outline-none ${
                                    exceedsRow
                                      ? 'border-rose-400 bg-rose-50 text-rose-800 focus:border-rose-600'
                                      : 'border-slate-200 focus:border-[#0B5B43]'
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTransferLines((prev) =>
                                      prev.map((l) =>
                                        l.rowKey === row.rowKey
                                          ? { ...l, qty: String(stocks.stockGudang) }
                                          : l
                                      )
                                    )
                                  }
                                  title="Isi seluruh stok Gudang untuk baris ini"
                                  className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                                >
                                  Maks
                                </button>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums whitespace-nowrap">
                              {exceedsRow ? (
                                <span className="font-semibold text-rose-700">
                                  Melebihi stok Gudang ({formatNumberId(stocks.stockGudang)})
                                </span>
                              ) : (
                                <div className="space-y-0.5">
                                  <div className="text-slate-600">
                                    Gudang: {formatNumberId(stocks.stockGudang)} →{' '}
                                    <strong className="text-slate-900">
                                      {formatNumberId(nextGudang)}
                                    </strong>
                                  </div>
                                  <div className="text-[#0B5B43]">
                                    Toko: {formatNumberId(stocks.stockToko)} →{' '}
                                    <strong>{formatNumberId(nextToko)}</strong>
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center">
                              <button
                                type="button"
                                aria-label={`Hapus baris mutasi ${idx + 1}`}
                                disabled={transferLines.length <= 1}
                                onClick={() =>
                                  setTransferLines((prev) =>
                                    prev.length > 1
                                      ? prev.filter((l) => l.rowKey !== row.rowKey)
                                      : prev
                                  )
                                }
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {!transferValidationPreview.ok && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                    {transferValidationPreview.message}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                  <div className="space-y-0.5 text-slate-600">
                    <div>
                      Akun Pelaksana Tercatat:{' '}
                      <strong className="text-slate-900">
                        {user.fullName} ({user.username} · {user.role})
                      </strong>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-slate-500">
                      {transferValidationPreview.ok
                        ? `Total dipindahkan: ${formatNumberId(transferValidationPreview.totalQty)} unit (${transferValidationPreview.items.length} SKU)`
                        : 'Perbaiki jumlah mutasi di atas sebelum menyimpan.'}
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={
                      submitting ||
                      !canCreatePurchase ||
                      warehouseProducts.length === 0 ||
                      !transferValidationPreview.ok
                    }
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                  >
                    <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                    <span>{submitting ? 'Memproses Mutasi...' : 'Simpan Mutasi Gudang → Toko'}</span>
                  </button>
                </div>
              </>
            )}
          </form>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Riwayat Mutasi Barang Gudang → Toko ({filteredStockTransfers.length})
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Audit lengkap kapan mutasi dilakukan (WIB), jumlah unit &amp; stok sebelum/sesudah, dan akun pelaksana.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={transferHistoryQuery}
                    onChange={(e) => setTransferHistoryQuery(e.target.value)}
                    placeholder="Cari No. Mutasi, SKU, barang, akun..."
                    aria-label="Cari riwayat mutasi"
                    className="h-9 w-56 rounded-lg border border-slate-200 pl-8 pr-3 text-xs focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleExportTransfers('xlsx')}
                  disabled={filteredStockTransfers.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-40 whitespace-nowrap"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>XLSX</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportTransfers('csv')}
                  disabled={filteredStockTransfers.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>CSV</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">No. Mutasi &amp; Waktu (WIB)</th>
                    <th className="px-4 py-3 font-semibold">Rute &amp; Total Unit</th>
                    <th className="px-4 py-3 font-semibold">Rincian Barang &amp; Perubahan Stok</th>
                    <th className="px-4 py-3 font-semibold">Oleh Akun &amp; Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredStockTransfers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        {stockTransfers.length === 0
                          ? 'Belum ada riwayat mutasi barang dari Gudang ke Toko.'
                          : 'Tidak ada riwayat mutasi yang cocok dengan kata kunci pencarian.'}
                      </td>
                    </tr>
                  ) : (
                    filteredStockTransfers.map((tr) => {
                      const docTotalQty =
                        typeof tr.totalQty === 'number' && tr.totalQty > 0
                          ? tr.totalQty
                          : tr.items.reduce((s, it) => s + it.qty, 0);
                      return (
                        <tr key={tr.id} className="align-top hover:bg-slate-50/50">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-mono font-bold text-slate-900">
                              {tr.transferNumber}
                            </div>
                            <div className="text-[11px] font-medium text-slate-600">
                              Tanggal: {tr.transferDate}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                              {formatJakartaDateTime(tr.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-mono font-semibold text-[#0B5B43]">
                              {tr.fromLocation} → {tr.toLocation}
                            </div>
                            <span className="mt-1 inline-block rounded bg-emerald-100 px-2 py-0.5 font-mono text-[11px] font-bold text-[#0B5B43] tabular-nums">
                              {formatNumberId(docTotalQty)} unit
                            </span>
                          </td>
                          <td className="px-4 py-3 space-y-1.5">
                            {tr.items.map((it) => (
                              <div key={it.id}>
                                <div className="font-medium text-slate-800">
                                  {it.sku} — {it.itemName}{' '}
                                  <span className="font-mono font-bold text-[#0B5B43]">
                                    ({formatNumberId(it.qty)} unit)
                                  </span>
                                </div>
                                {typeof it.beforeGudang === 'number' &&
                                  typeof it.afterGudang === 'number' &&
                                  typeof it.beforeToko === 'number' &&
                                  typeof it.afterToko === 'number' && (
                                    <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                      Gudang: {formatNumberId(it.beforeGudang)} →{' '}
                                      {formatNumberId(it.afterGudang)} · Toko:{' '}
                                      {formatNumberId(it.beforeToko)} →{' '}
                                      {formatNumberId(it.afterToko)}
                                    </div>
                                  )}
                              </div>
                            ))}
                          </td>
                          <td className="px-4 py-3 text-slate-700">
                            <div className="font-semibold text-slate-900">
                              {tr.createdBy}
                              {tr.createdByRole ? (
                                <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                                  {tr.createdByRole}
                                </span>
                              ) : null}
                            </div>
                            {tr.createdByUsername && (
                              <div className="font-mono text-[10px] text-slate-500">
                                @{tr.createdByUsername}
                              </div>
                            )}
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              Catatan: {tr.notes || '-'}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
            </>
          ) : (
            <>
              {/* Ringkasan Penyesuaian Stok (Stok Opname) */}
              <div className="grid gap-4 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">Dokumen Stok Opname</span>
                  <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                    {formatNumberId(opnameStats.totalDocs)} Dokumen
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Audit penyesuaian stok fisik Gudang &amp; Toko
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">Total Stok Lebih (+)</span>
                  <div className="mt-2 font-mono text-xl font-bold text-emerald-700 tabular-nums">
                    +{formatNumberId(opnameStats.totalPlusUnits)} Unit
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Masuk ke Pendapatan Penyesuaian (4109)
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">Total Stok Minus (−)</span>
                  <div className="mt-2 font-mono text-xl font-bold text-rose-700 tabular-nums">
                    -{formatNumberId(opnameStats.totalMinusUnits)} Unit
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Masuk ke Beban Selisih Opname (5102)
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-semibold text-slate-500">Dampak Bersih Nilai HPP</span>
                  <div
                    className={`mt-2 font-mono text-xl font-bold tabular-nums ${
                      opnameStats.netValueDelta >= 0 ? 'text-[#0B5B43]' : 'text-rose-700'
                    }`}
                  >
                    {opnameStats.netValueDelta >= 0 ? '+' : ''}
                    {formatRupiah(opnameStats.netValueDelta)}
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    Terintegrasi ke Laba/Rugi &amp; Neraca
                  </span>
                </div>
              </div>

              {/* Form Stok Opname */}
              <form
                onSubmit={handleSubmitOpname}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Formulir Penyesuaian Stok (Stok Opname)
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Pilih lokasi stok (<strong>Toko</strong> atau <strong>Gudang</strong>), masukkan jumlah{' '}
                      <strong>Stok Fisik Aktual</strong>, lalu simpan untuk menyelaraskan stok, Jurnal GL, dan laporan keuangan.
                    </p>
                  </div>
                  {physicalProducts.length > 0 && canCreatePurchase && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleLoadAllPhysicalForOpname}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <span>Muat Semua Barang Fisik ({physicalProducts.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleAddOpnameLine}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#0B5B43] px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-50"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Tambah Baris Opname</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-3 text-xs">
                  <div>
                    <label htmlFor="opn-date" className="block font-semibold text-slate-700">
                      Tanggal Stok Opname *
                    </label>
                    <input
                      id="opn-date"
                      type="date"
                      required
                      value={opnameDate}
                      onChange={(e) => setOpnameDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="opn-location" className="block font-semibold text-[#0B5B43]">
                      Lokasi Stok yang Diopname *
                    </label>
                    <select
                      id="opn-location"
                      value={opnameLocation}
                      onChange={(e) => handleChangeOpnameLocation(e.target.value as StockLocation)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 text-xs font-bold text-[#0B5B43] focus:border-[#0B5B43] focus:outline-none"
                    >
                      <option value="TOKO">Stok TOKO (Etalase Kasir POS)</option>
                      <option value="GUDANG">Stok GUDANG (Penyimpanan Utama)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="opn-notes" className="block font-semibold text-slate-700">
                      Catatan Umum Opname
                    </label>
                    <input
                      id="opn-notes"
                      type="text"
                      value={opnameNotes}
                      onChange={(e) => setOpnameNotes(e.target.value)}
                      placeholder="Misal: Opname rutin akhir bulan"
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                </div>

                {physicalProducts.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
                    Belum ada SKU barang fisik aktif pada Master Data.
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <tr>
                            <th className="min-w-[230px] px-3 py-3 font-semibold">SKU Barang Fisik</th>
                            <th className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                              Stok Sistem ({opnameLocation})
                            </th>
                            <th className="w-32 px-3 py-3 font-semibold text-right whitespace-nowrap">
                              Stok Fisik Aktual
                            </th>
                            <th className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                              Selisih &amp; Status
                            </th>
                            <th className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                              Nilai Selisih (HPP)
                            </th>
                            <th className="min-w-[170px] px-3 py-3 font-semibold">Alasan Baris</th>
                            <th className="w-14 px-3 py-3 text-center font-semibold">Hapus</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {opnameLines.map((row, idx) => {
                            const prod = productLookup.get(row.productId);
                            const stocks = prod
                              ? resolveProductStocks(prod)
                              : { stockGudang: 0, stockToko: 0 };
                            const sysQty =
                              opnameLocation === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
                            const parsedActual = row.actualQty === '' ? NaN : Number(row.actualQty);
                            const hasValidActual = Number.isFinite(parsedActual) && parsedActual >= 0;
                            const diff = hasValidActual
                              ? Math.round((parsedActual - sysQty) * 1000) / 1000
                              : 0;
                            const valueDelta = hasValidActual
                              ? Math.round(diff * (prod?.purchasePrice ?? 0) * 100) / 100
                              : 0;

                            return (
                              <tr key={row.rowKey} className="align-middle hover:bg-slate-50/50">
                                <td className="px-3 py-2.5">
                                  <select
                                    aria-label={`Pilih SKU opname baris ${idx + 1}`}
                                    value={row.productId}
                                    onChange={(e) => {
                                      const nextProd = productLookup.get(e.target.value);
                                      const nextStocks = nextProd
                                        ? resolveProductStocks(nextProd)
                                        : { stockGudang: 0, stockToko: 0 };
                                      const nextSys =
                                        opnameLocation === 'GUDANG'
                                          ? nextStocks.stockGudang
                                          : nextStocks.stockToko;
                                      setOpnameLines((prev) =>
                                        prev.map((l) =>
                                          l.rowKey === row.rowKey
                                            ? {
                                                ...l,
                                                productId: e.target.value,
                                                actualQty: String(nextSys),
                                              }
                                            : l
                                        )
                                      );
                                    }}
                                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium focus:border-[#0B5B43] focus:outline-none"
                                  >
                                    {physicalProducts.map((p) => {
                                      const st = resolveProductStocks(p);
                                      const locQty =
                                        opnameLocation === 'GUDANG' ? st.stockGudang : st.stockToko;
                                      return (
                                        <option key={p.id} value={p.id}>
                                          {p.sku} — {p.name} ({opnameLocation}: {locQty})
                                        </option>
                                      );
                                    })}
                                  </select>
                                  {prod && (
                                    <div className="mt-1 text-[11px] text-slate-500">
                                      Harga Pokok (HPP): {formatRupiah(prod.purchasePrice)} ·{' '}
                                      {prod.unitName}
                                    </div>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                                  {formatNumberId(sysQty)} {prod?.unitName ?? ''}
                                </td>

                                <td className="px-3 py-2.5">
                                  <input
                                    aria-label={`Stok fisik aktual baris ${idx + 1}`}
                                    type="number"
                                    min={0}
                                    step="any"
                                    value={row.actualQty}
                                    onChange={(e) =>
                                      setOpnameLines((prev) =>
                                        prev.map((l) =>
                                          l.rowKey === row.rowKey
                                            ? { ...l, actualQty: e.target.value }
                                            : l
                                        )
                                      )
                                    }
                                    className={`h-9 w-28 rounded-lg border px-2.5 text-right font-mono tabular-nums focus:outline-none ${
                                      !hasValidActual
                                        ? 'border-rose-400 bg-rose-50 text-rose-800'
                                        : diff < 0
                                        ? 'border-rose-300 bg-rose-50/40 text-rose-900 focus:border-rose-500'
                                        : diff > 0
                                        ? 'border-emerald-300 bg-emerald-50/40 text-[#0B5B43] focus:border-[#0B5B43]'
                                        : 'border-slate-200 focus:border-[#0B5B43]'
                                    }`}
                                  />
                                </td>

                                <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                  {!hasValidActual ? (
                                    <span className="font-semibold text-rose-700">Tidak valid</span>
                                  ) : diff === 0 ? (
                                    <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
                                      0 (Sesuai)
                                    </span>
                                  ) : diff > 0 ? (
                                    <span className="rounded bg-emerald-100 px-2 py-0.5 font-mono text-[11px] font-bold text-[#0B5B43] tabular-nums">
                                      +{formatNumberId(diff)} Stok Lebih
                                    </span>
                                  ) : (
                                    <span className="rounded bg-rose-100 px-2 py-0.5 font-mono text-[11px] font-bold text-rose-700 tabular-nums">
                                      {formatNumberId(diff)} Stok Minus
                                    </span>
                                  )}
                                </td>

                                <td
                                  className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                    valueDelta > 0
                                      ? 'text-[#0B5B43]'
                                      : valueDelta < 0
                                      ? 'text-rose-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {valueDelta > 0 ? '+' : ''}
                                  {formatRupiah(valueDelta)}
                                </td>

                                <td className="px-3 py-2.5">
                                  <input
                                    aria-label={`Alasan opname baris ${idx + 1}`}
                                    type="text"
                                    value={row.reason}
                                    onChange={(e) =>
                                      setOpnameLines((prev) =>
                                        prev.map((l) =>
                                          l.rowKey === row.rowKey
                                            ? { ...l, reason: e.target.value }
                                            : l
                                        )
                                      )
                                    }
                                    placeholder="Misal: Rusak / Hilang / Bonus supplier"
                                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs focus:border-[#0B5B43] focus:outline-none"
                                  />
                                </td>

                                <td className="px-3 py-2.5 text-center">
                                  <button
                                    type="button"
                                    aria-label={`Hapus baris opname ${idx + 1}`}
                                    disabled={opnameLines.length <= 1}
                                    onClick={() =>
                                      setOpnameLines((prev) =>
                                        prev.length > 1
                                          ? prev.filter((l) => l.rowKey !== row.rowKey)
                                          : prev
                                      )
                                    }
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {!opnameValidationPreview.ok && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                        {opnameValidationPreview.message}
                      </div>
                    )}

                    {/* Pratinjau Dampak GL & Submit */}
                    <div className="grid gap-4 lg:grid-cols-12">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs space-y-2 lg:col-span-6">
                        <div className="font-bold text-slate-900">
                          Ringkasan Penyesuaian Stok Opname ({opnameLocation})
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">Item Diubah (Selisih ≠ 0)</span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            {opnameValidationPreview.ok
                              ? `${opnameValidationPreview.items.filter((i) => i.diffQty !== 0).length} SKU`
                              : '0 SKU'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">Stok Lebih (Bertambah)</span>
                          <span className="font-mono font-bold text-[#0B5B43] tabular-nums">
                            +
                            {formatNumberId(
                              opnameValidationPreview.ok ? opnameValidationPreview.totalPlusQty : 0
                            )}{' '}
                            unit (
                            {formatRupiah(
                              opnameValidationPreview.ok ? opnameValidationPreview.totalGainValue : 0
                            )}
                            )
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">Stok Minus (Berkurang)</span>
                          <span className="font-mono font-bold text-rose-700 tabular-nums">
                            -
                            {formatNumberId(
                              opnameValidationPreview.ok ? opnameValidationPreview.totalMinusQty : 0
                            )}{' '}
                            unit (
                            {formatRupiah(
                              opnameValidationPreview.ok ? opnameValidationPreview.totalLossValue : 0
                            )}
                            )
                          </span>
                        </div>
                        <div className="border-t border-slate-200 pt-2 text-[11px] text-slate-500">
                          Pelaksana:{' '}
                          <strong className="text-slate-800">
                            {user.fullName} ({user.username} · {user.role})
                          </strong>
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-xs space-y-2 lg:col-span-6">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">
                            Pratinjau Jurnal Akuntansi (GL Otomatis)
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              opnameJournalPreview.isBalanced
                                ? 'bg-emerald-100 text-[#0B5B43]'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {opnameJournalPreview.lines.length > 0
                              ? opnameJournalPreview.isBalanced
                                ? 'Seimbang (D = K)'
                                : 'Belum Seimbang'
                              : 'Menunggu Selisih'}
                          </span>
                        </div>
                        {opnameJournalPreview.lines.length === 0 ? (
                          <p className="text-slate-500">
                            Ubah angka Stok Fisik Aktual pada minimal 1 barang untuk melihat jurnal penyesuaian persediaan &amp; Laba/Rugi.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {opnameJournalPreview.lines.map((jl) => (
                              <div
                                key={jl.id}
                                className="flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px]"
                              >
                                <span className="font-medium text-slate-800">
                                  {jl.accountCode} · {jl.accountName}
                                </span>
                                <span
                                  className={`font-mono font-bold tabular-nums ${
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
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={
                          submitting ||
                          !canCreatePurchase ||
                          !opnameValidationPreview.ok ||
                          !opnameJournalPreview.isBalanced
                        }
                        className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                      >
                        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {submitting ? 'Menyimpan Stok Opname...' : 'Simpan Penyesuaian Stok Opname'}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </form>

              {/* Riwayat Penyesuaian Stok / Stok Opname */}
              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Riwayat Stok Opname &amp; Penyesuaian Stok ({filteredStockAdjustments.length})
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Mencatat stok sistem vs stok fisik aktual, selisih lebih/minus, dampak nilai HPP, dan akun pelaksana.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={opnameHistoryQuery}
                        onChange={(e) => setOpnameHistoryQuery(e.target.value)}
                        placeholder="Cari No. Opname, SKU, barang, akun..."
                        aria-label="Cari riwayat stok opname"
                        className="h-9 w-56 rounded-lg border border-slate-200 pl-8 pr-3 text-xs focus:border-[#0B5B43] focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleExportOpname('xlsx')}
                      disabled={filteredStockAdjustments.length === 0}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-40 whitespace-nowrap"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>XLSX</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportOpname('csv')}
                      disabled={filteredStockAdjustments.length === 0}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>CSV</span>
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-semibold">No. Opname &amp; Waktu (WIB)</th>
                        <th className="px-4 py-3 font-semibold">Lokasi &amp; Dampak</th>
                        <th className="px-4 py-3 font-semibold">Rincian Penyesuaian SKU</th>
                        <th className="px-4 py-3 font-semibold">Oleh Akun &amp; Catatan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredStockAdjustments.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                            {stockAdjustments.length === 0
                              ? 'Belum ada riwayat penyesuaian stok opname.'
                              : 'Tidak ada riwayat stok opname yang cocok dengan pencarian.'}
                          </td>
                        </tr>
                      ) : (
                        filteredStockAdjustments.map((adj) => (
                          <tr key={adj.id} className="align-top hover:bg-slate-50/50">
                            <td className="px-4 py-3 whitespace-nowrap">
                              <div className="font-mono font-bold text-slate-900">
                                {adj.adjustmentNumber}
                              </div>
                              <div className="text-[11px] font-medium text-slate-600">
                                Tanggal: {adj.adjustmentDate}
                              </div>
                              <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                {formatJakartaDateTime(adj.createdAt)}
                              </div>
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap space-y-1">
                              <div className="font-mono font-bold text-[#0B5B43]">
                                Lokasi: {adj.location}
                              </div>
                              <div className="flex flex-wrap gap-1 font-mono text-[11px] tabular-nums">
                                {adj.totalPlusQty > 0 && (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-bold text-[#0B5B43]">
                                    +{formatNumberId(adj.totalPlusQty)} Lebih
                                  </span>
                                )}
                                {adj.totalMinusQty > 0 && (
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-700">
                                    -{formatNumberId(adj.totalMinusQty)} Minus
                                  </span>
                                )}
                              </div>
                              <div
                                className={`font-mono text-[11px] font-bold tabular-nums ${
                                  adj.netValueDelta >= 0 ? 'text-[#0B5B43]' : 'text-rose-700'
                                }`}
                              >
                                {adj.netValueDelta >= 0 ? '+' : ''}
                                {formatRupiah(adj.netValueDelta)}
                              </div>
                            </td>
                            <td className="px-4 py-3 space-y-1.5">
                              {adj.items.map((it) => (
                                <div key={it.id}>
                                  <div className="font-medium text-slate-800">
                                    {it.sku} — {it.itemName}{' '}
                                    <span
                                      className={`font-mono font-bold ${
                                        it.diffQty > 0 ? 'text-[#0B5B43]' : 'text-rose-700'
                                      }`}
                                    >
                                      ({it.diffQty > 0 ? `+${formatNumberId(it.diffQty)}` : formatNumberId(it.diffQty)})
                                    </span>
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                    Sistem: {formatNumberId(it.systemQty)} → Fisik:{' '}
                                    {formatNumberId(it.actualQty)} · Nilai:{' '}
                                    {it.valueDelta >= 0 ? '+' : ''}
                                    {formatRupiah(it.valueDelta)}
                                    {it.reason ? ` · Alasan: ${it.reason}` : ''}
                                  </div>
                                </div>
                              ))}
                            </td>
                            <td className="px-4 py-3 text-slate-700">
                              <div className="font-semibold text-slate-900">
                                {adj.createdBy}
                                {adj.createdByRole ? (
                                  <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                                    {adj.createdByRole}
                                  </span>
                                ) : null}
                              </div>
                              {adj.createdByUsername && (
                                <div className="font-mono text-[10px] text-slate-500">
                                  @{adj.createdByUsername}
                                </div>
                              )}
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                Catatan: {adj.notes || '-'}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {tab === 'deposit' && (
        <div className="space-y-6">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setDepositMode('topup');
                setSearchParams({ tab: 'deposit', mode: 'topup' }, { replace: true });
                setFeedback(null);
              }}
              className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
                depositMode === 'topup'
                  ? 'bg-white text-[#0B5B43] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Beli / Top Up dari KAS ({depositTopups.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setDepositMode('transfer');
                setSearchParams({ tab: 'deposit', mode: 'transfer' }, { replace: true });
                setFeedback(null);
              }}
              className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
                depositMode === 'transfer'
                  ? 'bg-white text-[#0B5B43] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Transfer Antar Saldo Digital ({depositTransfers.length})
            </button>
          </div>

          {depositMode === 'topup' ? (
            <>
              <section className="grid gap-6 lg:grid-cols-12">
                <form
                  onSubmit={handleTopupSubmit}
                  className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 lg:col-span-7"
                >
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Formulir Pembelian / Top Up Saldo Digital
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Pembelian kategori Saldo Digital hanya menambah saldo Akun Deposit (tanpa stok barang), dan biaya admin bank otomatis dicatat ke pembukuan.
                    </p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 text-xs">
                    <div>
                      <label htmlFor="dep-target" className="block font-semibold text-slate-700">
                        Akun Deposit Tujuan ({depositAccounts.length})
                      </label>
                      <select
                        id="dep-target"
                        value={depositAccountId}
                        onChange={(e) => setDepositAccountId(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                      >
                        {depositAccounts.length === 0 ? (
                          <option value="">Belum ada akun deposit di Master Data</option>
                        ) : (
                          depositAccounts.map((dep) => (
                            <option key={dep.id} value={dep.id}>
                              {formatDepositDropdownLabel(dep, depositAccounts)} ({formatRupiah(dep.balance)})
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="dep-kas" className="block font-semibold text-slate-700">
                        Rekening KAS Sumber ({cashAccounts.length})
                      </label>
                      <select
                        id="dep-kas"
                        value={topupCashId}
                        onChange={(e) => setTopupCashId(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                      >
                        {cashAccounts.length === 0 ? (
                          <option value="">Belum ada rekening KAS di Master Data</option>
                        ) : (
                          cashAccounts.map((kas) => (
                            <option key={kas.id} value={kas.id}>
                              {kas.name}
                              {showCashBalances ? ` (${formatRupiah(kas.balance)})` : ''}
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="dep-nominal" className="block font-semibold text-slate-700">
                        Nominal Saldo Dibeli (Pokok, Rp)
                      </label>
                      <input
                        id="dep-nominal"
                        type="number"
                        min={0}
                        value={nominalDeposit}
                        onChange={(e) => setNominalDeposit(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label htmlFor="dep-admin" className="block font-semibold text-slate-700">
                        Biaya Admin Bank / Provider (Terpisah, Rp)
                      </label>
                      <input
                        id="dep-admin"
                        type="number"
                        min={0}
                        value={biayaBank}
                        onChange={(e) => setBiayaBank(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label htmlFor="dep-notes" className="block font-semibold text-slate-700">
                        Catatan Pembelian Saldo (Opsional)
                      </label>
                      <input
                        id="dep-notes"
                        type="text"
                        value={topupNotes}
                        onChange={(e) => setTopupNotes(e.target.value)}
                        placeholder="Nomor tiket / keterangan transfer top up"
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={
                        submitting || depositAccounts.length === 0 || cashAccounts.length === 0
                      }
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>{submitting ? 'Memproses...' : 'Simpan Pembelian Saldo Digital'}</span>
                    </button>
                  </div>
                </form>

                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3 lg:col-span-5">
                  <h3 className="text-sm font-bold text-slate-900">
                    Pratinjau Dampak Saldo &amp; Pembukuan (GL)
                  </h3>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Penambahan Saldo Deposit</span>
                      <span className="font-mono font-bold text-[#0B5B43] tabular-nums">
                        +{formatRupiah(nominalNum)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Beban Admin Bank (6105)</span>
                      <span className="font-mono font-semibold text-amber-700 tabular-nums">
                        {formatRupiah(adminNum)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-slate-200 pt-2">
                      <span className="font-semibold text-slate-900">Total Penurunan Rekening KAS</span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums">
                        -{formatRupiah(totalKasKeluar)}
                      </span>
                    </div>
                  </div>

                  {topupJournalPreview.lines.length > 0 && (
                    <div className="space-y-1.5 border-t border-slate-100 pt-2 text-[11px]">
                      <div className="font-semibold text-slate-700">Jurnal Pembukuan Otomatis:</div>
                      {topupJournalPreview.lines.map((jl) => (
                        <div
                          key={jl.id}
                          className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1"
                        >
                          <span className="text-slate-700">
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

                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Saldo deposit hanya bertambah sebesar nominal pokok dan biaya admin bank dicatat terpisah ke Beban Admin Bank &amp; Laba/Rugi.
                  </p>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 p-5">
                  <h2 className="text-base font-bold text-slate-900">
                    Riwayat Top Up Saldo Deposit ({depositTopups.length})
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-semibold">No. Referensi</th>
                        <th className="px-4 py-3 font-semibold">Akun Deposit</th>
                        <th className="px-4 py-3 font-semibold">Rekening KAS</th>
                        <th className="px-4 py-3 font-semibold text-right">Nominal Pokok</th>
                        <th className="px-4 py-3 font-semibold text-right">Biaya Admin</th>
                        <th className="px-4 py-3 font-semibold text-right">Total KAS Keluar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {depositTopups.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                            Belum ada transaksi top up saldo deposit.
                          </td>
                        </tr>
                      ) : (
                        depositTopups.map((tp) => (
                          <tr key={tp.id}>
                            <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                              {tp.topupNumber}
                              <div className="text-[11px] font-normal text-slate-400">
                                {formatJakartaDateTime(tp.createdAt)}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-slate-800">{tp.depositAccountName}</td>
                            <td className="px-4 py-2.5 text-slate-700">{tp.cashAccountName}</td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                              {formatRupiah(tp.nominal)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums">
                              {formatRupiah(tp.adminFee)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {formatRupiah(tp.totalKasOut)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="grid gap-6 lg:grid-cols-12">
                <form
                  onSubmit={handleDepositTransferSubmit}
                  className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 lg:col-span-7"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">
                        {editingDepTransferId
                          ? 'Edit Transfer Antar Saldo Digital'
                          : 'Transfer Antar Saldo Digital'}
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {editingDepTransferId
                          ? 'Mengedit transfer akan menyesuaikan ulang saldo akun digital sumber, tujuan, dan Jurnal GL secara otomatis.'
                          : 'Pindahkan saldo antar akun digital (misal isi saldo Shopeepay dari Seabank (25), DANA, OVO, atau server pulsa lain). Tidak memengaruhi saldo KAS tunai/bank kecuali biaya admin transfer masuk ke Laba/Rugi.'}
                      </p>
                    </div>
                    {editingDepTransferId && (
                      <button
                        type="button"
                        onClick={resetDepTransferForm}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Batal Edit</span>
                      </button>
                    )}
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 text-xs">
                    <div>
                      <label htmlFor="dtrf-from" className="block font-semibold text-slate-700">
                        Akun Saldo Sumber ({depositAccounts.length})
                      </label>
                      <select
                        id="dtrf-from"
                        value={fromDepId}
                        onChange={(e) => setFromDepId(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                      >
                        {depositAccounts.length === 0 ? (
                          <option value="">Belum ada akun deposit di Master Data</option>
                        ) : (
                          depositAccounts.map((dep) => (
                            <option key={dep.id} value={dep.id}>
                              {formatDepositDropdownLabel(dep, depositAccounts)} ({formatRupiah(dep.balance)})
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="dtrf-to" className="block font-semibold text-slate-700">
                        Akun Saldo Tujuan ({depositAccounts.length})
                      </label>
                      <select
                        id="dtrf-to"
                        value={toDepId}
                        onChange={(e) => setToDepId(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                      >
                        {depositAccounts.length === 0 ? (
                          <option value="">Belum ada akun deposit di Master Data</option>
                        ) : (
                          depositAccounts.map((dep) => (
                            <option key={dep.id} value={dep.id}>
                              {formatDepositDropdownLabel(dep, depositAccounts)} ({formatRupiah(dep.balance)})
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="dtrf-amt" className="block font-semibold text-slate-700">
                        Nominal Transfer Masuk Tujuan (Rp)
                      </label>
                      <input
                        id="dtrf-amt"
                        type="number"
                        min={1}
                        value={depTransferAmount}
                        onChange={(e) => setDepTransferAmount(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label htmlFor="dtrf-admin" className="block font-semibold text-slate-700">
                        Biaya Admin Transfer (Opsional, Rp)
                      </label>
                      <input
                        id="dtrf-admin"
                        type="number"
                        min={0}
                        value={depTransferAdminFee}
                        onChange={(e) => setDepTransferAdminFee(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label htmlFor="dtrf-date" className="block font-semibold text-slate-700">
                        Tanggal Transfer
                      </label>
                      <input
                        id="dtrf-date"
                        type="date"
                        value={depTransferDate}
                        onChange={(e) => setDepTransferDate(e.target.value)}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                      />
                    </div>

                    <div>
                      <label htmlFor="dtrf-notes" className="block font-semibold text-slate-700">
                        Catatan Transfer (Opsional)
                      </label>
                      <input
                        id="dtrf-notes"
                        type="text"
                        value={depTransferNotes}
                        onChange={(e) => setDepTransferNotes(e.target.value)}
                        placeholder="Misal: Isi saldo Shopeepay dari Seabank 25"
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                      />
                    </div>
                  </div>

                  {depositAccounts.length >= 2 && fromDepId === toDepId && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      Pilih akun sumber dan tujuan yang berbeda agar saldo dapat dipindahkan.
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <button
                      type="submit"
                      disabled={
                        submitting ||
                        depositAccounts.length < 2 ||
                        fromDepId === toDepId ||
                        depTransferAmtNum <= 0
                      }
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {submitting
                          ? 'Memproses...'
                          : editingDepTransferId
                            ? 'Simpan Perubahan Transfer'
                            : 'Simpan Transfer Antar Saldo Digital'}
                      </span>
                    </button>
                    {editingDepTransferId && (
                      <button
                        type="button"
                        onClick={resetDepTransferForm}
                        className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Batal Edit</span>
                      </button>
                    )}
                  </div>
                </form>

                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3 lg:col-span-5">
                  <h3 className="text-sm font-bold text-slate-900">
                    Pratinjau Dampak Saldo &amp; Pembukuan (GL)
                  </h3>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-600">
                        Sumber ({selectedFromDep ? resolveDepositBalanceName(selectedFromDep) : '-'})
                      </span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums">
                        {selectedFromDep ? formatRupiah(selectedFromDep.balance) : 'Rp 0'} →{' '}
                        {selectedFromDep
                          ? formatRupiah(selectedFromDep.balance - depTransferTotalOut)
                          : 'Rp 0'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-600">
                        Tujuan ({selectedToDep ? resolveDepositBalanceName(selectedToDep) : '-'})
                      </span>
                      <span className="font-mono font-bold text-[#0B5B43] tabular-nums">
                        {selectedToDep ? formatRupiah(selectedToDep.balance) : 'Rp 0'} →{' '}
                        {selectedToDep
                          ? formatRupiah(selectedToDep.balance + depTransferAmtNum)
                          : 'Rp 0'}
                      </span>
                    </div>
                    {depTransferAdminNum > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-600">Beban Admin Transfer (6105)</span>
                        <span className="font-mono font-semibold text-amber-700 tabular-nums">
                          {formatRupiah(depTransferAdminNum)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-slate-200 pt-2">
                      <span className="font-semibold text-slate-900">Total Keluar Sumber</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatRupiah(depTransferTotalOut)}
                      </span>
                    </div>
                  </div>

                  {depTransferAmtNum > 0 && depTransferJournalPreview.lines.length > 0 && (
                    <div className="space-y-1.5 border-t border-slate-100 pt-2 text-[11px]">
                      <div className="font-semibold text-slate-700">Jurnal Pembukuan Otomatis:</div>
                      {depTransferJournalPreview.lines.map((jl) => (
                        <div
                          key={jl.id}
                          className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1"
                        >
                          <span className="text-slate-700">
                            {jl.accountCode} · {jl.accountName}
                          </span>
                          <span
                            className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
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
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 p-5">
                  <h2 className="text-base font-bold text-slate-900">
                    Riwayat Transfer Antar Saldo Digital ({depositTransfers.length})
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-semibold">No. Referensi &amp; Tanggal</th>
                        <th className="px-4 py-3 font-semibold">Akun Sumber</th>
                        <th className="px-4 py-3 font-semibold">Akun Tujuan</th>
                        <th className="px-4 py-3 font-semibold text-right">Masuk Tujuan</th>
                        <th className="px-4 py-3 font-semibold text-right">Biaya Admin</th>
                        <th className="px-4 py-3 font-semibold text-right">Total Keluar Sumber</th>
                        <th className="px-4 py-3 font-semibold">Catatan</th>
                        <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {depositTransfers.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                            Belum ada transaksi transfer antar saldo digital.
                          </td>
                        </tr>
                      ) : (
                        depositTransfers.map((trf) => (
                          <tr key={trf.id}>
                            <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {trf.transferNumber}
                              <div className="text-[11px] font-normal text-slate-400">
                                {trf.transferDate} · {formatJakartaDateTime(trf.createdAt)}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-slate-800">{trf.fromDepositAccountName}</td>
                            <td className="px-4 py-2.5 font-medium text-[#0B5B43]">
                              {trf.toDepositAccountName}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                              +{formatRupiah(trf.amount)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums whitespace-nowrap">
                              {formatRupiah(trf.adminFee)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                              -{formatRupiah(trf.totalFromOut)}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600">{trf.notes || '-'}</td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              {confirmDeleteDepTransferId === trf.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteDepTransfer(trf.id)}
                                    disabled={submitting}
                                    className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                                  >
                                    Ya, Hapus
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteDepTransferId(null)}
                                    className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditDepTransfer(trf)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                  >
                                    <Pencil className="h-3 w-3" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteDepTransferId(trf.id)}
                                    className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                                  >
                                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    <span>Hapus</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}
