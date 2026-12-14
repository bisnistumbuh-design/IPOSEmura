import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  Trash2,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type {
  CartItem,
  ProductItem,
  ProductType,
  SalesTransactionRecord,
} from '../types/emura';
import {
  buildCashierOptions,
  describePaymentSummary,
  type CashierItemTypeFilter,
} from '../utils/cashierReport';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import {
  calculateCartSummary,
  calculateSplitPayment,
  getJakartaDateParts,
  normalizePromoCode,
  resolveCustomerDiscount,
  resolvePromoCodeDiscount,
  roundCurrency,
} from '../utils/posCalculator';
import {
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
  resolveProductStocks,
  sortTunaiCashAccounts,
} from '../utils/purchaseAndAccounting';
import { canDeleteSalesFromList, canEditSalesFromList } from '../utils/rbac';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';
import { filterSalesList, type SalesListPeriod } from '../utils/salesList';
import { resolveSaleTransactionYmd } from '../utils/transactionReversal';

function getTodayJakartaYmd(): string {
  return getJakartaDateParts(new Date()).ymd;
}

const PERIOD_TABS: { id: SalesListPeriod; label: string }[] = [
  { id: 'harian', label: 'Harian' },
  { id: 'bulanan', label: 'Bulanan' },
  { id: 'rentang', label: 'Range Tanggal' },
];

const VIRTUAL_UMUM_ID = '__UMUM__';
const DIRECT_DEPOSIT_PRODUCT_ID = '__DIRECT_DEPOSIT__';

type EditPayMode = 'TUNAI' | 'QRIS' | 'TRANSFER' | 'CAMPUR' | 'PIUTANG';

interface EditSaleRow {
  rowId: string;
  mode: ProductType;
  productId: string | null;
  isDirectDeposit: boolean;
  searchText: string;
  customItemName: string;
  depositAccountId: string;
  qty: string;
  unitPrice: string;
  purchasePrice: string;
  discountPerUnit: string;
}

