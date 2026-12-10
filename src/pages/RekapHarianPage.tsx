import React, { useMemo, useState } from 'react';
import { Calculator, Calendar, CheckCircle2, ClipboardCheck } from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import {
  buildDailyCashierRecapComputation,
  evaluateDailyCashierVariance,
} from '../utils/dailyRecapCalculator';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { getJakartaDateParts } from '../utils/posCalculator';

function getTodayJakartaYmd(): string {
  return getJakartaDateParts(new Date()).ymd;
}

export function RekapHarianPage() {
  const { user } = useAuth();
  const {
    appUsers,
    depositAccounts,
    salesTransactions,
    depositTopups,
    expenses,
    cashAccounts,
    products,
    dailyCashierRecaps,
    canAccessModule,
    submitDailyCashierRecap,
  } = useEmuraData();

  const isCashierOnly = user?.role === 'KASIR';

  const [recapDate, setRecapDate] = useState<string>(() => getTodayJakartaYmd());
  const [selectedCashierId, setSelectedCashierId] = useState<string>(() =>
    user?.role === 'KASIR' ? user.id : user?.id ?? 'ALL'
  );
  const [drawerCashInput, setDrawerCashInput] = useState<string>('0');
  const [notes, setNotes] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const effectiveCashierFilter = useMemo(() => {
    if (!user) return 'ALL';
    if (isCashierOnly) return user.id;
    return selectedCashierId || 'ALL';
  }, [isCashierOnly, selectedCashierId, user]);

  const cashierOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const acc of appUsers) {
      if (acc.role === 'GUDANG') continue;
      map.set(acc.id, {
        id: acc.id,
        label: `${acc.fullName} (${acc.role})`,
      });
    }
    if (user && user.role !== 'GUDANG' && !map.has(user.id)) {
      map.set(user.id, {
        id: user.id,
        label: `${user.fullName} (${user.role})`,
      });
    }
    return Array.from(map.values());
  }, [appUsers, user]);

  const computation = useMemo(
    () =>
      buildDailyCashierRecapComputation({
        recapDate,
        cashierId: effectiveCashierFilter,
        depositAccounts,
        salesTransactions,
        depositTopups,
        expenses,
        cashAccounts,
        products,
      }),
    [
      recapDate,
      effectiveCashierFilter,
      depositAccounts,
      salesTransactions,
      depositTopups,
      expenses,
      cashAccounts,
      products,
    ]
  );

  const drawerCashNumeric = useMemo(() => {
    const parsed = Number(drawerCashInput);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return parsed;
  }, [drawerCashInput]);

  const variance = useMemo(
    () =>
      evaluateDailyCashierVariance({
        point1Total: computation.point1Total,
        point2Total: computation.point2Total,
        point3Total: computation.point3Total,
        drawerCashAmount: drawerCashNumeric,
      }),
    [computation, drawerCashNumeric]
  );

  const dayHistoryRecaps = useMemo(() => {
    return dailyCashierRecaps.filter((rec) => {
      if (rec.recapDate !== recapDate) return false;
      if (isCashierOnly && user) {
        return rec.cashierId === user.id;
      }
      return true;
    });
  }, [dailyCashierRecaps, recapDate, isCashierOnly, user]);

  if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
    return (
      <AccessDeniedView
        moduleName="Laporan Rekap Pendapatan Harian"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="KASIR, KEUANGAN, ADMIN, OWNER, MASTER"
      />
    );
  }

  const handleSaveRecap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    const res = await submitDailyCashierRecap({
      recapDate,
      cashierId: isCashierOnly
        ? user.id
        : effectiveCashierFilter === 'ALL'
          ? user.id
          : effectiveCashierFilter,
      point1Total: computation.point1Total,
      point2Total: computation.point2Total,
      point3Total: computation.point3Total,
      drawerCashAmount: drawerCashNumeric,
      notes,
      point1Details: computation.point1Details,
      point2Details: computation.point2Details,
      point3Details: computation.point3Details,
    });
    setSaving(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setNotes('');
    }
  };

  const selectedCashierLabel =
    isCashierOnly
      ? `${user.fullName} (${user.role})`
      : effectiveCashierFilter === 'ALL'
        ? `Semua Kasir (disimpan a.n. ${user.fullName})`
        : cashierOptions.find((c) => c.id === effectiveCashierFilter)?.label ?? user.fullName;

  return (
    <div className="space-y-6">
      {/* Header & Filter Tanggal / Kasir */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Laporan Rekap Pendapatan Harian
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Perhitungan langsung balance pendapatan harian kasir: Jumlah Total Penjualan Saldo Terjual (Poin 1) + Penjualan Tunai Fisik per Jenis (Poin 2) &minus; Pengeluaran KAS (Poin 3).
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3 shrink-0">
          <div>
            <label
              htmlFor="rekap-date-input"
              className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600"
            >
              <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span>Tanggal Rekap</span>
            </label>
            <input
              id="rekap-date-input"
              type="date"
              value={recapDate}
              onChange={(e) => {
                setRecapDate(e.target.value);
                setFeedback(null);
              }}
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="rekap-cashier-select"
              className="mb-1 block text-xs font-semibold text-slate-600"
            >
              Kasir Aktif / Shift
            </label>
            {isCashierOnly ? (
              <div
                id="rekap-cashier-select"
                className="flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800"
              >
                {user.fullName} (KASIR)
              </div>
            ) : (
              <select
                id="rekap-cashier-select"
                value={effectiveCashierFilter}
                onChange={(e) => {
                  setSelectedCashierId(e.target.value);
                  setFeedback(null);
                }}
                className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="ALL">Semua Kasir (Gabungan)</option>
                {cashierOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
          </div>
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

      {/* Grid Poin 1, Poin 2, Poin 3 */}
      <div className="grid gap-6 xl:grid-cols-3">
        {/* POIN 1: Jumlah Total Penjualan Saldo Terjual Per Saldo */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">
              1. Jumlah Total Penjualan Saldo Terjual
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Total penjualan saldo digital terjual per akun saldo pada {recapDate}.
            </p>
          </div>
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Nama Saldo</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Total Penjualan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {computation.point1Details.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-4 py-6 text-center text-slate-500">
                      Belum ada akun saldo deposit aktif atau penjualan saldo terjual.
                    </td>
                  </tr>
                ) : (
                  computation.point1Details.map((dep) => {
                    const soldVal = dep.soldAmount ?? dep.closingBalance;
                    return (
                      <tr key={dep.depositAccountId}>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{dep.accountName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {dep.code} · {dep.provider}
                            {typeof dep.transactionCount === 'number' && dep.transactionCount > 0
                              ? ` · ${dep.transactionCount} transaksi`
                              : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(soldVal)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
            <span className="font-bold text-slate-700">Jumlah Seluruh Poin 1</span>
            <span className="font-mono text-sm font-bold text-[#0B5B43] tabular-nums">
              {formatRupiah(computation.point1Total)}
            </span>
          </div>
        </section>

        {/* POIN 2: Penjualan Jumlah Uang Fisik Berdasarkan Jenis */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">
              2. Penjualan Uang Fisik per Jenis
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Hanya uang tunai penjualan produk fisik pada {recapDate} (tanpa QRIS/Transfer/Saldo Digital).
            </p>
          </div>
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Jenis Produk Fisik</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Qty</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Uang Tunai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {computation.point2Details.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                      Belum ada penjualan tunai produk fisik pada tanggal ini.
                    </td>
                  </tr>
                ) : (
                  computation.point2Details.map((row) => (
                    <tr key={row.jenisProduk}>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{row.jenisProduk}</div>
                        <div className="text-[11px] text-slate-500">
                          {row.transactionCount} transaksi
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {formatNumberId(row.totalQty)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(row.cashAmount)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
            <span className="font-bold text-slate-700">Jumlah Seluruh Poin 2</span>
            <span className="font-mono text-sm font-bold text-[#0B5B43] tabular-nums">
              {formatRupiah(computation.point2Total)}
            </span>
          </div>
        </section>

        {/* POIN 3: Pengeluaran dari Pendapatan Langsung Penjualan KAS */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">
              3. Pengeluaran Langsung dari KAS
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Biaya/pengeluaran rekening KAS tunai pada hari yang sama ({recapDate}).
            </p>
          </div>
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Keterangan &amp; Akun KAS</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Nominal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {computation.point3Details.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-4 py-6 text-center text-slate-500">
                      Tidak ada pengeluaran KAS tunai pada tanggal ini.
                    </td>
                  </tr>
                ) : (
                  computation.point3Details.map((ex) => (
                    <tr key={ex.expenseId}>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{ex.description}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {ex.expenseCode} · {ex.cashAccountName}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(ex.amount)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
            <span className="font-bold text-slate-700">Jumlah Poin 3 (Pengeluaran KAS)</span>
            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
              {formatRupiah(computation.point3Total)}
            </span>
          </div>
        </section>
      </div>

      {/* Form Perhitungan Balance & Uang di Laci */}
      <form
        onSubmit={handleSaveRecap}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="border-b border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calculator className="h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Perhitungan Jumlah Uang di Laci &amp; Kelebihan / Kekurangan
              </h2>
              <p className="text-xs text-slate-500">
                Rumus sistem: ((Jumlah Seluruh Poin 1 + Jumlah Seluruh Poin 2) &minus; Poin 3) &minus; Jumlah Uang di Laci · Kasir: <strong>{selectedCashierLabel}</strong>
              </p>
            </div>
          </div>
          <span className="text-xs font-medium text-slate-500">
            Hanya balance pendapatan (tidak mengubah jurnal akuntansi)
          </span>
        </div>

        <div className="p-6 space-y-5">
          {/* Ringkasan Angka Sistem */}
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            <div className="flex items-center justify-between px-4 py-3 text-xs">
              <span className="text-slate-600">Jumlah Seluruh Poin 1 (Penjualan Saldo Terjual)</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatRupiah(computation.point1Total)}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3 text-xs">
              <span className="text-slate-600">+ Jumlah Seluruh Poin 2 (Uang Fisik Per Jenis)</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatRupiah(computation.point2Total)}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3 text-xs">
              <span className="text-slate-600">&minus; Poin 3 (Pengeluaran Langsung KAS Hari Ini)</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                &minus; {formatRupiah(computation.point3Total)}
              </span>
            </div>
            <div className="flex items-center justify-between bg-slate-50 px-4 py-3.5 text-sm">
              <span className="font-bold text-slate-900">
                Total Perhitungan Sistem ((Poin 1 + Poin 2) &minus; Poin 3)
              </span>
              <span className="font-mono text-base font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(computation.systemTargetTotal)}
              </span>
            </div>

            {/* Input Jumlah Uang di Laci oleh Kasir Aktif */}
            <div className="flex flex-col gap-3 bg-white px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <label
                  htmlFor="drawer-cash-input"
                  className="block text-sm font-bold text-slate-900"
                >
                  Jumlah Uang di Laci (Diisi Kasir Aktif)
                </label>
                <p className="mt-0.5 text-xs text-slate-500">
                  Masukkan total uang fisik/saldo yang dihitung langsung di laci saat ini.
                </p>
              </div>
              <div className="w-full sm:w-72">
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                    Rp
                  </span>
                  <input
                    id="drawer-cash-input"
                    type="number"
                    min={0}
                    step="100"
                    value={drawerCashInput}
                    onChange={(e) => {
                      setDrawerCashInput(e.target.value);
                      setFeedback(null);
                    }}
                    className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-right font-mono text-base font-bold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* BARIS KELEBIHAN / KEKURANGAN — WAJIB SHADING MERAH & FONT PUTIH JIKA KURANG */}
            <div
              data-testid="variance-status-row"
              className={`flex flex-wrap items-center justify-between gap-3 px-4 py-4 transition-colors ${
                variance.status === 'KURANG'
                  ? 'bg-red-600 text-white'
                  : variance.status === 'LEBIH'
                    ? 'bg-emerald-50 text-emerald-950'
                    : 'bg-slate-100 text-slate-900'
              }`}
            >
              <div>
                <div className="text-sm font-bold">
                  Kelebihan / Kekurangan
                  <span className="ml-2 font-mono text-xs uppercase tracking-wide opacity-90">
                    [{variance.status === 'KURANG' ? 'KURANG' : variance.status === 'LEBIH' ? 'LEBIH' : 'PAS / BALANCE'}]
                  </span>
                </div>
                <p
                  className={`mt-0.5 text-xs ${
                    variance.status === 'KURANG' ? 'text-white/90' : 'text-slate-600'
                  }`}
                >
                  {variance.status === 'KURANG'
                    ? 'Jumlah Uang di Laci lebih kecil daripada Total Perhitungan Sistem.'
                    : variance.status === 'LEBIH'
                      ? 'Jumlah Uang di Laci melebihi Total Perhitungan Sistem.'
                      : 'Jumlah Uang di Laci sama persis dengan Total Perhitungan Sistem.'}
                </p>
              </div>
              <div className="text-right font-mono text-lg font-bold tabular-nums">
                {variance.status === 'KURANG'
                  ? `Kurang ${formatRupiah(variance.varianceAmount)}`
                  : variance.status === 'LEBIH'
                    ? `Lebih ${formatRupiah(Math.abs(variance.varianceAmount))}`
                    : 'Rp 0 (Balance)'}
              </div>
            </div>
          </div>

          {/* Catatan Shift & Tombol Simpan */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="recap-notes-input"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Catatan / Keterangan Shift (Opsional)
              </label>
              <input
                id="recap-notes-input"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Misal: Shift Pagi, selisih kembalian atau catatan pecahan uang"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Rekap Harian'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Riwayat Rekap Harian Tersimpan pada Tanggal Dipilih */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">
              Riwayat Rekap Harian Tersimpan ({recapDate})
            </h2>
          </div>
          <span className="font-mono text-xs text-slate-500">
            {dayHistoryRecaps.length} catatan
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">No. Rekap &amp; Waktu</th>
                <th className="px-4 py-3 font-semibold">Nama Kasir</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 1</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 2</th>
                <th className="px-4 py-3 text-right font-semibold">Poin 3</th>
                <th className="px-4 py-3 text-right font-semibold">Target Sistem</th>
                <th className="px-4 py-3 text-right font-semibold">Uang di Laci</th>
                <th className="px-4 py-3 text-right font-semibold">Kelebihan / Kekurangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dayHistoryRecaps.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Belum ada rekap harian yang disimpan untuk tanggal {recapDate}.
                  </td>
                </tr>
              ) : (
                dayHistoryRecaps.map((rec) => {
                  const isKurang = rec.status === 'KURANG';
                  return (
                    <tr key={rec.id}>
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-slate-900">
                          {rec.recapNumber}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatJakartaDateTime(rec.createdAt)}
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
