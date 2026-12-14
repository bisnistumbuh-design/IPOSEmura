import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Minus,
  Plus,
  Printer,
  Search,
  Tag,
  Ticket,
  Trash2,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import { CUSTOMER_LEVEL_LABELS } from '../data/demoData';
import type {
  CartItem,
  ProductItem,
  ProductType,
  SalesTransactionRecord,
} from '../types/emura';
import { describePaymentSummary } from '../utils/cashierReport';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import {
  calculateCartSummary,
  calculateSplitPayment,
  findExactBarcodeOrSkuMatch,
  formatPromoTermsSummary,
  getCartLinePurchasePrice,
  getJakartaDateParts,
  normalizePromoCode,
  resolveCustomerDiscount,
  resolvePromoCodeDiscount,
  roundCurrency,
  searchPosProductsPaged,
} from '../utils/posCalculator';
import {
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
  resolveProductStocks,
  sortTunaiCashAccounts,
} from '../utils/purchaseAndAccounting';
import {
  canAssignCashierInPos,
  canBackdatePosSale,
  canDeletePosTransactions,
  canManageCustomersAndDiscounts,
  canPerformAction,
} from '../utils/rbac';

const VIRTUAL_UMUM_ID = '__UMUM__';
const DIRECT_DEPOSIT_PRODUCT_ID = '__DIRECT_DEPOSIT__';
const POS_SEARCH_PAGE_SIZE = 15;

const NO_SPINNER_CLS =
  '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none';

type SimplePayMode = 'TUNAI' | 'QRIS' | 'TRANSFER' | 'CAMPUR' | 'PIUTANG';

interface PosTableRow {
  rowId: string;
  mode: ProductType;
  searchText: string;
  selectedProductId: string | null;
  qty: number;
  depositAccountId: string;
  customItemName: string;
  purchasePriceInput: string;
  sellingPriceInput: string;
}

