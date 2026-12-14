import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Calendar, Download, FileSpreadsheet, Trash2 } from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { PeriodFilter } from '../types/emura';
import {
  buildCashierOptions,
  describePaymentSummary,
  filterCashierTransactions,
  type CashierItemTypeFilter,
} from '../utils/cashierReport';
import {
  getDefaultDashboardSelection,
  resolveDashboardDateRange,
  type DashboardDateSelection,
} from '../utils/dashboardPeriod';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { calculateCashierVariance } from '../utils/posCalculator';
import {
  buildBalanceSheetReport,
  buildCashLedgerReport,
  buildProfitLossReport,
  getExpiryStatus,
  isProcessedStockAdjustment,
  isProcessedStockTransfer,
  resolveProductLifecycleType,
  resolveProductStocks,
  summarizeStockTransfersByProduct,
} from '../utils/purchaseAndAccounting';
import { canDeletePosTransactions } from '../utils/rbac';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';
import {
  resolveOpnameItemStatusCheck,
  resolveStockAdjustmentStatus,
  resolveStockTransferStatus,
} from '../utils/stockWorkflow';
import { resolveSaleTransactionYmd } from '../utils/transactionReversal';

type LaporanTab = 'kasir' | 'kas' | 'neraca' | 'labarugi' | 'bukukas' | 'utangpiutang' | 'stok';

const PERIOD_OPTIONS: { id: PeriodFilter; label: string }[] = [
  { id: 'harian', label: 'Harian' },
  { id: 'mingguan', label: 'Mingguan' },
  { id: 'bulanan', label: 'Bulanan' },
  { id: 'tahunan', label: 'Tahunan' },
  { id: 'rentang', label: 'Rentang Kustom' },
];

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

