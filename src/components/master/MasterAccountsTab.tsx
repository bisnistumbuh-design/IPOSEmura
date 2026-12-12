import React, { useState } from 'react';
import { Lock, Pencil, Plus, Scale, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  useEmuraData,
  type CashAccountInput,
  type DepositAccountInput,
} from '../../context/EmuraDataContext';
import type { CashAccount, DepositAccount } from '../../types/emura';
import { formatRupiah } from '../../utils/formatters';
import { roundCurrency } from '../../utils/posCalculator';
import {
  isPlaceholderOrChipValue,
  resolveDepositBalanceName,
} from '../../utils/purchaseAndAccounting';
import { canManageFinanceAccounts, canViewFullCashAccounts } from '../../utils/rbac';

const EMPTY_DEPOSIT: DepositAccountInput = {
  code: '',
  provider: '',
  accountName: '',
  balance: 0,
  isActive: true,
};

const EMPTY_CASH: CashAccountInput = {
  code: '',
  name: '',
  type: 'BANK',
  balance: 0,
  isActive: true,
};

export function MasterDepositTab() {
  const { user } = useAuth();
  const {
    depositAccounts,
    addDepositAccount,
    updateDepositAccount,
    adjustDepositBalance,
    deleteDepositAccount,
  } = useEmuraData();

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<DepositAccountInput>(EMPTY_DEPOSIT);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [adjustTarget, setAdjustTarget] = useState<DepositAccount | null>(null);
  const [adjustMode, setAdjustMode] = useState<'DELTA_ADD' | 'DELTA_SUB' | 'SET_EXACT'>(
    'DELTA_ADD'
  );
  const [adjustAmountInput, setAdjustAmountInput] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);

  const canManage = user ? canManageFinanceAccounts(user.role) : false;

  const openAdd = () => {
    setAdjustTarget(null);
    setEditingId(null);
    setForm(EMPTY_DEPOSIT);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (dep: DepositAccount) => {
    setAdjustTarget(null);
    setEditingId(dep.id);
    setForm({
      code: dep.code,
      provider: dep.provider,
      accountName: dep.accountName,
      balance: dep.balance,
      isActive: dep.isActive ?? true,
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const openAdjust = (dep: DepositAccount) => {
    setFormOpen(false);
    setEditingId(null);
    setConfirmDeleteId(null);
    setAdjustTarget(dep);
    setAdjustMode('DELTA_ADD');
    setAdjustAmountInput('');
    setAdjustReason('');
    setFeedback(null);
  };

  const parsedAdjustAmount = Math.max(0, Number(adjustAmountInput) || 0);
  const previewNextBalance = adjustTarget
    ? adjustMode === 'DELTA_ADD'
      ? roundCurrency(adjustTarget.balance + parsedAdjustAmount)
      : adjustMode === 'DELTA_SUB'
        ? roundCurrency(Math.max(0, adjustTarget.balance - parsedAdjustAmount))
        : roundCurrency(parsedAdjustAmount)
    : 0;
  const previewDelta = adjustTarget
    ? roundCurrency(previewNextBalance - adjustTarget.balance)
    : 0;

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setAdjustSubmitting(true);
    const res = await adjustDepositBalance(adjustTarget.id, previewNextBalance, adjustReason);
    setAdjustSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setAdjustTarget(null);
      setAdjustAmountInput('');
      setAdjustReason('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingId
      ? await updateDepositAccount(editingId, form)
      : await addDepositAccount(form);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    const res = await deleteDepositAccount(id);
    setSubmitting(false);
    setConfirmDeleteId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <div className="space-y-4">
      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {adjustTarget && (
        <form
          onSubmit={handleAdjustSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Koreksi Saldo Deposit · {resolveDepositBalanceName(adjustTarget)}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {adjustTarget.code} · Saldo saat ini{' '}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatRupiah(adjustTarget.balance)}
                </span>{' '}
                · Tercatat otomatis ke Log Audit.
              </p>
            </div>
            <button
              type="button"
              aria-label="Tutup panel koreksi saldo"
              onClick={() => setAdjustTarget(null)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            <div>
              <span className="block font-semibold text-slate-700">Metode Koreksi</span>
              <div className="mt-1 grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
                <button
                  type="button"
                  onClick={() => setAdjustMode('DELTA_ADD')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    adjustMode === 'DELTA_ADD'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tambah (+Rp)
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustMode('DELTA_SUB')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    adjustMode === 'DELTA_SUB'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Kurang (-Rp)
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustMode('SET_EXACT')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    adjustMode === 'SET_EXACT'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Set Saldo
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="dep-adjust-amount" className="block font-semibold text-slate-700">
                {adjustMode === 'SET_EXACT'
                  ? 'Target Saldo Baru (Rp) *'
                  : adjustMode === 'DELTA_ADD'
                    ? 'Nominal Penambahan (Rp) *'
                    : 'Nominal Pengurangan (Rp) *'}
              </label>
              <input
                id="dep-adjust-amount"
                type="number"
                min={0}
                step="any"
                required
                value={adjustAmountInput}
                onChange={(e) => setAdjustAmountInput(e.target.value)}
                placeholder={adjustMode === 'DELTA_ADD' ? 'Misal: 190000' : 'Masukkan nominal'}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="dep-adjust-reason" className="block font-semibold text-slate-700">
                Alasan Koreksi (Wajib Audit) *
              </label>
              <input
                id="dep-adjust-reason"
                type="text"
                required
                minLength={3}
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Misal: Pemulihan saldo Digipos pasca hapus transaksi"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
              <span className="text-slate-600">
                Sebelum: <strong className="text-slate-900">{formatRupiah(adjustTarget.balance)}</strong>
              </span>
              <span className="text-slate-400">→</span>
              <span className="text-slate-600">
                Sesudah:{' '}
                <strong className="text-[#0B5B43]">{formatRupiah(previewNextBalance)}</strong>
              </span>
              <span
                className={`font-semibold ${
                  previewDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                ({previewDelta >= 0 ? '+' : '-'}
                {formatRupiah(Math.abs(previewDelta))})
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="h-9 rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={adjustSubmitting || adjustReason.trim().length < 3}
                className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {adjustSubmitting ? 'Menyimpan...' : 'Simpan Koreksi Saldo'}
              </button>
            </div>
          </div>
        </form>
      )}

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingId ? 'Edit Akun Deposit' : 'Tambah Akun Deposit Baru'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form akun deposit"
              onClick={() => setFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="dep-code" className="block font-semibold text-slate-700">
                Kode Akun *
              </label>
              <input
                id="dep-code"
                type="text"
                required
                value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                placeholder="DEP-XL"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="dep-provider" className="block font-semibold text-slate-700">
                Nama Saldo / Provider *
              </label>
              <input
                id="dep-provider"
                type="text"
                required
                value={form.provider}
                onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))}
                placeholder="Misal: Telkomsel DigiPOS / Saldo Utama"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="dep-acc-name" className="block font-semibold text-slate-700">
                Nomor Chip / Keterangan (Opsional)
              </label>
              <input
                id="dep-acc-name"
                type="text"
                value={form.accountName}
                onChange={(e) => setForm((f) => ({ ...f, accountName: e.target.value }))}
                placeholder="Opsional, misal 0812xxxx / Chip Utama"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="dep-balance" className="block font-semibold text-slate-700">
                Saldo Deposit (Rp)
              </label>
              <input
                id="dep-balance"
                type="number"
                min={0}
                value={form.balance}
                onChange={(e) =>
                  setForm((f) => ({ ...f, balance: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              {submitting ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Akun Deposit'}
            </button>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Akun Deposit Digital ({depositAccounts.length} akun)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Terintegrasi dengan modul Pembelian &amp; Top Up Deposit.
            </p>
          </div>

          {canManage && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tambah Akun Deposit</span>
            </button>
          )}
        </div>

        {depositAccounts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500">
            Belum ada akun deposit terdaftar.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {depositAccounts.map((dep) => (
              <div
                key={dep.id}
                className="flex flex-col justify-between rounded-lg border border-slate-200 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-xs text-slate-500">{dep.code}</div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {resolveDepositBalanceName(dep)}
                    </div>
                    {!isPlaceholderOrChipValue(dep.accountName) &&
                      dep.accountName.trim().toLowerCase() !==
                        resolveDepositBalanceName(dep).toLowerCase() && (
                        <div className="text-xs text-slate-600">{dep.accountName}</div>
                      )}
                    {isPlaceholderOrChipValue(dep.accountName) &&
                      dep.accountName.trim() &&
                      dep.accountName.trim() !== '0' &&
                      dep.accountName.trim() !== '-' && (
                        <div className="font-mono text-[11px] text-slate-500">
                          Chip: {dep.accountName}
                        </div>
                      )}
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-1">
                      {confirmDeleteId === dep.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDelete(dep.id)}
                            className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                          >
                            Batal
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => openAdjust(dep)}
                            className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2 text-[11px] font-semibold text-[#0B5B43] hover:border-[#0B5B43] hover:bg-emerald-50 whitespace-nowrap shrink-0"
                          >
                            <Scale className="h-3 w-3" aria-hidden="true" />
                            <span>Koreksi Saldo</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit akun deposit ${dep.code}`}
                            onClick={() => openEdit(dep)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Hapus akun deposit ${dep.code}`}
                            onClick={() => setConfirmDeleteId(dep.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="mt-3 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                  {formatRupiah(dep.balance)}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function MasterCashTab() {
  const { user } = useAuth();
  const { cashAccounts, addCashAccount, updateCashAccount, deleteCashAccount } = useEmuraData();

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CashAccountInput>(EMPTY_CASH);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canSeeCash = user ? canViewFullCashAccounts(user.role) : false;
  const canManage = user ? canManageFinanceAccounts(user.role) : false;

  if (!canSeeCash) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Lock className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
        <h2 className="mt-2 text-sm font-bold text-slate-900">Akses Rekening KAS Terbatas</h2>
        <p className="mt-1 text-xs text-slate-600">
          Peran <strong>{user?.role}</strong> tidak diizinkan melihat atau mengubah saldo rekening KAS.
        </p>
      </section>
    );
  }

  const openAdd = () => {
    setEditingId(null);
    setForm(EMPTY_CASH);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (acc: CashAccount) => {
    setEditingId(acc.id);
    setForm({
      code: acc.code,
      name: acc.name,
      type: acc.type,
      balance: acc.balance,
      isActive: acc.isActive ?? true,
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingId ? await updateCashAccount(editingId, form) : await addCashAccount(form);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    const res = await deleteCashAccount(id);
    setSubmitting(false);
    setConfirmDeleteId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <div className="space-y-4">
      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingId ? 'Edit Rekening KAS' : 'Tambah Rekening KAS Baru'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form rekening KAS"
              onClick={() => setFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="kas-code" className="block font-semibold text-slate-700">
                Kode Rekening *
              </label>
              <input
                id="kas-code"
                type="text"
                required
                value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                placeholder="BANK-MANDIRI"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="kas-name" className="block font-semibold text-slate-700">
                Nama Rekening *
              </label>
              <input
                id="kas-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Mandiri Bisnis Utama"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="kas-type" className="block font-semibold text-slate-700">
                Jenis Rekening
              </label>
              <select
                id="kas-type"
                value={form.type}
                onChange={(e) =>
                  setForm((f) => ({ ...f, type: e.target.value as CashAccount['type'] }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="TUNAI">TUNAI (Kas Laci)</option>
                <option value="BANK">BANK (Transfer Rekening)</option>
                <option value="EWALLET">EWALLET (ShopeePay/OVO/DANA)</option>
                <option value="QRIS">QRIS (Settlement Merchant)</option>
              </select>
            </div>

            <div>
              <label htmlFor="kas-balance" className="block font-semibold text-slate-700">
                Saldo Saat Ini (Rp)
              </label>
              <input
                id="kas-balance"
                type="number"
                min={0}
                value={form.balance}
                onChange={(e) =>
                  setForm((f) => ({ ...f, balance: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              {submitting ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Rekening KAS'}
            </button>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Rekening KAS ({cashAccounts.length} rekening)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Terintegrasi dengan Kasir POS (tujuan transfer), Pembelian, dan Akuntansi &amp; Kas. Saldo di sini adalah saldo awal master; untuk penambahan modal resmi dari pemilik/penanam modal yang tercatat di Jurnal GL &amp; Buku Kas, gunakan menu <strong>Akuntansi → Biaya &amp; Modal → Setoran Modal / Saldo Awal (+)</strong>.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tambah Rekening KAS</span>
            </button>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {cashAccounts.map((acc) => (
            <div
              key={acc.id}
              className="flex flex-col justify-between rounded-lg border border-slate-200 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-500">
                    {acc.code} · {acc.type}
                  </div>
                  <div className="mt-1 text-sm font-bold text-slate-900">{acc.name}</div>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1">
                    {confirmDeleteId === acc.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleDelete(acc.id)}
                          className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                        >
                          Hapus
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                        >
                          Batal
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-label={`Edit rekening ${acc.code}`}
                          onClick={() => openEdit(acc)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Hapus rekening ${acc.code}`}
                          onClick={() => setConfirmDeleteId(acc.id)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="mt-3 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatRupiah(acc.balance)}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
