import React, { useState } from 'react';
import { Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useEmuraData, type AppUserInput } from '../../context/EmuraDataContext';
import type { AppUserRecord, EmuraRole } from '../../types/emura';
import { canManageAppUsers, ROLE_SUMMARIES } from '../../utils/rbac';

const ASSIGNABLE_ROLES: EmuraRole[] = ['MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'];

const EMPTY_USER_FORM: AppUserInput = {
  email: '',
  username: '',
  fullName: '',
  role: 'KASIR',
  isActive: true,
  initialPassword: '',
};

export function MasterUsersTab() {
  const { user, isDemoMode } = useAuth();
  const { appUsers, addAppUser, updateAppUser, deleteAppUser } = useEmuraData();

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AppUserInput>(EMPTY_USER_FORM);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isMaster = user ? canManageAppUsers(user.role) : false;

  if (!user || (user.role !== 'MASTER' && user.role !== 'OWNER')) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Lock className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
        <h2 className="mt-2 text-sm font-bold text-slate-900">
          Manajemen Akun Pengguna Hanya untuk MASTER
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Peran <strong>{user?.role}</strong> tidak diizinkan mengubah akun atau menetapkan level pengguna.
        </p>
      </section>
    );
  }

  const openAdd = () => {
    setEditingId(null);
    setForm(EMPTY_USER_FORM);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEdit = (target: AppUserRecord) => {
    setEditingId(target.id);
    setForm({
      email: target.email,
      username: target.username,
      fullName: target.fullName,
      role: target.role,
      isActive: target.isActive,
      initialPassword: '',
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingId
      ? await updateAppUser(editingId, {
          email: form.email,
          username: form.username,
          fullName: form.fullName,
          role: form.role,
          isActive: form.isActive,
        })
      : await addAppUser(form);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    const res = await deleteAppUser(id);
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

      {!isMaster && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          Mode baca saja untuk peran {user.role}. Penambahan, perubahan level, dan penghapusan akun pengguna dikunci hanya untuk <strong>MASTER</strong>.
        </div>
      )}

      {formOpen && isMaster && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingId ? 'Edit Akun & Level Pengguna' : 'Tambah Akun Pengguna Aplikasi'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form pengguna"
              onClick={() => setFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="usr-email" className="block font-semibold text-slate-700">
                Email Akun *
              </label>
              <input
                id="usr-email"
                type="email"
                required
                disabled={Boolean(editingId)}
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="pegawai@tokoemura.id"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 disabled:bg-slate-100 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="usr-username" className="block font-semibold text-slate-700">
                Username *
              </label>
              <input
                id="usr-username"
                type="text"
                required
                value={form.username}
                onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                placeholder="gudang.andi"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="usr-name" className="block font-semibold text-slate-700">
                Nama Lengkap *
              </label>
              <input
                id="usr-name"
                type="text"
                required
                value={form.fullName}
                onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                placeholder="Nama pegawai"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="usr-role" className="block font-semibold text-slate-700">
                Level Akses Akun *
              </label>
              <select
                id="usr-role"
                value={form.role}
                onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as EmuraRole }))}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-semibold focus:border-[#0B5B43] focus:outline-none"
              >
                {ASSIGNABLE_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r} — {ROLE_SUMMARIES[r].label}
                  </option>
                ))}
              </select>
            </div>

            {!editingId && !isDemoMode && (
              <div className="sm:col-span-2 lg:col-span-4">
                <label htmlFor="usr-password" className="block font-semibold text-slate-700">
                  Kata Sandi Awal (Opsional jika email sudah terdaftar di Supabase Auth)
                </label>
                <input
                  id="usr-password"
                  type="password"
                  minLength={8}
                  value={form.initialPassword ?? ''}
                  onChange={(e) => setForm((f) => ({ ...f, initialPassword: e.target.value }))}
                  placeholder="Kosongkan jika akun sudah dibuat di Authentication → Users, atau isi minimal 8 karakter"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
            <strong>Hak akses level {form.role}:</strong> {ROLE_SUMMARIES[form.role].description}{' '}
            ({ROLE_SUMMARIES[form.role].restrictionNote})
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Akun Aktif (Diizinkan Login)</span>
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
                {submitting ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Akun Pengguna'}
              </button>
            </div>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Akun Pengguna Aplikasi &amp; Level Akses ({appUsers.length} akun)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Level akses tersinkron pada tabel terproteksi <code>public.profiles</code> dan{' '}
              <code>app_metadata</code> (MASTER, OWNER, ADMIN, KEUANGAN, KASIR, GUDANG).
            </p>
          </div>
          {isMaster && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tambah Akun Pengguna</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Nama Lengkap</th>
                <th className="px-4 py-3 font-semibold">Email</th>
                <th className="px-4 py-3 font-semibold">Username</th>
                <th className="px-4 py-3 font-semibold">Level / Role</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                {isMaster && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {appUsers.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2.5 font-medium text-slate-900">{item.fullName}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-600">{item.email}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-600">{item.username}</td>
                  <td className="px-4 py-2.5 font-mono font-bold text-[#0B5B43]">
                    {item.role}
                    <span className="ml-1.5 font-sans font-normal text-[11px] text-slate-500">
                      ({ROLE_SUMMARIES[item.role]?.label ?? item.role})
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`font-semibold ${
                        item.isActive ? 'text-[#0B5B43]' : 'text-rose-600'
                      }`}
                    >
                      {item.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </td>
                  {isMaster && (
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {confirmDeleteId === item.id ? (
                        <span className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDelete(item.id)}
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
                            aria-label={`Edit pengguna ${item.username}`}
                            onClick={() => openEdit(item)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          {item.id !== user.id && (
                            <button
                              type="button"
                              aria-label={`Hapus pengguna ${item.username}`}
                              onClick={() => setConfirmDeleteId(item.id)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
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
