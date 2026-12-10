import React, { useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, Download, FileSpreadsheet } from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import {
  filterAndSummarizeCashierRecaps,
  type CashierRecapFilterPeriod,
} from '../utils/dailyRecapCalculator';
import { formatJakartaDateTime, formatRupiah } from '../utils/formatters';
import { getJakartaDateParts } from '../utils/posCalculator';
import { canViewCashierShortageReport } from '../utils/rbac';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';

function getTodayJakartaYmd(): string {
  return getJakartaDateParts(new Date()).ymd;
}

export function KekuranganKasirPage() {
  const { user } = useAuth();
  const { appUsers, dailyCashierRecaps, canAccessModule } = useEmuraData();

  const todayYmd = getTodayJakartaYmd();
  const [period, setPeriod] = useState<CashierRecapFilterPeriod>('bulanan');
  const [dailyDate, setDailyDate] = useState<string>(todayYmd);
  const [monthlyValue, setMonthlyValue] = useState<string>(todayYmd.slice(0, 7));
  const [rangeStart, setRangeStart] = useState<string>(`${todayYmd.slice(0, 7)}-01`);
  const [rangeEnd, setRangeEnd] = useState<string>(todayYmd);
  const [cashierFilter, setCashierFilter] = useState<string>('ALL');
  const [expandedRecapId, setExpandedRecapId] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const cashierOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: string }>();
    for (const acc of appUsers) {
      if (acc.role === 'GUDANG') continue;
      map.set(acc.id, {
        value: acc.id,
        label: `${acc.fullName} (${acc.role})`,
      });
    }
    for (const rec of dailyCashierRecaps) {
      if (!map.has(rec.cashierId)) {
        map.set(rec.cashierId, {
          value: rec.cashierId,
          label: `${rec.cashierName}${rec.cashierRole ? ` (${rec.cashierRole})` : ''}`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [appUsers, dailyCashierRecaps]);

  const report = useMemo(
    () =>
      filterAndSummarizeCashierRecaps({
        recaps: dailyCashierRecaps,
        period,
        dailyDate,
        monthlyValue,
        rangeStart,
        rangeEnd,
        cashierFilter,
      }),
    [dailyCashierRecaps, period, dailyDate, monthlyValue, rangeStart, rangeEnd, cashierFilter]
  );

  if (!user || !canViewCashierShortageReport(user.role) || !canAccessModule('kekurangan_kasir')) {
    return (
      <AccessDeniedView
        moduleName="Laporan Kekurangan Kasir"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN (Tidak dapat diakses oleh Kasir dan Gudang)"
      />
    );
  }

  const periodSlug =
    period === 'harian'
      ? dailyDate
      : period === 'bulanan'
        ? monthlyValue
        : `${rangeStart}_sd_${rangeEnd}`;

  const handleExportXlsx = () => {
    const summaryHeaders = [
      'Nama Kasir',
      'Peran',
      'Jumlah Rekap',
      'Kejadian Kurang',
      'Kejadian Lebih',
      'Kejadian Pas',
      'Total Kekurangan (Rp)',
      'Total Kelebihan (Rp)',
      'Selisih Bersih (Rp)',
      'Tanggal Rekap Terakhir',
    ];
    const summaryRows: SpreadsheetCell[][] = report.byCashier.map((row) => [
      row.cashierName,
      row.cashierRole ?? 'KASIR',
      row.recapCount,
      row.shortageCount,
      row.surplusCount,
      row.balancedCount,
      row.totalShortageAmount,
      row.totalSurplusAmount,
      row.netVarianceAmount,
      row.lastRecapDate,
    ]);

    const detailHeaders = [
      'No Rekap',
      'Tanggal Rekap',
      'Nama Kasir',
      'Poin 1 (Penjualan Saldo)',
      'Poin 2 (Tunai Fisik)',
      'Poin 3 (Pengeluaran KAS)',
      'Target Sistem',
      'Uang di Laci',
      'Status',
      'Selisih (Rp)',
      'Catatan',
      'Disimpan Oleh',
      'Waktu Simpan',
    ];
    const detailRows: SpreadsheetCell[][] = report.records.map((rec) => [
      rec.recapNumber,
      rec.recapDate,
      rec.cashierName,
      rec.point1Total,
      rec.point2Total,
      rec.point3Total,
      rec.systemTargetTotal,
      rec.drawerCashAmount,
      rec.status,
      rec.varianceAmount,
      rec.notes || '-',
      rec.createdBy,
      formatJakartaDateTime(rec.createdAt),
    ]);

    downloadXlsxFile(`laporan-kekurangan-kasir-${periodSlug}.xlsx`, [
      { name: 'Rekap Per Kasir', headers: summaryHeaders, rows: summaryRows },
      { name: 'Detail Rekap Harian', headers: detailHeaders, rows: detailRows },
    ]);
    setExportNotice(
      `File Excel laporan-kekurangan-kasir-${periodSlug}.xlsx berhasil diunduh (${report.records.length} catatan).`
    );
  };

  const handleExportCsv = () => {
    const headers = [
      'No Rekap',
      'Tanggal Rekap',
      'Nama Kasir',
      'Poin 1 (Penjualan Saldo)',
      'Poin 2 (Tunai Fisik)',
      'Poin 3 (Pengeluaran KAS)',
      'Target Sistem',
      'Uang di Laci',
      'Status',
      'Selisih (Rp)',
      'Catatan',
    ];
    const rows: SpreadsheetCell[][] = report.records.map((rec) => [
      rec.recapNumber,
      rec.recapDate,
      rec.cashierName,
      rec.point1Total,
      rec.point2Total,
      rec.point3Total,
      rec.systemTargetTotal,
      rec.drawerCashAmount,
      rec.status,
      rec.varianceAmount,
      rec.notes || '-',
    ]);
    downloadCsvFile(`laporan-kekurangan-kasir-${periodSlug}.csv`, headers, rows);
    setExportNotice(
      `File CSV laporan-kekurangan-kasir-${periodSlug}.csv berhasil diunduh (${report.records.length} catatan).`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Laporan Kekurangan Kasir
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Rekap selisih kekurangan dan kelebihan uang kasir yang disimpan dari Laporan Rekap Pendapatan Harian (Harian, Bulanan, dan Range Tanggal).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportXlsx}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432]"
          >
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            <span>Ekspor XLSX</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Ekspor CSV</span>
          </button>
        </div>
      </div>

      {exportNotice && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900"
        >
          {exportNotice}
        </div>
      )}

      {/* Filter Periode (Harian, Bulanan, Range Tanggal) & Nama Kasir */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span>Filter Periode Laporan</span>
            </span>
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'harian', label: 'Per Hari' },
                  { id: 'bulanan', label: 'Per Bulan' },
                  { id: 'rentang', label: 'Range Tanggal' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPeriod(tab.id)}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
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
                  htmlFor="shortage-daily-date"
                  className="mb-1 block text-xs font-semibold text-slate-600"
                >
                  Tanggal
                </label>
                <input
                  id="shortage-daily-date"
                  type="date"
                  value={dailyDate}
                  onChange={(e) => setDailyDate(e.target.value)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {period === 'bulanan' && (
              <div>
                <label
                  htmlFor="shortage-monthly-input"
                  className="mb-1 block text-xs font-semibold text-slate-600"
                >
                  Bulan
                </label>
                <input
                  id="shortage-monthly-input"
                  type="month"
                  value={monthlyValue}
                  onChange={(e) => setMonthlyValue(e.target.value)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}

            {period === 'rentang' && (
              <>
                <div>
                  <label
                    htmlFor="shortage-range-start"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    Dari Tanggal
                  </label>
                  <input
                    id="shortage-range-start"
                    type="date"
                    value={rangeStart}
                    onChange={(e) => setRangeStart(e.target.value)}
                    className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="shortage-range-end"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    Sampai Tanggal
                  </label>
                  <input
                    id="shortage-range-end"
                    type="date"
                    value={rangeEnd}
                    onChange={(e) => setRangeEnd(e.target.value)}
                    className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label
                htmlFor="shortage-cashier-filter"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Nama Kasir
              </label>
              <select
                id="shortage-cashier-filter"
                value={cashierFilter}
                onChange={(e) => setCashierFilter(e.target.value)}
                className="h-10 min-w-[200px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="ALL">Semua Nama Kasir</option>
                {cashierOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Total Rekap Tersimpan</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {report.totals.recapCount}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {report.byCashier.length} kasir tercatat pada periode ini
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Total Kejadian Kurang</div>
          <div className="mt-1 font-mono text-2xl font-bold text-red-600 tabular-nums">
            {report.totals.shortageCount}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Lebih: {report.totals.surplusCount} · Pas: {report.totals.balancedCount}
          </div>
        </div>

        <div
          className={`rounded-xl border p-4 ${
            report.totals.totalShortageAmount > 0
              ? 'border-red-600 bg-red-600 text-white'
              : 'border-slate-200 bg-white text-slate-900'
          }`}
        >
          <div
            className={`text-xs font-semibold ${
              report.totals.totalShortageAmount > 0 ? 'text-white/90' : 'text-slate-500'
            }`}
          >
            Akumulasi Kekurangan
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {formatRupiah(report.totals.totalShortageAmount)}
          </div>
          <div
            className={`mt-0.5 text-[11px] ${
              report.totals.totalShortageAmount > 0 ? 'text-white/85' : 'text-slate-500'
            }`}
          >
            Total nominal kurang laci kasir
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Akumulasi Kelebihan</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatRupiah(report.totals.totalSurplusAmount)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
            Selisih bersih: {report.totals.netVarianceAmount > 0 ? `Kurang ${formatRupiah(report.totals.netVarianceAmount)}` : report.totals.netVarianceAmount < 0 ? `Lebih ${formatRupiah(Math.abs(report.totals.netVarianceAmount))}` : 'Rp 0'}
          </div>
        </div>
      </div>

      {/* Ringkasan Kekurangan Berdasarkan Nama Kasir */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            Ringkasan Berdasarkan Nama Kasir
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Akumulasi kejadian kurang/lebih dan total selisih per nama kasir pada periode terpilih.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Nama Kasir</th>
                <th className="px-4 py-3 text-right font-semibold">Jml Rekap</th>
                <th className="px-4 py-3 text-right font-semibold">Kejadian Kurang</th>
                <th className="px-4 py-3 text-right font-semibold">Lebih / Pas</th>
                <th className="px-4 py-3 text-right font-semibold">Total Kekurangan</th>
                <th className="px-4 py-3 text-right font-semibold">Total Kelebihan</th>
                <th className="px-4 py-3 text-right font-semibold">Selisih Bersih</th>
                <th className="px-4 py-3 font-semibold">Rekap Terakhir</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.byCashier.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Belum ada data Rekap Pendapatan Harian tersimpan untuk periode &amp; filter ini.
                  </td>
                </tr>
              ) : (
                report.byCashier.map((row) => (
                  <tr key={`${row.cashierId}-${row.cashierName}`}>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{row.cashierName}</div>
                      {row.cashierRole && (
                        <div className="font-mono text-[11px] text-slate-500">{row.cashierRole}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{row.recapCount}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-red-600 tabular-nums">
                      {row.shortageCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-700 tabular-nums">
                      {row.surplusCount} / {row.balancedCount}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        row.totalShortageAmount > 0 ? 'bg-red-600 text-white' : 'text-slate-700'
                      }`}
                    >
                      {formatRupiah(row.totalShortageAmount)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                      {formatRupiah(row.totalSurplusAmount)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {row.netVarianceAmount > 0
                        ? `Kurang ${formatRupiah(row.netVarianceAmount)}`
                        : row.netVarianceAmount < 0
                          ? `Lebih ${formatRupiah(Math.abs(row.netVarianceAmount))}`
                          : 'Rp 0'}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {row.lastRecapDate}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Tabel Detail Riwayat Rekap Harian */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            Rincian Catatan Rekap Harian Kasir
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Klik Lihat Rincian untuk memeriksa snapshot Poin 1, Poin 2, dan Poin 3 saat kasir menyimpan rekap.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Tanggal &amp; No. Rekap</th>
                <th className="px-4 py-3 font-semibold">Nama Kasir</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 1</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 2</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 3</th>
                <th className="px-4 py-3 text-right font-semibold">Target Sistem</th>
                <th className="px-4 py-3 text-right font-semibold">Uang di Laci</th>
                <th className="px-4 py-3 text-right font-semibold">Kelebihan / Kekurangan</th>
                <th className="px-4 py-3 text-right font-semibold">Rincian</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                    Tidak ada rincian rekap kasir pada rentang filter yang dipilih.
                  </td>
                </tr>
              ) : (
                report.records.map((rec) => {
                  const isKurang = rec.status === 'KURANG';
                  const isExpanded = expandedRecapId === rec.id;
                  return (
                    <React.Fragment key={rec.id}>
                      <tr>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{rec.recapDate}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {rec.recapNumber}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{rec.cashierName}</div>
                          {rec.notes && (
                            <div className="text-[11px] text-slate-500">{rec.notes}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatRupiah(rec.point1Total)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatRupiah(rec.point2Total)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatRupiah(rec.point3Total)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(rec.systemTargetTotal)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(rec.drawerCashAmount)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            isKurang
                              ? 'bg-red-600 text-white'
                              : rec.status === 'LEBIH'
                                ? 'bg-emerald-50 text-emerald-800'
                                : 'text-slate-700'
                          }`}
                        >
                          {isKurang
                            ? `KURANG ${formatRupiah(rec.varianceAmount)}`
                            : rec.status === 'LEBIH'
                              ? `LEBIH ${formatRupiah(Math.abs(rec.varianceAmount))}`
                              : 'PAS (Rp 0)'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRecapId(isExpanded ? null : rec.id)
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <span>{isExpanded ? 'Tutup' : 'Rincian'}</span>
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr key={`${rec.id}-detail`} className="bg-slate-50/80">
                          <td colSpan={9} className="px-5 py-4">
                            <div className="grid gap-4 lg:grid-cols-3 text-xs">
                              <div className="rounded-lg border border-slate-200 bg-white p-3">
                                <div className="font-bold text-slate-800 mb-2">
                                  Snapshot Poin 1 (Penjualan Saldo Per Saldo)
                                </div>
                                {rec.point1Details.length === 0 ? (
                                  <p className="text-slate-500">Tidak ada rincian penjualan saldo.</p>
                                ) : (
                                  <ul className="space-y-1">
                                    {rec.point1Details.map((d) => (
                                      <li
                                        key={d.depositAccountId}
                                        className="flex justify-between gap-2"
                                      >
                                        <span className="truncate text-slate-700">
                                          {d.accountName}
                                        </span>
                                        <span className="font-mono font-semibold tabular-nums">
                                          {formatRupiah(d.soldAmount ?? d.closingBalance)}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>

                              <div className="rounded-lg border border-slate-200 bg-white p-3">
                                <div className="font-bold text-slate-800 mb-2">
                                  Snapshot Poin 2 (Tunai Fisik Per Jenis)
                                </div>
                                {rec.point2Details.length === 0 ? (
                                  <p className="text-slate-500">Tidak ada penjualan tunai fisik.</p>
                                ) : (
                                  <ul className="space-y-1">
                                    {rec.point2Details.map((p2) => (
                                      <li
                                        key={p2.jenisProduk}
                                        className="flex justify-between gap-2"
                                      >
                                        <span className="truncate text-slate-700">
                                          {p2.jenisProduk} ({p2.totalQty})
                                        </span>
                                        <span className="font-mono font-semibold tabular-nums">
                                          {formatRupiah(p2.cashAmount)}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>

                              <div className="rounded-lg border border-slate-200 bg-white p-3">
                                <div className="font-bold text-slate-800 mb-2">
                                  Snapshot Poin 3 (Pengeluaran KAS)
                                </div>
                                {rec.point3Details.length === 0 ? (
                                  <p className="text-slate-500">Tidak ada pengeluaran KAS.</p>
                                ) : (
                                  <ul className="space-y-1">
                                    {rec.point3Details.map((ex) => (
                                      <li
                                        key={ex.expenseId}
                                        className="flex justify-between gap-2"
                                      >
                                        <span className="truncate text-slate-700">
                                          {ex.description}
                                        </span>
                                        <span className="font-mono font-semibold tabular-nums">
                                          {formatRupiah(ex.amount)}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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
