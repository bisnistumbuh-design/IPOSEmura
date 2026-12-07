import { useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { DoughnutChart } from '../components/DoughnutChart';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { PeriodFilter } from '../types/emura';
import {
  computeDashboardKpiForRange,
  getDefaultDashboardSelection,
  resolveDashboardDateRange,
  type DashboardDateSelection,
} from '../utils/dashboardPeriod';
import { formatNumberId, formatRupiah } from '../utils/formatters';
import { paginateList, sortTopSellingProducts } from '../utils/posCalculator';
import { AccessDeniedView } from '../components/AccessDeniedView';
import {
  getExpiryStatus,
  resolveProductLifecycleType,
} from '../utils/purchaseAndAccounting';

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

export function DashboardPage() {
  const { user, isDemoMode } = useAuth();
  const { products, salesRows, canAccessModule, canViewSensitiveFinance } = useEmuraData();

  const todayYmd = useMemo(() => getTodayLocalYmd(), []);
  const yearOptions = useMemo(() => {
    const y = Number(todayYmd.slice(0, 4)) || 2026;
    return [y - 2, y - 1, y, y + 1].map(String);
  }, [todayYmd]);

  const [dateSelection, setDateSelection] = useState<DashboardDateSelection>(() =>
    getDefaultDashboardSelection(getTodayLocalYmd())
  );
  const [snapshotDate, setSnapshotDate] = useState(() => getTodayLocalYmd());
  const [stockPage, setStockPage] = useState(1);
  const [topPage, setTopPage] = useState(1);

  const showFinancialMargins = canViewSensitiveFinance();

  const resolvedRange = useMemo(
    () => resolveDashboardDateRange(dateSelection),
    [dateSelection]
  );

  const kpi = useMemo(
    () =>
      computeDashboardKpiForRange({
        range: resolvedRange,
        products,
        salesRows,
        useLiveSalesOnly: !isDemoMode && salesRows.length > 0,
      }),
    [resolvedRange, products, salesRows, isDemoMode]
  );

  const stockPaged = useMemo(() => paginateList(products, stockPage, 10), [products, stockPage]);
  const topSellingSorted = useMemo(() => sortTopSellingProducts(products), [products]);
  const topPaged = useMemo(
    () => paginateList(topSellingSorted, topPage, 10),
    [topSellingSorted, topPage]
  );

  const marginPercent = kpi.omzet > 0 ? ((kpi.labaKotor / kpi.omzet) * 100).toFixed(1) : '0.0';

  if (!user || !canAccessModule('dashboard')) {
    return (
      <AccessDeniedView
        moduleName="Dashboard Operasional"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="Sesuai Ceklist Hak Akses Dashboard"
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Pemilih Periode + Tanggal Laporan */}
      <div className="space-y-4 border-b border-slate-200 pb-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Dashboard Operasional
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {resolvedRange.displayLabel} ·{' '}
              {kpi.source === 'live_db'
                ? 'Data transaksi aktual Supabase'
                : `${formatNumberId(products.length)} SKU aktif terdaftar`}
            </p>
          </div>

          <div
            role="group"
            aria-label="Pilih jenis periode laporan dashboard"
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
          >
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDateSelection((prev) => ({ ...prev, period: opt.id }))}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  dateSelection.period === opt.id
                    ? 'bg-[#0B5B43] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Bilah Pemilih Tanggal sesuai Periode */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0B5B43]">
              <Calendar className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Filter Tanggal Laporan:</span>
            </div>

            {dateSelection.period === 'harian' && (
              <div className="flex items-center gap-2">
                <label htmlFor="dash-daily-date" className="text-xs font-medium text-slate-600">
                  Pilih Tanggal
                </label>
                <input
                  id="dash-daily-date"
                  type="date"
                  value={dateSelection.dailyDate}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, dailyDate: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {dateSelection.period === 'mingguan' && (
              <div className="flex items-center gap-2">
                <label htmlFor="dash-weekly-date" className="text-xs font-medium text-slate-600">
                  Tanggal Acuan Minggu (Senin–Minggu)
                </label>
                <input
                  id="dash-weekly-date"
                  type="date"
                  value={dateSelection.weeklyDate}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, weeklyDate: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {dateSelection.period === 'bulanan' && (
              <div className="flex items-center gap-2">
                <label htmlFor="dash-monthly-date" className="text-xs font-medium text-slate-600">
                  Pilih Bulan &amp; Tahun
                </label>
                <input
                  id="dash-monthly-date"
                  type="month"
                  value={dateSelection.monthlyValue}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, monthlyValue: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {dateSelection.period === 'tahunan' && (
              <div className="flex items-center gap-2">
                <label htmlFor="dash-yearly-select" className="text-xs font-medium text-slate-600">
                  Pilih Tahun
                </label>
                <select
                  id="dash-yearly-select"
                  value={dateSelection.yearlyValue}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, yearlyValue: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  {yearOptions.map((yr) => (
                    <option key={yr} value={yr}>
                      Tahun {yr}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {dateSelection.period === 'rentang' && (
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="dash-range-start" className="text-xs font-medium text-slate-600">
                  Dari
                </label>
                <input
                  id="dash-range-start"
                  type="date"
                  value={dateSelection.rangeStart}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, rangeStart: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
                <label htmlFor="dash-range-end" className="text-xs font-medium text-slate-600">
                  Sampai
                </label>
                <input
                  id="dash-range-end"
                  type="date"
                  value={dateSelection.rangeEnd}
                  onChange={(e) =>
                    setDateSelection((prev) => ({ ...prev, rangeEnd: e.target.value }))
                  }
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {resolvedRange.isValid ? (
              <span className="font-mono font-semibold text-slate-700 tabular-nums">
                Periode aktif: {resolvedRange.startDate} s.d. {resolvedRange.endDate} ({resolvedRange.daysCount} hari)
              </span>
            ) : (
              <span role="alert" className="font-semibold text-rose-700">
                {resolvedRange.validationError}
              </span>
            )}
            <button
              type="button"
              onClick={() => setDateSelection(getDefaultDashboardSelection(todayYmd))}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Reset Tanggal
            </button>
          </div>
        </div>
      </div>

      {/* FR-601: KPI Kiri & Doughnut Kanan */}
      <div className="grid gap-6 lg:grid-cols-12 items-stretch">
        <div className="grid gap-4 sm:grid-cols-2 lg:col-span-6">
          <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs font-semibold text-slate-500">Total Omzet Penjualan</span>
            <div className="mt-3 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {formatRupiah(kpi.omzet)}
            </div>
            <span className="mt-2 text-xs text-slate-500">{kpi.label}</span>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs font-semibold text-slate-500">Jumlah Nota Transaksi</span>
            <div className="mt-3 font-mono text-2xl font-bold text-[#0B5B43] tabular-nums">
              {formatNumberId(kpi.jumlahNota)} Nota
            </div>
            <span className="mt-2 text-xs text-slate-500">Barang fisik &amp; saldo digital</span>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs font-semibold text-slate-500">Harga Pokok (HPP)</span>
            {showFinancialMargins ? (
              <>
                <div className="mt-3 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {formatRupiah(kpi.hpp)}
                </div>
                <span className="mt-2 text-xs text-slate-500">Estimasi modal periode</span>
              </>
            ) : (
              <div className="mt-3 flex items-center gap-2 text-xs font-medium text-slate-500">
                <Lock className="h-4 w-4 text-slate-400" aria-hidden="true" />
                <span>Tersembunyi untuk peran {user?.role}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs font-semibold text-slate-500">Laba Kotor</span>
            {showFinancialMargins ? (
              <>
                <div className="mt-3 font-mono text-2xl font-bold text-[#F99B17] tabular-nums">
                  {formatRupiah(kpi.labaKotor)}
                </div>
                <span className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
                  Margin {marginPercent}%
                </span>
              </>
            ) : (
              <div className="mt-3 flex items-center gap-2 text-xs font-medium text-slate-500">
                <Lock className="h-4 w-4 text-slate-400" aria-hidden="true" />
                <span>Tersembunyi untuk peran {user?.role}</span>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-6">
          <DoughnutChart
            saldoDigital={kpi.saldoDigitalOmzet}
            barangFisik={kpi.barangFisikOmzet}
            periodLabel={kpi.label}
          />
        </div>
      </div>

      {/* FR-602 & FR-603: Rekap Stok Snapshot (10/hal) & Barang Terlaris (10/hal) */}
      <div className="grid gap-6 xl:grid-cols-2">
        {/* Tabel Posisi Stok Snapshot */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Posisi Stok Snapshot</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Terintegrasi dengan Master Data · 10 baris per halaman
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <label
                htmlFor="snapshot-date-input"
                className="text-xs font-medium text-slate-600 whitespace-nowrap"
              >
                Tgl Snapshot:
              </label>
              <input
                id="snapshot-date-input"
                type="date"
                value={snapshotDate}
                onChange={(e) => setSnapshotDate(e.target.value)}
                className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">SKU</th>
                  <th className="px-4 py-3 font-semibold">Nama Produk</th>
                  <th className="px-4 py-3 font-semibold">Masa Aktif / Garansi</th>
                  <th className="px-4 py-3 font-semibold text-right">Stok</th>
                  <th className="px-4 py-3 font-semibold text-right">Harga Jual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stockPaged.items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      Belum ada SKU barang pada Master Data.
                    </td>
                  </tr>
                ) : (
                  stockPaged.items.map((item) => {
                    const lowStock =
                      item.productType === 'FISIK' && item.stockQty <= item.minimumStock;
                    const lifecycleKind = resolveProductLifecycleType(
                      item.categoryCode,
                      item.categoryName,
                      item.productType
                    );
                    const expiryInfo =
                      lifecycleKind === 'EXPIRY'
                        ? getExpiryStatus(item.expiryDate, snapshotDate)
                        : null;
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                          {item.sku}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {item.name}
                          <span className="ml-2 text-[11px] font-normal text-slate-400">
                            {item.categoryCode}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          {lifecycleKind === 'EXPIRY' && expiryInfo && (
                            <span
                              className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                                expiryInfo.status === 'KEDALUWARSA'
                                  ? 'bg-rose-100 text-rose-800'
                                  : expiryInfo.status === 'SEGERA_KEDALUWARSA'
                                  ? 'bg-amber-100 text-amber-800'
                                  : expiryInfo.status === 'AKTIF'
                                  ? 'bg-emerald-100 text-[#0B5B43]'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {expiryInfo.status === 'TANPA_TANGGAL'
                                ? '-'
                                : expiryInfo.label}
                            </span>
                          )}
                          {lifecycleKind === 'WARRANTY' && (
                            <span className="inline-block rounded bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-900">
                              {item.warrantyMonths && item.warrantyMonths > 0
                                ? `Garansi ${item.warrantyMonths} Bln`
                                : 'Non-garansi'}
                            </span>
                          )}
                          {lifecycleKind === 'NONE' && (
                            <span className="text-[11px] text-slate-400">Digital</span>
                          )}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                            lowStock ? 'text-amber-700' : 'text-slate-800'
                          }`}
                        >
                          {item.productType === 'SALDO_DIGITAL'
                            ? 'Saldo'
                            : `${formatNumberId(item.stockQty)} ${item.unitName}`}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-800 tabular-nums whitespace-nowrap">
                          {formatRupiah(item.sellingPrice)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Halaman {stockPaged.page} dari {stockPaged.totalPages} ({stockPaged.totalItems} item)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setStockPage((p) => Math.max(1, p - 1))}
                disabled={stockPaged.page <= 1}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 px-2.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sebelumnya</span>
              </button>
              <button
                type="button"
                onClick={() => setStockPage((p) => Math.min(stockPaged.totalPages, p + 1))}
                disabled={stockPaged.page >= stockPaged.totalPages}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 px-2.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <span>Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>

        {/* Tabel Barang Terlaris */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-5">
            <h2 className="text-base font-bold text-slate-900">Barang Terlaris</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Hanya produk terjual (qty &gt; 0) · Urut qty terbanyak, omzet, lalu SKU
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">SKU</th>
                  <th className="px-4 py-3 font-semibold">Produk</th>
                  <th className="px-4 py-3 font-semibold text-right">Qty Terjual</th>
                  <th className="px-4 py-3 font-semibold text-right">Omzet</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {topPaged.items.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      Belum ada penjualan SKU tercatat pada periode ini.
                    </td>
                  </tr>
                ) : (
                  topPaged.items.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {item.sku}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{item.name}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                        {formatNumberId(item.soldQty)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-800 tabular-nums whitespace-nowrap">
                        {formatRupiah(item.soldRevenue)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Halaman {topPaged.page} dari {topPaged.totalPages} ({topPaged.totalItems} SKU terjual)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTopPage((p) => Math.max(1, p - 1))}
                disabled={topPaged.page <= 1}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 px-2.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sebelumnya</span>
              </button>
              <button
                type="button"
                onClick={() => setTopPage((p) => Math.min(topPaged.totalPages, p + 1))}
                disabled={topPaged.page >= topPaged.totalPages}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 px-2.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <span>Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
