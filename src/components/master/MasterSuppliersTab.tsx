import React, { useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useEmuraData, type SupplierInput } from '../../context/EmuraDataContext';
import type { SupplierRecord } from '../../types/emura';
import { canManageCatalogAndSuppliers } from '../../utils/rbac';

const EMPTY_SUPPLIER: SupplierInput = {
  code: '',
  name: '',
  phone: '',
  address: '',
  paymentTermDays: 7,
  isActive: true,
};

export function MasterSuppliersTab() {
  const { user } = useAuth();
  const { suppliers, addSupplier, updateSupplier, deleteSupplier } = useEmuraData();

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<SupplierInput>(EMPTY_SUPPLIER);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canManage = user ? canManageCatalogAndSuppliers(user.role) : false;

  const openAdd = () => {
    setEditingId(null);
    setForm(EMPTY_SUPPLIER);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (sup: SupplierRecord) => {
    setEditingId(sup.id);
    setForm({
      code: sup.code,
      name: sup.name,
      phone: sup.phone === '-' ? '' : sup.phone,
      address: sup.address === '-' ? '' : sup.address,
      paymentTermDays: sup.paymentTermDays,
      isActive: sup.isActive,
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingId ? await updateSupplier(editingId, form) : await addSupplier(form);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    const res = await deleteSupplier(id);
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
              {editingId ? 'Edit Data Supplier' : 'Tambah Supplier Baru'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form supplier"
              onClick={() => setFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="sup-code" className="block font-semibold text-slate-700">
                Kode Supplier *
              </label>
              <input
                id="sup-code"
                type="text"
                required
                value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                placeholder="SUP-MITRA"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="sup-name" className="block font-semibold text-slate-700">
                Nama Supplier *
              </label>
              <input
                id="sup-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="PT Mitra Distribusi..."
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="sup-phone" className="block font-semibold text-slate-700">
                No. Telepon / WA
              </label>
              <input
                id="sup-phone"
                type="text"
                value={form.phone}
                onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                placeholder="0812-xxxx-xxxx"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="sup-term" className="block font-semibold text-slate-700">
                Termin Kredit (Hari)
              </label>
              <input
                id="sup-term"
                type="number"
                min={0}
                value={form.paymentTermDays}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    paymentTermDays: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label htmlFor="sup-address" className="block font-semibold text-slate-700">
                Alamat Lengkap
              </label>
              <input
                id="sup-address"
                type="text"
                value={form.address}
                onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                placeholder="Alamat gudang / kantor supplier"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Supplier Aktif</span>
            </label>

            <div className="flex items-center gap-2">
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
                {submitting ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Supplier'}
              </button>
            </div>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Daftar Supplier ({suppliers.length} supplier)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Terintegrasi dengan form Master Barang &amp; halaman Pembelian Barang.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tambah Supplier</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Kode</th>
                <th className="px-4 py-3 font-semibold">Nama Supplier</th>
                <th className="px-4 py-3 font-semibold">Telepon</th>
                <th className="px-4 py-3 font-semibold">Alamat</th>
                <th className="px-4 py-3 font-semibold text-right">Termin</th>
                {canManage && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((sup) => (
                <tr key={sup.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                    {sup.code}
                  </td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {sup.name}
                    <span className="ml-2 text-[11px] font-normal text-slate-400">
                      {sup.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                    {sup.phone}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{sup.address}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                    {sup.paymentTermDays === 0 ? 'Tunai' : `${sup.paymentTermDays} hari`}
                  </td>
                  {canManage && (
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {confirmDeleteId === sup.id ? (
                        <span className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDelete(sup.id)}
                            className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            Ya, Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                          >
                            Batal
                          </button>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Edit supplier ${sup.code}`}
                            onClick={() => openEdit(sup)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Hapus supplier ${sup.code}`}
                            onClick={() => setConfirmDeleteId(sup.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
