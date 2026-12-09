import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, FileText, Plus, PlusCircle, Wallet } from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { ExpenseCategoryType, JournalRefType } from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { canPerformAction } from '../utils/rbac';

type AkuntansiTab = 'jurnal' | 'mutasi' | 'biaya' | 'utang';

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

const REF_TYPE_LABELS: Record<JournalRefType, string> = {
  POS_SALE: 'Penjualan POS',
  PURCHASE: 'Pembelian Barang',
  AP_PAYMENT: 'Pelunasan Utang AP',
  AR_PAYMENT: 'Terima Piutang AR',
  REWARD_REDEMPTION: 'Tukar Poin Reward',
  DEPOSIT_TOPUP: 'Top Up Deposit',
  INTERNAL_TRANSFER: 'Mutasi KAS',
  EXPENSE: 'Biaya Operasional',
  CAPITAL: 'Modal / Prive',
  STOCK_OPNAME: 'Stok Opname',
};

const EXPENSE_TYPE_LABELS: Record<ExpenseCategoryType, string> = {
  OPERASIONAL: 'Beban Operasional Usaha',
  ADMIN_BANK: 'Beban Admin Bank',
  PRIVE: 'Prive Pemilik (Penarikan)',
  MODAL: 'Setoran Modal Pemilik (+)',
  CUSTOM: 'Biaya Custom',
};

