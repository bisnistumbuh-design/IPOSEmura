import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Pencil,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { DepositTopupRecord, DepositTransferRecord } from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import {
  buildDepositTopupJournalLines,
  buildDepositTransferJournalLines,
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
} from '../utils/purchaseAndAccounting';
import { canSelectManualPurchaseDate, canViewFullCashAccounts } from '../utils/rbac';

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

export function SaldoDigitalPage() {
  const { user } = useAuth();
  const {
    cashAccounts,
    depositAccounts,
    depositTopups,
    depositTransfers,
    canAccessModule,
    canViewSensitiveFinance,
    submitDepositTopup,
    updateDepositTopup,
    deleteDepositTopup,
    submitDepositTransfer,
    updateDepositTransfer,
    deleteDepositTransfer,
  } = useEmuraData();

  const [searchParams, setSearchParams] = useSearchParams();
  const [depositMode, setDepositMode] = useState<'topup' | 'transfer'>(() =>
    searchParams.get('mode') === 'transfer' ? 'transfer' : 'topup'
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Top Up Saldo Deposit
  const [editingTopupId, setEditingTopupId] = useState<string | null>(null);
  const [confirmDeleteTopupId, setConfirmDeleteTopupId] = useState<string | null>(null);
  const [depositAccountId, setDepositAccountId] = useState('');
  const [topupCashId, setTopupCashId] = useState('');
  const [nominalDeposit, setNominalDeposit] = useState('500000');
  const [biayaBank, setBiayaBank] = useState('2500');
  const [topupDate, setTopupDate] = useState(() => getTodayLocalYmd());
  const [topupNotes, setTopupNotes] = useState('');

  // Transfer Antar Saldo Digital
  const [editingDepTransferId, setEditingDepTransferId] = useState<string | null>(null);
  const [confirmDeleteDepTransferId, setConfirmDeleteDepTransferId] = useState<string | null>(null);
  const [fromDepId, setFromDepId] = useState('');
  const [toDepId, setToDepId] = useState('');
  const [depTransferAmount, setDepTransferAmount] = useState('100000');
  const [depTransferAdminFee, setDepTransferAdminFee] = useState('0');
  const [depTransferDate, setDepTransferDate] = useState(() => getTodayLocalYmd());
  const [depTransferNotes, setDepTransferNotes] = useState('');

  useEffect(() => {
    const modeParam = searchParams.get('mode');
    if (modeParam === 'transfer' || modeParam === 'topup') {
      setDepositMode(modeParam);
    }
  }, [searchParams]);

  useEffect(() => {
    if (!topupCashId && cashAccounts.length > 0) {
      const bankAcc = cashAccounts.find((c) => c.type === 'BANK') ?? cashAccounts[0];
      setTopupCashId(bankAcc.id);
    }
  }, [cashAccounts, topupCashId]);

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

  const totalDepositBalance = useMemo(
    () => depositAccounts.reduce((sum, d) => sum + d.balance, 0),
    [depositAccounts]
  );

  if (!user || (!canAccessModule('saldo_digital') && !canAccessModule('akuntansi'))) {
    return (
      <AccessDeniedView
        moduleName="Saldo Digital & Transfer Antar Saldo"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN"
      />
    );
  }

  const showCashBalances = canViewFullCashAccounts(user.role) || canViewSensitiveFinance();
  const canSelectDate = canSelectManualPurchaseDate(user.role);

  const resetTopupForm = () => {
    setEditingTopupId(null);
    setNominalDeposit('500000');
    setBiayaBank('2500');
    setTopupDate(getTodayLocalYmd());
    setTopupNotes('');
  };

  const handleStartEditTopup = (tp: DepositTopupRecord) => {
    setFeedback(null);
    setConfirmDeleteTopupId(null);
    setEditingTopupId(tp.id);
    setDepositAccountId(tp.depositAccountId);
    setTopupCashId(tp.cashAccountId);
    setNominalDeposit(String(tp.nominal));
    setBiayaBank(String(tp.adminFee || 0));
    setTopupDate(tp.topupDate || tp.createdAt.slice(0, 10));
    setTopupNotes(tp.notes ?? '');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleTopupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const payload = {
      depositAccountId,
      cashAccountId: topupCashId,
      nominal: Number(nominalDeposit) || 0,
      adminFee: Number(biayaBank) || 0,
      topupDate,
      notes: topupNotes,
    };
    const res = editingTopupId
      ? await updateDepositTopup(editingTopupId, payload)
      : await submitDepositTopup(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      resetTopupForm();
    }
  };

  const handleDeleteTopup = async (topupId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deleteDepositTopup(topupId);
    setSubmitting(false);
    setConfirmDeleteTopupId(null);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok && editingTopupId === topupId) {
      resetTopupForm();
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
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Saldo Digital &amp; Transfer Antar Saldo
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Kelola pembelian/top up saldo deposit dari rekening KAS serta pemindahan saldo antar dompet digital (Digipos, Pulsa, Seabank, ShopeePay, DANA, OVO) dengan pembukuan GL otomatis.
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setDepositMode('topup');
              setSearchParams({ mode: 'topup' }, { replace: true });
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
              depositMode === 'topup'
                ? 'bg-[#0B5B43] text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Beli / Top Up dari KAS ({depositTopups.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setDepositMode('transfer');
              setSearchParams({ mode: 'transfer' }, { replace: true });
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
              depositMode === 'transfer'
                ? 'bg-[#0B5B43] text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Transfer Antar Saldo Digital ({depositTransfers.length})</span>
          </button>
        </div>
      </div>

      {/* Ringkasan Saldo Digital */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Saldo Deposit Aktif</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
            {formatRupiah(totalDepositBalance)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {formatNumberId(depositAccounts.length)} akun deposit terdaftar
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Top Up dari KAS</span>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(depositTopups.length)} Transaksi
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Akumulasi nominal pokok:{' '}
            {formatRupiah(depositTopups.reduce((s, t) => s + t.nominal, 0))}
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Transfer Antar Saldo Digital</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
            {formatNumberId(depositTransfers.length)} Transaksi
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Total dipindahkan:{' '}
            {formatRupiah(depositTransfers.reduce((s, t) => s + t.amount, 0))}
          </span>
        </div>
      </div>

      {depositAccounts.length === 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-bold">Belum Ada Akun Deposit Digital Terdaftar</p>
            <p className="mt-0.5 text-amber-900">
              Tambahkan minimal 1 akun deposit digital (Digipos, Mitra Bukalapak, ShopeePay, Seabank) pada Master Data sebelum mencatat top up atau transfer saldo.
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

      {depositMode === 'topup' ? (
        <>
          <section className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={handleTopupSubmit}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 lg:col-span-7"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {editingTopupId
                      ? 'Edit Pembelian / Top Up Saldo Digital'
                      : 'Formulir Pembelian / Top Up Saldo Digital'}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {editingTopupId
                      ? 'Mengedit riwayat top up akan menyesuaikan ulang saldo Akun Deposit, rekening KAS, Biaya Admin Bank, dan Jurnal GL secara otomatis.'
                      : 'Pembelian kategori Saldo Digital hanya menambah saldo Akun Deposit (tanpa stok barang), dan biaya admin bank otomatis dicatat ke pembukuan.'}
                  </p>
                </div>
                {editingTopupId && (
                  <button
                    type="button"
                    onClick={resetTopupForm}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Batal Edit</span>
                  </button>
                )}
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

                <div>
                  <label htmlFor="dep-date" className="block font-semibold text-slate-700">
                    Tanggal Pembelian / Top Up *
                  </label>
                  <input
                    id="dep-date"
                    type="date"
                    required
                    disabled={!canSelectDate}
                    value={topupDate}
                    onChange={(e) => setTopupDate(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {!canSelectDate && (
                    <span className="mt-0.5 block text-[10px] text-slate-400">
                      Hanya Master, Owner, dan Admin yang dapat mengubah tanggal pembelian.
                    </span>
                  )}
                </div>

                <div>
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

              <div className="flex flex-wrap items-center gap-2 pt-2">
                <button
                  type="submit"
                  disabled={
                    submitting || depositAccounts.length === 0 || cashAccounts.length === 0
                  }
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {submitting
                      ? 'Memproses...'
                      : editingTopupId
                        ? 'Simpan Perubahan Top Up'
                        : 'Simpan Pembelian Saldo Digital'}
                  </span>
                </button>
                {editingTopupId && (
                  <button
                    type="button"
                    onClick={resetTopupForm}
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
                    <th className="px-4 py-3 font-semibold">No. Referensi &amp; Tanggal</th>
                    <th className="px-4 py-3 font-semibold">Akun Deposit</th>
                    <th className="px-4 py-3 font-semibold">Rekening KAS</th>
                    <th className="px-4 py-3 font-semibold text-right">Nominal Pokok</th>
                    <th className="px-4 py-3 font-semibold text-right">Biaya Admin</th>
                    <th className="px-4 py-3 font-semibold text-right">Total KAS Keluar</th>
                    <th className="px-4 py-3 font-semibold">Catatan</th>
                    <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {depositTopups.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        Belum ada transaksi top up saldo deposit.
                      </td>
                    </tr>
                  ) : (
                    depositTopups.map((tp) => (
                      <tr key={tp.id}>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {tp.topupNumber}
                          <div className="text-[11px] font-normal text-slate-400">
                            {(tp.topupDate || tp.createdAt.slice(0, 10))} ·{' '}
                            {formatJakartaDateTime(tp.createdAt)}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-800">{tp.depositAccountName}</td>
                        <td className="px-4 py-2.5 text-slate-700">{tp.cashAccountName}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                          {formatRupiah(tp.nominal)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums whitespace-nowrap">
                          {formatRupiah(tp.adminFee)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(tp.totalKasOut)}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">{tp.notes || '-'}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {confirmDeleteTopupId === tp.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteTopup(tp.id)}
                                disabled={submitting}
                                className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                              >
                                Ya, Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTopupId(null)}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleStartEditTopup(tp)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTopupId(tp.id)}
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
                    Tanggal Transfer *
                  </label>
                  <input
                    id="dtrf-date"
                    type="date"
                    required
                    disabled={!['MASTER', 'OWNER', 'ADMIN'].includes(user.role)}
                    value={depTransferDate}
                    onChange={(e) => setDepTransferDate(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {!['MASTER', 'OWNER', 'ADMIN'].includes(user.role) && (
                    <span className="mt-0.5 block text-[10px] text-slate-400">
                      Hanya Master, Owner, dan Admin yang dapat mengubah tanggal transfer.
                    </span>
                  )}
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
  );
}