export function LaporanPage() {
  const { user } = useAuth();
  const {
    salesTransactions,
    appUsers,
    products,
    productCategories,
    expenses,
    purchases,
    stockTransfers,
    stockAdjustments,
    cashAccounts,
    depositAccounts,
    depositTopups,
    depositTransfers,
    customers,
    customerPayments,
    rewardRedemptions,
    journalEntries,
    canAccessModule,
    canViewSensitiveFinance,
    deletePosSalesByIds,
    deletePosSalesByDate,
  } = useEmuraData();

  const [tab, setTab] = useState<LaporanTab>('kasir');
  const [dateSelection, setDateSelection] = useState<DashboardDateSelection>(() => ({
    ...getDefaultDashboardSelection(getTodayLocalYmd()),
    period: 'bulanan',
  }));
  const [selectedCashierId, setSelectedCashierId] = useState<string>('ALL');
  const [itemTypeFilter, setItemTypeFilter] = useState<CashierItemTypeFilter>('ALL');
  const [cashAccountFilterId, setCashAccountFilterId] = useState<string>('ALL');

  const [openingCash, setOpeningCash] = useState('0');
  const [cashExpenses, setCashExpenses] = useState('0');
  const [cashTransfers, setCashTransfers] = useState('0');
  const [countedCash, setCountedCash] = useState('0');
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [adminDeleteDate, setAdminDeleteDate] = useState<string>(() => getTodayLocalYmd());
  const [adminDeleteReason, setAdminDeleteReason] = useState('');
  const [confirmDeleteSaleId, setConfirmDeleteSaleId] = useState<string | null>(null);
  const [confirmDeleteAllDate, setConfirmDeleteAllDate] = useState(false);
  const [isDeletingPos, setIsDeletingPos] = useState(false);
  const [adminDeleteFeedback, setAdminDeleteFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const allowSensitiveFinance = canViewSensitiveFinance();
  const isCashierOnly = user?.role === 'KASIR' && !allowSensitiveFinance;
  const allowAdminDeletePos = user ? canDeletePosTransactions(user.role) : false;

  useEffect(() => {
    if (
      !allowSensitiveFinance &&
      (tab === 'kas' || tab === 'neraca' || tab === 'labarugi' || tab === 'bukukas')
    ) {
      setTab('kasir');
    }
  }, [allowSensitiveFinance, tab]);

  useEffect(() => {
    setExportNotice(null);
    setAdminDeleteFeedback(null);
    setConfirmDeleteSaleId(null);
    setConfirmDeleteAllDate(false);
  }, [user?.id, user?.role]);

  const currentYearNum = new Date().getFullYear();
  const yearOptions = useMemo(
    () => [currentYearNum - 2, currentYearNum - 1, currentYearNum, currentYearNum + 1].map(String),
    [currentYearNum]
  );

  const resolvedRange = useMemo(() => resolveDashboardDateRange(dateSelection), [dateSelection]);

  const cashierOptions = useMemo(
    () =>
      buildCashierOptions({
        appUsers,
        transactions: salesTransactions,
        currentUser: user,
      }),
    [appUsers, salesTransactions, user]
  );

  const report = useMemo(
    () =>
      filterCashierTransactions({
        transactions: salesTransactions,
        range: resolvedRange,
        requestedCashierId: selectedCashierId,
        itemTypeFilter,
        currentUser: isCashierOnly ? user : user ? { ...user, role: 'OWNER' } : null,
      }),
    [salesTransactions, resolvedRange, selectedCashierId, itemTypeFilter, user, isCashierOnly]
  );

  const { expectedPhysicalCash, variance } = useMemo(
    () =>
      calculateCashierVariance({
        openingDrawerCash: Number(openingCash) || 0,
        cashSalesTotal: report.summary.cashTotal,
        cashExpenses: Number(cashExpenses) || 0,
        cashTransfersOut: Number(cashTransfers) || 0,
        countedPhysicalCash: Number(countedCash) || 0,
      }),
    [openingCash, report.summary.cashTotal, cashExpenses, cashTransfers, countedCash]
  );

  // Filter data periode untuk Laba/Rugi & Buku Kas
  const periodSales = useMemo(() => {
    if (!resolvedRange.isValid) return salesTransactions;
    return salesTransactions.filter((s) => {
      const ymd = resolveSaleTransactionYmd(s);
      return ymd >= resolvedRange.startDate && ymd <= resolvedRange.endDate;
    });
  }, [salesTransactions, resolvedRange]);

  const adminPosTransactionsForDate = useMemo(
    () =>
      salesTransactions.filter(
        (s) => s.paymentStatus !== 'VOID' && resolveSaleTransactionYmd(s) === adminDeleteDate
      ),
    [salesTransactions, adminDeleteDate]
  );

  const adminPosTotalOmzet = useMemo(
    () => adminPosTransactionsForDate.reduce((sum, s) => sum + (Number(s.grandTotal) || 0), 0),
    [adminPosTransactionsForDate]
  );

  const periodExpenses = useMemo(() => {
    if (!resolvedRange.isValid) return expenses;
    return expenses.filter(
      (ex) => ex.entryDate >= resolvedRange.startDate && ex.entryDate <= resolvedRange.endDate
    );
  }, [expenses, resolvedRange]);

  const periodTopups = useMemo(() => {
    if (!resolvedRange.isValid) return depositTopups;
    return depositTopups.filter((tp) => {
      const ymd = tp.topupDate || tp.createdAt.slice(0, 10);
      return ymd >= resolvedRange.startDate && ymd <= resolvedRange.endDate;
    });
  }, [depositTopups, resolvedRange]);

  const periodDepositTransfers = useMemo(() => {
    if (!resolvedRange.isValid) return depositTransfers;
    return depositTransfers.filter((trf) => {
      const ymd = trf.transferDate || trf.createdAt.slice(0, 10);
      return ymd >= resolvedRange.startDate && ymd <= resolvedRange.endDate;
    });
  }, [depositTransfers, resolvedRange]);

  const periodPurchases = useMemo(() => {
    if (!resolvedRange.isValid) return purchases;
    return purchases.filter(
      (p) => p.purchaseDate >= resolvedRange.startDate && p.purchaseDate <= resolvedRange.endDate
    );
  }, [purchases, resolvedRange]);

  const periodRewards = useMemo(() => {
    if (!resolvedRange.isValid) return rewardRedemptions;
    return rewardRedemptions.filter(
      (r) =>
        r.redemptionDate >= resolvedRange.startDate && r.redemptionDate <= resolvedRange.endDate
    );
  }, [rewardRedemptions, resolvedRange]);

  const periodStockAdjustments = useMemo(() => {
    if (!resolvedRange.isValid) return stockAdjustments;
    return stockAdjustments.filter(
      (adj) =>
        adj.adjustmentDate >= resolvedRange.startDate &&
        adj.adjustmentDate <= resolvedRange.endDate
    );
  }, [stockAdjustments, resolvedRange]);

  const profitLossPeriod = useMemo(
    () =>
      buildProfitLossReport({
        sales: periodSales,
        expenses: periodExpenses,
        depositTopups: periodTopups,
        depositTransfers: periodDepositTransfers,
        purchases: periodPurchases,
        rewardRedemptions: periodRewards,
        stockAdjustments: periodStockAdjustments,
      }),
    [
      periodSales,
      periodExpenses,
      periodTopups,
      periodDepositTransfers,
      periodPurchases,
      periodRewards,
      periodStockAdjustments,
    ]
  );

  const profitLossAllTime = useMemo(
    () =>
      buildProfitLossReport({
        sales: salesTransactions,
        expenses,
        depositTopups,
        depositTransfers,
        purchases,
        rewardRedemptions,
        stockAdjustments,
      }),
    [
      salesTransactions,
      expenses,
      depositTopups,
      depositTransfers,
      purchases,
      rewardRedemptions,
      stockAdjustments,
    ]
  );

  const balanceSheet = useMemo(
    () =>
      buildBalanceSheetReport({
        asOfDate: resolvedRange.isValid ? resolvedRange.endDate : getTodayLocalYmd(),
        cashAccounts,
        depositAccounts,
        customers,
        products,
        purchases,
        expenses,
        profitLoss: profitLossAllTime,
      }),
    [resolvedRange, cashAccounts, depositAccounts, customers, products, purchases, expenses, profitLossAllTime]
  );

  const cashLedgerEntries = useMemo(
    () =>
      buildCashLedgerReport({
        cashAccounts,
        sales: salesTransactions,
        purchases,
        expenses,
        depositTopups,
        customerPayments,
        journals: journalEntries,
        cashAccountFilterId,
        startDate: resolvedRange.isValid ? resolvedRange.startDate : undefined,
        endDate: resolvedRange.isValid ? resolvedRange.endDate : undefined,
      }),
    [
      cashAccounts,
      salesTransactions,
      purchases,
      expenses,
      depositTopups,
      customerPayments,
      journalEntries,
      cashAccountFilterId,
      resolvedRange,
    ]
  );

  const cashLedgerTotals = useMemo(
    () =>
      cashLedgerEntries.reduce(
        (acc, e) => ({
          inflow: acc.inflow + e.inflow,
          outflow: acc.outflow + e.outflow,
        }),
        { inflow: 0, outflow: 0 }
      ),
    [cashLedgerEntries]
  );

  const laporanKasSummary = useMemo(() => {
    const typeRank: Record<string, number> = {
      TUNAI: 0,
      BANK: 1,
      EWALLET: 2,
      QRIS: 3,
    };
    const sorted = [...cashAccounts].sort((a, b) => {
      const aActive = a.isActive !== false ? 0 : 1;
      const bActive = b.isActive !== false ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      const aRank = typeRank[a.type] ?? 9;
      const bRank = typeRank[b.type] ?? 9;
      if (aRank !== bRank) return aRank - bRank;
      return a.name.localeCompare(b.name, 'id-ID');
    });

    let totalBalance = 0;
    let activeBalance = 0;
    let activeCount = 0;
    let tunaiBalance = 0;
    let nonTunaiBalance = 0;

    for (const acc of sorted) {
      const bal = Number(acc.balance) || 0;
      totalBalance += bal;
      if (acc.isActive !== false) {
        activeCount += 1;
        activeBalance += bal;
      }
      if (acc.type === 'TUNAI') {
        tunaiBalance += bal;
      } else {
        nonTunaiBalance += bal;
      }
    }

    return {
      accounts: sorted,
      totalBalance,
      activeBalance,
      activeCount,
      inactiveCount: sorted.length - activeCount,
      tunaiBalance,
      nonTunaiBalance,
    };
  }, [cashAccounts]);

  const unpaidPurchases = useMemo(
    () => purchases.filter((p) => p.remainingDebt > 0),
    [purchases]
  );
  const receivableCustomers = useMemo(
    () => customers.filter((c) => c.receivableBalance > 0),
    [customers]
  );
  const totalSupplierDebt = useMemo(
    () => unpaidPurchases.reduce((s, p) => s + p.remainingDebt, 0),
    [unpaidPurchases]
  );
  const totalCustomerReceivable = useMemo(
    () => receivableCustomers.reduce((s, c) => s + c.receivableBalance, 0),
    [receivableCustomers]
  );

  const processedStockTransfers = useMemo(
    () => stockTransfers.filter(isProcessedStockTransfer),
    [stockTransfers]
  );

  const processedStockAdjustments = useMemo(
    () => stockAdjustments.filter(isProcessedStockAdjustment),
    [stockAdjustments]
  );

  const transferSummaryByProduct = useMemo(
    () => summarizeStockTransfersByProduct(processedStockTransfers),
    [processedStockTransfers]
  );

  const totalMutatedUnits = useMemo(
    () =>
      processedStockTransfers.reduce(
        (sum, tr) =>
          sum +
          (typeof tr.totalQty === 'number' && tr.totalQty > 0
            ? tr.totalQty
            : tr.items.reduce((s, it) => s + it.qty, 0)),
        0
      ),
    [processedStockTransfers]
  );

  const stockRows = useMemo(
    () =>
      products.map((p) => {
        const stocks = resolveProductStocks(p);
        const lifecycle = resolveProductLifecycleType(
          p.categoryCode,
          p.categoryName,
          p.productType,
          productCategories
        );
        const expiryInfo = lifecycle === 'EXPIRY' ? getExpiryStatus(p.expiryDate) : null;
        const mutatedSummary = transferSummaryByProduct.get(p.id);
        return {
          product: p,
          ...stocks,
          mutatedQty: mutatedSummary?.totalMutatedQty ?? 0,
          mutatedCount: mutatedSummary?.transferCount ?? 0,
          lifecycle,
          expiryInfo,
          gudangValue: p.productType === 'FISIK' ? stocks.stockGudang * p.purchasePrice : 0,
          tokoValue: p.productType === 'FISIK' ? stocks.stockToko * p.purchasePrice : 0,
        };
      }),
    [products, productCategories, transferSummaryByProduct]
  );

  const activeCashierLabel = useMemo(() => {
    if (isCashierOnly && user) return user.fullName;
    if (report.effectiveCashierId === 'ALL') return 'Semua Akun Kasir';
    return cashierOptions.find((c) => c.id === report.effectiveCashierId)?.label ?? 'Kasir';
  }, [isCashierOnly, user, report.effectiveCashierId, cashierOptions]);

  if (!user || !canAccessModule('laporan')) {
    return (
      <AccessDeniedView
        moduleName="Pusat Laporan Bisnis & Keuangan"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="Sesuai Hak Akses Modul Laporan"
      />
    );
  }

  const buildExportFilename = (prefix: string) => {
    const rangeTag = resolvedRange.isValid
      ? `${resolvedRange.startDate}_sd_${resolvedRange.endDate}`
      : getTodayLocalYmd();
    return `${prefix}_${rangeTag}`;
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    setExportNotice(null);

    if (tab === 'kasir') {
      const itemHeaders = [
        'Waktu Transaksi',
        'No. Nota',
        'Akun Kasir',
        'Pelanggan',
        'Jenis Produk',
        'SKU',
        'Nama Item',
        'Akun Deposit (Jika Digital)',
        'Saldo Awal Deposit (Rp)',
        'Saldo Akhir Deposit (Rp)',
        'Qty',
        'Harga Modal Satuan (Rp)',
        'Harga Jual Satuan (Rp)',
        'Subtotal (Rp)',
        'Laba / Rugi (Rp)',
        'Status',
        'Metode Pembayaran',
      ];
      const itemExportRows: SpreadsheetCell[][] = report.itemRows.map((row) => [
        formatJakartaDateTime(row.createdAt),
        row.invoiceNumber,
        row.cashierName,
        row.customerName,
        row.jenisProduk?.trim() ||
          (row.productType === 'SALDO_DIGITAL' ? 'Saldo Digital' : 'Barang Fisik'),
        row.sku,
        row.itemName,
        row.productType === 'SALDO_DIGITAL' ? row.depositAccountName || '-' : '-',
        typeof row.depositOpeningBalance === 'number' ? row.depositOpeningBalance : '-',
        typeof row.depositClosingBalance === 'number' ? row.depositClosingBalance : '-',
        row.qty,
        row.purchasePrice ?? 0,
        row.unitPrice,
        row.lineTotal,
        row.profitAmount ?? 0,
        row.paymentStatus === 'BELUM_DIBAYAR' ? 'Belum Dibayar' : 'Lunas',
        row.paymentSummary,
      ]);

      const invoiceHeaders = [
        'Waktu Transaksi',
        'No. Nota',
        'Akun Kasir',
        'Pelanggan',
        'Total Nota (Rp)',
        'Tunai Laci (Rp)',
        'QRIS (Rp)',
        'Transfer (Rp)',
        'Piutang (Rp)',
        'Metode',
      ];
      const invoiceRows: SpreadsheetCell[][] = report.invoices.map((tx) => [
        formatJakartaDateTime(tx.createdAt),
        tx.invoiceNumber,
        tx.cashierName,
        tx.customerName,
        tx.grandTotal,
        tx.cashAllocated,
        tx.qrisAllocated,
        tx.transferAllocated,
        tx.receivableAmount,
        describePaymentSummary(tx),
      ]);

      const base = buildExportFilename('emura_laporan_kasir');
      if (format === 'csv') {
        downloadCsvFile(`${base}.csv`, itemHeaders, itemExportRows);
      } else {
        downloadXlsxFile(`${base}.xlsx`, [
          { name: 'Item Terjual', headers: itemHeaders, rows: itemExportRows },
          { name: 'Ringkasan Nota', headers: invoiceHeaders, rows: invoiceRows },
        ]);
      }
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Kasir berhasil diunduh.`);
      return;
    }

    if (tab === 'kas' && allowSensitiveFinance) {
      const headers = ['Kode Rekening', 'Nama Rekening KAS', 'Tipe', 'Status', 'Nominal (Rp)'];
      const rows: SpreadsheetCell[][] = [
        ...laporanKasSummary.accounts.map((acc) => [
          acc.code,
          acc.name,
          acc.type,
          acc.isActive !== false ? 'Aktif' : 'Nonaktif',
          Number(acc.balance) || 0,
        ]),
        [
          'TOTAL',
          'Total Semua Uang Dalam Rekening Kas',
          '-',
          '-',
          laporanKasSummary.totalBalance,
        ],
      ];
      const base = `emura_laporan_kas_${getTodayLocalYmd()}`;
      if (format === 'csv') downloadCsvFile(`${base}.csv`, headers, rows);
      else downloadXlsxFile(`${base}.xlsx`, [{ name: 'Laporan Kas', headers, rows }]);
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Kas berhasil diunduh.`);
      return;
    }

    if (tab === 'neraca' && allowSensitiveFinance) {
      const headers = ['Kelompok', 'Akun Neraca', 'Nominal (Rp)'];
      const rows: SpreadsheetCell[][] = [
        ['ASET', 'Kas & Rekening Bank', balanceSheet.cashTotal],
        ['ASET', 'Saldo Deposit Server', balanceSheet.depositTotal],
        ['ASET', 'Piutang Pelanggan (AR)', balanceSheet.receivableTotal],
        ['ASET', 'Persediaan Barang Gudang', balanceSheet.inventoryGudangValue],
        ['ASET', 'Persediaan Barang Toko', balanceSheet.inventoryTokoValue],
        ['TOTAL ASET', 'Total Aset', balanceSheet.totalAssets],
        ['KEWAJIBAN', 'Utang Supplier (AP)', balanceSheet.payableTotal],
        ['EKUITAS', 'Modal Disetor & Penyesuaian Awal', balanceSheet.capitalPaidIn],
        ['EKUITAS', 'Prive Pemilik (-)', -balanceSheet.priveDrawings],
        ['EKUITAS', 'Laba Ditahan Berjalan', balanceSheet.retainedNetProfit],
        ['TOTAL K+E', 'Total Kewajiban & Ekuitas', balanceSheet.totalLiabilitiesAndEquity],
      ];
      const base = buildExportFilename('emura_laporan_neraca');
      if (format === 'csv') downloadCsvFile(`${base}.csv`, headers, rows);
      else downloadXlsxFile(`${base}.xlsx`, [{ name: 'Neraca', headers, rows }]);
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Neraca berhasil diunduh.`);
      return;
    }

    if (tab === 'labarugi' && allowSensitiveFinance) {
      const headers = ['Komponen Laba Rugi', 'Nominal (Rp)'];
      const rows: SpreadsheetCell[][] = [
        ['Periode', resolvedRange.displayLabel],
        ['Pendapatan Barang Fisik', profitLossPeriod.revenuePhysical],
        ['Pendapatan Saldo Digital', profitLossPeriod.revenueDigital],
        ['Total Pendapatan Bersih', profitLossPeriod.totalRevenue],
        ['Harga Pokok Penjualan (HPP)', profitLossPeriod.cogsTotal],
        ['Laba Kotor', profitLossPeriod.grossProfit],
        ['Beban Operasional', profitLossPeriod.operatingExpenses],
        ['Biaya Custom', profitLossPeriod.customExpenses],
        ['Beban Admin Bank', profitLossPeriod.adminBankExpenses],
        ['Biaya Lain Pembelian', profitLossPeriod.purchaseOtherCosts],
        ['Beban Promo & Reward Poin', profitLossPeriod.rewardPromoExpenses],
        ['Total Beban Operasional & Pembelian', profitLossPeriod.totalExpenses],
        ['Pendapatan Penyesuaian Stok Opname (Stok Lebih) (+)', profitLossPeriod.stockOpnameGain],
        ['Beban Selisih Stok Opname (Stok Minus) (-)', profitLossPeriod.stockOpnameLoss],
        ['Laba / Rugi Bersih', profitLossPeriod.netProfit],
      ];
      const base = buildExportFilename('emura_laporan_labarugi');
      if (format === 'csv') downloadCsvFile(`${base}.csv`, headers, rows);
      else downloadXlsxFile(`${base}.xlsx`, [{ name: 'Laba Rugi', headers, rows }]);
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Laba/Rugi berhasil diunduh.`);
      return;
    }

    if (tab === 'bukukas' && allowSensitiveFinance) {
      const headers = ['Tanggal', 'No. Referensi', 'Sumber', 'Rekening KAS', 'Keterangan', 'Masuk (Rp)', 'Keluar (Rp)', 'Operator'];
      const rows: SpreadsheetCell[][] = cashLedgerEntries.map((e) => [
        e.entryDate,
        e.referenceNumber,
        e.sourceType,
        e.cashAccountName,
        e.description,
        e.inflow,
        e.outflow,
        e.createdBy,
      ]);
      const base = buildExportFilename('emura_laporan_buku_kas');
      if (format === 'csv') downloadCsvFile(`${base}.csv`, headers, rows);
      else downloadXlsxFile(`${base}.xlsx`, [{ name: 'Buku Kas', headers, rows }]);
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Buku Kas berhasil diunduh.`);
      return;
    }

    if (tab === 'utangpiutang') {
      const apHeaders = ['No. Faktur', 'Tanggal', 'Supplier', 'Total Faktur (Rp)', 'Sisa Utang (Rp)'];
      const apRows: SpreadsheetCell[][] = unpaidPurchases.map((p) => [
        p.invoiceNumber,
        p.purchaseDate,
        p.supplierName,
        p.grandTotal,
        p.remainingDebt,
      ]);
      const arHeaders = ['Kode', 'Pelanggan', 'Level', 'Total Dibayar (Rp)', 'Sisa Piutang (Rp)', 'Poin'];
      const arRows: SpreadsheetCell[][] = receivableCustomers.map((c) => [
        c.code,
        c.name,
        c.level,
        c.totalPaid,
        c.receivableBalance,
        c.pointsBalance,
      ]);
      const base = buildExportFilename('emura_utang_piutang');
      if (format === 'csv') {
        downloadCsvFile(`${base}_piutang.csv`, arHeaders, arRows);
      } else {
        downloadXlsxFile(`${base}.xlsx`, [
          { name: 'Piutang Pelanggan', headers: arHeaders, rows: arRows },
          { name: 'Utang Supplier', headers: apHeaders, rows: apRows },
        ]);
      }
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Utang & Piutang berhasil diunduh.`);
      return;
    }

    if (tab === 'stok') {
      const headers = allowSensitiveFinance
        ? [
            'SKU',
            'Nama Barang',
            'Kategori',
            'Jenis Produk',
            'Stok Gudang',
            'Stok Toko',
            'Total Stok',
            'Dimutasikan ke Toko',
            'Harga Beli',
            'Nilai Stok Total',
            'Masa Aktif/Garansi',
          ]
        : [
            'SKU',
            'Nama Barang',
            'Kategori',
            'Jenis Produk',
            'Stok Gudang',
            'Stok Toko',
            'Total Stok',
            'Dimutasikan ke Toko',
            'Harga Jual',
            'Masa Aktif/Garansi',
          ];
      const rows: SpreadsheetCell[][] = stockRows.map((row) => {
        const lifeText =
          row.lifecycle === 'EXPIRY'
            ? row.product.expiryDate || '-'
            : row.lifecycle === 'WARRANTY'
            ? `${row.product.warrantyMonths || 0} bln`
            : 'Saldo Digital';
        return allowSensitiveFinance
          ? [
              row.product.sku,
              row.product.name,
              row.product.categoryName,
              row.product.productType,
              row.stockGudang,
              row.stockToko,
              row.stockTotal,
              row.mutatedQty,
              row.product.purchasePrice,
              row.gudangValue + row.tokoValue,
              lifeText,
            ]
          : [
              row.product.sku,
              row.product.name,
              row.product.categoryName,
              row.product.productType,
              row.stockGudang,
              row.stockToko,
              row.stockTotal,
              row.mutatedQty,
              row.product.sellingPrice,
              lifeText,
            ];
      });

      const transferHeaders = [
        'Waktu Mutasi (WIB)',
        'Tanggal Mutasi',
        'No. Mutasi',
        'Status',
        'Total Unit',
        'Rincian Barang & Qty',
        'Akun Pelaksana',
        'Peran',
        'Catatan',
      ];
      const transferRows: SpreadsheetCell[][] = stockTransfers.map((tr) => {
        const st = resolveStockTransferStatus(tr);
        const totalQty =
          typeof tr.totalQty === 'number' && tr.totalQty > 0
            ? tr.totalQty
            : tr.items.reduce((s, it) => s + it.qty, 0);
        const detail = tr.items
          .map((it) => `${it.sku} ${it.itemName} (${it.qty})`)
          .join('; ');
        return [
          formatJakartaDateTime(tr.createdAt),
          tr.transferDate,
          tr.transferNumber,
          st,
          totalQty,
          detail,
          tr.createdBy,
          tr.createdByRole ?? '-',
          tr.notes || '-',
        ];
      });

      const opnameHeaders = [
        'Waktu Opname (WIB)',
        'Tanggal Opname',
        'No. Opname',
        'Lokasi',
        'Status',
        'Stok Lebih (+)',
        'Stok Minus (-)',
        'Dampak Nilai HPP (Rp)',
        'Rincian Penyesuaian SKU',
        'Pelaksana',
        'Peran',
        'Catatan',
      ];
      const opnameRows: SpreadsheetCell[][] = stockAdjustments.map((adj) => {
        const st = resolveStockAdjustmentStatus(adj);
        return [
          formatJakartaDateTime(adj.createdAt),
          adj.adjustmentDate,
          adj.adjustmentNumber,
          adj.location,
          st,
          adj.totalPlusQty,
          adj.totalMinusQty,
          adj.netValueDelta,
          adj.items
            .map((it) => {
              const checkStatus = it.statusCheck ?? resolveOpnameItemStatusCheck(it.systemQty, it.actualQty);
              const actualLabel =
                checkStatus === 'BELUM_DIPERIKSA' || it.actualQty === null
                  ? 'Belum Diperiksa'
                  : String(it.actualQty);
              const diffLabel =
                checkStatus === 'BELUM_DIPERIKSA' || it.actualQty === null
                  ? 'N/A'
                  : it.diffQty > 0
                  ? `+${it.diffQty}`
                  : String(it.diffQty);
              return `${it.sku} ${it.itemName} (${it.systemQty}->${actualLabel} | ${diffLabel})`;
            })
            .join('; '),
          adj.createdBy,
          adj.createdByRole ?? '-',
          adj.notes || '-',
        ];
      });

      const base = buildExportFilename('emura_laporan_stok_gudang_toko');
      if (format === 'csv') {
        downloadCsvFile(`${base}.csv`, headers, rows);
      } else {
        downloadXlsxFile(`${base}.xlsx`, [
          { name: 'Stok Gudang & Toko', headers, rows },
          { name: 'Riwayat Mutasi Gudang-Toko', headers: transferHeaders, rows: transferRows },
          { name: 'Riwayat Stok Opname', headers: opnameHeaders, rows: opnameRows },
        ]);
      }
      setExportNotice(`Ekspor ${format.toUpperCase()} Laporan Stok, Mutasi & Opname Barang berhasil diunduh.`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pusat Laporan Keuangan &amp; Operasional
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Laporan Kasir, Laporan Kas, Neraca, Laba/Rugi, Buku Kas, Utang &amp; Piutang, serta Stok Gudang &amp; Toko dengan ekspor XLSX / CSV.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setTab('kasir')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === 'kasir' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Laporan Kasir
            </button>
            {allowSensitiveFinance && (
              <>
                <button
                  type="button"
                  onClick={() => setTab('kas')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    tab === 'kas'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Laporan Kas
                </button>
                <button
                  type="button"
                  onClick={() => setTab('neraca')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    tab === 'neraca'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Laporan Neraca
                </button>
                <button
                  type="button"
                  onClick={() => setTab('labarugi')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    tab === 'labarugi'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Laba / Rugi
                </button>
                <button
                  type="button"
                  onClick={() => setTab('bukukas')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    tab === 'bukukas'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Buku Kas
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setTab('utangpiutang')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === 'utangpiutang'
                  ? 'bg-[#0B5B43] text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Utang &amp; Piutang
            </button>
            <button
              type="button"
              onClick={() => setTab('stok')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === 'stok' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stok Gudang &amp; Toko
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleExport('xlsx')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white whitespace-nowrap hover:bg-[#094936]"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Ekspor XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 whitespace-nowrap hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Ekspor CSV</span>
            </button>
          </div>
        </div>
      </div>

      {exportNotice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900"
        >
          {exportNotice}
        </div>
      )}

      {/* Filter Periode (berlaku untuk Kasir, Laba/Rugi, Buku Kas, Neraca as-of) */}
      {(tab === 'kasir' || tab === 'labarugi' || tab === 'bukukas' || tab === 'neraca') && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDateSelection((prev) => ({ ...prev, period: opt.id }))}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    dateSelection.period === opt.id
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono font-semibold text-slate-600">
                {resolvedRange.displayLabel}
              </span>
              <button
                type="button"
                onClick={() =>
                  setDateSelection({
                    ...getDefaultDashboardSelection(getTodayLocalYmd()),
                    period: 'harian',
                  })
                }
                className="rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Hari Ini
              </button>
            </div>
          </div>

          <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                <span>Tanggal / Periode</span>
              </div>

              {dateSelection.period === 'harian' && (
                <input
                  aria-label="Pilih tanggal harian"
                  type="date"
                  value={dateSelection.dailyDate}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, dailyDate: e.target.value }))
                  }
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-medium"
                />
              )}
              {dateSelection.period === 'mingguan' && (
                <input
                  aria-label="Pilih tanggal acuan minggu"
                  type="date"
                  value={dateSelection.weeklyDate}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, weeklyDate: e.target.value }))
                  }
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-medium"
                />
              )}
              {dateSelection.period === 'bulanan' && (
                <input
                  aria-label="Pilih bulan laporan"
                  type="month"
                  value={dateSelection.monthlyValue}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, monthlyValue: e.target.value }))
                  }
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-medium"
                />
              )}
              {dateSelection.period === 'tahunan' && (
                <select
                  aria-label="Pilih tahun laporan"
                  value={dateSelection.yearlyValue}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, yearlyValue: e.target.value }))
                  }
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                >
                  {yearOptions.map((yr) => (
                    <option key={yr} value={yr}>
                      Tahun {yr}
                    </option>
                  ))}
                </select>
              )}
              {dateSelection.period === 'rentang' && (
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <input
                    aria-label="Tanggal mulai"
                    type="date"
                    value={dateSelection.rangeStart}
                    onChange={(e) =>
                      setDateSelection((prev) => ({ ...prev, rangeStart: e.target.value }))
                    }
                    className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs"
                  />
                  <input
                    aria-label="Tanggal akhir"
                    type="date"
                    value={dateSelection.rangeEnd}
                    onChange={(e) =>
                      setDateSelection((prev) => ({ ...prev, rangeEnd: e.target.value }))
                    }
                    className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs"
                  />
                </div>
              )}
            </div>

            {tab === 'kasir' && (
              <>
                <div>
                  <label htmlFor="lap-cashier" className="block text-xs font-semibold text-slate-700">
                    Akun Kasir
                  </label>
                  {isCashierOnly && user ? (
                    <div
                      id="lap-cashier"
                      className="mt-1.5 flex h-9 items-center rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 text-xs font-semibold text-[#0B5B43]"
                    >
                      {user.fullName} (Akun Anda)
                    </div>
                  ) : (
                    <select
                      id="lap-cashier"
                      value={selectedCashierId}
                      onChange={(e) => setSelectedCashierId(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                    >
                      <option value="ALL">Semua Akun Kasir</option>
                      {cashierOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div>
                  <label htmlFor="lap-item-type" className="block text-xs font-semibold text-slate-700">
                    Jenis Transaksi Item
                  </label>
                  <select
                    id="lap-item-type"
                    value={itemTypeFilter}
                    onChange={(e) => setItemTypeFilter(e.target.value as CashierItemTypeFilter)}
                    className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                  >
                    <option value="ALL">Semua (Barang Fisik &amp; Saldo Digital)</option>
                    <option value="FISIK">Barang Fisik Saja</option>
                    <option value="SALDO_DIGITAL">Saldo Digital Saja</option>
                  </select>
                </div>
              </>
            )}

            {tab === 'bukukas' && (
              <div>
                <label htmlFor="lap-kas-filter" className="block text-xs font-semibold text-slate-700">
                  Rekening KAS
                </label>
                <select
                  id="lap-kas-filter"
                  value={cashAccountFilterId}
                  onChange={(e) => setCashAccountFilterId(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                >
                  <option value="ALL">Semua Rekening KAS ({cashAccounts.length})</option>
                  {cashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.balance)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 1: LAPORAN KASIR */}
      {tab === 'kasir' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Total Penjualan ({activeCashierLabel})
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(report.summary.totalOmzet)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {formatNumberId(report.summary.invoiceCount)} nota ·{' '}
                {formatNumberId(report.summary.totalItemRows)} item
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Penjualan Barang Fisik</span>
              <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatRupiah(report.summary.physicalOmzet)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {formatNumberId(report.summary.physicalQty)} unit barang
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Penjualan Saldo Digital</span>
              <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
                {formatRupiah(report.summary.digitalOmzet)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {formatNumberId(report.summary.digitalQty)} transaksi digital
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1 text-xs">
              <div className="font-semibold text-slate-500">Rincian Metode Bayar</div>
              <div className="flex justify-between pt-1">
                <span>Tunai Laci</span>
                <span className="font-mono font-bold text-[#0B5B43]">
                  {formatRupiah(report.summary.cashTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>QRIS</span>
                <span className="font-mono font-semibold">{formatRupiah(report.summary.qrisTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>Transfer</span>
                <span className="font-mono font-semibold">
                  {formatRupiah(report.summary.transferTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Piutang</span>
                <span className="font-mono font-semibold text-amber-700">
                  {formatRupiah(report.summary.receivableTotal)}
                </span>
              </div>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Daftar Item Terjual ({formatNumberId(report.itemRows.length)} baris)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Waktu</th>
                    <th className="px-4 py-3 font-semibold">No. Nota</th>
                    <th className="px-4 py-3 font-semibold">Kasir</th>
                    <th className="px-4 py-3 font-semibold">Pelanggan</th>
                    <th className="px-4 py-3 font-semibold">Jenis</th>
                    <th className="px-4 py-3 font-semibold">Item Terjual</th>
                    <th className="px-4 py-3 font-semibold text-right">Qty</th>
                    <th className="px-4 py-3 font-semibold text-right">Harga</th>
                    <th className="px-4 py-3 font-semibold text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.itemRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                        Belum ada transaksi item terjual untuk filter ini.
                      </td>
                    </tr>
                  ) : (
                    report.itemRows.map((row) => (
                      <tr key={row.rowId}>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {formatJakartaDateTime(row.createdAt)}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {row.invoiceNumber}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                          {row.cashierName}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                          {row.customerName}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              row.productType === 'SALDO_DIGITAL'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-emerald-100 text-[#0B5B43]'
                            }`}
                          >
                            {row.jenisProduk?.trim() ||
                              (row.productType === 'SALDO_DIGITAL'
                                ? 'Saldo Digital'
                                : 'Barang Fisik')}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{row.itemName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {row.sku}
                            {row.productType === 'SALDO_DIGITAL' && row.depositAccountName
                              ? ` · Deposit: ${row.depositAccountName}`
                              : ''}
                          </div>
                          {row.productType === 'SALDO_DIGITAL' &&
                            typeof row.depositOpeningBalance === 'number' &&
                            typeof row.depositClosingBalance === 'number' && (
                              <div className="font-mono text-[10px] text-amber-900">
                                Saldo: {formatRupiah(row.depositOpeningBalance)} − Modal{' '}
                                {formatRupiah((row.purchasePrice ?? 0) * row.qty)} ={' '}
                                {formatRupiah(row.depositClosingBalance)}
                                {allowSensitiveFinance && typeof row.profitAmount === 'number'
                                  ? ` · Laba ${formatRupiah(row.profitAmount)}`
                                  : ''}
                              </div>
                            )}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatNumberId(row.qty)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatRupiah(row.unitPrice)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                          {formatRupiah(row.lineTotal)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900">Rekonsiliasi Laci Uang Fisik Kasir</h2>
            <div className="grid gap-3 sm:grid-cols-4 text-xs">
              <div>
                <label htmlFor="kasir-open" className="block font-semibold text-slate-700">
                  Modal Laci Awal
                </label>
                <input
                  id="kasir-open"
                  type="number"
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono"
                />
              </div>
              <div>
                <label htmlFor="kasir-exp" className="block font-semibold text-slate-700">
                  Pengeluaran Tunai
                </label>
                <input
                  id="kasir-exp"
                  type="number"
                  value={cashExpenses}
                  onChange={(e) => setCashExpenses(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono"
                />
              </div>
              <div>
                <label htmlFor="kasir-out" className="block font-semibold text-slate-700">
                  Setor Tunai
                </label>
                <input
                  id="kasir-out"
                  type="number"
                  value={cashTransfers}
                  onChange={(e) => setCashTransfers(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono"
                />
              </div>
              <div>
                <label htmlFor="kasir-count" className="block font-semibold text-slate-700">
                  Hitung Fisik Laci
                </label>
                <input
                  id="kasir-count"
                  type="number"
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-6 border-t border-slate-200 pt-3 text-xs">
              <span>
                Ekspektasi Laci:{' '}
                <strong className="font-mono text-slate-900">
                  {formatRupiah(expectedPhysicalCash)}
                </strong>
              </span>
              <span>
                Selisih:{' '}
                <strong
                  className={`font-mono ${
                    variance === 0
                      ? 'text-[#0B5B43]'
                      : variance > 0
                      ? 'text-amber-700'
                      : 'text-rose-700'
                  }`}
                >
                  {formatRupiah(variance)}
                </strong>
              </span>
            </div>
          </section>

          {allowAdminDeletePos && (
            <section className="rounded-xl border border-rose-200 bg-white p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rose-100 pb-4">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                    <Trash2 className="h-4 w-4 text-rose-600" aria-hidden="true" />
                    <span>Hapus Transaksi Kasir POS per Tanggal (Khusus Admin)</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Menghapus nota salah entry secara otomatis mengembalikan Stok Toko, Saldo Digital, Saldo KAS (Tunai/QRIS/Transfer), Piutang/Poin pelanggan, serta Jurnal GL terkait.
                  </p>
                </div>
                <span className="rounded bg-rose-100 px-2.5 py-1 font-mono text-[11px] font-bold text-rose-800">
                  AKSES KHUSUS ADMIN
                </span>
              </div>

              {adminDeleteFeedback && (
                <div
                  role="status"
                  className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
                    adminDeleteFeedback.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {adminDeleteFeedback.text}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3 items-end">
                <div>
                  <label
                    htmlFor="admin-del-date"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Pilih Tanggal Transaksi POS
                  </label>
                  <input
                    id="admin-del-date"
                    type="date"
                    value={adminDeleteDate}
                    onChange={(e) => {
                      setAdminDeleteDate(e.target.value || getTodayLocalYmd());
                      setConfirmDeleteSaleId(null);
                      setConfirmDeleteAllDate(false);
                    }}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs font-semibold"
                  />
                </div>
                <div>
                  <label
                    htmlFor="admin-del-reason"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Alasan Penghapusan (Opsional)
                  </label>
                  <input
                    id="admin-del-reason"
                    type="text"
                    value={adminDeleteReason}
                    onChange={(e) => setAdminDeleteReason(e.target.value)}
                    placeholder="Contoh: Salah input nominal / dobel entry kasir"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {adminPosTransactionsForDate.length > 0 && !confirmDeleteAllDate && (
                    <button
                      type="button"
                      disabled={isDeletingPos}
                      onClick={() => {
                        setConfirmDeleteSaleId(null);
                        setConfirmDeleteAllDate(true);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        Hapus Semua ({adminPosTransactionsForDate.length} Nota)
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {confirmDeleteAllDate && adminPosTransactionsForDate.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                    <span>
                      Konfirmasi hapus{' '}
                      <strong>{adminPosTransactionsForDate.length} transaksi POS</strong> tanggal{' '}
                      <strong className="font-mono">{adminDeleteDate}</strong> senilai{' '}
                      <strong className="font-mono">{formatRupiah(adminPosTotalOmzet)}</strong>?
                      Semua stok, deposit, dan saldo KAS akan dikembalikan otomatis.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isDeletingPos}
                      onClick={() => setConfirmDeleteAllDate(false)}
                      className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      disabled={isDeletingPos}
                      onClick={async () => {
                        setIsDeletingPos(true);
                        try {
                          const res = await deletePosSalesByDate(
                            adminDeleteDate,
                            adminDeleteReason.trim() || undefined
                          );
                          setAdminDeleteFeedback({ ok: res.ok, text: res.message });
                          setConfirmDeleteAllDate(false);
                          if (res.ok) setAdminDeleteReason('');
                        } finally {
                          setIsDeletingPos(false);
                        }
                      }}
                      className="h-8 rounded-md bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      {isDeletingPos ? 'Menghapus...' : 'Ya, Hapus Semua'}
                    </button>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">No. Nota &amp; Waktu</th>
                      <th className="px-4 py-2.5 font-semibold">Kasir</th>
                      <th className="px-4 py-2.5 font-semibold">Pelanggan</th>
                      <th className="px-4 py-2.5 font-semibold">Item &amp; Pembayaran</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Total Nota</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Aksi Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {adminPosTransactionsForDate.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                          Tidak ada transaksi Kasir POS aktif pada tanggal{' '}
                          <span className="font-mono font-semibold">{adminDeleteDate}</span>.
                        </td>
                      </tr>
                    ) : (
                      adminPosTransactionsForDate.map((tx) => (
                        <tr key={tx.id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <div className="font-mono font-bold text-slate-900">
                              {tx.invoiceNumber}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500">
                              {resolveSaleTransactionYmd(tx)} · {formatJakartaDateTime(tx.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                            {tx.cashierName}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                            {tx.customerName}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="text-slate-800">
                              {tx.items
                                .map((it) => `${it.itemName} (${formatNumberId(it.qty)})`)
                                .join(', ')}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {describePaymentSummary(tx)}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            {formatRupiah(tx.grandTotal)}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            {confirmDeleteSaleId === tx.id ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isDeletingPos}
                                  onClick={() => setConfirmDeleteSaleId(null)}
                                  className="h-7 rounded border border-slate-300 bg-white px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                                >
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  disabled={isDeletingPos}
                                  onClick={async () => {
                                    setIsDeletingPos(true);
                                    try {
                                      const res = await deletePosSalesByIds(
                                        [tx.id],
                                        adminDeleteReason.trim() || undefined
                                      );
                                      setAdminDeleteFeedback({ ok: res.ok, text: res.message });
                                      setConfirmDeleteSaleId(null);
                                    } finally {
                                      setIsDeletingPos(false);
                                    }
                                  }}
                                  className="h-7 rounded bg-rose-600 px-2.5 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                                >
                                  {isDeletingPos ? '...' : 'Ya, Hapus'}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isDeletingPos}
                                onClick={() => {
                                  setConfirmDeleteAllDate(false);
                                  setConfirmDeleteSaleId(tx.id);
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>Hapus Nota</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 1B: LAPORAN KAS (NOMINAL SEMUA REKENING KAS) */}
      {allowSensitiveFinance && tab === 'kas' && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
              <span className="text-xs font-semibold text-slate-600">
                Total Semua Uang Dalam Rekening Kas
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(laporanKasSummary.totalBalance)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {formatNumberId(laporanKasSummary.accounts.length)} rekening KAS terdaftar
                {laporanKasSummary.inactiveCount > 0
                  ? ` (${formatNumberId(laporanKasSummary.activeCount)} aktif · ${formatNumberId(
                      laporanKasSummary.inactiveCount
                    )} nonaktif)`
                  : ' (semua aktif)'}
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Saldo Rekening KAS Tunai</span>
              <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatRupiah(laporanKasSummary.tunaiBalance)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                Rekening bertipe TUNAI (KAS TUNAI &amp; laci tunai)
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Saldo Bank, QRIS &amp; E-Wallet
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatRupiah(laporanKasSummary.nonTunaiBalance)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                Rekening non-tunai (Bank, E-Wallet, Settlement QRIS)
              </span>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Daftar Semua Uang Dalam Rekening Kas ({formatNumberId(laporanKasSummary.accounts.length)}{' '}
                rekening)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Menampilkan nominal saldo seluruh rekening KAS yang tercatat saat ini khusus Master, Owner, dan akun izin Keuangan.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Kode</th>
                    <th className="px-4 py-3 font-semibold">Nama Rekening KAS</th>
                    <th className="px-4 py-3 font-semibold">Tipe</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Nominal (Rp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {laporanKasSummary.accounts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        Belum ada rekening KAS yang terdaftar di Master Data.
                      </td>
                    </tr>
                  ) : (
                    laporanKasSummary.accounts.map((acc) => {
                      const active = acc.isActive !== false;
                      return (
                        <tr key={acc.id} className={active ? undefined : 'bg-slate-50/60 text-slate-500'}>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-700 whitespace-nowrap">
                            {acc.code}
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-900">{acc.name}</td>
                          <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                            {acc.type}
                          </td>
                          <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                            {active ? 'Aktif' : 'Nonaktif'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-sm font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                            {formatRupiah(Number(acc.balance) || 0)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {laporanKasSummary.accounts.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50">
                    <tr>
                      <td colSpan={4} className="px-4 py-3.5 text-xs font-bold uppercase tracking-wide text-slate-900">
                        Total Semua Uang Dalam Rekening Kas
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-base font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                        {formatRupiah(laporanKasSummary.totalBalance)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: LAPORAN NERACA */}
      {allowSensitiveFinance && tab === 'neraca' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Laporan Neraca Keuangan (Balance Sheet per {balanceSheet.asOfDate})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Posisi Aset (Kas, Deposit, Piutang, Persediaan Gudang &amp; Toko) terhadap Kewajiban &amp; Ekuitas.
              </p>
            </div>
            <span
              className={`rounded-lg px-3 py-1.5 font-mono text-xs font-bold ${
                balanceSheet.isBalanced
                  ? 'bg-emerald-100 text-[#0B5B43]'
                  : 'bg-rose-100 text-rose-700'
              }`}
            >
              {balanceSheet.isBalanced ? 'NERACA SEIMBANG (A = K + E)' : 'SELISIH NERACA'}
            </span>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-sm">
              <h3 className="font-bold text-[#0B5B43] border-b border-slate-100 pb-2">ASET (AKTIVA)</h3>
              <div className="flex justify-between">
                <span className="text-slate-700">Kas &amp; Rekening Bank</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatRupiah(balanceSheet.cashTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Saldo Deposit Digital</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatRupiah(balanceSheet.depositTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Piutang Pelanggan (AR)</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatRupiah(balanceSheet.receivableTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Persediaan Barang — Gudang</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatRupiah(balanceSheet.inventoryGudangValue)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Persediaan Barang — Toko</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatRupiah(balanceSheet.inventoryTokoValue)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-bold">
                <span>TOTAL ASET</span>
                <span className="font-mono text-[#0B5B43] tabular-nums">
                  {formatRupiah(balanceSheet.totalAssets)}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-sm">
              <h3 className="font-bold text-slate-900 border-b border-slate-100 pb-2">
                KEWAJIBAN &amp; EKUITAS (PASIVA)
              </h3>
              <div className="flex justify-between">
                <span className="text-slate-700">Utang Usaha Supplier (AP)</span>
                <span className="font-mono font-semibold text-amber-700 tabular-nums">
                  {formatRupiah(balanceSheet.payableTotal)}
                </span>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-700">Modal Disetor &amp; Saldo Awal</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatRupiah(balanceSheet.capitalPaidIn)}
                  </span>
                </div>
                {(balanceSheet.recordedCapitalAdditions ?? 0) > 0 && (
                  <div className="pl-3 text-[11px] text-slate-500 space-y-0.5">
                    <div className="flex justify-between">
                      <span>Saldo Awal Master</span>
                      <span className="font-mono tabular-nums">
                        {formatRupiah(balanceSheet.openingCapital ?? 0)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>Setoran Modal Pemilik (GL 3101)</span>
                      <span className="font-mono text-[#0B5B43] tabular-nums">
                        +{formatRupiah(balanceSheet.recordedCapitalAdditions ?? 0)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Prive Pemilik (-)</span>
                <span className="font-mono text-rose-700 tabular-nums">
                  ({formatRupiah(balanceSheet.priveDrawings)})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700">Laba / Rugi Ditahan Berjalan</span>
                <span className="font-mono font-semibold text-[#0B5B43] tabular-nums">
                  {formatRupiah(balanceSheet.retainedNetProfit)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-bold">
                <span>TOTAL KEWAJIBAN &amp; EKUITAS</span>
                <span className="font-mono text-[#0B5B43] tabular-nums">
                  {formatRupiah(balanceSheet.totalLiabilitiesAndEquity)}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: LAPORAN LABA / RUGI */}
      {allowSensitiveFinance && tab === 'labarugi' && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Laporan Laba / Rugi ({resolvedRange.displayLabel})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Hanya tampil untuk akun dengan izin Laporan Keuangan Sensitif.
            </p>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Pendapatan Penjualan Barang Fisik</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatRupiah(profitLossPeriod.revenuePhysical)}
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Pendapatan Penjualan Saldo Digital</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatRupiah(profitLossPeriod.revenueDigital)}
              </span>
            </div>
            <div className="flex justify-between py-2.5 font-semibold">
              <span className="text-slate-900">Total Pendapatan Penjualan Bersih</span>
              <span className="font-mono text-[#0B5B43] tabular-nums">
                {formatRupiah(profitLossPeriod.totalRevenue)}
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Harga Pokok Penjualan (HPP)</span>
              <span className="font-mono text-rose-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.cogsTotal)})
              </span>
            </div>
            <div className="flex justify-between py-2.5 font-bold">
              <span className="text-slate-900">Laba Kotor Periode</span>
              <span className="font-mono tabular-nums">{formatRupiah(profitLossPeriod.grossProfit)}</span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Beban Operasional</span>
              <span className="font-mono text-amber-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.operatingExpenses)})
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Biaya Custom (Listrik, Sewa, dll.)</span>
              <span className="font-mono text-amber-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.customExpenses)})
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">
                Beban Admin Bank, Top Up &amp; Transfer Saldo
              </span>
              <span className="font-mono text-amber-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.adminBankExpenses)})
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">Ongkir / Biaya Lain Pembelian &amp; Promo Poin</span>
              <span className="font-mono text-amber-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.purchaseOtherCosts + profitLossPeriod.rewardPromoExpenses)})
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">
                Pendapatan Penyesuaian Stok Opname (Stok Lebih) (+)
              </span>
              <span className="font-mono font-semibold text-[#0B5B43] tabular-nums">
                {formatRupiah(profitLossPeriod.stockOpnameGain)}
              </span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-700">
                Beban Selisih / Penyusutan Stok Opname (Stok Minus) (−)
              </span>
              <span className="font-mono text-rose-700 tabular-nums">
                ({formatRupiah(profitLossPeriod.stockOpnameLoss)})
              </span>
            </div>
            <div className="flex justify-between pt-3 text-base font-bold">
              <span className="text-slate-900">LABA / RUGI BERSIH PERIODE</span>
              <span
                className={`font-mono tabular-nums ${
                  profitLossPeriod.netProfit >= 0 ? 'text-[#0B5B43]' : 'text-rose-700'
                }`}
              >
                {formatRupiah(profitLossPeriod.netProfit)}
              </span>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: LAPORAN BUKU KAS */}
      {allowSensitiveFinance && tab === 'bukukas' && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Total Kas Masuk Periode</span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                +{formatRupiah(cashLedgerTotals.inflow)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Total Kas Keluar Periode</span>
              <div className="mt-2 font-mono text-xl font-bold text-rose-700 tabular-nums">
                -{formatRupiah(cashLedgerTotals.outflow)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Arus Kas Bersih Periode</span>
              <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatRupiah(cashLedgerTotals.inflow - cashLedgerTotals.outflow)}
              </div>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Buku Kas Arus Masuk &amp; Keluar ({cashLedgerEntries.length} mutasi)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Tanggal</th>
                    <th className="px-4 py-3 font-semibold">No. Referensi</th>
                    <th className="px-4 py-3 font-semibold">Rekening KAS</th>
                    <th className="px-4 py-3 font-semibold">Keterangan</th>
                    <th className="px-4 py-3 font-semibold text-right">Masuk (D)</th>
                    <th className="px-4 py-3 font-semibold text-right">Keluar (K)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashLedgerEntries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Belum ada arus kas pada periode &amp; rekening yang dipilih.
                      </td>
                    </tr>
                  ) : (
                    cashLedgerEntries.map((entry) => (
                      <tr key={entry.id}>
                        <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                          {entry.entryDate}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {entry.referenceNumber}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                          {entry.cashAccountName}
                        </td>
                        <td className="px-4 py-2.5 text-slate-800">{entry.description}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                          {entry.inflow > 0 ? formatRupiah(entry.inflow) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-rose-700 tabular-nums">
                          {entry.outflow > 0 ? formatRupiah(entry.outflow) : '-'}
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

      {/* TAB 5: LAPORAN UTANG & PIUTANG */}
      {tab === 'utangpiutang' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Total Piutang Pelanggan (AR — Hak Tagih Toko)
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(totalCustomerReceivable)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {receivableCustomers.length} pelanggan memiliki sisa piutang berjalan
              </span>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Total Utang ke Supplier (AP — Kewajiban Toko)
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
                {formatRupiah(totalSupplierDebt)}
              </div>
              <span className="mt-1 block text-[11px] text-slate-500">
                {unpaidPurchases.length} faktur pembelian supplier belum lunas
              </span>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 p-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Daftar Piutang Pelanggan ({receivableCustomers.length})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Pelanggan</th>
                      <th className="px-4 py-2.5 font-semibold">Level</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Sisa Piutang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {receivableCustomers.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                          Tidak ada piutang pelanggan berjalan.
                        </td>
                      </tr>
                    ) : (
                      receivableCustomers.map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-2.5 font-medium text-slate-900">
                            {c.name}
                            <div className="font-mono text-[11px] text-slate-500">{c.code}</div>
                          </td>
                          <td className="px-4 py-2.5 font-mono">{c.level}</td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                            {formatRupiah(c.receivableBalance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 p-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Daftar Utang Supplier ({unpaidPurchases.length})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">No. Faktur</th>
                      <th className="px-4 py-2.5 font-semibold">Supplier</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Sisa Utang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unpaidPurchases.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                          Semua faktur pembelian supplier sudah lunas.
                        </td>
                      </tr>
                    ) : (
                      unpaidPurchases.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                            {p.invoiceNumber}
                            <div className="text-[11px] font-normal text-slate-400">
                              {p.purchaseDate}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-800">{p.supplierName}</td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-rose-700 tabular-nums">
                            {formatRupiah(p.remainingDebt)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 6: LAPORAN STOK BARANG (GUDANG & TOKO) */}
      {tab === 'stok' && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">Total Unit di Gudang</span>
              <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatNumberId(
                  stockRows.reduce(
                    (s, r) => s + (r.product.productType === 'FISIK' ? r.stockGudang : 0),
                    0
                  )
                )}{' '}
                unit
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Total Unit di Toko (Siap POS)
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                {formatNumberId(
                  stockRows.reduce(
                    (s, r) => s + (r.product.productType === 'FISIK' ? r.stockToko : 0),
                    0
                  )
                )}{' '}
                unit
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                Dimutasikan Gudang → Toko
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-amber-800 tabular-nums">
                {formatNumberId(totalMutatedUnits)} unit
              </div>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {formatNumberId(processedStockTransfers.length)} dokumen diproses ({formatNumberId(processedStockAdjustments.length)} opname)
              </span>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <span className="text-xs font-semibold text-slate-500">
                {allowSensitiveFinance ? 'Nilai Persediaan Total (HPP)' : 'Jumlah SKU Terdaftar'}
              </span>
              <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
                {allowSensitiveFinance
                  ? formatRupiah(
                      stockRows.reduce((s, r) => s + r.gudangValue + r.tokoValue, 0)
                    )
                  : `${formatNumberId(stockRows.length)} SKU`}
              </div>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Laporan Stok Barang (Gudang &amp; Toko)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Penjualan POS hanya memotong <strong>Stok Toko</strong>. Stok Gudang harus dimutasikan terlebih dahulu agar tersedia di Toko.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">SKU &amp; Nama Barang</th>
                    <th className="px-4 py-3 font-semibold">Kategori</th>
                    <th className="px-4 py-3 font-semibold text-right">Stok Gudang</th>
                    <th className="px-4 py-3 font-semibold text-right">Stok Toko</th>
                    <th className="px-4 py-3 font-semibold text-right">Total</th>
                    <th className="px-4 py-3 font-semibold text-right">Dimutasikan</th>
                    {allowSensitiveFinance && (
                      <th className="px-4 py-3 font-semibold text-right">Nilai HPP</th>
                    )}
                    <th className="px-4 py-3 font-semibold">Masa Aktif / Garansi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stockRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        Belum ada SKU barang pada Master Data.
                      </td>
                    </tr>
                  ) : (
                    stockRows.map((row) => (
                      <tr key={row.product.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{row.product.name}</div>
                          <div className="font-mono text-[11px] text-slate-500">{row.product.sku}</div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{row.product.categoryName}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {row.product.productType === 'SALDO_DIGITAL'
                            ? '-'
                            : formatNumberId(row.stockGudang)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                          {row.product.productType === 'SALDO_DIGITAL'
                            ? 'Saldo Digital'
                            : formatNumberId(row.stockToko)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">
                          {row.product.productType === 'SALDO_DIGITAL'
                            ? '-'
                            : formatNumberId(row.stockTotal)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-amber-800 tabular-nums">
                          {row.product.productType === 'SALDO_DIGITAL'
                            ? '-'
                            : row.mutatedQty > 0
                            ? `${formatNumberId(row.mutatedQty)} (${row.mutatedCount}x)`
                            : '0'}
                        </td>
                        {allowSensitiveFinance && (
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {row.product.productType === 'SALDO_DIGITAL'
                              ? '-'
                              : formatRupiah(row.gudangValue + row.tokoValue)}
                          </td>
                        )}
                        <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                          {row.lifecycle === 'EXPIRY' && row.expiryInfo
                            ? row.expiryInfo.label
                            : row.lifecycle === 'WARRANTY'
                            ? `${row.product.warrantyMonths || 0} bln garansi`
                            : 'Saldo Digital'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Audit Mutasi Barang (Gudang → Toko) ({stockTransfers.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Mencatat waktu pelaksanaan (WIB), jumlah barang yang dipindahkan, serta akun pelaksana mutasi.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">No. Mutasi &amp; Kapan</th>
                    <th className="px-4 py-3 font-semibold text-right">Total Unit</th>
                    <th className="px-4 py-3 font-semibold">Rincian Barang &amp; Dampak Stok</th>
                    <th className="px-4 py-3 font-semibold">Oleh Akun &amp; Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stockTransfers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        Belum ada riwayat mutasi barang Gudang → Toko.
                      </td>
                    </tr>
                  ) : (
                    stockTransfers.map((tr) => {
                      const trStatus = resolveStockTransferStatus(tr);
                      const docQty =
                        typeof tr.totalQty === 'number' && tr.totalQty > 0
                          ? tr.totalQty
                          : tr.items.reduce((s, it) => s + it.qty, 0);
                      return (
                        <tr key={tr.id} className="align-top hover:bg-slate-50/60">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-slate-900">
                                {tr.transferNumber}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  trStatus === 'DIPROSES'
                                    ? 'bg-emerald-100 text-[#0B5B43]'
                                    : trStatus === 'DIBATALKAN'
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {trStatus}
                              </span>
                            </div>
                            <div className="text-[11px] font-medium text-slate-600">
                              Tgl: {tr.transferDate}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                              {formatJakartaDateTime(tr.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <span
                              className={`inline-block rounded px-2 py-0.5 font-mono font-bold tabular-nums ${
                                trStatus === 'DIPROSES'
                                  ? 'bg-emerald-100 text-[#0B5B43]'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {formatNumberId(docQty)} unit
                            </span>
                          </td>
                          <td className="px-4 py-3 space-y-1">
                            {tr.items.map((it) => (
                              <div key={it.id}>
                                <div className="font-medium text-slate-800">
                                  {it.sku} — {it.itemName}{' '}
                                  <span className="font-mono font-bold text-[#0B5B43]">
                                    ({formatNumberId(it.qty)})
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
                              {tr.notes || '-'}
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

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Penyesuaian Stok / Stok Opname ({stockAdjustments.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Selisih stok fisik vs sistem (Lebih/Minus) pada Gudang atau Toko beserta dampak nilai persediaan dan akun pelaksana.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">No. Opname &amp; Waktu (WIB)</th>
                    <th className="px-4 py-3 font-semibold">Lokasi &amp; Ringkasan</th>
                    <th className="px-4 py-3 font-semibold">Rincian Penyesuaian SKU</th>
                    <th className="px-4 py-3 font-semibold">Oleh Akun &amp; Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stockAdjustments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        Belum ada riwayat penyesuaian stok opname.
                      </td>
                    </tr>
                  ) : (
                    stockAdjustments.map((adj) => {
                      const adjStatus = resolveStockAdjustmentStatus(adj);
                      return (
                        <tr key={adj.id} className="align-top hover:bg-slate-50/60">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-slate-900">
                                {adj.adjustmentNumber}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  adjStatus === 'DIPROSES'
                                    ? 'bg-emerald-100 text-[#0B5B43]'
                                    : adjStatus === 'DIBATALKAN' || adjStatus === 'DITOLAK'
                                    ? 'bg-rose-100 text-rose-700'
                                    : adjStatus === 'DISETUJUI'
                                    ? 'bg-teal-100 text-teal-800'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {adjStatus.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <div className="text-[11px] font-medium text-slate-600">
                              Tgl: {adj.adjustmentDate}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                              {formatJakartaDateTime(adj.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap space-y-1">
                            <div className="font-mono font-bold text-[#0B5B43]">
                              {adj.location}
                            </div>
                            <div className="flex flex-wrap gap-1 font-mono text-[10px]">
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
                            {allowSensitiveFinance && (
                              <div
                                className={`font-mono text-[11px] font-bold tabular-nums ${
                                  adj.netValueDelta >= 0 ? 'text-[#0B5B43]' : 'text-rose-700'
                                }`}
                              >
                                {adj.netValueDelta >= 0 ? '+' : ''}
                                {formatRupiah(adj.netValueDelta)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 space-y-1">
                            {adj.items.map((it) => {
                              const checkStatus = it.statusCheck ?? resolveOpnameItemStatusCheck(it.systemQty, it.actualQty);
                              const unchecked =
                                checkStatus === 'BELUM_DIPERIKSA' || it.actualQty === null;
                              return (
                                <div key={it.id}>
                                  <div className="font-medium text-slate-800">
                                    {it.sku} — {it.itemName}{' '}
                                    {unchecked ? (
                                      <span className="font-mono text-[11px] text-slate-500">
                                        (Belum Diperiksa)
                                      </span>
                                    ) : (
                                      <span
                                        className={`font-mono font-bold ${
                                          it.diffQty > 0
                                            ? 'text-[#0B5B43]'
                                            : it.diffQty < 0
                                            ? 'text-rose-700'
                                            : 'text-slate-600'
                                        }`}
                                      >
                                        (
                                        {it.diffQty > 0
                                          ? `+${formatNumberId(it.diffQty)}`
                                          : formatNumberId(it.diffQty)}
                                        )
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                    Sistem: {formatNumberId(it.systemQty)} → Fisik:{' '}
                                    {unchecked ? 'Belum Diperiksa' : formatNumberId(it.actualQty!)}
                                    {it.reason ? ` · ${it.reason}` : ''}
                                  </div>
                                </div>
                              );
                            })}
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
                              {adj.notes || '-'}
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
        </div>
      )}
    </div>
  );
}
