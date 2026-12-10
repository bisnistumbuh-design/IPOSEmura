import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Download,
  FileSpreadsheet,
  ReceiptText,
  Search,
  Trash2,
} from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { ProductType } from '../types/emura';
import {
  buildCashierOptions,
  describePaymentSummary,
  type CashierItemTypeFilter,
} from '../utils/cashierReport';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { getJakartaDateParts } from '../utils/posCalculator';
import { canDeleteSalesFromList } from '../utils/rbac';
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

export function PenjualanPage() {
  const { user } = useAuth();
  const {
    salesTransactions,
    appUsers,
    canAccessModule,
    canViewSensitiveFinance,
    deletePosSalesByIds,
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
  const allowSensitiveFinance = canViewSensitiveFinance();
  const isCashierOnly = user?.role === 'KASIR';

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
                {allowDelete && <th className="px-4 py-3 text-right font-semibold">Aksi</th>}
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
                      {allowDelete && (
                        <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                          {isConfirmingThis ? (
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