export function AkuntansiPage() {
  const { user } = useAuth();
  const {
    cashAccounts,
    purchases,
    journalEntries,
    expenses,
    customExpenseCategories,
    currentUserOverride,
    canAccessModule,
    submitInternalTransfer,
    addCustomExpenseCategory,
    submitExpense,
    payPurchaseDebt,
  } = useEmuraData();

  const [tab, setTab] = useState<AkuntansiTab>('jurnal');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Mutasi Internal state
  const [fromCashId, setFromCashId] = useState('');
  const [toCashId, setToCashId] = useState('');
  const [transferAmount, setTransferAmount] = useState('500000');
  const [transferNotes, setTransferNotes] = useState('');

  // Biaya & Modal state (termasuk Biaya Custom)
  const [entryType, setEntryType] = useState<ExpenseCategoryType>('OPERASIONAL');
  const [customCategoryId, setCustomCategoryId] = useState('');
  const [showNewCustomCat, setShowNewCustomCat] = useState(false);
  const [newCatCode, setNewCatCode] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatAccountCode, setNewCatAccountCode] = useState('6106');
  const [expCashId, setExpCashId] = useState('');
  const [expAmount, setExpAmount] = useState('150000');
  const [expDate, setExpDate] = useState(() => getTodayLocalYmd());
  const [expDesc, setExpDesc] = useState('');

  // Utang AP settlement state
  const [payingPurchaseId, setPayingPurchaseId] = useState<string | null>(null);
  const [apCashId, setApCashId] = useState('');

  // Filter Jurnal GL
  const [journalFilter, setJournalFilter] = useState<'ALL' | JournalRefType>('ALL');

  useEffect(() => {
    if (cashAccounts.length > 0) {
      if (!fromCashId) setFromCashId(cashAccounts[0].id);
      if (!toCashId) {
        setToCashId(cashAccounts[1]?.id ?? cashAccounts[0].id);
      }
      if (!expCashId) setExpCashId(cashAccounts[0].id);
      if (!apCashId) setApCashId(cashAccounts[0].id);
    }
  }, [cashAccounts, fromCashId, toCashId, expCashId, apCashId]);

  useEffect(() => {
    if (!customCategoryId && customExpenseCategories.length > 0) {
      setCustomCategoryId(customExpenseCategories[0].id);
    }
  }, [customExpenseCategories, customCategoryId]);

  const totalCashConsolidated = useMemo(
    () => cashAccounts.reduce((sum, acc) => sum + acc.balance, 0),
    [cashAccounts]
  );

  const totalOutstandingAp = useMemo(
    () => purchases.reduce((sum, p) => sum + p.remainingDebt, 0),
    [purchases]
  );

  const expenseTotals = useMemo(() => {
    let ops = 0;
    let custom = 0;
    let adminBank = 0;
    let prive = 0;
    let modal = 0;
    for (const ex of expenses) {
      if (ex.entryType === 'OPERASIONAL') ops += ex.amount;
      else if (ex.entryType === 'CUSTOM') custom += ex.amount;
      else if (ex.entryType === 'ADMIN_BANK') adminBank += ex.amount;
      else if (ex.entryType === 'PRIVE') prive += ex.amount;
      else if (ex.entryType === 'MODAL') modal += ex.amount;
    }
    return { ops, custom, adminBank, prive, modal };
  }, [expenses]);

  const filteredJournals = useMemo(() => {
    if (journalFilter === 'ALL') return journalEntries;
    return journalEntries.filter((je) => je.referenceType === journalFilter);
  }, [journalEntries, journalFilter]);

  if (!user || !canAccessModule('akuntansi')) {
    return (
      <AccessDeniedView
        moduleName="Akuntansi, Mutasi KAS & Pembukuan"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, KEUANGAN"
      />
    );
  }

  const canCreateAccounting =
    currentUserOverride?.moduleAccess?.akuntansi === true ||
    canPerformAction(user.role, 'akuntansi', 'CREATE');

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const res = await submitInternalTransfer({
      fromCashAccountId: fromCashId,
      toCashAccountId: toCashId,
      amount: Number(transferAmount) || 0,
      notes: transferNotes,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setTransferNotes('');
    }
  };

  const handleCreateCustomCat = async () => {
    setFeedback(null);
    setSubmitting(true);
    const res = await addCustomExpenseCategory({
      code: newCatCode,
      name: newCatName,
      accountCode: newCatAccountCode,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setNewCatCode('');
      setNewCatName('');
      setShowNewCustomCat(false);
    }
  };

  const handleExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const res = await submitExpense({
      entryType,
      customCategoryId: entryType === 'CUSTOM' ? customCategoryId : null,
      description: expDesc,
      cashAccountId: expCashId,
      amount: Number(expAmount) || 0,
      entryDate: expDate,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setExpDesc('');
    }
  };

  const handlePayAp = async (purchaseId: string) => {
    if (!apCashId) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await payPurchaseDebt(purchaseId, apCashId);
    setSubmitting(false);
    setPayingPurchaseId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Akuntansi, Biaya Custom &amp; Pembukuan GL
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Jurnal double-entry otomatis dari POS Kasir, Pembelian, Terima Piutang, Tukar Poin, Top Up Deposit, Utang Supplier, Mutasi KAS, dan Biaya Custom.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
          {[
            { id: 'jurnal', label: `Jurnal GL (${journalEntries.length})` },
            { id: 'mutasi', label: 'Mutasi Internal' },
            { id: 'biaya', label: `Biaya & Modal (${expenses.length})` },
            { id: 'utang', label: `Utang Supplier (${purchases.filter((p) => p.remainingDebt > 0).length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as AkuntansiTab)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === item.id ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Ringkasan Saldo Konsolidasi */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Saldo KAS Konsolidasi</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
            {formatRupiah(totalCashConsolidated)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {formatNumberId(cashAccounts.length)} rekening KAS aktif
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Utang Supplier (AP)</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
            {formatRupiah(totalOutstandingAp)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {purchases.filter((p) => p.remainingDebt > 0).length} faktur pembelian kredit berjalan
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Jurnal GL Tercatat</span>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(journalEntries.length)} Jurnal
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Beban Operasional, Custom &amp; Bank:{' '}
            {formatRupiah(expenseTotals.ops + expenseTotals.custom + expenseTotals.adminBank)}
          </span>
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

      {/* TAB 1: JURNAL DOUBLE-ENTRY GL */}
      {tab === 'jurnal' && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Buku Besar / Jurnal Double-Entry GL
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Setiap transaksi otomatis membentuk jurnal seimbang (Debit = Kredit).
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0 text-xs">
              <label htmlFor="gl-filter" className="font-semibold text-slate-600">
                Sumber:
              </label>
              <select
                id="gl-filter"
                value={journalFilter}
                onChange={(e) => setJournalFilter(e.target.value as 'ALL' | JournalRefType)}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
              >
                <option value="ALL">Semua Transaksi ({journalEntries.length})</option>
                <option value="PURCHASE">Pembelian Barang</option>
                <option value="POS_SALE">Penjualan POS</option>
                <option value="AP_PAYMENT">Pelunasan Utang Supplier</option>
                <option value="AR_PAYMENT">Terima Piutang Pelanggan</option>
                <option value="REWARD_REDEMPTION">Tukar Poin Reward</option>
                <option value="DEPOSIT_TOPUP">Top Up Deposit</option>
                <option value="INTERNAL_TRANSFER">Mutasi Internal KAS</option>
                <option value="EXPENSE">Biaya Operasional &amp; Custom</option>
                <option value="CAPITAL">Modal / Prive</option>
                <option value="STOCK_OPNAME">Penyesuaian Stok (Stok Opname)</option>
              </select>
            </div>
          </div>

          {filteredJournals.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              <FileText className="mx-auto mb-2 h-6 w-6 text-slate-400" aria-hidden="true" />
              Belum ada jurnal pembukuan tercatat.
            </div>
          ) : (
            <div className="space-y-4">
              {filteredJournals.map((je) => {
                const balanced = Math.abs(je.totalDebit - je.totalCredit) < 0.01;
                return (
                  <article
                    key={je.id}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-5 py-3 text-xs">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-[#0B5B43] px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                            {REF_TYPE_LABELS[je.referenceType] ?? je.referenceType}
                          </span>
                          <span className="font-mono font-bold text-slate-900">
                            {je.referenceNumber}
                          </span>
                          <span className="text-slate-500">· {je.entryDate}</span>
                        </div>
                        <p className="font-medium text-slate-800">{je.description}</p>
                      </div>

                      <div className="text-right">
                        <span
                          className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            balanced
                              ? 'bg-emerald-100 text-[#0B5B43]'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {balanced ? 'Seimbang (D = K)' : 'Selisih!'}
                        </span>
                        <div className="mt-1 text-[11px] text-slate-400">
                          {je.createdBy} · {formatJakartaDateTime(je.createdAt)}
                        </div>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-5 py-2 font-semibold">Kode &amp; Nama Akun GL</th>
                            <th className="px-5 py-2 font-semibold text-right">Debit</th>
                            <th className="px-5 py-2 font-semibold text-right">Kredit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {je.lines.map((line) => (
                            <tr key={line.id}>
                              <td className="px-5 py-2 font-medium text-slate-800">
                                <span className="font-mono text-slate-500">{line.accountCode}</span> ·{' '}
                                {line.accountName}
                              </td>
                              <td className="px-5 py-2 text-right font-mono tabular-nums text-slate-900">
                                {line.debit > 0 ? formatRupiah(line.debit) : '-'}
                              </td>
                              <td className="px-5 py-2 text-right font-mono tabular-nums text-slate-900">
                                {line.credit > 0 ? formatRupiah(line.credit) : '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot className="border-t border-slate-200 bg-slate-50/60 font-bold">
                          <tr>
                            <td className="px-5 py-2 text-slate-700">Total</td>
                            <td className="px-5 py-2 text-right font-mono text-[#0B5B43] tabular-nums">
                              {formatRupiah(je.totalDebit)}
                            </td>
                            <td className="px-5 py-2 text-right font-mono text-[#0B5B43] tabular-nums">
                              {formatRupiah(je.totalCredit)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: MUTASI INTERNAL ANTAR REKENING KAS */}
      {tab === 'mutasi' && (
        <div className="space-y-6">
          <form
            onSubmit={handleTransferSubmit}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Mutasi Internal Antar Rekening KAS (FR-304 / UAT-07)
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Pemindahan saldo antar rekening KAS menjaga total saldo konsolidasi ({formatRupiah(totalCashConsolidated)}) tetap konstan dan tidak memengaruhi omzet atau laba.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <div>
                <label htmlFor="mutasi-src" className="block font-semibold text-slate-700">
                  Rekening Sumber
                </label>
                <select
                  id="mutasi-src"
                  value={fromCashId}
                  onChange={(e) => setFromCashId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                >
                  {cashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.balance)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="mutasi-dst" className="block font-semibold text-slate-700">
                  Rekening Tujuan
                </label>
                <select
                  id="mutasi-dst"
                  value={toCashId}
                  onChange={(e) => setToCashId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                >
                  {cashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.balance)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="mutasi-amt" className="block font-semibold text-slate-700">
                  Nominal Mutasi (Rp)
                </label>
                <input
                  id="mutasi-amt"
                  type="number"
                  min={1}
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="mutasi-notes" className="block font-semibold text-slate-700">
                  Catatan Mutasi
                </label>
                <input
                  id="mutasi-notes"
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="Misal: Setor tunai laci ke Bank"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end border-t border-slate-100 pt-4">
              <button
                type="submit"
                disabled={submitting || !canCreateAccounting || cashAccounts.length < 2}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Memproses Mutasi...' : 'Eksekusi Mutasi Saldo'}</span>
              </button>
            </div>
          </form>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cashAccounts.map((acc) => (
              <div key={acc.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-slate-500">{acc.code}</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {acc.type}
                  </span>
                </div>
                <div className="mt-1 text-sm font-bold text-slate-900">{acc.name}</div>
                <div className="mt-2 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                  {formatRupiah(acc.balance)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: BIAYA USAHA (TERMASUK CUSTOM) & MODAL / PRIVE */}
      {tab === 'biaya' && (
        <div className="space-y-6">
          <form
            onSubmit={handleExpenseSubmit}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Catat Biaya Operasional, Biaya Custom &amp; Modal/Prive
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Pilih Kategori Biaya Custom (misal Listrik/Sewa/Transport/Kemasan) atau buat kategori custom baru agar langsung tercatat ke akun GL masing-masing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewCustomCat((prev) => !prev)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#0B5B43] px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showNewCustomCat ? 'Tutup Form Kategori' : 'Tambah Kategori Biaya Custom'}</span>
              </button>
            </div>

            {showNewCustomCat && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3 text-xs">
                <div className="font-bold text-[#0B5B43]">Buat Kategori Biaya Custom Baru</div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label htmlFor="new-cat-code" className="block font-semibold text-slate-700">
                      Kode *
                    </label>
                    <input
                      id="new-cat-code"
                      type="text"
                      value={newCatCode}
                      onChange={(e) => setNewCatCode(e.target.value)}
                      placeholder="LISTRIK"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono uppercase"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="new-cat-name" className="block font-semibold text-slate-700">
                      Nama Kategori Biaya *
                    </label>
                    <input
                      id="new-cat-name"
                      type="text"
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      placeholder="Listrik, Internet & Token Toko"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-cat-gl" className="block font-semibold text-slate-700">
                      Kode Akun GL
                    </label>
                    <input
                      id="new-cat-gl"
                      type="text"
                      value={newCatAccountCode}
                      onChange={(e) => setNewCatAccountCode(e.target.value)}
                      placeholder="6106"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submitting || !newCatCode.trim() || !newCatName.trim()}
                    onClick={handleCreateCustomCat}
                    className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                  >
                    Simpan Kategori Custom
                  </button>
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
              <div>
                <label htmlFor="exp-type" className="block font-semibold text-slate-700">
                  Jenis Transaksi
                </label>
                <select
                  id="exp-type"
                  value={entryType}
                  onChange={(e) => setEntryType(e.target.value as ExpenseCategoryType)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold"
                >
                  <option value="OPERASIONAL">Beban Operasional</option>
                  <option value="CUSTOM">Biaya Custom (Kategori Fleksibel)</option>
                  <option value="ADMIN_BANK">Beban Admin Bank</option>
                  <option value="PRIVE">Prive Pemilik (-)</option>
                  <option value="MODAL">Setoran Modal (+)</option>
                </select>
              </div>

              {entryType === 'CUSTOM' && (
                <div>
                  <label htmlFor="exp-custom-cat" className="block font-semibold text-[#0B5B43]">
                    Pilih Kategori Custom *
                  </label>
                  <select
                    id="exp-custom-cat"
                    value={customCategoryId}
                    onChange={(e) => setCustomCategoryId(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-2.5 text-xs font-semibold"
                  >
                    {customExpenseCategories.length === 0 ? (
                      <option value="">-- Tambah kategori custom dulu --</option>
                    ) : (
                      customExpenseCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.accountCode} · {cat.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="exp-kas" className="block font-semibold text-slate-700">
                  Rekening KAS
                </label>
                <select
                  id="exp-kas"
                  value={expCashId}
                  onChange={(e) => setExpCashId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium"
                >
                  {cashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.balance)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="exp-amt" className="block font-semibold text-slate-700">
                  Nominal (Rp)
                </label>
                <input
                  id="exp-amt"
                  type="number"
                  min={1}
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="exp-date" className="block font-semibold text-slate-700">
                  Tanggal
                </label>
                <input
                  id="exp-date"
                  type="date"
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                />
              </div>

              <div className={entryType === 'CUSTOM' ? 'sm:col-span-2 lg:col-span-5' : ''}>
                <label htmlFor="exp-desc" className="block font-semibold text-slate-700">
                  Keterangan *
                </label>
                <input
                  id="exp-desc"
                  type="text"
                  required
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="Listrik / Internet / Gaji / Sewa Kios"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end border-t border-slate-100 pt-4">
              <button
                type="submit"
                disabled={submitting || !canCreateAccounting || cashAccounts.length === 0}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                <PlusCircle className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Menyimpan...' : 'Catat Biaya / Modal ke GL'}</span>
              </button>
            </div>
          </form>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Beban Operasional</span>
              <div className="mt-2 font-mono text-lg font-bold text-rose-700 tabular-nums">
                {formatRupiah(expenseTotals.ops)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Biaya Custom</span>
              <div className="mt-2 font-mono text-lg font-bold text-rose-700 tabular-nums">
                {formatRupiah(expenseTotals.custom)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Beban Admin Bank</span>
              <div className="mt-2 font-mono text-lg font-bold text-amber-700 tabular-nums">
                {formatRupiah(expenseTotals.adminBank)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Prive Pemilik</span>
              <div className="mt-2 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatRupiah(expenseTotals.prive)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Setoran Modal Masuk</span>
              <div className="mt-2 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(expenseTotals.modal)}
              </div>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h3 className="text-sm font-bold text-slate-900">
                Riwayat Biaya, Biaya Custom, Prive &amp; Modal ({expenses.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Tanggal &amp; Kode</th>
                    <th className="px-4 py-3 font-semibold">Kategori &amp; Akun GL</th>
                    <th className="px-4 py-3 font-semibold">Keterangan</th>
                    <th className="px-4 py-3 font-semibold">Rekening KAS</th>
                    <th className="px-4 py-3 font-semibold text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        Belum ada catatan biaya operasional atau setoran modal.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((ex) => (
                      <tr key={ex.id}>
                        <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                          {ex.expenseCode}
                          <div className="text-[11px] text-slate-400">{ex.entryDate}</div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                            {ex.customCategoryName || EXPENSE_TYPE_LABELS[ex.entryType]}
                          </span>
                          {ex.accountCode && (
                            <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                              GL {ex.accountCode}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{ex.description}</td>
                        <td className="px-4 py-2.5 text-slate-600">{ex.cashAccountName}</td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            ex.entryType === 'MODAL' ? 'text-[#0B5B43]' : 'text-rose-700'
                          }`}
                        >
                          {ex.entryType === 'MODAL' ? '+' : '-'}
                          {formatRupiah(ex.amount)}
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

      {/* TAB 4: UTANG SUPPLIER (AP) */}
      {tab === 'utang' && (
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-5">
            <h2 className="text-base font-bold text-slate-900">
              Daftar Utang Supplier (Account Payable)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pembelian barang dengan metode Kredit otomatis tercatat sebagai Utang Supplier dan dapat dilunasi dari rekening KAS di sini.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">No. Faktur Pembelian</th>
                  <th className="px-4 py-3 font-semibold">Supplier</th>
                  <th className="px-4 py-3 font-semibold text-right">Total Faktur</th>
                  <th className="px-4 py-3 font-semibold text-right">Sisa Utang</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold text-right">Pelunasan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchases.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      Belum ada faktur pembelian supplier.
                    </td>
                  </tr>
                ) : (
                  purchases.map((pur) => (
                    <tr key={pur.id}>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {pur.invoiceNumber}
                        <div className="text-[11px] font-normal text-slate-400">
                          {pur.purchaseDate}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">{pur.supplierName}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatRupiah(pur.grandTotal)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-rose-700 tabular-nums whitespace-nowrap">
                        {formatRupiah(pur.remainingDebt)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold ${
                            pur.paymentStatus === 'LUNAS'
                              ? 'bg-emerald-100 text-[#0B5B43]'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {pur.paymentStatus === 'LUNAS' ? 'LUNAS' : 'BELUM LUNAS'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {pur.remainingDebt > 0 ? (
                          payingPurchaseId === pur.id ? (
                            <div className="inline-flex items-center gap-2">
                              <select
                                aria-label={`Rekening KAS untuk ${pur.invoiceNumber}`}
                                value={apCashId}
                                onChange={(e) => setApCashId(e.target.value)}
                                className="h-8 rounded border border-slate-200 bg-white px-2 text-[11px]"
                              >
                                {cashAccounts.map((acc) => (
                                  <option key={acc.id} value={acc.id}>
                                    {acc.name} ({formatRupiah(acc.balance)})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => handlePayAp(pur.id)}
                                disabled={submitting}
                                className="inline-flex h-8 items-center gap-1 rounded bg-[#0B5B43] px-2.5 text-[11px] font-semibold text-white"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Bayar</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setPayingPurchaseId(null)}
                                className="h-8 rounded border border-slate-200 px-2 text-[11px] font-semibold text-slate-600"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPayingPurchaseId(pur.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#F99B17] px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-[#e18910]"
                            >
                              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Lunasi Utang</span>
                            </button>
                          )
                        ) : (
                          <span className="text-[11px] text-emerald-700 font-medium">
                            {pur.cashAccountName}
                          </span>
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
  );
}