interface RowSearchPageState {
  query: string;
  items: ProductItem[];
  totalMatched: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeRowId(): string {
  return `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function createEmptyPosRow(mode: ProductType = 'FISIK', defaultDepositId = ''): PosTableRow {
  return {
    rowId: makeRowId(),
    mode,
    searchText: '',
    selectedProductId: null,
    qty: 1,
    depositAccountId: mode === 'SALDO_DIGITAL' ? defaultDepositId : '',
    customItemName: '',
    purchasePriceInput: '',
    sellingPriceInput: '',
  };
}

export function PosPage() {
  const { user } = useAuth();
  const {
    appUsers,
    products,
    depositAccounts,
    customers,
    discountRules,
    discountCodes,
    cashAccounts,
    rewardRedemptions,
    currentUserOverride,
    canAccessModule,
    searchPosProducts,
    lookupPosProductByExactCode,
    submitPosSale,
  } = useEmuraData();

  const [rows, setRows] = useState<PosTableRow[]>(() => [createEmptyPosRow('FISIK')]);
  const [highlightIdxByRow, setHighlightIdxByRow] = useState<Record<string, number>>({});
  const [searchStateByRow, setSearchStateByRow] = useState<Record<string, RowSearchPageState>>({});
  const [resolvedProductCache, setResolvedProductCache] = useState<Record<string, ProductItem>>({});
  const [pendingFocusRowId, setPendingFocusRowId] = useState<string | null>(null);
  const searchInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const searchSeqRef = useRef<Record<string, number>>({});
  const searchStateRef = useRef<Record<string, RowSearchPageState>>({});
  searchStateRef.current = searchStateByRow;

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>(VIRTUAL_UMUM_ID);
  const [selectedVoucherId, setSelectedVoucherId] = useState<string>('');
  const [promoCodeInput, setPromoCodeInput] = useState<string>('');
  const [appliedPromoCode, setAppliedPromoCode] = useState<string>('');

  const todayYmd = getJakartaDateParts().ymd;
  const allowBackdate = user ? canBackdatePosSale(user.role) : false;
  const allowAssignCashier = user ? canAssignCashierInPos(user.role) : false;

  const [selectedCashierId, setSelectedCashierId] = useState<string>(() => user?.id ?? '');

  useEffect(() => {
    if (user?.id && !selectedCashierId) {
      setSelectedCashierId(user.id);
    }
  }, [user?.id, selectedCashierId]);

  const cashierOptions = useMemo(() => {
    const map = new Map<string, { id: string; fullName: string; role: string; label: string }>();
    for (const acc of appUsers) {
      if (acc.role === 'GUDANG') continue;
      map.set(acc.id, {
        id: acc.id,
        fullName: acc.fullName,
        role: acc.role,
        label: `${acc.fullName} (${acc.role})`,
      });
    }
    if (user && !map.has(user.id)) {
      map.set(user.id, {
        id: user.id,
        fullName: user.fullName,
        role: user.role,
        label: `${user.fullName} (${user.role})`,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [appUsers, user]);

  const effectiveCashierName = useMemo(() => {
    if (!allowAssignCashier) return user?.fullName ?? '';
    const match = cashierOptions.find((c) => c.id === selectedCashierId);
    return match ? match.fullName : (user?.fullName ?? '');
  }, [allowAssignCashier, cashierOptions, selectedCashierId, user?.fullName]);

  const [entryDate, setEntryDate] = useState<string>(() => getJakartaDateParts().ymd);
  const effectiveEntryDate = allowBackdate ? entryDate : todayYmd;

  const [payMode, setPayMode] = useState<SimplePayMode>('TUNAI');
  const [cashTendered, setCashTendered] = useState('0');
  const [cashAccountId, setCashAccountId] = useState('');
  const [qrisAmount, setQrisAmount] = useState('0');
  const [qrisAccountId, setQrisAccountId] = useState('');
  const [transferAmount, setTransferAmount] = useState('0');
  const [transferAccountId, setTransferAccountId] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastReceipt, setLastReceipt] = useState<SalesTransactionRecord | null>(null);

  const activeProducts = useMemo(() => products.filter((p) => p.isActive), [products]);
  const productLookup = useMemo(() => {
    const map = new Map<string, ProductItem>();
    for (const p of Object.values(resolvedProductCache)) {
      if (p.isActive) map.set(p.id, p);
    }
    for (const p of activeProducts) {
      map.set(p.id, p);
    }
    return map;
  }, [activeProducts, resolvedProductCache]);

  const activeSearchTargets = useMemo(
    () =>
      rows
        .filter((r) => r.mode === 'FISIK' && !r.selectedProductId && r.searchText.trim().length > 0)
        .map((r) => ({ rowId: r.rowId, trimmed: r.searchText.trim() })),
    [rows]
  );

  const activeSearchKey = useMemo(
    () => activeSearchTargets.map((t) => `${t.rowId}::${t.trimmed}`).join('|'),
    [activeSearchTargets]
  );

  useEffect(() => {
    if (activeSearchTargets.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      for (const target of activeSearchTargets) {
        const { rowId, trimmed } = target;
        const existing = searchStateRef.current[rowId];
        if (existing && existing.query === trimmed && !existing.loading) {
          continue;
        }
        const nextSeq = (searchSeqRef.current[rowId] ?? 0) + 1;
        searchSeqRef.current[rowId] = nextSeq;

        setSearchStateByRow((prev) => {
          const cur = prev[rowId];
          const instant = searchPosProductsPaged(activeProducts, trimmed, {
            offset: 0,
            limit: POS_SEARCH_PAGE_SIZE,
          });
          return {
            ...prev,
            [rowId]: {
              query: trimmed,
              items: cur?.query === trimmed ? cur.items : instant.items,
              totalMatched: cur?.query === trimmed ? cur.totalMatched : instant.totalMatched,
              hasMore: cur?.query === trimmed ? cur.hasMore : instant.hasMore,
              loading: true,
              loadingMore: false,
            },
          };
        });

        void searchPosProducts({
          query: trimmed,
          offset: 0,
          limit: POS_SEARCH_PAGE_SIZE,
        }).then((res) => {
          if (cancelled || searchSeqRef.current[rowId] !== nextSeq) return;
          if (res.items.length > 0) {
            setResolvedProductCache((prev) => {
              const next = { ...prev };
              for (const item of res.items) next[item.id] = item;
              return next;
            });
          }
          setSearchStateByRow((prev) => ({
            ...prev,
            [rowId]: {
              query: trimmed,
              items: res.items,
              totalMatched: res.totalMatched,
              hasMore: res.hasMore,
              loading: false,
              loadingMore: false,
            },
          }));
        });
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeSearchKey, activeSearchTargets, activeProducts, searchPosProducts]);
  const activeDepositAccounts = useMemo(
    () => depositAccounts.filter((d) => d.isActive !== false),
    [depositAccounts]
  );
  const depositLookup = useMemo(
    () => new Map(depositAccounts.map((d) => [d.id, d])),
    [depositAccounts]
  );
  const tunaiDestinationAccounts = useMemo(
    () => sortTunaiCashAccounts(cashAccounts.filter((a) => a.isActive !== false)),
    [cashAccounts]
  );
  const qrisDestinationAccounts = useMemo(() => {
    const rank: Record<string, number> = { QRIS: 0, EWALLET: 1, BANK: 2 };
    return cashAccounts
      .filter(
        (a) =>
          a.isActive !== false &&
          (a.type === 'QRIS' || a.type === 'EWALLET' || a.type === 'BANK')
      )
      .sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9));
  }, [cashAccounts]);
  const bankOrEwalletAccounts = useMemo(() => {
    const rank: Record<string, number> = { BANK: 0, EWALLET: 1, QRIS: 2 };
    const preferred = cashAccounts.filter(
      (a) => a.isActive !== false && (a.type === 'BANK' || a.type === 'EWALLET')
    );
    const pool =
      preferred.length > 0
        ? preferred
        : cashAccounts.filter((a) => a.isActive !== false && a.type === 'QRIS');
    return [...pool].sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9));
  }, [cashAccounts]);

  useEffect(() => {
    if (!allowBackdate) {
      setEntryDate(todayYmd);
    }
  }, [allowBackdate, todayYmd]);

  useEffect(() => {
    if (!pendingFocusRowId) return;
    const target = searchInputRefs.current[pendingFocusRowId];
    if (target) {
      target.focus();
      setPendingFocusRowId(null);
    }
  }, [pendingFocusRowId, rows]);

  useEffect(() => {
    if (
      selectedCustomerId !== VIRTUAL_UMUM_ID &&
      !customers.some((c) => c.id === selectedCustomerId)
    ) {
      const umum = customers.find((c) => c.code === 'UMUM');
      setSelectedCustomerId(umum?.id ?? VIRTUAL_UMUM_ID);
    } else if (selectedCustomerId === VIRTUAL_UMUM_ID && customers.length > 0) {
      const umum = customers.find((c) => c.code === 'UMUM');
      if (umum) setSelectedCustomerId(umum.id);
    }
  }, [customers, selectedCustomerId]);

  useEffect(() => {
    if (!cashAccountId && tunaiDestinationAccounts.length > 0) {
      setCashAccountId(tunaiDestinationAccounts[0].id);
    } else if (
      cashAccountId &&
      !tunaiDestinationAccounts.some((a) => a.id === cashAccountId)
    ) {
      setCashAccountId(tunaiDestinationAccounts[0]?.id ?? '');
    }
  }, [tunaiDestinationAccounts, cashAccountId]);

  useEffect(() => {
    if (!qrisAccountId && qrisDestinationAccounts.length > 0) {
      setQrisAccountId(qrisDestinationAccounts[0].id);
    } else if (
      qrisAccountId &&
      !qrisDestinationAccounts.some((a) => a.id === qrisAccountId)
    ) {
      setQrisAccountId(qrisDestinationAccounts[0]?.id ?? '');
    }
  }, [qrisDestinationAccounts, qrisAccountId]);

  useEffect(() => {
    if (!transferAccountId && bankOrEwalletAccounts.length > 0) {
      setTransferAccountId(bankOrEwalletAccounts[0].id);
    } else if (
      transferAccountId &&
      !bankOrEwalletAccounts.some((a) => a.id === transferAccountId)
    ) {
      setTransferAccountId(bankOrEwalletAccounts[0]?.id ?? '');
    }
  }, [bankOrEwalletAccounts, transferAccountId]);

  useEffect(() => {
    const firstDepId = activeDepositAccounts[0]?.id ?? '';
    if (!firstDepId) return;
    setRows((prev) => {
      let changed = false;
      const next = prev.map((r) => {
        if (r.mode === 'SALDO_DIGITAL' && !r.depositAccountId) {
          changed = true;
          return { ...r, depositAccountId: firstDepId };
        }
        return r;
      });
      return changed ? next : prev;
    });
  }, [activeDepositAccounts]);

  const selectedCustomer = useMemo(() => {
    if (selectedCustomerId === VIRTUAL_UMUM_ID) return undefined;
    return customers.find((c) => c.id === selectedCustomerId);
  }, [customers, selectedCustomerId]);

  const availableVouchers = useMemo(() => {
    if (!selectedCustomer) return [];
    return rewardRedemptions.filter(
      (r) =>
        r.customerId === selectedCustomer.id &&
        r.rewardType === 'DISKON_TAGIHAN' &&
        !r.isUsed &&
        r.discountAmount > 0
    );
  }, [rewardRedemptions, selectedCustomer]);

  const selectedVoucher = useMemo(
    () => availableVouchers.find((v) => v.id === selectedVoucherId) ?? null,
    [availableVouchers, selectedVoucherId]
  );

  useEffect(() => {
    if (selectedVoucherId && !availableVouchers.some((v) => v.id === selectedVoucherId)) {
      setSelectedVoucherId('');
    }
  }, [availableVouchers, selectedVoucherId]);

  const resolvedCart = useMemo<CartItem[]>(() => {
    const items: CartItem[] = [];
    for (const row of rows) {
      if (row.mode === 'FISIK') {
        if (!row.selectedProductId) continue;
        const prod = productLookup.get(row.selectedProductId);
        if (!prod || row.qty <= 0) continue;
        items.push({
          lineId: row.rowId,
          product: prod,
          qty: row.qty,
          discountPerUnit: 0,
          depositAccountId: null,
          isDirectDeposit: false,
        });
      } else {
        const modal = roundCurrency(Math.max(0, Number(row.purchasePriceInput) || 0));
        const jual = roundCurrency(Math.max(0, Number(row.sellingPriceInput) || 0));
        if (modal <= 0 && jual <= 0) continue;
        const dep = row.depositAccountId ? depositLookup.get(row.depositAccountId) : undefined;
        const depLabel = dep ? resolveDepositBalanceName(dep) : '';
        const label =
          row.customItemName.trim() ||
          (depLabel ? `Penjualan Saldo ${depLabel}` : 'Penjualan Saldo Digital');
        const syntheticProduct: ProductItem = {
          id: DIRECT_DEPOSIT_PRODUCT_ID,
          sku: 'DEP-DIRECT',
          barcode: '',
          name: label,
          jenisProduk: 'Penjualan Deposit',
          productType: 'SALDO_DIGITAL',
          categoryCode: 'SLD',
          categoryName: 'Saldo Digital',
          depositAccountId: dep?.id ?? (row.depositAccountId || null),
          depositAccountName: depLabel,
          brandName: dep?.provider ?? '',
          unitName: 'TRX',
          supplierName: depLabel || '-',
          purchasePrice: modal,
          sellingPrice: jual,
          stockQty: 0,
          stockGudang: 0,
          stockToko: 0,
          minimumStock: 0,
          rackLocation: 'DEPOSIT',
          soldQty: 0,
          soldRevenue: 0,
          isActive: true,
        };
        items.push({
          lineId: row.rowId,
          product: syntheticProduct,
          qty: 1,
          discountPerUnit: 0,
          depositAccountId: dep?.id ?? (row.depositAccountId || null),
          isDirectDeposit: true,
          customItemName: label,
          customPurchasePrice: modal,
          customSellingPrice: jual,
        });
      }
    }
    return items;
  }, [rows, productLookup, depositLookup]);

  const cartSummary = useMemo(() => calculateCartSummary(resolvedCart), [resolvedCart]);

  const depositNeedByAccount = useMemo(() => {
    const totals = new Map<string, number>();
    for (const line of resolvedCart) {
      if (line.product.productType !== 'SALDO_DIGITAL') continue;
      const depId = line.depositAccountId || '';
      if (!depId) continue;
      const modal = getCartLinePurchasePrice(line) * line.qty;
      totals.set(depId, roundCurrency((totals.get(depId) ?? 0) + modal));
    }
    return totals;
  }, [resolvedCart]);

  const rowDepositPreview = useMemo(() => {
    const running = new Map<string, number>(
      activeDepositAccounts.map((d) => [d.id, d.balance])
    );
    const result = new Map<
      string,
      { opening: number; closing: number; modal: number; jual: number; profit: number }
    >();
    for (const row of rows) {
      if (row.mode !== 'SALDO_DIGITAL') continue;
      const modal = roundCurrency(Math.max(0, Number(row.purchasePriceInput) || 0));
      const jual = roundCurrency(Math.max(0, Number(row.sellingPriceInput) || 0));
      const profit = roundCurrency(jual - modal);
      const opening = row.depositAccountId ? running.get(row.depositAccountId) ?? 0 : 0;
      const closing = roundCurrency(opening - modal);
      if (row.depositAccountId && (modal > 0 || jual > 0)) {
        running.set(row.depositAccountId, closing);
      }
      result.set(row.rowId, { opening, closing, modal, jual, profit });
    }
    return result;
  }, [rows, activeDepositAccounts]);

  const physicalQtyByProduct = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of rows) {
      if (row.mode === 'FISIK' && row.selectedProductId && row.qty > 0) {
        totals.set(row.selectedProductId, (totals.get(row.selectedProductId) ?? 0) + row.qty);
      }
    }
    return totals;
  }, [rows]);

  const cartComposition = useMemo(() => {
    let physicalQty = 0;
    let digitalQty = 0;
    let digitalModalTotal = 0;
    let missingDepositLineCount = 0;

    for (const line of resolvedCart) {
      if (line.product.productType === 'SALDO_DIGITAL') {
        digitalQty += line.qty;
        digitalModalTotal = roundCurrency(
          digitalModalTotal + getCartLinePurchasePrice(line) * line.qty
        );
        if (!line.depositAccountId) missingDepositLineCount += 1;
      } else {
        physicalQty += line.qty;
      }
    }

    let insufficientDepositMsg: string | null = null;
    for (const [depId, needed] of depositNeedByAccount.entries()) {
      const dep = depositLookup.get(depId);
      if (dep && dep.balance + 0.009 < needed) {
        insufficientDepositMsg = `Saldo ${resolveDepositBalanceName(dep)} kurang ${formatRupiah(
          needed - dep.balance
        )} (dibutuhkan modal ${formatRupiah(needed)}, tersedia ${formatRupiah(dep.balance)}).`;
        break;
      }
    }

    let physicalStockError: string | null = null;
    for (const [prodId, neededQty] of physicalQtyByProduct.entries()) {
      const prod = productLookup.get(prodId);
      if (!prod) continue;
      const { stockToko } = resolveProductStocks(prod);
      if (neededQty > stockToko) {
        physicalStockError = `Qty ${prod.name} (${neededQty}) melebihi Stok Toko (${stockToko} ${prod.unitName}).`;
        break;
      }
    }

    return {
      physicalQty,
      digitalQty,
      digitalModalTotal,
      isMixed: physicalQty > 0 && digitalQty > 0,
      missingDepositLineCount,
      insufficientDepositMsg,
      physicalStockError,
    };
  }, [resolvedCart, depositNeedByAccount, depositLookup, physicalQtyByProduct, productLookup]);

  const customerDiscount = useMemo(
    () =>
      resolveCustomerDiscount({
        customer: selectedCustomer,
        rules: discountRules,
        subtotalAfterItemDiscount: cartSummary.grandTotal,
      }),
    [selectedCustomer, discountRules, cartSummary.grandTotal]
  );

  const subtotalAfterLevel = roundCurrency(
    Math.max(0, cartSummary.grandTotal - customerDiscount.totalCustomerDiscount)
  );

  const promoEvaluation = useMemo(() => {
    if (!appliedPromoCode.trim()) return null;
    const referenceDate =
      effectiveEntryDate !== todayYmd
        ? new Date(`${effectiveEntryDate}T12:00:00+07:00`)
        : new Date();
    return resolvePromoCodeDiscount({
      codeInput: appliedPromoCode,
      promoCodes: discountCodes,
      items: resolvedCart,
      customer: selectedCustomer ?? null,
      referenceDate,
    });
  }, [appliedPromoCode, discountCodes, resolvedCart, selectedCustomer, effectiveEntryDate, todayYmd]);

  const promoDiscountAmount =
    promoEvaluation && promoEvaluation.valid
      ? roundCurrency(Math.min(promoEvaluation.discountAmount, subtotalAfterLevel))
      : 0;

  const subtotalAfterPromo = roundCurrency(Math.max(0, subtotalAfterLevel - promoDiscountAmount));

  const voucherDiscountAmount = selectedVoucher
    ? roundCurrency(Math.min(selectedVoucher.discountAmount, subtotalAfterPromo))
    : 0;
  const netGrandTotal = roundCurrency(Math.max(0, subtotalAfterPromo - voucherDiscountAmount));

  useEffect(() => {
    if (payMode === 'QRIS') {
      setCashTendered('0');
      setQrisAmount(String(netGrandTotal));
      setTransferAmount('0');
    } else if (payMode === 'TRANSFER') {
      setCashTendered('0');
      setQrisAmount('0');
      setTransferAmount(String(netGrandTotal));
    }
  }, [payMode, netGrandTotal]);

  const isUnpaidMode = payMode === 'PIUTANG';

  const paymentBreakdown = useMemo(
    () =>
      calculateSplitPayment({
        grandTotal: netGrandTotal,
        cashTendered: Number(cashTendered) || 0,
        qrisAmount: Number(qrisAmount) || 0,
        transferAmount: Number(transferAmount) || 0,
        isUnpaidMode,
      }),
    [netGrandTotal, cashTendered, qrisAmount, transferAmount, isUnpaidMode]
  );

  if (!user || !canAccessModule('pos')) {
    return (
      <AccessDeniedView
        moduleName="Kasir Penjualan (POS)"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, KASIR"
      />
    );
  }

  const canCreateSale =
    currentUserOverride?.moduleAccess?.pos === true || canPerformAction(user.role, 'pos', 'CREATE');
  const canUseStockTransfer = canAccessModule('mutasi');
  const canManagePromo = canManageCustomersAndDiscounts(user.role);
  const canDeleteByDate = canDeletePosTransactions(user.role);
  const unpaidAllowed = Boolean(selectedCustomer && selectedCustomer.code !== 'UMUM');

  const handleSelectPayMode = (nextMode: SimplePayMode) => {
    setPayMode(nextMode);
    if (nextMode === 'TUNAI') {
      setQrisAmount('0');
      setTransferAmount('0');
    } else if (nextMode === 'QRIS') {
      setCashTendered('0');
      setQrisAmount(String(netGrandTotal));
      setTransferAmount('0');
    } else if (nextMode === 'TRANSFER') {
      setCashTendered('0');
      setQrisAmount('0');
      setTransferAmount(String(netGrandTotal));
    } else if (nextMode === 'PIUTANG') {
      setCashTendered('0');
      setQrisAmount('0');
      setTransferAmount('0');
    }
  };

  const handleAddEmptyRow = (mode: ProductType = 'FISIK') => {
    if (rows.length >= 100) return;
    const newRow = createEmptyPosRow(mode, activeDepositAccounts[0]?.id ?? '');
    setRows((prev) => [...prev, newRow]);
    if (mode === 'FISIK') setPendingFocusRowId(newRow.rowId);
  };

  const handleRowModeChange = (rowId: string, nextMode: ProductType) => {
    setFeedback(null);
    const defaultDepId = activeDepositAccounts[0]?.id ?? '';
    setRows((prev) =>
      prev.map((row) =>
        row.rowId === rowId
          ? {
              ...row,
              mode: nextMode,
              searchText: '',
              selectedProductId: null,
              qty: 1,
              depositAccountId:
                nextMode === 'SALDO_DIGITAL' ? row.depositAccountId || defaultDepId : '',
              customItemName: nextMode === 'SALDO_DIGITAL' ? row.customItemName : '',
              purchasePriceInput: nextMode === 'SALDO_DIGITAL' ? row.purchasePriceInput : '',
              sellingPriceInput: nextMode === 'SALDO_DIGITAL' ? row.sellingPriceInput : '',
            }
          : row
      )
    );
    if (nextMode === 'FISIK') setPendingFocusRowId(rowId);
  };

  const handlePickProductForRow = (rowId: string, prod: ProductItem, autoAdvance = true) => {
    setFeedback(null);
    const { stockToko, stockGudang } = resolveProductStocks(prod);

    const qtyInOtherRows = rows.reduce((sum, r) => {
      if (r.rowId !== rowId && r.mode === 'FISIK' && r.selectedProductId === prod.id) {
        return sum + r.qty;
      }
      return sum;
    }, 0);

    if (stockToko <= 0 || qtyInOtherRows + 1 > stockToko) {
      setFeedback({
        ok: false,
        text:
          stockToko <= 0
            ? stockGudang > 0
              ? `Stok Toko ${prod.name} kosong (di Gudang tersedia ${stockGudang} ${prod.unitName}). Lakukan Mutasi Gudang → Toko terlebih dahulu.`
              : `Stok Toko ${prod.name} sedang 0.`
            : `Stok Toko ${prod.name} tersisa ${stockToko} ${prod.unitName} (sudah terpakai ${qtyInOtherRows} di baris lain).`,
      });
      return;
    }

    const existingRow = rows.find(
      (r) => r.rowId !== rowId && r.mode === 'FISIK' && r.selectedProductId === prod.id
    );

    if (existingRow) {
      setRows((prev) =>
        prev.map((r) => {
          if (r.rowId === existingRow.rowId) return { ...r, qty: r.qty + 1 };
          if (r.rowId === rowId) return { ...r, searchText: '', selectedProductId: null, qty: 1 };
          return r;
        })
      );
      setHighlightIdxByRow((prev) => ({ ...prev, [rowId]: 0 }));
      if (autoAdvance) setPendingFocusRowId(rowId);
      return;
    }

    const rowIdx = rows.findIndex((r) => r.rowId === rowId);
    const hasTrailingBlankFisik = rows.some(
      (r, idx) => idx > rowIdx && r.mode === 'FISIK' && !r.selectedProductId
    );
    const nextBlankRow =
      autoAdvance && !hasTrailingBlankFisik && rows.length < 100
        ? createEmptyPosRow('FISIK')
        : null;

    setRows((prev) => {
      const updated = prev.map((r) =>
        r.rowId === rowId
          ? {
              ...r,
              selectedProductId: prod.id,
              searchText: prod.name,
              qty: 1,
            }
          : r
      );
      return nextBlankRow ? [...updated, nextBlankRow] : updated;
    });

    if (nextBlankRow) {
      setPendingFocusRowId(nextBlankRow.rowId);
    } else if (autoAdvance) {
      const nextEmpty = rows.find(
        (r, idx) => idx > rowIdx && r.mode === 'FISIK' && !r.selectedProductId
      );
      if (nextEmpty) setPendingFocusRowId(nextEmpty.rowId);
    }
  };

  const handleClearRowProduct = (rowId: string) => {
    setFeedback(null);
    setRows((prev) =>
      prev.map((r) =>
        r.rowId === rowId ? { ...r, selectedProductId: null, searchText: '', qty: 1 } : r
      )
    );
    setHighlightIdxByRow((prev) => ({ ...prev, [rowId]: 0 }));
    setPendingFocusRowId(rowId);
  };

  const handleUpdatePhysicalQty = (rowId: string, nextRawQty: number) => {
    setFeedback(null);
    const row = rows.find((r) => r.rowId === rowId);
    if (!row || !row.selectedProductId) return;
    const prod = productLookup.get(row.selectedProductId);
    if (!prod) return;

    const { stockToko, stockGudang } = resolveProductStocks(prod);
    const otherQty = rows.reduce((sum, r) => {
      if (r.rowId !== rowId && r.mode === 'FISIK' && r.selectedProductId === prod.id) {
        return sum + r.qty;
      }
      return sum;
    }, 0);
    const maxForRow = Math.max(0, stockToko - otherQty);
    const safeQty = Math.max(1, Math.floor(nextRawQty) || 1);

    if (safeQty > maxForRow) {
      setFeedback({
        ok: false,
        text: `Penjualan hanya boleh dari Stok Toko. Stok Toko ${prod.name} tersisa ${stockToko} ${prod.unitName}.${
          stockGudang > 0
            ? ` Stok di Gudang: ${stockGudang} ${prod.unitName} — lakukan Mutasi Gudang → Toko terlebih dahulu.`
            : ''
        }`,
      });
      setRows((prev) =>
        prev.map((r) => (r.rowId === rowId ? { ...r, qty: Math.max(1, maxForRow) } : r))
      );
      return;
    }
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, qty: safeQty } : r)));
  };

  const handleUpdateDigitalField = (
    rowId: string,
    patch: Partial<
      Pick<
        PosTableRow,
        'depositAccountId' | 'customItemName' | 'purchasePriceInput' | 'sellingPriceInput'
      >
    >
  ) => {
    setFeedback(null);
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const handleDeleteRow = (rowId: string) => {
    setFeedback(null);
    setRows((prev) => {
      if (prev.length <= 1) {
        const fresh = createEmptyPosRow('FISIK');
        setPendingFocusRowId(fresh.rowId);
        return [fresh];
      }
      return prev.filter((r) => r.rowId !== rowId);
    });
  };

  const handleLoadMoreRowMatches = async (rowId: string, searchText: string) => {
    const trimmed = searchText.trim();
    if (!trimmed) return;
    const current = searchStateRef.current[rowId];
    const baseItems =
      current && current.query === trimmed
        ? current.items
        : searchPosProductsPaged(activeProducts, trimmed, {
            offset: 0,
            limit: POS_SEARCH_PAGE_SIZE,
          }).items;

    if (current?.query === trimmed && (!current.hasMore || current.loadingMore)) {
      return;
    }

    const seq = searchSeqRef.current[rowId] ?? 0;
    setSearchStateByRow((prev) => ({
      ...prev,
      [rowId]: {
        query: trimmed,
        items: baseItems,
        totalMatched: prev[rowId]?.totalMatched ?? baseItems.length,
        hasMore: prev[rowId]?.hasMore ?? true,
        loading: false,
        loadingMore: true,
      },
    }));

    const res = await searchPosProducts({
      query: trimmed,
      offset: baseItems.length,
      limit: POS_SEARCH_PAGE_SIZE,
    });
    if ((searchSeqRef.current[rowId] ?? 0) !== seq) return;

    if (res.items.length > 0) {
      setResolvedProductCache((prev) => {
        const next = { ...prev };
        for (const item of res.items) next[item.id] = item;
        return next;
      });
    }

    setSearchStateByRow((prev) => {
      const existing = prev[rowId]?.items ?? baseItems;
      const seen = new Set(existing.map((it) => it.id));
      const merged = [...existing];
      for (const item of res.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      return {
        ...prev,
        [rowId]: {
          query: trimmed,
          items: merged,
          totalMatched: Math.max(res.totalMatched, merged.length),
          hasMore: res.hasMore,
          loading: false,
          loadingMore: false,
        },
      };
    });
  };

  const handleRowSearchKeyDown = async (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: PosTableRow,
    matches: ProductItem[],
    hasMore: boolean
  ) => {
    if (e.key === 'ArrowDown') {
      if (matches.length === 0) return;
      e.preventDefault();
      const nextIdx = (highlightIdxByRow[row.rowId] ?? 0) + 1;
      if (nextIdx >= matches.length - 2 && hasMore) {
        void handleLoadMoreRowMatches(row.rowId, row.searchText);
      }
      setHighlightIdxByRow((prev) => ({
        ...prev,
        [row.rowId]: nextIdx % matches.length,
      }));
      return;
    }
    if (e.key === 'ArrowUp') {
      if (matches.length === 0) return;
      e.preventDefault();
      setHighlightIdxByRow((prev) => ({
        ...prev,
        [row.rowId]: ((prev[row.rowId] ?? 0) - 1 + matches.length) % matches.length,
      }));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const trimmed = row.searchText.trim();
      if (!trimmed) return;

      const localExact = findExactBarcodeOrSkuMatch(
        Array.from(productLookup.values()),
        trimmed
      );
      if (localExact) {
        handlePickProductForRow(row.rowId, localExact, true);
        return;
      }

      const serverExact = await lookupPosProductByExactCode(trimmed);
      if (serverExact) {
        setResolvedProductCache((prev) => ({ ...prev, [serverExact.id]: serverExact }));
        handlePickProductForRow(row.rowId, serverExact, true);
        return;
      }

      if (matches.length === 1) {
        handlePickProductForRow(row.rowId, matches[0], true);
        return;
      }
      const idx = highlightIdxByRow[row.rowId] ?? 0;
      if (matches[idx]) {
        handlePickProductForRow(row.rowId, matches[idx], true);
        return;
      }

      const freshRes = await searchPosProducts({
        query: trimmed,
        offset: 0,
        limit: POS_SEARCH_PAGE_SIZE,
      });
      if (freshRes.items.length > 0) {
        setResolvedProductCache((prev) => {
          const next = { ...prev };
          for (const item of freshRes.items) next[item.id] = item;
          return next;
        });
        handlePickProductForRow(row.rowId, freshRes.items[0], true);
        return;
      }

      setFeedback({
        ok: false,
        text: `Barang dengan kata kunci "${trimmed}" tidak ditemukan di produk fisik aktif.`,
      });
    }
  };

  const handleApplyPromoCode = (raw?: string) => {
    const normalized = normalizePromoCode(raw ?? promoCodeInput);
    setPromoCodeInput(normalized);
    setAppliedPromoCode(normalized);
    setFeedback(null);
  };

  const handleClearPromoCode = () => {
    setPromoCodeInput('');
    setAppliedPromoCode('');
  };

  const handleExactCash = () => {
    const remaining = Math.max(
      0,
      netGrandTotal - (Number(qrisAmount) || 0) - (Number(transferAmount) || 0)
    );
    setCashTendered(String(remaining));
  };

  const handleResetCartAndPay = () => {
    const fresh = createEmptyPosRow('FISIK');
    setRows([fresh]);
    setHighlightIdxByRow({});
    setSearchStateByRow({});
    setResolvedProductCache({});
    setPendingFocusRowId(fresh.rowId);
    setSelectedVoucherId('');
    setPromoCodeInput('');
    setAppliedPromoCode('');
    setPayMode('TUNAI');
    setCashTendered('0');
    setQrisAmount('0');
    setTransferAmount('0');
    setFeedback(null);
  };

  const handleCheckout = async () => {
    if (!canCreateSale) {
      setFeedback({ ok: false, text: 'Akun Anda hanya memiliki akses lihat pada Kasir POS.' });
      return;
    }
    if (resolvedCart.length === 0) {
      setFeedback({
        ok: false,
        text: 'Isi minimal 1 baris transaksi (Barang Fisik atau Saldo Digital) di dalam tabel.',
      });
      return;
    }
    if (cartComposition.physicalStockError) {
      setFeedback({ ok: false, text: cartComposition.physicalStockError });
      return;
    }
    if (cartComposition.missingDepositLineCount > 0) {
      setFeedback({
        ok: false,
        text: 'Pilih Akun Deposit untuk setiap baris Saldo Digital di tabel.',
      });
      return;
    }
    if (cartComposition.insufficientDepositMsg) {
      setFeedback({
        ok: false,
        text: cartComposition.insufficientDepositMsg,
      });
      return;
    }
    if (appliedPromoCode && promoEvaluation && !promoEvaluation.valid) {
      setFeedback({
        ok: false,
        text: `${promoEvaluation.reason} Hapus kode promo atau penuhi syarat promo terlebih dahulu.`,
      });
      return;
    }
    if (!isUnpaidMode && paymentBreakdown.shortfallAmount > 0) {
      setFeedback({
        ok: false,
        text: `Pembayaran masih kurang ${formatRupiah(
          paymentBreakdown.shortfallAmount
        )}. Klik "Uang Pas" atau lengkapi nominal bayar.`,
      });
      return;
    }
    if (effectiveEntryDate > todayYmd) {
      setFeedback({
        ok: false,
        text: 'Tanggal entry transaksi tidak boleh melebihi hari ini.',
      });
      return;
    }
    if (!isUnpaidMode && paymentBreakdown.cashAllocated > 0 && !cashAccountId) {
      setFeedback({
        ok: false,
        text: 'Rekening KAS Tunai belum tersedia atau belum dipilih. Pastikan akun bertipe TUNAI (KAS TUNAI) aktif di Master KAS.',
      });
      return;
    }
    if (!isUnpaidMode && paymentBreakdown.qrisAllocated > 0 && !qrisAccountId) {
      setFeedback({
        ok: false,
        text: 'Akun tujuan QRIS belum tersedia atau belum dipilih. Pastikan akun QRIS/E-Wallet/Bank aktif di Master KAS.',
      });
      return;
    }
    if (!isUnpaidMode && paymentBreakdown.transferAllocated > 0 && !transferAccountId) {
      setFeedback({
        ok: false,
        text: 'Rekening tujuan Transfer belum tersedia atau belum dipilih. Pastikan rekening Bank/E-Wallet aktif di Master KAS.',
      });
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);
    try {
      const res = await submitPosSale({
        cashierId: allowAssignCashier ? (selectedCashierId || user?.id || null) : (user?.id || null),
        customerId: selectedCustomer ? selectedCustomer.id : null,
        items: resolvedCart.map((line) => ({
          productId: line.isDirectDeposit ? DIRECT_DEPOSIT_PRODUCT_ID : line.product.id,
          qty: line.qty,
          discountPerUnit: line.discountPerUnit,
          depositAccountId:
            line.product.productType === 'SALDO_DIGITAL'
              ? line.depositAccountId ?? null
              : null,
          isDirectDeposit: Boolean(line.isDirectDeposit),
          customItemName: line.customItemName,
          customPurchasePrice: line.customPurchasePrice,
          customSellingPrice: line.customSellingPrice,
        })),
        saleDate: effectiveEntryDate,
        isUnpaidMode,
        cashTendered: Number(cashTendered) || 0,
        qrisAmount: Number(qrisAmount) || 0,
        transferAmount: Number(transferAmount) || 0,
        cashAccountId: cashAccountId || null,
        qrisAccountId: qrisAccountId || null,
        transferAccountId: transferAccountId || null,
        rewardRedemptionId: selectedVoucher?.id ?? null,
        promoCode:
          promoEvaluation && promoEvaluation.valid && promoEvaluation.promo
            ? promoEvaluation.promo.code
            : null,
        idempotencyKey: createIdempotencyKey(),
      });

      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok && res.transaction) {
        setLastReceipt(res.transaction);
        const fresh = createEmptyPosRow('FISIK');
        setRows([fresh]);
        setHighlightIdxByRow({});
        setSearchStateByRow({});
        setResolvedProductCache({});
        setPendingFocusRowId(fresh.rowId);
        setSelectedVoucherId('');
        setPromoCodeInput('');
        setAppliedPromoCode('');
        setPayMode('TUNAI');
        setCashTendered('0');
        setQrisAmount('0');
        setTransferAmount('0');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Kasir POS */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Kasir Penjualan (POS)</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>
              Kasir:{' '}
              <strong className="text-slate-800">
                {allowAssignCashier ? effectiveCashierName : user.fullName}
              </strong>
            </span>
            <span>·</span>
            <span className="font-mono tabular-nums">{cartSummary.lineCount} item aktif</span>
            {effectiveEntryDate !== todayYmd && (
              <span className="inline-flex items-center rounded bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-900">
                Tanggal Entry: {effectiveEntryDate}
              </span>
            )}
            {allowAssignCashier && (
              <div className="ml-1 inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-slate-900">
                <UserCheck className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                <label htmlFor="pos-header-cashier-select" className="text-[11px] font-bold text-emerald-950">
                  Nama Kasir:
                </label>
                <select
                  id="pos-header-cashier-select"
                  data-testid="pos-header-cashier-select"
                  value={selectedCashierId}
                  onChange={(e) => setSelectedCashierId(e.target.value)}
                  className="rounded border border-emerald-300 bg-white px-2 py-0.5 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                >
                  {cashierOptions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canDeleteByDate && canAccessModule('laporan') && (
            <Link
              to="/laporan"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Hapus Transaksi per Tanggal</span>
            </Link>
          )}
          {resolvedCart.length > 0 && (
            <button
              type="button"
              onClick={handleResetCartAndPay}
              className="h-9 rounded-lg border border-rose-200 bg-rose-50 px-3.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
            >
              Kosongkan Nota
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          {!feedback.ok &&
            feedback.text.includes('Mutasi Gudang') &&
            canUseStockTransfer && (
              <Link
                to="/mutasi"
                className="inline-flex h-8 items-center rounded-lg bg-[#0B5B43] px-3 text-[11px] font-bold text-white hover:bg-[#084432] whitespace-nowrap"
              >
                Buka Mutasi Gudang → Toko
              </Link>
            )}
        </div>
      )}

      {/* Struk Terakhir */}
      {lastReceipt && (
        <section className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Nota Berhasil Disimpan:{' '}
                  <span className="font-mono text-[#0B5B43]">{lastReceipt.invoiceNumber}</span>
                </h2>
                <p className="text-xs text-slate-600">
                  {lastReceipt.saleDate ? `${lastReceipt.saleDate} · ` : ''}
                  {formatJakartaDateTime(lastReceipt.createdAt)} · Kasir: {lastReceipt.cashierName} · Pelanggan:{' '}
                  {lastReceipt.customerName}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cetak Struk</span>
              </button>
              <button
                type="button"
                onClick={() => setLastReceipt(null)}
                className="inline-flex h-9 items-center rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white hover:bg-[#094936] whitespace-nowrap"
              >
                Tutup
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-emerald-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-semibold">Item</th>
                  <th className="px-3 py-2 font-semibold text-right">Qty</th>
                  <th className="px-3 py-2 font-semibold text-right">Harga</th>
                  <th className="px-3 py-2 font-semibold text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lastReceipt.items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-900">{item.itemName}</span>
                      <span className="ml-2 font-mono text-[11px] text-slate-500">{item.sku}</span>
                      {item.productType === 'SALDO_DIGITAL' && item.depositAccountName && (
                        <div className="text-[11px] text-amber-800 space-y-0.5">
                          <div>
                            Sumber Deposit: <strong>{item.depositAccountName}</strong> · Modal{' '}
                            {formatRupiah(item.purchasePrice * item.qty)}
                          </div>
                          {typeof item.depositOpeningBalance === 'number' &&
                            typeof item.depositClosingBalance === 'number' && (
                              <div className="font-mono text-[10px] text-slate-600">
                                Saldo Awal {formatRupiah(item.depositOpeningBalance)} − Modal{' '}
                                {formatRupiah(item.purchasePrice * item.qty)} = Saldo Akhir{' '}
                                {formatRupiah(item.depositClosingBalance)} ·{' '}
                                <span
                                  className={
                                    (item.profitAmount ?? 0) >= 0
                                      ? 'font-bold text-[#0B5B43]'
                                      : 'font-bold text-rose-700'
                                  }
                                >
                                  Laba{' '}
                                  {formatRupiah(
                                    item.profitAmount ?? item.lineTotal - item.purchasePrice * item.qty
                                  )}
                                </span>
                              </div>
                            )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{item.qty}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {formatRupiah(item.unitPrice)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">
                      {formatRupiah(item.lineTotal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700">
            <span>
              Status:{' '}
              <strong>
                {lastReceipt.paymentStatus === 'BELUM_DIBAYAR' ? 'Belum Dibayar (Piutang)' : 'Lunas'}
              </strong>{' '}
              · Metode: <strong>{describePaymentSummary(lastReceipt)}</strong>
              {lastReceipt.promoCode && lastReceipt.promoDiscountAmount
                ? ` · Promo ${lastReceipt.promoCode} (-${formatRupiah(
                    lastReceipt.promoDiscountAmount
                  )})`
                : ''}
              {lastReceipt.rewardDiscountAmount && lastReceipt.rewardDiscountAmount > 0
                ? ` · Potongan Voucher ${formatRupiah(lastReceipt.rewardDiscountAmount)}`
                : ''}
              {lastReceipt.changeDue > 0
                ? ` · Kembalian ${formatRupiah(lastReceipt.changeDue)}`
                : ''}
            </span>
            <span className="font-mono text-sm font-bold text-[#0B5B43]">
              Total: {formatRupiah(lastReceipt.grandTotal)}
            </span>
          </div>
        </section>
      )}

      {/* 1. TABEL TRANSAKSI MULTI-TRANSAKSI LEBAR PENUH */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Tabel Transaksi Penjualan</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Pilih Fisik atau Saldo Digital di tiap baris untuk digabungkan dalam satu nota.
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleAddEmptyRow('FISIK')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432] whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Tambah Baris</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="w-10 px-3 py-2.5 font-semibold text-center">#</th>
                <th className="w-44 px-3 py-2.5 font-semibold whitespace-nowrap">Jenis</th>
                <th className="min-w-[460px] px-3 py-2.5 font-semibold">
                  Detail Barang / Saldo Digital
                </th>
                <th className="w-28 px-3 py-2.5 font-semibold text-center">Qty</th>
                <th className="w-32 px-3 py-2.5 font-semibold text-right">Subtotal</th>
                <th className="w-12 px-3 py-2.5 font-semibold text-center">Hapus</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row, rowIdx) => {
                const selectedProd =
                  row.mode === 'FISIK' && row.selectedProductId
                    ? productLookup.get(row.selectedProductId)
                    : undefined;
                const trimmedQuery = row.searchText.trim();
                const rowSearchState = searchStateByRow[row.rowId];
                const isSyncedSearchState =
                  Boolean(rowSearchState) && rowSearchState.query === trimmedQuery;
                const instantSearch =
                  row.mode === 'FISIK' && !selectedProd && trimmedQuery.length > 0
                    ? searchPosProductsPaged(activeProducts, trimmedQuery, {
                        offset: 0,
                        limit: POS_SEARCH_PAGE_SIZE,
                      })
                    : { items: [] as ProductItem[], totalMatched: 0, hasMore: false };
                const matches =
                  row.mode === 'FISIK' && !selectedProd
                    ? isSyncedSearchState
                      ? rowSearchState.items
                      : instantSearch.items
                    : [];
                const totalMatched = isSyncedSearchState
                  ? rowSearchState.totalMatched
                  : instantSearch.totalMatched;
                const hasMoreMatches = isSyncedSearchState
                  ? rowSearchState.hasMore
                  : instantSearch.hasMore;
                const isLoadingMore = isSyncedSearchState ? rowSearchState.loadingMore : false;
                const isSearching = isSyncedSearchState ? rowSearchState.loading : false;
                const highlightIdx = Math.min(
                  highlightIdxByRow[row.rowId] ?? 0,
                  Math.max(0, matches.length - 1)
                );
                const depPreview =
                  row.mode === 'SALDO_DIGITAL' ? rowDepositPreview.get(row.rowId) : undefined;
                const selectedDep =
                  row.mode === 'SALDO_DIGITAL' && row.depositAccountId
                    ? depositLookup.get(row.depositAccountId)
                    : undefined;
                const rowSubtotal =
                  row.mode === 'FISIK'
                    ? selectedProd
                      ? roundCurrency(selectedProd.sellingPrice * row.qty)
                      : 0
                    : depPreview?.jual ?? 0;

                return (
                  <tr key={row.rowId} className="align-top hover:bg-slate-50/40">
                    <td className="px-3 py-3.5 text-center font-mono font-semibold text-slate-500">
                      {rowIdx + 1}
                    </td>

                    {/* Pemilih Fisik / Saldo Digital */}
                    <td className="px-3 py-2.5">
                      <div
                        role="group"
                        aria-label={`Jenis transaksi baris ${rowIdx + 1}`}
                        className="inline-flex rounded-lg bg-slate-100 p-0.5"
                      >
                        <button
                          type="button"
                          onClick={() => handleRowModeChange(row.rowId, 'FISIK')}
                          className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            row.mode === 'FISIK'
                              ? 'bg-[#0B5B43] text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Fisik
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRowModeChange(row.rowId, 'SALDO_DIGITAL')}
                          className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            row.mode === 'SALDO_DIGITAL'
                              ? 'bg-[#F99B17] text-slate-950'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Saldo Digital
                        </button>
                      </div>
                    </td>

                    {/* Isi Baris Dinamis */}
                    <td className="px-3 py-2.5">
                      {row.mode === 'FISIK' ? (
                        selectedProd ? (
                          <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2">
                            <div className="min-w-0 flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900">
                                {selectedProd.name}
                              </span>
                              <span className="inline-flex items-center rounded-md border border-emerald-200 bg-white px-2 py-0.5 font-mono text-xs font-medium text-emerald-800 shadow-xs">
                                Stok Toko: {formatNumberId(resolveProductStocks(selectedProd).stockToko)}{' '}
                                {selectedProd.unitName}
                              </span>
                            </div>
                            <button
                              type="button"
                              aria-label={`Ganti barang baris ${rowIdx + 1}`}
                              onClick={() => handleClearRowProduct(row.rowId)}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-rose-600"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="relative">
                              <Search
                                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                                aria-hidden="true"
                              />
                              <input
                                ref={(el) => {
                                  searchInputRefs.current[row.rowId] = el;
                                }}
                                type="text"
                                aria-label={`Cari atau scan barang baris ${rowIdx + 1}`}
                                value={row.searchText}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setFeedback(null);
                                  setRows((prev) =>
                                    prev.map((r) =>
                                      r.rowId === row.rowId ? { ...r, searchText: val } : r
                                    )
                                  );
                                  setHighlightIdxByRow((prev) => ({
                                    ...prev,
                                    [row.rowId]: 0,
                                  }));
                                }}
                                onKeyDown={(e) =>
                                  void handleRowSearchKeyDown(e, row, matches, hasMoreMatches)
                                }
                                placeholder="Scan barcode atau cari nama barang, beberapa kata, SKU..."
                                className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                              />
                            </div>

                            {row.searchText.trim().length > 0 && (
                              <div
                                role="listbox"
                                aria-label={`Hasil pencarian baris ${rowIdx + 1}`}
                                onScroll={(e) => {
                                  if (!hasMoreMatches || isLoadingMore) return;
                                  const el = e.currentTarget;
                                  if (el.scrollHeight - el.scrollTop - el.clientHeight <= 40) {
                                    void handleLoadMoreRowMatches(row.rowId, row.searchText);
                                  }
                                }}
                                className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100"
                              >
                                {matches.length === 0 ? (
                                  <div className="px-3 py-2 text-[11px] text-slate-500">
                                    {isSearching
                                      ? `Mencari "${row.searchText.trim()}"...`
                                      : `Tidak ada barang fisik cocok untuk "${row.searchText.trim()}".`}
                                  </div>
                                ) : (
                                  <>
                                    {matches.map((prod, idx) => {
                                      const { stockToko, stockGudang } = resolveProductStocks(prod);
                                      const out = stockToko <= 0;
                                      return (
                                        <button
                                          key={prod.id}
                                          type="button"
                                          role="option"
                                          aria-selected={idx === highlightIdx}
                                          onClick={() =>
                                            handlePickProductForRow(row.rowId, prod, true)
                                          }
                                          className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${
                                            idx === highlightIdx
                                              ? 'bg-emerald-50'
                                              : 'hover:bg-slate-50'
                                          }`}
                                        >
                                          <div className="min-w-0">
                                            <div className="truncate font-semibold text-slate-900">
                                              {prod.name}
                                            </div>
                                            <div className="font-mono text-[10px] text-slate-500">
                                              Kode: {prod.sku}
                                              {prod.barcode ? ` · ${prod.barcode}` : ''} ·{' '}
                                              {prod.categoryName} · Stok Toko:{' '}
                                              <span
                                                className={
                                                  out ? 'font-bold text-rose-700' : 'text-slate-700'
                                                }
                                              >
                                                {formatNumberId(stockToko)}
                                              </span>
                                              {out && stockGudang > 0 && (
                                                <span className="ml-1 font-semibold text-amber-700">
                                                  (Gudang: {formatNumberId(stockGudang)} · Perlu Mutasi)
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                          <span className="shrink-0 font-mono font-bold text-[#0B5B43] tabular-nums">
                                            {formatRupiah(prod.sellingPrice)}
                                          </span>
                                        </button>
                                      );
                                    })}
                                    <div className="flex items-center justify-between gap-2 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
                                      <span className="font-mono tabular-nums">
                                        Menampilkan {formatNumberId(matches.length)}
                                        {totalMatched > matches.length
                                          ? ` dari ${formatNumberId(totalMatched)}`
                                          : ''}{' '}
                                        barang cocok
                                      </span>
                                      {hasMoreMatches && (
                                        <button
                                          type="button"
                                          disabled={isLoadingMore}
                                          onClick={() =>
                                            void handleLoadMoreRowMatches(row.rowId, row.searchText)
                                          }
                                          className="font-semibold text-[#0B5B43] hover:underline disabled:opacity-50 whitespace-nowrap"
                                        >
                                          {isLoadingMore ? 'Memuat...' : 'Muat lebih banyak'}
                                        </button>
                                      )}
                                    </div>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      ) : (
                        /* Form Saldo Digital Rapi dan Lega */
                        <div className="space-y-1.5">
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1.6fr_1.25fr_0.9fr_0.9fr]">
                            <div>
                              <label
                                htmlFor={`dep-acc-${row.rowId}`}
                                className="block whitespace-nowrap text-[11px] font-medium text-slate-600"
                              >
                                Akun Deposit (Nama Saldo)
                              </label>
                              <select
                                id={`dep-acc-${row.rowId}`}
                                aria-label={`Akun Deposit baris ${rowIdx + 1}`}
                                value={row.depositAccountId}
                                onChange={(e) =>
                                  handleUpdateDigitalField(row.rowId, {
                                    depositAccountId: e.target.value,
                                  })
                                }
                                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                              >
                                {activeDepositAccounts.length === 0 ? (
                                  <option value="">-- Belum ada Akun Deposit --</option>
                                ) : (
                                  activeDepositAccounts.map((dep) => (
                                    <option key={dep.id} value={dep.id}>
                                      {formatDepositDropdownLabel(dep, activeDepositAccounts)} (
                                      {formatRupiah(dep.balance)})
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>

                            <div>
                              <label
                                htmlFor={`dep-ket-${row.rowId}`}
                                className="block whitespace-nowrap text-[11px] font-medium text-slate-600"
                              >
                                Keterangan
                              </label>
                              <input
                                id={`dep-ket-${row.rowId}`}
                                type="text"
                                aria-label={`Keterangan Saldo Digital baris ${rowIdx + 1}`}
                                value={row.customItemName}
                                onChange={(e) =>
                                  handleUpdateDigitalField(row.rowId, {
                                    customItemName: e.target.value,
                                  })
                                }
                                placeholder="Contoh: Pulsa 50K / TopUp"
                                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor={`dep-modal-${row.rowId}`}
                                className="block whitespace-nowrap text-[11px] font-medium text-slate-600"
                              >
                                Harga Modal
                              </label>
                              <input
                                id={`dep-modal-${row.rowId}`}
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Harga Modal Saldo Digital baris ${rowIdx + 1}`}
                                value={row.purchasePriceInput}
                                onChange={(e) =>
                                  handleUpdateDigitalField(row.rowId, {
                                    purchasePriceInput: e.target.value,
                                  })
                                }
                                placeholder="0"
                                className={`mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-right font-mono text-xs tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
                              />
                            </div>

                            <div>
                              <label
                                htmlFor={`dep-jual-${row.rowId}`}
                                className="block whitespace-nowrap text-[11px] font-medium text-slate-600"
                              >
                                Harga Jual
                              </label>
                              <input
                                id={`dep-jual-${row.rowId}`}
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Harga Jual Saldo Digital baris ${rowIdx + 1}`}
                                value={row.sellingPriceInput}
                                onChange={(e) =>
                                  handleUpdateDigitalField(row.rowId, {
                                    sellingPriceInput: e.target.value,
                                  })
                                }
                                placeholder="0"
                                className={`mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-right font-mono text-xs tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
                              />
                            </div>
                          </div>

                          {depPreview && selectedDep && (
                            <div className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] text-slate-600 tabular-nums">
                              <Wallet className="h-3 w-3 shrink-0 text-amber-600" aria-hidden="true" />
                              <span>
                                Awal {formatRupiah(depPreview.opening)} − Modal{' '}
                                {formatRupiah(depPreview.modal)} ={' '}
                                <strong
                                  className={
                                    depPreview.closing < 0 ? 'text-rose-700' : 'text-[#0B5B43]'
                                  }
                                >
                                  Akhir {formatRupiah(depPreview.closing)}
                                </strong>
                              </span>
                              <span
                                className={
                                  depPreview.profit >= 0
                                    ? 'font-bold text-[#0B5B43]'
                                    : 'font-bold text-rose-700'
                                }
                              >
                                · Laba {formatRupiah(depPreview.profit)}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Kolom Qty */}
                    <td className="px-3 py-3 text-center">
                      {row.mode === 'FISIK' ? (
                        selectedProd ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Kurangi qty baris ${rowIdx + 1}`}
                              onClick={() => handleUpdatePhysicalQty(row.rowId, row.qty - 1)}
                              disabled={row.qty <= 1}
                              className="inline-flex h-8 w-7 items-center justify-center rounded-md border border-slate-200 hover:bg-slate-100 disabled:opacity-40"
                            >
                              <Minus className="h-3 w-3" aria-hidden="true" />
                            </button>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={1}
                              aria-label={`Qty baris ${rowIdx + 1}`}
                              value={row.qty}
                              onChange={(e) =>
                                handleUpdatePhysicalQty(row.rowId, Number(e.target.value))
                              }
                              className={`h-8 w-11 rounded-md border border-slate-200 text-center font-mono text-xs font-bold tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
                            />
                            <button
                              type="button"
                              aria-label={`Tambah qty baris ${rowIdx + 1}`}
                              onClick={() => handleUpdatePhysicalQty(row.rowId, row.qty + 1)}
                              className="inline-flex h-8 w-7 items-center justify-center rounded-md border border-slate-200 hover:bg-slate-100"
                            >
                              <Plus className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="font-mono text-slate-400">-</span>
                        )
                      ) : (
                        <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
                          1 trx
                        </span>
                      )}
                    </td>

                    {/* Kolom Subtotal */}
                    <td className="px-3 py-3.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                      {rowSubtotal > 0 ? formatRupiah(rowSubtotal) : '-'}
                    </td>

                    {/* Kolom Hapus Baris */}
                    <td className="px-3 py-2.5 text-center">
                      <button
                        type="button"
                        aria-label={`Hapus baris ${rowIdx + 1}`}
                        onClick={() => handleDeleteRow(row.rowId)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-2.5 text-xs">
          <span className="text-[11px] text-slate-500">
            Scan barcode atau tekan Enter pada SKU untuk langsung mengisi baris dan membuka baris baru.
          </span>
          <span className="font-mono font-bold text-slate-800 tabular-nums">
            Total Item: {cartSummary.totalQty} · {formatRupiah(cartSummary.subtotal)}
          </span>
        </div>
      </section>

      {/* 2. RINGKASAN PELANGGAN, PROMO & PEMBAYARAN */}
      <div className="grid gap-5 lg:grid-cols-12 items-start">
        {/* Kiri: Pelanggan, Promo & Info Gabungan */}
        <section className="min-w-0 lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-sm font-bold text-slate-900">Pelanggan & Diskon</h2>

          {cartComposition.isMixed && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-950 space-y-1">
              <div className="font-bold text-[#0B5B43]">
                Nota Gabungan Otomatis (Fisik + Saldo Digital)
              </div>
              <div className="text-[11px] text-slate-700">
                Fisik: <strong>{formatNumberId(cartComposition.physicalQty)} unit</strong> · Saldo Digital:{' '}
                <strong>{formatNumberId(cartComposition.digitalQty)} trx</strong> (Deposit{' '}
                <strong className="font-mono">
                  {formatRupiah(cartComposition.digitalModalTotal)}
                </strong>
                )
              </div>
            </div>
          )}

          <div>
            <label htmlFor="pos-customer" className="block text-xs font-semibold text-slate-700">
              Pelanggan
            </label>
            <select
              id="pos-customer"
              value={selectedCustomerId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedCustomerId(nextId);
                setSelectedVoucherId('');
                const chosen = customers.find((c) => c.id === nextId);
                if ((!chosen || chosen.code === 'UMUM') && payMode === 'PIUTANG') {
                  handleSelectPayMode('TUNAI');
                }
              }}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-[#0B5B43] focus:outline-none"
            >
              {!customers.some((c) => c.code === 'UMUM') && (
                <option value={VIRTUAL_UMUM_ID}>UMUM / CASH (Langsung)</option>
              )}
              {customers
                .filter((c) => c.isActive !== false)
                .map((cust) => (
                  <option key={cust.id} value={cust.id}>
                    {cust.name} ({CUSTOMER_LEVEL_LABELS[cust.level]})
                  </option>
                ))}
            </select>
            {selectedCustomer && selectedCustomer.code !== 'UMUM' && (
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-600">
                <span>
                  Level:{' '}
                  <strong className="text-[#0B5B43]">
                    {CUSTOMER_LEVEL_LABELS[selectedCustomer.level]}
                  </strong>
                </span>
                <span>Poin: {formatNumberId(selectedCustomer.pointsBalance)}</span>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="pos-promo-code"
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
              >
                <Ticket className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                <span>Kode Diskon / Promo</span>
              </label>
              {canManagePromo && (
                <Link
                  to="/master?tab=promo"
                  className="text-[11px] font-semibold text-[#0B5B43] hover:underline whitespace-nowrap"
                >
                  + Buat / Kelola Promo
                </Link>
              )}
            </div>
            <div className="flex min-w-0 gap-2">
              <input
                id="pos-promo-code"
                type="text"
                value={promoCodeInput}
                onChange={(e) => setPromoCodeInput(normalizePromoCode(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyPromoCode();
                  }
                }}
                placeholder="Masukkan kode promo..."
                className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs uppercase focus:border-[#0B5B43] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => handleApplyPromoCode()}
                disabled={!promoCodeInput.trim()}
                className="h-9 rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-40 whitespace-nowrap"
              >
                Terapkan
              </button>
              {appliedPromoCode && (
                <button
                  type="button"
                  onClick={handleClearPromoCode}
                  className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 whitespace-nowrap"
                >
                  Hapus
                </button>
              )}
            </div>

            {discountCodes.some((c) => c.isActive) && (
              <div className="flex flex-wrap gap-1.5">
                {discountCodes
                  .filter((c) => c.isActive)
                  .slice(0, 6)
                  .map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={formatPromoTermsSummary(c)}
                      onClick={() => handleApplyPromoCode(c.code)}
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                        appliedPromoCode === c.code
                          ? 'border-[#0B5B43] bg-[#0B5B43] text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#0B5B43]'
                      }`}
                    >
                      {c.code}
                    </button>
                  ))}
              </div>
            )}

            {promoEvaluation && (
              <div
                className={`rounded-lg px-3 py-2 text-[11px] font-medium space-y-0.5 ${
                  promoEvaluation.valid
                    ? 'bg-emerald-50 text-[#0B5B43]'
                    : 'bg-rose-50 text-rose-800'
                }`}
              >
                <div>
                  {promoEvaluation.reason}
                  {promoEvaluation.valid && promoDiscountAmount > 0 && (
                    <span className="ml-1 font-mono font-bold">
                      (−{formatRupiah(promoDiscountAmount)})
                    </span>
                  )}
                </div>
                {promoEvaluation.promo && (
                  <div className="text-[10px] opacity-85">
                    {formatPromoTermsSummary(promoEvaluation.promo)}
                  </div>
                )}
              </div>
            )}
          </div>

          {availableVouchers.length > 0 && (
            <div className="border-t border-slate-100 pt-4 space-y-1.5">
              <label
                htmlFor="pos-voucher"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#0B5B43]"
              >
                <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Voucher Poin Reward ({availableVouchers.length} tersedia)</span>
              </label>
              <select
                id="pos-voucher"
                value={selectedVoucherId}
                onChange={(e) => setSelectedVoucherId(e.target.value)}
                className="h-9 w-full rounded-lg border border-emerald-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="">-- Tanpa Voucher Reward --</option>
                {availableVouchers.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.voucherCode ?? v.redemptionNumber} — Potongan {formatRupiah(v.discountAmount)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </section>

        {/* Kanan: Ringkasan Tagihan & Pembayaran */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="rounded-xl bg-slate-900 p-4 text-white space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>Subtotal Item</span>
              <span className="font-mono tabular-nums">{formatRupiah(cartSummary.subtotal)}</span>
            </div>
            {customerDiscount.totalCustomerDiscount > 0 && (
              <div className="flex items-center justify-between text-xs text-emerald-300">
                <span>Diskon Member</span>
                <span className="font-mono tabular-nums">
                  -{formatRupiah(customerDiscount.totalCustomerDiscount)}
                </span>
              </div>
            )}
            {promoDiscountAmount > 0 && promoEvaluation?.promo && (
              <div className="flex items-center justify-between text-xs text-emerald-300">
                <span>Kode Promo ({promoEvaluation.promo.code})</span>
                <span className="font-mono tabular-nums">-{formatRupiah(promoDiscountAmount)}</span>
              </div>
            )}
            {voucherDiscountAmount > 0 && (
              <div className="flex items-center justify-between text-xs text-amber-300">
                <span>Voucher Poin Reward</span>
                <span className="font-mono tabular-nums">
                  -{formatRupiah(voucherDiscountAmount)}
                </span>
              </div>
            )}
            <div className="flex items-baseline justify-between border-t border-slate-700 pt-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                Total Tagihan
              </span>
              <span className="font-mono text-2xl font-bold text-white tabular-nums">
                {formatRupiah(netGrandTotal)}
              </span>
            </div>
          </div>

          {allowAssignCashier && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pos-sidebar-cashier-select"
                  className="flex items-center gap-1.5 text-xs font-semibold text-emerald-950"
                >
                  <UserCheck className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  <span>Nama Kasir Penjualan</span>
                </label>
                {selectedCashierId !== user.id && (
                  <button
                    type="button"
                    onClick={() => setSelectedCashierId(user.id)}
                    className="text-[11px] font-bold text-emerald-700 hover:underline"
                  >
                    Saya Sendiri
                  </button>
                )}
              </div>
              <select
                id="pos-sidebar-cashier-select"
                data-testid="pos-sidebar-cashier-select"
                value={selectedCashierId}
                onChange={(e) => setSelectedCashierId(e.target.value)}
                className="h-9 w-full rounded-lg border border-emerald-300 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                {cashierOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-emerald-800">
                Pilih kasir yang bertugas agar penjualan tercatat langsung ke Laporan Kasir kasir bersangkutan.
              </p>
            </div>
          )}

          {allowBackdate && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pos-entry-date"
                  className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                >
                  <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                  <span>Tanggal Entry Transaksi</span>
                </label>
                {entryDate !== todayYmd && (
                  <button
                    type="button"
                    onClick={() => setEntryDate(todayYmd)}
                    className="text-[11px] font-bold text-[#0B5B43] hover:underline"
                  >
                    Hari Ini ({todayYmd})
                  </button>
                )}
              </div>
              <input
                id="pos-entry-date"
                type="date"
                max={todayYmd}
                value={entryDate}
                onChange={(e) => setEntryDate(e.target.value || todayYmd)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
              />
              <p className="text-[10px] text-slate-500">
                Khusus Owner / Admin / Master: pilih tanggal sebelumnya bila mencatat nota susulan agar laporan &amp; jurnal mengikuti tanggal tersebut.
              </p>
            </div>
          )}

          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-1.5">
              Cara Pembayaran
            </span>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {(
                [
                  { id: 'TUNAI', label: 'Tunai' },
                  { id: 'QRIS', label: 'QRIS' },
                  { id: 'TRANSFER', label: 'Transfer' },
                  { id: 'CAMPUR', label: 'Campur' },
                  { id: 'PIUTANG', label: 'Piutang' },
                ] as Array<{ id: SimplePayMode; label: string }>
              ).map((m) => {
                const disabled = m.id === 'PIUTANG' && !unpaidAllowed;
                const active = payMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleSelectPayMode(m.id)}
                    className={`h-9 rounded-lg text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                      active
                        ? m.id === 'PIUTANG'
                          ? 'bg-[#F99B17] text-slate-950'
                          : 'bg-[#0B5B43] text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            {!unpaidAllowed && (
              <p className="mt-1 text-[11px] text-slate-500">
                Piutang aktif setelah memilih pelanggan terdaftar selain UMUM.
              </p>
            )}
          </div>

          {payMode === 'TUNAI' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label htmlFor="pay-cash" className="text-xs font-semibold text-slate-700">
                  Uang Tunai Diterima
                </label>
                <button
                  type="button"
                  disabled={netGrandTotal === 0}
                  onClick={handleExactCash}
                  className="text-xs font-bold text-[#0B5B43] hover:underline disabled:opacity-40"
                >
                  Uang Pas
                </button>
              </div>
              <input
                id="pay-cash"
                type="number"
                inputMode="numeric"
                min={0}
                value={cashTendered}
                onChange={(e) => setCashTendered(e.target.value)}
                className={`h-11 w-full rounded-lg border border-slate-300 px-3 font-mono text-base font-bold tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
              />
              <div className="flex flex-wrap gap-1.5">
                {[20000, 50000, 100000, 200000].map((nom) => (
                  <button
                    key={nom}
                    type="button"
                    onClick={() => setCashTendered(String(nom))}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-700 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                  >
                    {formatRupiah(nom)}
                  </button>
                ))}
              </div>
              <div>
                <label
                  htmlFor="pay-cash-acc"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Rekening KAS Tunai Tujuan
                </label>
                <select
                  id="pay-cash-acc"
                  value={cashAccountId}
                  onChange={(e) => setCashAccountId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  {tunaiDestinationAccounts.length === 0 ? (
                    <option value="">Belum ada rekening KAS Tunai aktif</option>
                  ) : (
                    tunaiDestinationAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.type})
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          )}

          {payMode === 'QRIS' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="pay-qris" className="block text-xs font-semibold text-slate-700">
                  Nominal QRIS
                </label>
                <input
                  id="pay-qris"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={qrisAmount}
                  onChange={(e) => setQrisAmount(e.target.value)}
                  className={`mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-bold tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
                />
              </div>
              <div>
                <label
                  htmlFor="pay-qris-acc"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Tujuan Akun QRIS
                </label>
                <select
                  id="pay-qris-acc"
                  value={qrisAccountId}
                  onChange={(e) => setQrisAccountId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  {qrisDestinationAccounts.length === 0 ? (
                    <option value="">Belum ada akun QRIS / Bank aktif</option>
                  ) : (
                    qrisDestinationAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.type})
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          )}

          {payMode === 'TRANSFER' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="pay-transfer" className="block text-xs font-semibold text-slate-700">
                  Nominal Transfer Bank
                </label>
                <input
                  id="pay-transfer"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  className={`mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm font-bold tabular-nums focus:border-[#0B5B43] focus:outline-none ${NO_SPINNER_CLS}`}
                />
              </div>
              <div>
                <label
                  htmlFor="pay-transfer-acc"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Rekening Tujuan Transfer
                </label>
                <select
                  id="pay-transfer-acc"
                  value={transferAccountId}
                  onChange={(e) => setTransferAccountId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  {bankOrEwalletAccounts.length === 0 ? (
                    <option value="">Belum ada rekening Bank / E-Wallet aktif</option>
                  ) : (
                    bankOrEwalletAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.type})
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          )}

          {payMode === 'CAMPUR' && (
            <div className="space-y-3 border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">Split Pembayaran</span>
                <button
                  type="button"
                  disabled={netGrandTotal === 0}
                  onClick={handleExactCash}
                  className="text-[11px] font-bold text-[#0B5B43] hover:underline disabled:opacity-40"
                >
                  Lengkapi Tunai
                </button>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div>
                  <label htmlFor="pay-cash" className="block text-[11px] font-semibold text-slate-600">
                    Tunai
                  </label>
                  <input
                    id="pay-cash"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={cashTendered}
                    onChange={(e) => setCashTendered(e.target.value)}
                    className={`mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs tabular-nums ${NO_SPINNER_CLS}`}
                  />
                </div>
                <div>
                  <label htmlFor="pay-qris" className="block text-[11px] font-semibold text-slate-600">
                    QRIS
                  </label>
                  <input
                    id="pay-qris"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={qrisAmount}
                    onChange={(e) => setQrisAmount(e.target.value)}
                    className={`mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs tabular-nums ${NO_SPINNER_CLS}`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="pay-transfer"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Transfer
                  </label>
                  <input
                    id="pay-transfer"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={transferAmount}
                    onChange={(e) => setTransferAmount(e.target.value)}
                    className={`mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs tabular-nums ${NO_SPINNER_CLS}`}
                  />
                </div>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="pay-cash-acc-mix"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Rekening KAS Tunai Tujuan
                  </label>
                  <select
                    id="pay-cash-acc-mix"
                    value={cashAccountId}
                    onChange={(e) => setCashAccountId(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                  >
                    {tunaiDestinationAccounts.length === 0 ? (
                      <option value="">Belum ada rekening KAS Tunai aktif</option>
                    ) : (
                      tunaiDestinationAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({acc.type})
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="pay-qris-acc-mix"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Tujuan Akun QRIS
                  </label>
                  <select
                    id="pay-qris-acc-mix"
                    value={qrisAccountId}
                    onChange={(e) => setQrisAccountId(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                  >
                    {qrisDestinationAccounts.length === 0 ? (
                      <option value="">Belum ada akun QRIS / Bank aktif</option>
                    ) : (
                      qrisDestinationAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({acc.type})
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="pay-transfer-acc-mix"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Rekening Tujuan Transfer
                  </label>
                  <select
                    id="pay-transfer-acc-mix"
                    value={transferAccountId}
                    onChange={(e) => setTransferAccountId(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                  >
                    {bankOrEwalletAccounts.length === 0 ? (
                      <option value="">Belum ada rekening Bank / E-Wallet aktif</option>
                    ) : (
                      bankOrEwalletAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({acc.type})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>
            </div>
          )}

          {isUnpaidMode ? (
            <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs">
              <span className="font-semibold text-amber-900">Dicatat sebagai Piutang Pelanggan</span>
              <span className="font-mono font-bold text-amber-900 tabular-nums">
                {formatRupiah(paymentBreakdown.receivableAmount)}
              </span>
            </div>
          ) : (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700">Uang Kembalian</span>
                <span className="font-mono text-base font-bold text-[#0B5B43] tabular-nums">
                  {formatRupiah(paymentBreakdown.changeDue)}
                </span>
              </div>
              {paymentBreakdown.shortfallAmount > 0 && (
                <div className="flex items-center justify-between text-rose-700">
                  <span className="font-semibold">Kurang Bayar</span>
                  <span className="font-mono font-bold tabular-nums">
                    {formatRupiah(paymentBreakdown.shortfallAmount)}
                  </span>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={isSubmitting || !canCreateSale || resolvedCart.length === 0}
            onClick={handleCheckout}
            className="inline-flex h-12 w-full items-center justify-center rounded-xl bg-[#0B5B43] px-4 text-sm font-bold text-white transition-colors hover:bg-[#094936] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            {isSubmitting ? 'Menyimpan Nota...' : 'Bayar & Simpan Nota'}
          </button>
          {!canCreateSale && (
            <p className="text-center text-[11px] text-amber-700">
              Akun {user.role} hanya memiliki akses lihat pada Kasir POS.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
