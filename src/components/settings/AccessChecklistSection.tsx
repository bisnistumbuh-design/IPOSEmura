import { useEffect, useState } from 'react';
import { CheckCircle2, RotateCcw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useEmuraData } from '../../context/EmuraDataContext';
import type { ModuleId } from '../../types/emura';
import { ACCESS_CHECKLIST_ITEMS, canResetMasterData } from '../../utils/rbac';

export function AccessChecklistSection() {
  const { user } = useAuth();
  const { appUsers, permissionOverrides, getUserEffectivePermissions, saveUserPermissionOverride } =
    useEmuraData();

  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [moduleState, setModuleState] = useState<Partial<Record<ModuleId, boolean>>>({});
  const [sensitiveFinanceAllowed, setSensitiveFinanceAllowed] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!selectedUserId && appUsers.length > 0) {
      const nonMaster = appUsers.find((u) => u.role !== 'MASTER') ?? appUsers[0];
      setSelectedUserId(nonMaster.id);
    }
  }, [appUsers, selectedUserId]);

  const selectedAccount = appUsers.find((u) => u.id === selectedUserId) ?? appUsers[0] ?? null;

  useEffect(() => {
    if (!selectedAccount) return;
    const effective = getUserEffectivePermissions(selectedAccount.id);
    setModuleState(effective.moduleAccess);
    setSensitiveFinanceAllowed(effective.sensitiveFinanceAllowed);
  }, [selectedAccount?.id, permissionOverrides, getUserEffectivePermissions, selectedAccount]);

  const canEditAcl = user ? canResetMasterData(user.role) : false;

  const selectedEffective = selectedAccount
    ? getUserEffectivePermissions(selectedAccount.id)
    : null;

  const handleToggleItem = (key: ModuleId | 'laporan_sensitif', isModule: boolean) => {
    if (!selectedAccount || !canEditAcl) return;
    if (isModule) {
      const modId = key as ModuleId;
      if (selectedAccount.role === 'MASTER' && modId === 'pengaturan') return;
      if (
        modId === 'kekurangan_kasir' &&
        (selectedAccount.role === 'KASIR' || selectedAccount.role === 'GUDANG')
      ) {
        return;
      }
      setModuleState((prev) => ({
        ...prev,
        [modId]: !prev[modId],
      }));
    } else {
      setSensitiveFinanceAllowed((prev) => !prev);
    }
  };

  const handleSave = async () => {
    if (!selectedAccount) return;
    setSaving(true);
    setFeedback(null);
    const res = await saveUserPermissionOverride(
      selectedAccount.id,
      moduleState,
      sensitiveFinanceAllowed,
      false
    );
    setSaving(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleResetDefault = async () => {
    if (!selectedAccount) return;
    setSaving(true);
    setFeedback(null);
    const res = await saveUserPermissionOverride(selectedAccount.id, {}, null, true);
    setSaving(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <section className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-base font-bold text-slate-900">
          Ceklist Hak Akses per Akun Pengguna
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Pilih akun pengguna di sebelah kiri, lalu centang fitur atau laporan apa saja yang boleh dibuka oleh akun tersebut (menggunakan default peran + override khusus per akun).
        </p>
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

      <div className="grid gap-6 xl:grid-cols-12">
        {/* Kiri: Pilih Akun Pengguna */}
        <div className="rounded-xl border border-slate-200 bg-white xl:col-span-4">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Pilih Akun ({appUsers.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {appUsers.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500">
                Belum ada akun pengguna terdaftar.
              </div>
            ) : (
              appUsers.map((acc) => {
                const eff = getUserEffectivePermissions(acc.id);
                const isSelected = selectedAccount?.id === acc.id;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      setSelectedUserId(acc.id);
                      setFeedback(null);
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs transition-colors ${
                      isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-900">{acc.fullName}</div>
                      <div className="truncate font-mono text-[11px] text-slate-500">
                        @{acc.username} · {acc.role}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${
                        eff.hasOverride
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {eff.hasOverride ? 'Kustom' : 'Default'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Kanan: Ceklist Sederhana */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 xl:col-span-8">
          {!selectedAccount ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Pilih akun pengguna untuk mengatur hak aksesnya.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
                    <h3 className="text-sm font-bold text-slate-900">
                      {selectedAccount.fullName} ({selectedAccount.role})
                    </h3>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Status saat ini:{' '}
                    <strong>
                      {selectedEffective?.hasOverride
                        ? 'Menggunakan Ceklist Kustom'
                        : `Mengikuti Default Peran ${selectedAccount.role}`}
                    </strong>
                  </p>
                </div>

                {canEditAcl && (
                  <button
                    type="button"
                    disabled={saving || !selectedEffective?.hasOverride}
                    onClick={handleResetDefault}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reset ke Default Peran</span>
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {ACCESS_CHECKLIST_ITEMS.map((item) => {
                  const checked = item.isModule
                    ? Boolean(moduleState[item.moduleId!])
                    : sensitiveFinanceAllowed;
                  const lockedMasterSettings =
                    selectedAccount.role === 'MASTER' && item.moduleId === 'pengaturan';
                  const lockedShortageForRole =
                    item.moduleId === 'kekurangan_kasir' &&
                    (selectedAccount.role === 'KASIR' || selectedAccount.role === 'GUDANG');
                  const isLocked = lockedMasterSettings || lockedShortageForRole;

                  return (
                    <label
                      key={item.key}
                      className={`flex items-start gap-3 rounded-lg border p-3 text-xs transition-colors ${
                        checked && !lockedShortageForRole
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : 'border-slate-200 bg-white'
                      } ${canEditAcl && !isLocked ? 'cursor-pointer hover:border-[#0B5B43]' : 'opacity-80'}`}
                    >
                      <input
                        type="checkbox"
                        checked={lockedShortageForRole ? false : checked}
                        disabled={!canEditAcl || isLocked}
                        onChange={() => handleToggleItem(item.key, item.isModule)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0B5B43] focus:ring-[#0B5B43]"
                      />
                      <div className="flex-1">
                        <div className="font-bold text-slate-900">
                          {item.label}
                          {lockedMasterSettings && (
                            <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                              Terkunci untuk MASTER
                            </span>
                          )}
                          {lockedShortageForRole && (
                            <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                              Diblokir untuk Kasir &amp; Gudang
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-600">{item.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>

              {canEditAcl && (
                <div className="flex justify-end border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>{saving ? 'Menyimpan...' : 'Simpan Ceklist Hak Akses'}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
