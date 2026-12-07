import React, { useState } from 'react';
import { Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  useEmuraData,
  type CashAccountInput,
  type DepositAccountInput,
} from '../../context/EmuraDataContext';
import type { CashAccount, DepositAccount } from '../../types/emura';
import { formatRupiah } from '../../utils/formatters';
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
  const { depositAccounts, addDepositAccount, updateDepositAccount, deleteDepositAccount } =
    useEmuraData();

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<DepositAccountInput>(EMPTY_DEPOSIT);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canManage = user ? canManageFinanceAccounts(user.role) : false;

  const openAdd = () => {
    setEditingId(null);
    setForm(EMPTY_DEPOSIT);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (dep: DepositAccount) => {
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
              Terintegrasi dengan Kasir POS (tujuan transfer), Pembelian, dan Akuntansi &amp; Kas.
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