function makeEditRowId(): string {
  return `ed-row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function detectInitialPayMode(tx: SalesTransactionRecord): EditPayMode {
  if (tx.paymentStatus === 'BELUM_DIBAYAR') return 'PIUTANG';
  const channels = [
    tx.cashAllocated > 0 ? 'TUNAI' : null,
    tx.qrisAllocated > 0 ? 'QRIS' : null,
    tx.transferAllocated > 0 ? 'TRANSFER' : null,
  ].filter(Boolean) as EditPayMode[];
  if (channels.length > 1) return 'CAMPUR';
  return channels[0] ?? 'TUNAI';
}

export function PenjualanPage() {
  const { user } = useAuth();
  const {
    salesTransactions,
    appUsers,
    customers,
    products,
    depositAccounts,
    cashAccounts,
    discountRules,
    discountCodes,
    rewardRedemptions,
    searchPosProducts,
    canAccessModule,
    canViewSensitiveFinance,
    deletePosSalesByIds,
    updatePosSale,
  } = useEmuraData();

  const todayYmd = getTodayJakartaYmd();
  const [period, setPeriod] = useState<SalesListPeriod>('harian');
  const [dailyDate, setDailyDate] = useState<string>(todayYmd);
  const [monthlyValue, setMonthlyValue] = useState<string>(todayYmd.slice(0, 7));
  const [rangeStart, setRangeStart] = useState<string>(`${todayYmd.slice(0, 7)}-01`);
  const [rangeEnd, setRangeEnd] = useState<string>(todayYmd);
  const [selectedCashierId, setSelectedCashierId] = useState<string>('ALL');
  const [itemTypeFilter, setItemTypeFilter] = useState<CashierItemTypeFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteReason, setDeleteReason] = useState<string>('');
  const [confirmRowId, setConfirmRowId] = useState<string | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const allowDelete = user ? canDeleteSalesFromList(user.role) : false;
  const allowEditSale = user ? canEditSalesFromList(user.role) : false;
  const allowSensitiveFinance = canViewSensitiveFinance();
  const isCashierOnly = user?.role === 'KASIR';

  const [editingTx, setEditingTx] = useState<SalesTransactionRecord | null>(null);
  const [editCashierId, setEditCashierId] = useState<string>('');
  const [editSaleDate, setEditSaleDate] = useState<string>('');
  const [editCustomerId, setEditCustomerId] = useState<string>('');
  const [editRows, setEditRows] = useState<EditSaleRow[]>([]);
  const [editSearchResults, setEditSearchResults] = useState<Record<string, ProductItem[]>>({});
  const [editProductCache, setEditProductCache] = useState<Record<string, ProductItem>>({});
  const [editPromoCode, setEditPromoCode] = useState<string>('');
  const [editVoucherId, setEditVoucherId] = useState<string>('');
  const [editPayMode, setEditPayMode] = useState<EditPayMode>('TUNAI');
  const [editCashTendered, setEditCashTendered] = useState<string>('0');
  const [editQrisAmount, setEditQrisAmount] = useState<string>('0');
  const [editTransferAmount, setEditTransferAmount] = useState<string>('0');
  const [editCashAccountId, setEditCashAccountId] = useState<string>('');
  const [editQrisAccountId, setEditQrisAccountId] = useState<string>('');
  const [editTransferAccountId, setEditTransferAccountId] = useState<string>('');
  const [isUpdatingSale, setIsUpdatingSale] = useState<boolean>(false);
  const [editFeedback, setEditFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const editCashierOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const acc of appUsers) {
      if (acc.role === 'GUDANG') continue;
      map.set(acc.id, {
        id: acc.id,
        label: `${acc.fullName} (${acc.role})`,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [appUsers]);

  const activeDepositAccounts = useMemo(
    () => depositAccounts.filter((d) => d.isActive !== false),
    [depositAccounts]
  );

  const digitalCatalogProducts = useMemo(
    () => products.filter((p) => p.isActive && p.productType === 'SALDO_DIGITAL'),
    [products]
  );

  const tunaiCashAccounts = useMemo(
    () => sortTunaiCashAccounts(cashAccounts.filter((a) => a.isActive !== false)),
    [cashAccounts]
  );

  const qrisCashAccounts = useMemo(() => {
    const active = cashAccounts.filter((a) => a.isActive !== false);
    const preferred = active.filter(
      (a) => a.type === 'QRIS' || a.type === 'EWALLET' || a.type === 'BANK'
    );
    return preferred.length > 0 ? preferred : active;
  }, [cashAccounts]);

  const transferCashAccounts = useMemo(() => {
    const active = cashAccounts.filter((a) => a.isActive !== false);
    const preferred = active.filter(
      (a) => a.type === 'BANK' || a.type === 'EWALLET' || a.type === 'QRIS'
    );
    return preferred.length > 0 ? preferred : active;
  }, [cashAccounts]);

  // Stok & Saldo Deposit yang sebelumnya terpakai di nota yang sedang diedit
  // (otomatis dikembalikan saat simpan perubahan sehingga stok/saldo tetap valid)
  const originalRestored = useMemo(() => {
    const qtyByProd = new Map<string, number>();
    const modalByDep = new Map<string, number>();
    if (!editingTx) return { qtyByProd, modalByDep };
    for (const it of editingTx.items) {
      if (it.productType === 'FISIK' && it.productId) {
        qtyByProd.set(it.productId, (qtyByProd.get(it.productId) ?? 0) + (Number(it.qty) || 0));
      }
      if (it.productType === 'SALDO_DIGITAL') {
        const prod = it.productId ? products.find((p) => p.id === it.productId) : undefined;
        const depId = it.depositAccountId ?? prod?.depositAccountId;
        if (depId) {
          const modal = roundCurrency((Number(it.purchasePrice) || 0) * (Number(it.qty) || 0));
          modalByDep.set(depId, roundCurrency((modalByDep.get(depId) ?? 0) + modal));
        }
      }
    }
    return { qtyByProd, modalByDep };
  }, [editingTx, products]);

  const getEffectiveProduct = (productId: string | null): ProductItem | undefined => {
    if (!productId || productId === DIRECT_DEPOSIT_PRODUCT_ID) return undefined;
    return products.find((p) => p.id === productId) ?? editProductCache[productId];
  };

  const getEffectiveStockToko = (prod: ProductItem): number => {
    const { stockToko } = resolveProductStocks(prod);
    return Math.round((stockToko + (originalRestored.qtyByProd.get(prod.id) ?? 0)) * 1000) / 1000;
  };

  const getEffectiveDepositBalance = (depId: string): number => {
    const dep = depositAccounts.find((d) => d.id === depId);
    if (!dep) return 0;
    return roundCurrency(dep.balance + (originalRestored.modalByDep.get(depId) ?? 0));
  };

  const handleOpenEdit = (tx: SalesTransactionRecord) => {
    const defaultDepId = activeDepositAccounts[0]?.id ?? depositAccounts[0]?.id ?? '';
    const initialRows: EditSaleRow[] = tx.items.map((it) => {
      const isDirect =
        it.sku === 'DEP-DIRECT' || !it.productId || it.productId === DIRECT_DEPOSIT_PRODUCT_ID;
      return {
        rowId: makeEditRowId(),
        mode: it.productType,
        productId: isDirect ? null : it.productId,
        isDirectDeposit: isDirect,
        searchText: isDirect ? '' : it.itemName,
        customItemName: it.itemName,
        depositAccountId: it.depositAccountId ?? defaultDepId,
        qty: String(it.qty),
        unitPrice: String(it.unitPrice),
        purchasePrice: String(it.purchasePrice),
        discountPerUnit: '0',
      };
    });

    const initialPayMode = detectInitialPayMode(tx);
    const defaultCashId =
      (tx.cashAccountId && tunaiCashAccounts.some((a) => a.id === tx.cashAccountId)
        ? tx.cashAccountId
        : undefined) ??
      tunaiCashAccounts[0]?.id ??
      '';
    const defaultQrisId = tx.qrisAccountId ?? qrisCashAccounts[0]?.id ?? '';
    const defaultTrfId = tx.transferAccountId ?? transferCashAccounts[0]?.id ?? '';

    setEditingTx(tx);
    setEditCashierId(tx.cashierId);
    setEditSaleDate(tx.saleDate || resolveSaleTransactionYmd(tx));
    setEditCustomerId(tx.customerId ?? VIRTUAL_UMUM_ID);
    setEditRows(initialRows);
    setEditSearchResults({});
    setEditProductCache({});
    setEditPromoCode(tx.promoCode ?? '');
    setEditVoucherId(tx.rewardRedemptionId ?? '');
    setEditPayMode(initialPayMode);
    setEditCashTendered(
      tx.cashAllocated > 0 ? String(roundCurrency(tx.cashAllocated + (tx.changeDue || 0))) : '0'
    );
    setEditQrisAmount(String(tx.qrisAllocated || 0));
    setEditTransferAmount(String(tx.transferAllocated || 0));
    setEditCashAccountId(defaultCashId);
    setEditQrisAccountId(defaultQrisId);
    setEditTransferAccountId(defaultTrfId);
    setEditFeedback(null);
  };

  const handleEditSearchPhysical = async (rowId: string, query: string) => {
    setEditRows((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, searchText: query } : r))
    );
    if (!query.trim()) {
      setEditSearchResults((prev) => ({ ...prev, [rowId]: [] }));
      return;
    }
    const page = await searchPosProducts({ query, offset: 0, limit: 10 });
    setEditSearchResults((prev) => ({ ...prev, [rowId]: page.items }));
  };

  const handleSelectPhysicalProduct = (rowId: string, prod: ProductItem) => {
    setEditProductCache((prev) => ({ ...prev, [prod.id]: prod }));
    setEditRows((prev) =>
      prev.map((r) =>
        r.rowId === rowId
          ? {
              ...r,
              mode: 'FISIK',
              isDirectDeposit: false,
              productId: prod.id,
              searchText: prod.name,
              customItemName: prod.name,
              unitPrice: String(prod.sellingPrice),
              purchasePrice: String(prod.purchasePrice),
              discountPerUnit: '0',
            }
          : r
      )
    );
    setEditSearchResults((prev) => ({ ...prev, [rowId]: [] }));
  };

  const handleAddEditRow = (mode: ProductType) => {
    const defaultDepId = activeDepositAccounts[0]?.id ?? depositAccounts[0]?.id ?? '';
    setEditRows((prev) => [
      ...prev,
      {
        rowId: makeEditRowId(),
        mode,
        productId: null,
        isDirectDeposit: mode === 'SALDO_DIGITAL',
        searchText: '',
        customItemName: '',
        depositAccountId: mode === 'SALDO_DIGITAL' ? defaultDepId : '',
        qty: '1',
        unitPrice: '0',
        purchasePrice: '0',
        discountPerUnit: '0',
      },
    ]);
  };

  const handleRemoveEditRow = (rowId: string) => {
    setEditRows((prev) => (prev.length > 1 ? prev.filter((r) => r.rowId !== rowId) : prev));
  };

  const editCustomer = useMemo(() => {
    if (!editCustomerId || editCustomerId === VIRTUAL_UMUM_ID) return null;
    return customers.find((c) => c.id === editCustomerId) ?? null;
  }, [editCustomerId, customers]);

  const editAvailableVouchers = useMemo(() => {
    if (!editingTx) return [];
    return rewardRedemptions.filter(
      (r) =>
        r.rewardType === 'DISKON_TAGIHAN' &&
        (!r.isUsed || r.id === editingTx.rewardRedemptionId) &&
        (!editCustomer || r.customerId === editCustomer.id)
    );
  }, [rewardRedemptions, editingTx, editCustomer]);

  const editPreview = useMemo(() => {
    const cartItems: CartItem[] = [];
    for (const row of editRows) {
      const qty = Math.max(0, Number(row.qty) || 0);
      const unitPrice = Math.max(0, Number(row.unitPrice) || 0);
      const purchasePrice = Math.max(0, Number(row.purchasePrice) || 0);
      const discUnit = Math.max(0, Number(row.discountPerUnit) || 0);
      if (row.mode === 'SALDO_DIGITAL' && row.isDirectDeposit) {
        const dep = depositAccounts.find((d) => d.id === row.depositAccountId);
        cartItems.push({
          lineId: row.rowId,
          product: {
            id: DIRECT_DEPOSIT_PRODUCT_ID,
            sku: 'DEP-DIRECT',
            barcode: '',
            name: row.customItemName.trim() || `Penjualan Saldo ${dep ? resolveDepositBalanceName(dep) : ''}`,
            productType: 'SALDO_DIGITAL',
            categoryCode: 'SLD',
            categoryName: 'Saldo Digital',
            brandName: dep?.provider ?? '',
            unitName: 'TRX',
            supplierName: dep?.provider ?? '',
            purchasePrice,
            sellingPrice: unitPrice,
            stockQty: 0,
            minimumStock: 0,
            rackLocation: 'DEPOSIT',
            soldQty: 0,
            soldRevenue: 0,
            isActive: true,
          },
          qty,
          discountPerUnit: discUnit,
          depositAccountId: row.depositAccountId || null,
          isDirectDeposit: true,
          customItemName: row.customItemName,
          customPurchasePrice: purchasePrice,
          customSellingPrice: unitPrice,
        });
      } else if (row.productId) {
        const prod = getEffectiveProduct(row.productId);
        if (prod) {
          cartItems.push({
            lineId: row.rowId,
            product: { ...prod, sellingPrice: unitPrice, purchasePrice },
            qty,
            discountPerUnit: discUnit,
            depositAccountId: prod.productType === 'SALDO_DIGITAL' ? row.depositAccountId || prod.depositAccountId : null,
            isDirectDeposit: false,
            customPurchasePrice: purchasePrice,
            customSellingPrice: unitPrice,
          });
        }
      }
    }

    const cartSummary = calculateCartSummary(cartItems);
    const customerDisc = resolveCustomerDiscount({
      customer: editCustomer,
      rules: discountRules,
      subtotalAfterItemDiscount: cartSummary.grandTotal,
    });
    const subtotalAfterLevel = Math.max(0, cartSummary.grandTotal - customerDisc.totalCustomerDiscount);
    const cleanPromo = normalizePromoCode(editPromoCode);
    const promoEval = cleanPromo
      ? resolvePromoCodeDiscount({
          codeInput: cleanPromo,
          promoCodes: discountCodes,
          items: cartItems,
          customer: editCustomer,
          referenceDate: new Date(`${editSaleDate || todayYmd}T12:00:00+07:00`),
        })
      : null;
    const promoDiscount = promoEval?.valid
      ? roundCurrency(Math.min(promoEval.discountAmount, subtotalAfterLevel))
      : 0;
    const subtotalAfterPromo = Math.max(0, subtotalAfterLevel - promoDiscount);
    const selectedVoucher = editVoucherId
      ? rewardRedemptions.find((r) => r.id === editVoucherId)
      : undefined;
    const voucherDiscount = selectedVoucher
      ? roundCurrency(Math.min(selectedVoucher.discountAmount, subtotalAfterPromo))
      : 0;
    const grandTotal = roundCurrency(Math.max(0, subtotalAfterPromo - voucherDiscount));
    const cogsTotal = roundCurrency(
      cartItems.reduce((s, c) => s + (c.customPurchasePrice ?? c.product.purchasePrice) * c.qty, 0)
    );
    const grossProfit = roundCurrency(grandTotal - cogsTotal);

    const isUnpaid = editPayMode === 'PIUTANG';
    const cashNum = editPayMode === 'TUNAI' || editPayMode === 'CAMPUR' ? Math.max(0, Number(editCashTendered) || 0) : 0;
    const qrisNum = editPayMode === 'QRIS' || editPayMode === 'CAMPUR' ? Math.max(0, Number(editQrisAmount) || 0) : 0;
    const trfNum = editPayMode === 'TRANSFER' || editPayMode === 'CAMPUR' ? Math.max(0, Number(editTransferAmount) || 0) : 0;
    const paymentBreakdown = calculateSplitPayment({
      grandTotal,
      cashTendered: cashNum,
      qrisAmount: qrisNum,
      transferAmount: trfNum,
      isUnpaidMode: isUnpaid,
    });

    return {
      cartSummary,
      customerDisc,
      promoEval,
      promoDiscount,
      voucherDiscount,
      grandTotal,
      cogsTotal,
      grossProfit,
      paymentBreakdown,
      isUnpaid,
      cashNum,
      qrisNum,
      trfNum,
    };
  }, [
    editRows,
    depositAccounts,
    products,
    editProductCache,
    editCustomer,
    discountRules,
    editPromoCode,
    discountCodes,
    editSaleDate,
    todayYmd,
    editVoucherId,
    rewardRedemptions,
    editPayMode,
    editCashTendered,
    editQrisAmount,
    editTransferAmount,
  ]);

  const handleSelectEditPayMode = (mode: EditPayMode) => {
    setEditPayMode(mode);
    const totalStr = String(editPreview.grandTotal);
    if (mode === 'TUNAI') {
      setEditCashTendered(totalStr);
      setEditQrisAmount('0');
      setEditTransferAmount('0');
      if (!editCashAccountId && tunaiCashAccounts[0]) {
        setEditCashAccountId(tunaiCashAccounts[0].id);
      }
    } else if (mode === 'QRIS') {
      setEditCashTendered('0');
      setEditQrisAmount(totalStr);
      setEditTransferAmount('0');
      if (!editQrisAccountId && qrisCashAccounts[0]) {
        setEditQrisAccountId(qrisCashAccounts[0].id);
      }
    } else if (mode === 'TRANSFER') {
      setEditCashTendered('0');
      setEditQrisAmount('0');
      setEditTransferAmount(totalStr);
      if (!editTransferAccountId && transferCashAccounts[0]) {
        setEditTransferAccountId(transferCashAccounts[0].id);
      }
    } else if (mode === 'CAMPUR') {
      if (!editCashAccountId && tunaiCashAccounts[0]) {
        setEditCashAccountId(tunaiCashAccounts[0].id);
      }
      if (!editQrisAccountId && qrisCashAccounts[0]) {
        setEditQrisAccountId(qrisCashAccounts[0].id);
      }
      if (!editTransferAccountId && transferCashAccounts[0]) {
        setEditTransferAccountId(transferCashAccounts[0].id);
      }
    } else if (mode === 'PIUTANG') {
      setEditCashTendered('0');
      setEditQrisAmount('0');
      setEditTransferAmount('0');
    }
  };

  const handleEditExactCash = () => {
    const remaining = roundCurrency(
      Math.max(
        0,
        editPreview.grandTotal -
          (editPayMode === 'CAMPUR'
            ? (Number(editQrisAmount) || 0) + (Number(editTransferAmount) || 0)
            : 0)
      )
    );
    if (editPayMode === 'QRIS') {
      setEditQrisAmount(String(editPreview.grandTotal));
    } else if (editPayMode === 'TRANSFER') {
      setEditTransferAmount(String(editPreview.grandTotal));
    } else {
      setEditCashTendered(String(remaining));
    }
  };

  const handleSaveEdit = async () => {
    if (!editingTx) return;
    if (editRows.length === 0) {
      setEditFeedback({ ok: false, text: 'Nota harus memiliki minimal 1 item barang atau saldo digital.' });
      return;
    }

    const mappedItems = [];
    for (const row of editRows) {
      const qty = Number(row.qty) || 0;
      if (qty <= 0) {
        setEditFeedback({ ok: false, text: 'Qty setiap item harus lebih dari 0.' });
        return;
      }
      const unitPrice = Math.max(0, Number(row.unitPrice) || 0);
      const purchasePrice = Math.max(0, Number(row.purchasePrice) || 0);
      const discountPerUnit = Math.max(0, Number(row.discountPerUnit) || 0);

      if (row.mode === 'SALDO_DIGITAL' && row.isDirectDeposit) {
        if (!row.depositAccountId) {
          setEditFeedback({ ok: false, text: 'Pilih Akun Deposit untuk baris Jual Saldo Langsung.' });
          return;
        }
        mappedItems.push({
          productId: null,
          isDirectDeposit: true,
          depositAccountId: row.depositAccountId,
          customItemName: row.customItemName.trim(),
          customPurchasePrice: purchasePrice,
          customSellingPrice: unitPrice,
          qty,
          discountPerUnit,
        });
      } else {
        if (!row.productId) {
          setEditFeedback({ ok: false, text: 'Pilih produk pada setiap baris item sebelum menyimpan.' });
          return;
        }
        mappedItems.push({
          productId: row.productId,
          isDirectDeposit: false,
          depositAccountId: row.mode === 'SALDO_DIGITAL' ? row.depositAccountId || null : null,
          customPurchasePrice: purchasePrice,
          customSellingPrice: unitPrice,
          qty,
          discountPerUnit,
        });
      }
    }

    setIsUpdatingSale(true);
    setEditFeedback(null);
    try {
      const res = await updatePosSale(editingTx.id, {
        cashierId: editCashierId,
        saleDate: editSaleDate,
        customerId: editCustomerId === VIRTUAL_UMUM_ID ? null : editCustomerId,
        items: mappedItems,
        isUnpaidMode: editPayMode === 'PIUTANG',
        cashTendered: editPreview.cashNum,
        qrisAmount: editPreview.qrisNum,
        transferAmount: editPreview.trfNum,
        cashAccountId:
          editPreview.paymentBreakdown.cashAllocated > 0 ? editCashAccountId || null : null,
        qrisAccountId: editPreview.qrisNum > 0 ? editQrisAccountId || null : null,
        transferAccountId: editPreview.trfNum > 0 ? editTransferAccountId || null : null,
        promoCode: editPromoCode.trim() || null,
        rewardRedemptionId: editVoucherId || null,
      });
      setEditFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setFeedback({ ok: true, text: res.message });
        setEditingTx(null);
        setEditFeedback(null);
      }
    } finally {
      setIsUpdatingSale(false);
    }
  };

  useEffect(() => {
    setSelectedIds([]);
    setConfirmRowId(null);
    setConfirmBatchDelete(false);
    setFeedback(null);
  }, [user?.id, user?.role]);

  const cashierOptions = useMemo(
    () =>
      buildCashierOptions({
        appUsers,
        transactions: salesTransactions,
        currentUser: user,
      }),
    [appUsers, salesTransactions, user]
  );

  const result = useMemo(
    () =>
      filterSalesList({
        transactions: salesTransactions,
        period,
        dailyDate,
        monthlyValue,
        rangeStart,
        rangeEnd,
        cashierId: selectedCashierId,
        itemTypeFilter,
        searchQuery,
        currentUser: user,
      }),
    [
      salesTransactions,
      period,
      dailyDate,
      monthlyValue,
      rangeStart,
      rangeEnd,
      selectedCashierId,
      itemTypeFilter,
      searchQuery,
      user,
    ]
  );

  // Bersihkan ID terpilih yang sudah tidak ada di daftar terfilter
  const visibleIdSet = useMemo(
    () => new Set(result.invoices.map((tx) => tx.id)),
    [result.invoices]
  );
  const activeSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  );
  const allVisibleSelected =
    result.invoices.length > 0 && activeSelectedIds.length === result.invoices.length;

  const selectedTotalOmzet = useMemo(() => {
    const pick = new Set(activeSelectedIds);
    return result.invoices
      .filter((tx) => pick.has(tx.id))
      .reduce((sum, tx) => sum + Number(tx.grandTotal || 0), 0);
  }, [result.invoices, activeSelectedIds]);

  if (!user || !canAccessModule('penjualan')) {
    return (
      <AccessDeniedView
        moduleName="Daftar Penjualan (POS)"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, KASIR"
      />
    );
  }

  const periodSlug =
    period === 'harian'
      ? dailyDate
      : period === 'bulanan'
        ? monthlyValue
        : `${rangeStart}_sd_${rangeEnd}`;

  const handleToggleAll = () => {
    setConfirmBatchDelete(false);
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(result.invoices.map((tx) => tx.id));
    }
  };

  const handleToggleRow = (saleId: string) => {
    setConfirmBatchDelete(false);
    setSelectedIds((prev) =>
      prev.includes(saleId) ? prev.filter((id) => id !== saleId) : [...prev, saleId]
    );
  };

  const handleDeleteSingle = async (saleId: string) => {
    setIsDeleting(true);
    try {
      const res = await deletePosSalesByIds(
        [saleId],
        deleteReason.trim() || undefined
      );
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setConfirmRowId(null);
        setSelectedIds((prev) => prev.filter((id) => id !== saleId));
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeleteBatch = async () => {
    if (activeSelectedIds.length === 0) return;
    setIsDeleting(true);
    try {
      const res = await deletePosSalesByIds(
        activeSelectedIds,
        deleteReason.trim() || undefined
      );
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setConfirmBatchDelete(false);
        setSelectedIds([]);
        setDeleteReason('');
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handleExportXlsx = () => {
    const headers: string[] = [
      'No. Nota',
      'Tanggal Transaksi',
      'Waktu Input',
      'Kasir',
      'Pelanggan',
      'Daftar Item',
      'Metode Pembayaran',
      'Tunai (Rp)',
      'QRIS (Rp)',
      'Transfer (Rp)',
      'Piutang (Rp)',
      'Diskon (Rp)',
      'Total Nota (Rp)',
      ...(allowSensitiveFinance ? ['HPP (Rp)', 'Laba Kotor (Rp)'] : []),
      'Status',
    ];

    const rows: SpreadsheetCell[][] = result.invoices.map((tx) => {
      const itemDesc = tx.items
        .map((it) => `${it.itemName} (${formatNumberId(it.qty)})`)
        .join('; ');
      const grossProfit = Number(tx.grandTotal || 0) - Number(tx.cogsTotal || 0);
      return [
        tx.invoiceNumber,
        resolveSaleTransactionYmd(tx),
        formatJakartaDateTime(tx.createdAt),
        tx.cashierName,
        tx.customerName,
        itemDesc,
        describePaymentSummary(tx),
        tx.cashAllocated,
        tx.qrisAllocated,
        tx.transferAllocated,
        tx.receivableAmount,
        tx.discountTotal,
        tx.grandTotal,
        ...(allowSensitiveFinance ? [tx.cogsTotal, grossProfit] : []),
        tx.paymentStatus,
      ];
    });

    downloadXlsxFile(`daftar-penjualan-pos-${periodSlug}.xlsx`, [
      { name: 'Penjualan POS', headers, rows },
    ]);
    setFeedback({
      ok: true,
      text: `File Excel daftar-penjualan-pos-${periodSlug}.xlsx berhasil diunduh (${result.invoices.length} nota).`,
    });
  };

  const handleExportCsv = () => {
    const headers: string[] = [
      'No. Nota',
      'Tanggal Transaksi',
      'Kasir',
      'Pelanggan',
      'Daftar Item',
      'Metode Pembayaran',
      'Tunai',
      'QRIS',
      'Transfer',
      'Piutang',
      'Total Nota',
      'Status',
    ];
    const rows: SpreadsheetCell[][] = result.invoices.map((tx) => [
      tx.invoiceNumber,
      resolveSaleTransactionYmd(tx),
      tx.cashierName,
      tx.customerName,
      tx.items.map((it) => `${it.itemName} (${formatNumberId(it.qty)})`).join('; '),
      describePaymentSummary(tx),
      tx.cashAllocated,
      tx.qrisAllocated,
      tx.transferAllocated,
      tx.receivableAmount,
      tx.grandTotal,
      tx.paymentStatus,
    ]);
    downloadCsvFile(`daftar-penjualan-pos-${periodSlug}.csv`, headers, rows);
    setFeedback({
      ok: true,
      text: `File CSV daftar-penjualan-pos-${periodSlug}.csv berhasil diunduh (${result.invoices.length} nota).`,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Daftar Penjualan (Kasir POS)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Pantau riwayat penjualan Kasir POS per Harian, Bulanan, dan Range Tanggal.{' '}
            {allowDelete
              ? 'Penghapusan transaksi otomatis menyelaraskan Stok Toko, Saldo Deposit, KAS, Piutang, Poin, Jurnal GL, Laba/Rugi, Neraca, Buku Kas & Rekap Harian.'
              : 'Menampilkan daftar nota transaksi sesuai hak akses akun Anda.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportXlsx}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432] whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            <span>Ekspor XLSX</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Ekspor CSV</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Filter Periode (Harian, Bulanan, Range Tanggal) & Pencarian */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span>Periode Daftar Penjualan</span>
            </span>
            <div
              role="group"
              aria-label="Filter periode penjualan"
              className="inline-flex rounded-lg bg-slate-100 p-1"
            >
              {PERIOD_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setPeriod(tab.id);
                    setConfirmBatchDelete(false);
                    setConfirmRowId(null);
                  }}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    period === tab.id
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {period === 'harian' && (
              <div>
                <label
                  htmlFor="penjualan-daily-date"
                  className="mb-1 block text-xs font-semibold text-slate-600"
                >
                  Tanggal
                </label>
                <input
                  id="penjualan-daily-date"
                  type="date"
                  value={dailyDate}
                  onChange={(e) => setDailyDate(e.target.value)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {period === 'bulanan' && (
              <div>
                <label
                  htmlFor="penjualan-monthly-input"
                  className="mb-1 block text-xs font-semibold text-slate-600"
                >
                  Bulan
                </label>
                <input
                  id="penjualan-monthly-input"
                  type="month"
                  value={monthlyValue}
                  onChange={(e) => setMonthlyValue(e.target.value)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {period === 'rentang' && (
              <>
                <div>
                  <label
                    htmlFor="penjualan-range-start"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    Dari Tanggal
                  </label>
                  <input
                    id="penjualan-range-start"
                    type="date"
                    value={rangeStart}
                    onChange={(e) => setRangeStart(e.target.value)}
                    className="h-10 rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="penjualan-range-end"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    Sampai Tanggal
                  </label>
                  <input
                    id="penjualan-range-end"
                    type="date"
                    value={rangeEnd}
                    onChange={(e) => setRangeEnd(e.target.value)}
                    className="h-10 rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label
                htmlFor="penjualan-cashier-filter"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Kasir
              </label>
              {isCashierOnly ? (
                <div
                  id="penjualan-cashier-filter"
                  className="flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800 whitespace-nowrap"
                >
                  {user.fullName} (KASIR)
                </div>
              ) : (
                <select
                  id="penjualan-cashier-filter"
                  value={selectedCashierId}
                  onChange={(e) => setSelectedCashierId(e.target.value)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  <option value="ALL">Semua Kasir</option>
                  {cashierOptions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div>
              <label
                htmlFor="penjualan-type-filter"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Jenis Item
              </label>
              <select
                id="penjualan-type-filter"
                value={itemTypeFilter}
                onChange={(e) => setItemTypeFilter(e.target.value as 'ALL' | ProductType)}
                className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="ALL">Semua Produk</option>
                <option value="FISIK">Barang Fisik</option>
                <option value="SALDO_DIGITAL">Saldo Digital</option>
              </select>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Cari nota, pelanggan, kasir, atau produk"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari No. Nota, Pelanggan, Kasir, atau Nama Item..."
              className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
            />
          </div>

          <div className="text-xs text-slate-500">
            {result.range.isValid ? (
              <span>
                Periode aktif: <strong className="text-slate-800">{result.range.displayLabel}</strong>
              </span>
            ) : (
              <span className="font-semibold text-rose-700">{result.range.validationError}</span>
            )}
          </div>
        </div>
      </section>

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Total Omzet Penjualan</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#0B5B43] tabular-nums">
            {formatRupiah(result.totals.totalOmzet)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {formatNumberId(result.totals.invoiceCount)} nota transaksi aktif
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Pembayaran Tunai</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatRupiah(result.totals.cashTotal)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Masuk langsung ke rekening KAS Tunai
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">QRIS &amp; Transfer Bank</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatRupiah(result.totals.qrisTotal + result.totals.transferTotal)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
            QRIS {formatRupiah(result.totals.qrisTotal)} · Trf {formatRupiah(result.totals.transferTotal)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Saldo Digital &amp; Barang Fisik</div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
            Digital: {formatRupiah(result.totals.digitalOmzet)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-600 tabular-nums">
            Fisik: {formatRupiah(result.totals.physicalOmzet)}
            {result.totals.receivableTotal > 0
              ? ` · Piutang ${formatRupiah(result.totals.receivableTotal)}`
              : ''}
          </div>
        </div>
      </div>

      {/* Bilah Aksi Hapus Terpilih (Khusus Master / Owner / Admin) */}
      {allowDelete && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <ReceiptText className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
                <span>Hapus Transaksi Terintegrasi:</span>
              </div>
              <input
                type="text"
                aria-label="Alasan penghapusan transaksi"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Alasan penghapusan (opsional, misal: salah input nominal/tanggal)..."
                className="h-9 flex-1 min-w-[220px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeSelectedIds.length > 0 && !confirmBatchDelete && (
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => {
                    setConfirmRowId(null);
                    setConfirmBatchDelete(true);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hapus Terpilih ({activeSelectedIds.length} Nota)</span>
                </button>
              )}
            </div>
          </div>

          {confirmBatchDelete && activeSelectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                <span>
                  Yakin menghapus <strong>{activeSelectedIds.length} nota penjualan</strong> senilai{' '}
                  <strong className="font-mono">{formatRupiah(selectedTotalOmzet)}</strong>?
                  Stok Toko, Saldo Deposit Digital, Saldo KAS (Tunai/QRIS/Transfer), Piutang/Poin pelanggan, Voucher, Jurnal GL, Laba/Rugi, Neraca, Buku Kas &amp; Rekap Harian akan otomatis diselaraskan.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setConfirmBatchDelete(false)}
                  className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleDeleteBatch}
                  className="h-8 rounded-md bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {isDeleting ? 'Menghapus...' : `Ya, Hapus ${activeSelectedIds.length} Nota`}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Tabel Daftar Penjualan POS */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            List Transaksi Penjualan Kasir POS
          </h2>
          <span className="font-mono text-xs text-slate-500">
            {formatNumberId(result.invoices.length)} nota ditampilkan
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                {allowDelete && (
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Pilih semua transaksi pada daftar"
                      checked={allVisibleSelected}
                      onChange={handleToggleAll}
                      className="h-4 w-4 rounded border-slate-300 text-[#0B5B43] focus:ring-[#0B5B43]"
                    />
                  </th>
                )}
                <th className="px-4 py-3 font-semibold">No. Nota &amp; Tanggal</th>
                <th className="px-4 py-3 font-semibold">Kasir</th>
                <th className="px-4 py-3 font-semibold">Pelanggan</th>
                <th className="px-4 py-3 font-semibold">Rincian Item &amp; Pembayaran</th>
                <th className="px-4 py-3 text-right font-semibold">Total Nota</th>
                {allowSensitiveFinance && (
                  <th className="px-4 py-3 text-right font-semibold">Laba Kotor</th>
                )}
                {(allowDelete || allowEditSale) && <th className="px-4 py-3 text-right font-semibold">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.invoices.length === 0 ? (
                <tr>
                  <td
                    colSpan={5 + (allowDelete ? 2 : 0) + (allowSensitiveFinance ? 1 : 0)}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    Belum ada transaksi penjualan Kasir POS yang sesuai dengan periode &amp; filter yang dipilih.
                  </td>
                </tr>
              ) : (
                result.invoices.map((tx) => {
                  const txYmd = resolveSaleTransactionYmd(tx);
                  const isChecked = activeSelectedIds.includes(tx.id);
                  const isConfirmingThis = confirmRowId === tx.id;
                  const grossProfit = Number(tx.grandTotal || 0) - Number(tx.cogsTotal || 0);
                  return (
                    <tr
                      key={tx.id}
                      className={isChecked ? 'bg-emerald-50/40' : 'hover:bg-slate-50/70'}
                    >
                      {allowDelete && (
                        <td className="px-4 py-3 align-top">
                          <input
                            type="checkbox"
                            aria-label={`Pilih nota ${tx.invoiceNumber}`}
                            checked={isChecked}
                            onChange={() => handleToggleRow(tx.id)}
                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0B5B43] focus:ring-[#0B5B43]"
                          />
                        </td>
                      )}
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-900">
                          {tx.invoiceNumber}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {txYmd} · {formatJakartaDateTime(tx.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-800">{tx.cashierName}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {tx.cashierRole}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-800">{tx.customerName}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {tx.paymentStatus === 'BELUM_DIBAYAR'
                            ? 'PIUTANG'
                            : tx.paymentStatus === 'SEBAGIAN'
                              ? 'SEBAGIAN'
                              : 'LUNAS'}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="space-y-0.5 text-slate-800">
                          {tx.items.map((it) => (
                            <div key={it.id} className="flex flex-wrap items-baseline gap-x-1.5">
                              <span className="font-semibold">{it.itemName}</span>
                              <span className="font-mono text-[11px] text-slate-500">
                                ({formatNumberId(it.qty)} × {formatRupiah(it.unitPrice)})
                              </span>
                              {it.productType === 'SALDO_DIGITAL' && it.depositAccountName && (
                                <span className="font-mono text-[11px] text-amber-800">
                                  [{it.depositAccountName}]
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          {describePaymentSummary(tx)}
                          {tx.discountTotal > 0 ? ` · Diskon ${formatRupiah(tx.discountTotal)}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(tx.grandTotal)}
                      </td>
                      {allowSensitiveFinance && (
                        <td className="px-4 py-3 align-top text-right font-mono font-semibold text-[#0B5B43] tabular-nums whitespace-nowrap">
                          {formatRupiah(grossProfit)}
                        </td>
                      )}
                      {(allowDelete || allowEditSale) && (
                        <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            {allowEditSale && (
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => handleOpenEdit(tx)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                                <span>Edit</span>
                              </button>
                            )}
                            {allowDelete && (
                              isConfirmingThis ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmRowId(null)}
                                    className="h-7 rounded border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                                  >
                                    Batal
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => handleDeleteSingle(tx.id)}
                                    className="h-7 rounded bg-rose-600 px-2.5 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                                  >
                                    {isDeleting ? '...' : 'Ya, Hapus'}
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => {
                                    setConfirmBatchDelete(false);
                                    setConfirmRowId(tx.id);
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
                                >
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                  <span>Hapus</span>
                                </button>
                              )
                            )}
                          </div>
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

      {/* Modal Edit Lengkap Transaksi Penjualan (Khusus Master & Owner) */}
      {editingTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            {/* Header Modal */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-6 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Edit Nota Penjualan:{' '}
                  <span className="font-mono text-[#0B5B43]">{editingTx.invoiceNumber}</span>
                </h3>
                <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                  {resolveSaleTransactionYmd(editingTx)} · {formatJakartaDateTime(editingTx.createdAt)} ·
                  Khusus Master &amp; Owner (nomor nota tetap)
                </p>
              </div>
              <div className="flex items-center gap-4">
                <div className="text-right text-xs">
                  <div className="text-slate-500">
                    Total Lama:{' '}
                    <span className="font-mono font-semibold text-slate-700 tabular-nums">
                      {formatRupiah(editingTx.grandTotal)}
                    </span>
                  </div>
                  <div className="text-slate-900">
                    Total Baru:{' '}
                    <strong className="font-mono text-sm font-bold text-[#0B5B43] tabular-nums">
                      {formatRupiah(editPreview.grandTotal)}
                    </strong>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingTx(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Body Scrollable */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {editFeedback && (
                <div
                  role="alert"
                  className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                    editFeedback.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-rose-200 bg-rose-50 text-rose-900'
                  }`}
                >
                  {editFeedback.text}
                </div>
              )}

              {/* 1. Metadata Transaksi */}
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-cashier-select"
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                  >
                    <UserCheck className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                    <span>Nama Kasir Penjualan *</span>
                  </label>
                  <select
                    id="edit-cashier-select"
                    value={editCashierId}
                    onChange={(e) => setEditCashierId(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                  >
                    {editCashierOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-sale-date"
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                  >
                    <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                    <span>Tanggal Penjualan *</span>
                  </label>
                  <input
                    id="edit-sale-date"
                    type="date"
                    max={todayYmd}
                    value={editSaleDate}
                    onChange={(e) => setEditSaleDate(e.target.value || todayYmd)}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-customer-select"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Pelanggan
                  </label>
                  <select
                    id="edit-customer-select"
                    value={editCustomerId}
                    onChange={(e) => {
                      const nextCid = e.target.value;
                      setEditCustomerId(nextCid);
                      setEditVoucherId('');
                      if (nextCid === VIRTUAL_UMUM_ID && editPayMode === 'PIUTANG') {
                        handleSelectEditPayMode('TUNAI');
                      }
                    }}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                  >
                    <option value={VIRTUAL_UMUM_ID}>UMUM (Pelanggan Umum)</option>
                    {customers
                      .filter((c) => c.code !== 'UMUM')
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.code} · {c.level})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {/* 2. Rincian Item Penjualan (Fisik & Saldo Digital) */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-visible">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Rincian Item Penjualan ({editRows.length} baris)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Tambah, hapus, atau ubah item Fisik &amp; Saldo Digital beserta qty dan harga.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleAddEditRow('FISIK')}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-[11px] font-bold text-[#0B5B43] hover:bg-emerald-100 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Tambah Barang Fisik</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddEditRow('SALDO_DIGITAL')}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 text-[11px] font-bold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Tambah Saldo Digital</span>
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-slate-100">
                  {editRows.map((row, idx) => {
                    const selectedProd = getEffectiveProduct(row.productId);
                    const searchCandidates = editSearchResults[row.rowId] ?? [];
                    const qtyNum = Math.max(0, Number(row.qty) || 0);
                    const priceNum = Math.max(0, Number(row.unitPrice) || 0);
                    const discNum = Math.max(0, Number(row.discountPerUnit) || 0);
                    const lineNet = roundCurrency(Math.max(0, priceNum - discNum) * qtyNum);

                    return (
                      <div key={row.rowId} className="p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-bold text-slate-400">
                              #{idx + 1}
                            </span>
                            <select
                              aria-label={`Jenis item baris ${idx + 1}`}
                              value={row.mode}
                              onChange={(e) => {
                                const nextMode = e.target.value as ProductType;
                                const defaultDepId =
                                  activeDepositAccounts[0]?.id ?? depositAccounts[0]?.id ?? '';
                                setEditRows((prev) =>
                                  prev.map((r) =>
                                    r.rowId === row.rowId
                                      ? {
                                          ...r,
                                          mode: nextMode,
                                          isDirectDeposit: nextMode === 'SALDO_DIGITAL',
                                          productId: null,
                                          searchText: '',
                                          customItemName: '',
                                          depositAccountId:
                                            nextMode === 'SALDO_DIGITAL' ? defaultDepId : '',
                                          unitPrice: '0',
                                          purchasePrice: '0',
                                          discountPerUnit: '0',
                                        }
                                      : r
                                  )
                                );
                              }}
                              className="h-8 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-bold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                            >
                              <option value="FISIK">Barang Fisik</option>
                              <option value="SALDO_DIGITAL">Saldo Digital</option>
                            </select>
                          </div>

                          {editRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveEditRow(row.rowId)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>Hapus Baris</span>
                            </button>
                          )}
                        </div>

                        {row.mode === 'FISIK' ? (
                          <div className="grid gap-3 md:grid-cols-12 md:items-end">
                            <div className="md:col-span-5 relative">
                              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                Produk Fisik *
                              </label>
                              {selectedProd ? (
                                <div className="flex h-9 items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3">
                                  <span className="truncate text-xs font-semibold text-slate-900">
                                    {selectedProd.name}
                                  </span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="font-mono text-[11px] font-semibold text-[#0B5B43] tabular-nums">
                                      Stok: {formatNumberId(getEffectiveStockToko(selectedProd))}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditRows((prev) =>
                                          prev.map((r) =>
                                            r.rowId === row.rowId
                                              ? { ...r, productId: null, searchText: '' }
                                              : r
                                          )
                                        )
                                      }
                                      className="text-[11px] font-bold text-slate-500 hover:text-rose-600"
                                    >
                                      Ganti
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="relative">
                                  <Search
                                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                                    aria-hidden="true"
                                  />
                                  <input
                                    type="text"
                                    value={row.searchText}
                                    onChange={(e) =>
                                      void handleEditSearchPhysical(row.rowId, e.target.value)
                                    }
                                    placeholder="Cari nama barang / SKU / barcode..."
                                    className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                                  />
                                  {searchCandidates.length > 0 && (
                                    <div className="absolute left-0 right-0 top-10 z-30 max-h-52 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg divide-y divide-slate-100">
                                      {searchCandidates.map((cand) => {
                                        const effToko = getEffectiveStockToko(cand);
                                        return (
                                          <button
                                            key={cand.id}
                                            type="button"
                                            onClick={() => handleSelectPhysicalProduct(row.rowId, cand)}
                                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                                          >
                                            <span className="truncate font-semibold text-slate-900">
                                              {cand.name}
                                            </span>
                                            <span className="font-mono text-[11px] text-slate-600 shrink-0 tabular-nums">
                                              {formatRupiah(cand.sellingPrice)} · Stok{' '}
                                              {formatNumberId(effToko)}
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="md:col-span-2">
                              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                Qty
                              </label>
                              <input
                                type="number"
                                min="0.001"
                                step="any"
                                value={row.qty}
                                onChange={(e) =>
                                  setEditRows((prev) =>
                                    prev.map((r) =>
                                      r.rowId === row.rowId ? { ...r, qty: e.target.value } : r
                                    )
                                  )
                                }
                                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                              />
                            </div>

                            <div className="md:col-span-2">
                              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                Harga Jual (Rp)
                              </label>
                              <input
                                type="number"
                                min="0"
                                value={row.unitPrice}
                                onChange={(e) =>
                                  setEditRows((prev) =>
                                    prev.map((r) =>
                                      r.rowId === row.rowId
                                        ? { ...r, unitPrice: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                              />
                            </div>

                            <div className="md:col-span-1">
                              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                Diskon/u
                              </label>
                              <input
                                type="number"
                                min="0"
                                value={row.discountPerUnit}
                                onChange={(e) =>
                                  setEditRows((prev) =>
                                    prev.map((r) =>
                                      r.rowId === row.rowId
                                        ? { ...r, discountPerUnit: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="h-9 w-full rounded-lg border border-slate-200 px-2 font-mono text-xs text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                              />
                            </div>

                            <div className="md:col-span-2 text-right">
                              <div className="text-[11px] text-slate-500">Subtotal</div>
                              <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                                {formatRupiah(lineNet)}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center gap-3 text-[11px]">
                              <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                                <input
                                  type="radio"
                                  checked={row.isDirectDeposit}
                                  onChange={() =>
                                    setEditRows((prev) =>
                                      prev.map((r) =>
                                        r.rowId === row.rowId
                                          ? {
                                              ...r,
                                              isDirectDeposit: true,
                                              productId: null,
                                            }
                                          : r
                                      )
                                    )
                                  }
                                />
                                <span>Jual Saldo Langsung</span>
                              </label>
                              {digitalCatalogProducts.length > 0 && (
                                <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                                  <input
                                    type="radio"
                                    checked={!row.isDirectDeposit}
                                    onChange={() => {
                                      const firstDig = digitalCatalogProducts[0];
                                      setEditRows((prev) =>
                                        prev.map((r) =>
                                          r.rowId === row.rowId
                                            ? {
                                                ...r,
                                                isDirectDeposit: false,
                                                productId: firstDig.id,
                                                customItemName: firstDig.name,
                                                depositAccountId:
                                                  firstDig.depositAccountId ?? r.depositAccountId,
                                                unitPrice: String(firstDig.sellingPrice),
                                                purchasePrice: String(firstDig.purchasePrice),
                                              }
                                            : r
                                        )
                                      );
                                    }}
                                  />
                                  <span>Pilih SKU Katalog Digital</span>
                                </label>
                              )}
                            </div>

                            <div className="grid gap-3 md:grid-cols-12 md:items-end">
                              <div className="md:col-span-3">
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                  Akun Deposit *
                                </label>
                                <select
                                  value={row.depositAccountId}
                                  onChange={(e) =>
                                    setEditRows((prev) =>
                                      prev.map((r) =>
                                        r.rowId === row.rowId
                                          ? { ...r, depositAccountId: e.target.value }
                                          : r
                                      )
                                    )
                                  }
                                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                                >
                                  {depositAccounts.map((dep) => (
                                    <option key={dep.id} value={dep.id}>
                                      {formatDepositDropdownLabel(dep, depositAccounts)} (
                                      {formatRupiah(getEffectiveDepositBalance(dep.id))})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="md:col-span-3">
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                  {row.isDirectDeposit ? 'Nama Layanan / Transaksi' : 'Produk Digital'}
                                </label>
                                {row.isDirectDeposit ? (
                                  <input
                                    type="text"
                                    value={row.customItemName}
                                    onChange={(e) =>
                                      setEditRows((prev) =>
                                        prev.map((r) =>
                                          r.rowId === row.rowId
                                            ? { ...r, customItemName: e.target.value }
                                            : r
                                        )
                                      )
                                    }
                                    placeholder="Misal: Isi Dana / Transfer Uang..."
                                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-xs text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                                  />
                                ) : (
                                  <select
                                    value={row.productId ?? ''}
                                    onChange={(e) => {
                                      const picked = digitalCatalogProducts.find(
                                        (p) => p.id === e.target.value
                                      );
                                      if (!picked) return;
                                      setEditRows((prev) =>
                                        prev.map((r) =>
                                          r.rowId === row.rowId
                                            ? {
                                                ...r,
                                                productId: picked.id,
                                                customItemName: picked.name,
                                                depositAccountId:
                                                  picked.depositAccountId ?? r.depositAccountId,
                                                unitPrice: String(picked.sellingPrice),
                                                purchasePrice: String(picked.purchasePrice),
                                              }
                                            : r
                                        )
                                      );
                                    }}
                                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                                  >
                                    {digitalCatalogProducts.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name} ({formatRupiah(p.sellingPrice)})
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>

                              <div className="md:col-span-1">
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                  Qty
                                </label>
                                <input
                                  type="number"
                                  min="0.001"
                                  step="any"
                                  value={row.qty}
                                  onChange={(e) =>
                                    setEditRows((prev) =>
                                      prev.map((r) =>
                                        r.rowId === row.rowId ? { ...r, qty: e.target.value } : r
                                      )
                                    )
                                  }
                                  className="h-9 w-full rounded-lg border border-slate-200 px-2 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                                />
                              </div>

                              <div className="md:col-span-2">
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                  Modal Deposit (Rp)
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  value={row.purchasePrice}
                                  onChange={(e) =>
                                    setEditRows((prev) =>
                                      prev.map((r) =>
                                        r.rowId === row.rowId
                                          ? { ...r, purchasePrice: e.target.value }
                                          : r
                                      )
                                    )
                                  }
                                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono text-xs text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                                />
                              </div>

                              <div className="md:col-span-2">
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                                  Harga Jual (Rp)
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  value={row.unitPrice}
                                  onChange={(e) =>
                                    setEditRows((prev) =>
                                      prev.map((r) =>
                                        r.rowId === row.rowId
                                          ? { ...r, unitPrice: e.target.value }
                                          : r
                                      )
                                    )
                                  }
                                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                                />
                              </div>

                              <div className="md:col-span-1 text-right">
                                <div className="text-[11px] text-slate-500">Subtotal</div>
                                <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                                  {formatRupiah(lineNet)}
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3. Diskon & Metode Pembayaran */}
              <div className="grid gap-5 lg:grid-cols-2">
                {/* Ringkasan Diskon & Total */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Diskon, Promo &amp; Total Tagihan
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="edit-promo-code"
                        className="mb-1 block text-[11px] font-semibold text-slate-600"
                      >
                        Kode Promo (Opsional)
                      </label>
                      <input
                        id="edit-promo-code"
                        type="text"
                        value={editPromoCode}
                        onChange={(e) => setEditPromoCode(e.target.value.toUpperCase())}
                        placeholder="Kode promo..."
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs uppercase text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                      />
                      {editPromoCode.trim() && editPreview.promoEval && (
                        <p
                          className={`mt-1 text-[11px] ${
                            editPreview.promoEval.valid ? 'text-[#0B5B43]' : 'text-rose-700'
                          }`}
                        >
                          {editPreview.promoEval.reason}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="edit-voucher-select"
                        className="mb-1 block text-[11px] font-semibold text-slate-600"
                      >
                        Voucher Poin Reward
                      </label>
                      <select
                        id="edit-voucher-select"
                        value={editVoucherId}
                        onChange={(e) => setEditVoucherId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                      >
                        <option value="">Tanpa Voucher</option>
                        {editAvailableVouchers.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.voucherCode || v.redemptionNumber} (-{formatRupiah(v.discountAmount)})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="border-t border-slate-200 pt-3 space-y-1.5 text-xs">
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal Item</span>
                      <span className="font-mono tabular-nums">
                        {formatRupiah(editPreview.cartSummary.subtotal)}
                      </span>
                    </div>
                    {editPreview.cartSummary.discountTotal > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Diskon Per Item</span>
                        <span className="font-mono tabular-nums">
                          -{formatRupiah(editPreview.cartSummary.discountTotal)}
                        </span>
                      </div>
                    )}
                    {editPreview.customerDisc.totalCustomerDiscount > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Diskon Pelanggan ({editPreview.customerDisc.ruleAppliedName})</span>
                        <span className="font-mono tabular-nums">
                          -{formatRupiah(editPreview.customerDisc.totalCustomerDiscount)}
                        </span>
                      </div>
                    )}
                    {editPreview.promoDiscount > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Diskon Promo</span>
                        <span className="font-mono tabular-nums">
                          -{formatRupiah(editPreview.promoDiscount)}
                        </span>
                      </div>
                    )}
                    {editPreview.voucherDiscount > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Diskon Voucher</span>
                        <span className="font-mono tabular-nums">
                          -{formatRupiah(editPreview.voucherDiscount)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold text-slate-900">
                      <span>Total Tagihan Baru</span>
                      <span className="font-mono text-[#0B5B43] tabular-nums">
                        {formatRupiah(editPreview.grandTotal)}
                      </span>
                    </div>
                    {allowSensitiveFinance && (
                      <div className="flex justify-between text-[11px] text-slate-500">
                        <span>HPP Modal · Estimasi Laba Kotor</span>
                        <span className="font-mono tabular-nums">
                          {formatRupiah(editPreview.cogsTotal)} ·{' '}
                          <strong className="text-[#0B5B43]">
                            {formatRupiah(editPreview.grossProfit)}
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Metode Pembayaran & Rekening Tujuan */}
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700">
                      <Wallet className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                      <span>Metode &amp; Rekening Pembayaran</span>
                    </span>
                    {editPayMode !== 'PIUTANG' && (
                      <button
                        type="button"
                        onClick={handleEditExactCash}
                        className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-[#0B5B43] hover:bg-emerald-100"
                      >
                        Uang Pas
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-5 gap-1.5">
                    {(['TUNAI', 'QRIS', 'TRANSFER', 'CAMPUR', 'PIUTANG'] as EditPayMode[]).map(
                      (mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => handleSelectEditPayMode(mode)}
                          className={`h-9 rounded-lg border text-[11px] font-bold transition-colors ${
                            editPayMode === mode
                              ? 'border-[#0B5B43] bg-[#0B5B43] text-white'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {mode === 'PIUTANG'
                            ? 'Piutang'
                            : mode === 'CAMPUR'
                              ? 'Campur'
                              : mode === 'TRANSFER'
                                ? 'Transfer'
                                : mode === 'QRIS'
                                  ? 'QRIS'
                                  : 'Tunai'}
                        </button>
                      )
                    )}
                  </div>

                  {(editPayMode === 'TUNAI' || editPayMode === 'CAMPUR') && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="edit-cash-account"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Rekening KAS Tunai Tujuan
                        </label>
                        <select
                          id="edit-cash-account"
                          value={editCashAccountId}
                          onChange={(e) => setEditCashAccountId(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                        >
                          {tunaiCashAccounts.length === 0 ? (
                            <option value="">Belum ada rekening KAS Tunai aktif</option>
                          ) : (
                            tunaiCashAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.name} ({acc.type})
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="edit-cash-tendered"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Nominal Tunai Diterima (Rp)
                        </label>
                        <input
                          id="edit-cash-tendered"
                          type="number"
                          min="0"
                          value={editCashTendered}
                          onChange={(e) => setEditCashTendered(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs font-bold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {(editPayMode === 'QRIS' || editPayMode === 'CAMPUR') && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="edit-qris-account"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Rekening QRIS Tujuan
                        </label>
                        <select
                          id="edit-qris-account"
                          value={editQrisAccountId}
                          onChange={(e) => setEditQrisAccountId(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                        >
                          {qrisCashAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.name} ({acc.type})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="edit-qris-amount"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Nominal QRIS (Rp)
                        </label>
                        <input
                          id="edit-qris-amount"
                          type="number"
                          min="0"
                          value={editQrisAmount}
                          onChange={(e) => setEditQrisAmount(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs font-bold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {(editPayMode === 'TRANSFER' || editPayMode === 'CAMPUR') && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="edit-transfer-account"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Rekening Bank / E-Wallet Tujuan
                        </label>
                        <select
                          id="edit-transfer-account"
                          value={editTransferAccountId}
                          onChange={(e) => setEditTransferAccountId(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                        >
                          {transferCashAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.name} ({acc.type})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="edit-transfer-amount"
                          className="mb-1 block text-[11px] font-semibold text-slate-600"
                        >
                          Nominal Transfer (Rp)
                        </label>
                        <input
                          id="edit-transfer-amount"
                          type="number"
                          min="0"
                          value={editTransferAmount}
                          onChange={(e) => setEditTransferAmount(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs font-bold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {editPayMode === 'PIUTANG' && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      Seluruh tagihan{' '}
                      <strong className="font-mono tabular-nums">
                        {formatRupiah(editPreview.grandTotal)}
                      </strong>{' '}
                      dicatat sebagai <strong>Piutang (Belum Dibayar)</strong> ke pelanggan terpilih
                      (wajib selain UMUM).
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs">
                    {editPayMode === 'PIUTANG' ? (
                      <span className="font-mono font-semibold text-amber-800 tabular-nums">
                        Piutang Pelanggan: {formatRupiah(editPreview.paymentBreakdown.receivableAmount)}
                      </span>
                    ) : editPreview.paymentBreakdown.shortfallAmount > 0 ? (
                      <span className="font-mono font-bold text-rose-700 tabular-nums">
                        Kurang Bayar: {formatRupiah(editPreview.paymentBreakdown.shortfallAmount)}
                      </span>
                    ) : (
                      <span className="font-mono font-semibold text-[#0B5B43] tabular-nums">
                        Lunas · Kembalian: {formatRupiah(editPreview.paymentBreakdown.changeDue)}
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Terbayar: {formatRupiah(editPreview.paymentBreakdown.totalAllocated)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Footer Modal */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <p className="text-[11px] text-slate-500">
                Menyimpan perubahan otomatis mengoreksi Stok Toko, Saldo Deposit, KAS, Piutang, Poin,
                Laporan Kasir, Laba/Rugi, Neraca &amp; Jurnal GL.
              </p>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  disabled={isUpdatingSale}
                  onClick={() => setEditingTx(null)}
                  className="h-9 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isUpdatingSale}
                  onClick={handleSaveEdit}
                  className="h-9 rounded-xl bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#094a36] disabled:opacity-50"
                >
                  {isUpdatingSale ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
