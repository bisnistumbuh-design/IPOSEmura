import React, { useMemo, useState } from 'react';
import { CalendarDays, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  useEmuraData,
  type CustomerInput,
  type DiscountCodeInput,
  type DiscountRuleInput,
} from '../../context/EmuraDataContext';
import { CUSTOMER_LEVEL_LABELS } from '../../data/demoData';
import type {
  CustomerDiscountRule,
  CustomerLevel,
  CustomerRecord,
  DiscountCodeRecord,
  DiscountType,
  PromoCustomerScope,
  PromoMode,
  PromoScheduleScope,
  PromoTargetScope,
} from '../../types/emura';
import { formatRupiah } from '../../utils/formatters';
import {
  formatPromoTermsSummary,
  JAKARTA_WEEKDAY_LABELS,
  normalizePromoCode,
  resolveCustomerDiscount,
} from '../../utils/posCalculator';
import { canManageCustomersAndDiscounts } from '../../utils/rbac';

const LEVELS: CustomerLevel[] = ['BARU', 'LOYAL', 'VIP'];
const JAKARTA_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const EMPTY_CUSTOMER: CustomerInput = {
  code: '',
  name: '',
  phone: '',
  level: 'BARU',
  customDiscountPercent: 0,
  consentGranted: true,
  isActive: true,
};

const EMPTY_RULE: DiscountRuleInput = {
  level: 'BARU',
  name: '',
  discountType: 'PERCENT',
  discountValue: 5,
  minSpend: 50_000,
  maxDiscountAmount: 25_000,
  description: '',
  isActive: true,
};

const EMPTY_PROMO_CODE: DiscountCodeInput = {
  code: '',
  name: '',
  discountType: 'PERCENT',
  discountValue: 10,
  minSpend: 0,
  maxDiscountAmount: null,
  promoMode: 'UMUM',
  customerScope: 'ALL_CUSTOMERS',
  allowedCustomerLevels: [],
  targetScope: 'ALL_ITEMS',
  targetProductIds: [],
  scheduleScope: 'ANY_DAY',
  allowedDays: [1, 2, 3, 4, 5, 6, 0],
  startDate: '',
  endDate: '',
  description: '',
  isActive: true,
};

export function MasterCustomersDiscountsTab({
  sectionMode = 'all',
}: {
  sectionMode?: 'all' | 'customers' | 'promo';
}) {
  const { user } = useAuth();
  const {
    products,
    customers,
    discountRules,
    discountCodes,
    addCustomer,
    updateCustomer,
    deleteCustomer,
    addDiscountRule,
    updateDiscountRule,
    deleteDiscountRule,
    addDiscountCode,
    updateDiscountCode,
    deleteDiscountCode,
  } = useEmuraData();

  const [custFormOpen, setCustFormOpen] = useState(false);
  const [editingCustId, setEditingCustId] = useState<string | null>(null);
  const [custForm, setCustForm] = useState<CustomerInput>(EMPTY_CUSTOMER);
  const [confirmDelCustId, setConfirmDelCustId] = useState<string | null>(null);

  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<DiscountRuleInput>(EMPTY_RULE);
  const [confirmDelRuleId, setConfirmDelRuleId] = useState<string | null>(null);

  const [promoFormOpen, setPromoFormOpen] = useState(false);
  const [editingPromoId, setEditingPromoId] = useState<string | null>(null);
  const [promoForm, setPromoForm] = useState<DiscountCodeInput>(EMPTY_PROMO_CODE);
  const [confirmDelPromoId, setConfirmDelPromoId] = useState<string | null>(null);
  const [promoProductQuery, setPromoProductQuery] = useState('');

  const [simCustomerId, setSimCustomerId] = useState<string>('cust-01');
  const [simSubtotal, setSimSubtotal] = useState<string>('250000');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canManage = user ? canManageCustomersAndDiscounts(user.role) : false;

  const productNameMap = useMemo(
    () => new Map(products.map((p) => [p.id, `${p.name} (${p.sku})`])),
    [products]
  );

  const filteredPromoProducts = useMemo(() => {
    const q = promoProductQuery.trim().toLowerCase();
    const list = products.filter((p) => p.isActive);
    if (!q) return list;
    return list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q)
    );
  }, [products, promoProductQuery]);

  const simCustomer = useMemo(
    () => customers.find((c) => c.id === simCustomerId) ?? customers[0],
    [customers, simCustomerId]
  );

  const simResult = useMemo(
    () =>
      resolveCustomerDiscount({
        customer: simCustomer,
        rules: discountRules,
        subtotalAfterItemDiscount: Math.max(0, Number(simSubtotal) || 0),
      }),
    [simCustomer, discountRules, simSubtotal]
  );

  const openAddCustomer = () => {
    setEditingCustId(null);
    setCustForm(EMPTY_CUSTOMER);
    setCustFormOpen(true);
    setFeedback(null);
  };

  const openEditCustomer = (c: CustomerRecord) => {
    setEditingCustId(c.id);
    setCustForm({
      code: c.code,
      name: c.name,
      phone: c.phone === '-' ? '' : c.phone,
      level: c.level,
      customDiscountPercent: c.customDiscountPercent,
      consentGranted: c.consentGranted,
      isActive: c.isActive ?? true,
    });
    setCustFormOpen(true);
    setFeedback(null);
  };

  const handleSubmitCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingCustId
      ? await updateCustomer(editingCustId, custForm)
      : await addCustomer(custForm);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setCustFormOpen(false);
      setEditingCustId(null);
    }
  };

  const openAddRule = () => {
    setEditingRuleId(null);
    setRuleForm(EMPTY_RULE);
    setRuleFormOpen(true);
    setFeedback(null);
  };

  const openEditRule = (rule: CustomerDiscountRule) => {
    setEditingRuleId(rule.id);
    setRuleForm({
      level: rule.level,
      name: rule.name,
      discountType: rule.discountType,
      discountValue: rule.discountValue,
      minSpend: rule.minSpend,
      maxDiscountAmount: rule.maxDiscountAmount,
      description: rule.description,
      isActive: rule.isActive,
    });
    setRuleFormOpen(true);
    setFeedback(null);
  };

  const handleSubmitRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = editingRuleId
      ? await updateDiscountRule(editingRuleId, ruleForm)
      : await addDiscountRule(ruleForm);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setRuleFormOpen(false);
      setEditingRuleId(null);
    }
  };

  const openAddPromo = () => {
    setEditingPromoId(null);
    setPromoForm(EMPTY_PROMO_CODE);
    setPromoProductQuery('');
    setPromoFormOpen(true);
    setFeedback(null);
  };

  const openEditPromo = (promo: DiscountCodeRecord) => {
    const inferredMode: PromoMode =
      promo.promoMode ??
      (promo.targetScope === 'ALL_ITEMS' &&
      promo.scheduleScope === 'ANY_DAY' &&
      (promo.minSpend ?? 0) === 0 &&
      (promo.customerScope ?? 'ALL_CUSTOMERS') === 'ALL_CUSTOMERS'
        ? 'UMUM'
        : 'BERSYARAT');

    setEditingPromoId(promo.id);
    setPromoForm({
      code: promo.code,
      name: promo.name,
      discountType: promo.discountType,
      discountValue: promo.discountValue,
      minSpend: promo.minSpend,
      maxDiscountAmount: promo.maxDiscountAmount,
      promoMode: inferredMode,
      customerScope: promo.customerScope ?? 'ALL_CUSTOMERS',
      allowedCustomerLevels: [...(promo.allowedCustomerLevels ?? [])],
      targetScope: promo.targetScope,
      targetProductIds: [...promo.targetProductIds],
      scheduleScope: promo.scheduleScope,
      allowedDays: [...promo.allowedDays],
      startDate: promo.startDate ?? '',
      endDate: promo.endDate ?? '',
      description: promo.description ?? '',
      isActive: promo.isActive,
    });
    setPromoProductQuery('');
    setPromoFormOpen(true);
    setFeedback(null);
  };

  const togglePromoProduct = (productId: string) => {
    setPromoForm((f) => {
      const exists = f.targetProductIds.includes(productId);
      return {
        ...f,
        targetProductIds: exists
          ? f.targetProductIds.filter((id) => id !== productId)
          : [...f.targetProductIds, productId],
      };
    });
  };

  const togglePromoDay = (dayIdx: number) => {
    setPromoForm((f) => {
      const exists = f.allowedDays.includes(dayIdx);
      return {
        ...f,
        allowedDays: exists
          ? f.allowedDays.filter((d) => d !== dayIdx)
          : [...f.allowedDays, dayIdx],
      };
    });
  };

  const togglePromoCustomerLevel = (lvl: CustomerLevel) => {
    setPromoForm((f) => {
      const current = f.allowedCustomerLevels ?? [];
      const exists = current.includes(lvl);
      return {
        ...f,
        allowedCustomerLevels: exists
          ? current.filter((item) => item !== lvl)
          : [...current, lvl],
      };
    });
  };

  const handleSubmitPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    const isUmum = promoForm.promoMode === 'UMUM';
    if (!isUmum && promoForm.customerScope === 'SPECIFIC_LEVELS') {
      if ((promoForm.allowedCustomerLevels ?? []).length === 0) {
        setFeedback({
          ok: false,
          text: 'Pilih minimal 1 level pelanggan (BARU / LOYAL / VIP) pada ketentuan promo.',
        });
        return;
      }
    }
    if (!isUmum && promoForm.targetScope === 'SPECIFIC_PRODUCTS' && promoForm.targetProductIds.length === 0) {
      setFeedback({
        ok: false,
        text: 'Pilih minimal 1 SKU barang untuk promo barang tertentu.',
      });
      return;
    }
    if (!isUmum && promoForm.scheduleScope === 'SPECIFIC_DAYS' && promoForm.allowedDays.length === 0) {
      setFeedback({
        ok: false,
        text: 'Pilih minimal 1 hari berlaku pada jadwal promo.',
      });
      return;
    }

    setSubmitting(true);
    const payload: DiscountCodeInput = isUmum
      ? {
          ...promoForm,
          code: normalizePromoCode(promoForm.code),
          name: promoForm.name.trim(),
          promoMode: 'UMUM',
          minSpend: 0,
          targetScope: 'ALL_ITEMS',
          targetProductIds: [],
          customerScope: 'ALL_CUSTOMERS',
          allowedCustomerLevels: [],
          scheduleScope: 'ANY_DAY',
          allowedDays: [],
          startDate: undefined,
          endDate: undefined,
        }
      : {
          ...promoForm,
          code: normalizePromoCode(promoForm.code),
          name: promoForm.name.trim(),
          promoMode: 'BERSYARAT',
          customerScope: promoForm.customerScope ?? 'ALL_CUSTOMERS',
          allowedCustomerLevels:
            promoForm.customerScope === 'SPECIFIC_LEVELS'
              ? promoForm.allowedCustomerLevels ?? []
              : [],
          targetProductIds:
            promoForm.targetScope === 'SPECIFIC_PRODUCTS' ? promoForm.targetProductIds : [],
          allowedDays: promoForm.scheduleScope === 'SPECIFIC_DAYS' ? promoForm.allowedDays : [],
          startDate: promoForm.scheduleScope === 'DATE_RANGE' ? promoForm.startDate : undefined,
          endDate: promoForm.scheduleScope === 'DATE_RANGE' ? promoForm.endDate : undefined,
        };
    const res = editingPromoId
      ? await updateDiscountCode(editingPromoId, payload)
      : await addDiscountCode(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setPromoFormOpen(false);
      setEditingPromoId(null);
    }
  };

  const showCustomersSection = sectionMode === 'all' || sectionMode === 'customers';
  const showPromoSection = sectionMode === 'all' || sectionMode === 'promo';

  return (
    <div className="space-y-6">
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

      {/* Bagian 1: Manajemen Aturan Diskon 3 Level (Baru, Loyal, VIP) */}
      {showCustomersSection && ruleFormOpen && (
        <form
          onSubmit={handleSubmitRule}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingRuleId ? 'Edit Aturan Diskon Level' : 'Tambah Aturan Diskon Pelanggan'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form aturan diskon"
              onClick={() => setRuleFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div>
              <label htmlFor="rule-level" className="block font-semibold text-slate-700">
                Level Pelanggan *
              </label>
              <select
                id="rule-level"
                value={ruleForm.level}
                onChange={(e) =>
                  setRuleForm((f) => ({ ...f, level: e.target.value as CustomerLevel }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                {LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {CUSTOMER_LEVEL_LABELS[lvl]} ({lvl})
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="rule-name" className="block font-semibold text-slate-700">
                Nama Program Diskon *
              </label>
              <input
                id="rule-name"
                type="text"
                required
                value={ruleForm.name}
                onChange={(e) => setRuleForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Misal: Diskon Akhir Pekan Member Loyal"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="rule-type" className="block font-semibold text-slate-700">
                Tipe Perhitungan
              </label>
              <select
                id="rule-type"
                value={ruleForm.discountType}
                onChange={(e) =>
                  setRuleForm((f) => ({ ...f, discountType: e.target.value as DiscountType }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="PERCENT">Persentase (%)</option>
                <option value="NOMINAL">Nominal Tetap (Rp)</option>
              </select>
            </div>

            <div>
              <label htmlFor="rule-val" className="block font-semibold text-slate-700">
                {ruleForm.discountType === 'PERCENT' ? 'Nilai Diskon (%)' : 'Nilai Diskon (Rp)'}
              </label>
              <input
                id="rule-val"
                type="number"
                min={0}
                max={ruleForm.discountType === 'PERCENT' ? 100 : undefined}
                value={ruleForm.discountValue}
                onChange={(e) =>
                  setRuleForm((f) => ({
                    ...f,
                    discountValue: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="rule-min" className="block font-semibold text-slate-700">
                Minimal Belanja (Rp)
              </label>
              <input
                id="rule-min"
                type="number"
                min={0}
                value={ruleForm.minSpend}
                onChange={(e) =>
                  setRuleForm((f) => ({ ...f, minSpend: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="rule-max" className="block font-semibold text-slate-700">
                Maks. Potongan (Rp, kosong=tanpa batas)
              </label>
              <input
                id="rule-max"
                type="number"
                min={0}
                value={ruleForm.maxDiscountAmount ?? ''}
                onChange={(e) =>
                  setRuleForm((f) => ({
                    ...f,
                    maxDiscountAmount:
                      e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                placeholder="Tanpa batas"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="rule-desc" className="block font-semibold text-slate-700">
                Keterangan
              </label>
              <input
                id="rule-desc"
                type="text"
                value={ruleForm.description}
                onChange={(e) => setRuleForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Deskripsi singkat aturan"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={ruleForm.isActive}
                onChange={(e) => setRuleForm((f) => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Aturan Diskon Aktif Otomatis di POS</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRuleFormOpen(false)}
                className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                {submitting ? 'Menyimpan...' : editingRuleId ? 'Simpan Perubahan' : 'Simpan Aturan Diskon'}
              </button>
            </div>
          </div>
        </form>
      )}

      {showCustomersSection && (
        <div className="grid gap-6 xl:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Perhitungan Menu Diskon Level Pelanggan (Baru, Loyal, VIP)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Aturan diskon dapat ditambah, diedit, atau dihapus dan otomatis dihitung di Kasir POS.
              </p>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={openAddRule}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah Aturan Diskon</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Level</th>
                  <th className="px-4 py-3 font-semibold">Program Diskon</th>
                  <th className="px-4 py-3 font-semibold text-right">Nilai</th>
                  <th className="px-4 py-3 font-semibold text-right">Min. Belanja</th>
                  <th className="px-4 py-3 font-semibold text-right">Maks. Potongan</th>
                  {canManage && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {discountRules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      Belum ada aturan diskon level pelanggan.
                    </td>
                  </tr>
                ) : (
                  discountRules.map((rule) => (
                    <tr key={rule.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2.5 font-mono font-bold text-[#0B5B43] whitespace-nowrap">
                        {rule.level}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">
                          {rule.name}
                          {!rule.isActive && (
                            <span className="ml-2 text-[11px] text-slate-400">Nonaktif</span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">{rule.description}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        {rule.discountType === 'PERCENT'
                          ? `${rule.discountValue}%`
                          : formatRupiah(rule.discountValue)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatRupiah(rule.minSpend)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {rule.maxDiscountAmount ? formatRupiah(rule.maxDiscountAmount) : 'Tanpa batas'}
                      </td>
                      {canManage && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {confirmDelRuleId === rule.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await deleteDiscountRule(rule.id);
                                  setConfirmDelRuleId(null);
                                  setFeedback({ ok: res.ok, text: res.message });
                                }}
                                className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                              >
                                Ya, Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelRuleId(null)}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                              >
                                Batal
                              </button>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Edit diskon ${rule.name}`}
                                onClick={() => openEditRule(rule)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Hapus diskon ${rule.name}`}
                                onClick={() => setConfirmDelRuleId(rule.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Kalkulator Uji Diskon Live */}
        <aside className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 xl:col-span-4">
          <h3 className="text-sm font-bold text-slate-900">Simulasi Kalkulator Diskon</h3>
          <div className="space-y-3 text-xs">
            <div>
              <label htmlFor="sim-cust" className="block font-semibold text-slate-700">
                Pilih Pelanggan
              </label>
              <select
                id="sim-cust"
                value={simCustomerId}
                onChange={(e) => setSimCustomerId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.level})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="sim-sub" className="block font-semibold text-slate-700">
                Subtotal Belanja (Rp)
              </label>
              <input
                id="sim-sub"
                type="number"
                min={0}
                value={simSubtotal}
                onChange={(e) => setSimSubtotal(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Level Terpilih</span>
              <span className="font-mono font-bold text-[#0B5B43]">
                {simCustomer ? CUSTOMER_LEVEL_LABELS[simCustomer.level] : '-'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Diskon Level ({simResult.ruleAppliedName})</span>
              <span className="font-mono font-semibold tabular-nums">
                -{formatRupiah(simResult.tierDiscountAmount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">
                Diskon Khusus ({simCustomer?.customDiscountPercent ?? 0}%)
              </span>
              <span className="font-mono font-semibold tabular-nums">
                -{formatRupiah(simResult.customDiscountAmount)}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2 font-bold text-slate-900">
              <span>Total Tagihan Akhir</span>
              <span className="font-mono text-[#0B5B43] tabular-nums">
                {formatRupiah(
                  Math.max(0, (Number(simSubtotal) || 0) - simResult.totalCustomerDiscount)
                )}
              </span>
            </div>
          </div>
        </aside>
        </div>
      )}

      {/* Bagian 1B: Kode Diskon Promo (Berlaku Umum / Ketentuan Berlaku) */}
      {showPromoSection && promoFormOpen && (
        <form
          onSubmit={handleSubmitPromo}
          className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {editingPromoId
                  ? 'Edit Kode Promo Penjualan'
                  : 'Buat Kode Promo Penjualan'}
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Pilih sifat promo <strong>Berlaku Umum</strong> atau atur <strong>Ketentuan Berlaku</strong> (barang, level pelanggan, hari/tanggal, min. belanja).
              </p>
            </div>
            <button
              type="button"
              aria-label="Tutup form kode diskon promo"
              onClick={() => setPromoFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 text-xs">
            <div>
              <label htmlFor="promo-code" className="block font-semibold text-slate-700">
                Kode Promo *
              </label>
              <input
                id="promo-code"
                type="text"
                required
                maxLength={32}
                value={promoForm.code}
                onChange={(e) =>
                  setPromoForm((f) => ({ ...f, code: normalizePromoCode(e.target.value) }))
                }
                placeholder="Misal: HEMAT10"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono uppercase focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="promo-name" className="block font-semibold text-slate-700">
                Nama Promo *
              </label>
              <input
                id="promo-name"
                type="text"
                required
                value={promoForm.name}
                onChange={(e) => setPromoForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Misal: Promo Akhir Pekan / Promo Umum"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="promo-type" className="block font-semibold text-slate-700">
                Tipe Potongan
              </label>
              <select
                id="promo-type"
                value={promoForm.discountType}
                onChange={(e) =>
                  setPromoForm((f) => ({ ...f, discountType: e.target.value as DiscountType }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="PERCENT">Persentase (%)</option>
                <option value="NOMINAL">Nominal Tetap (Rp)</option>
              </select>
            </div>

            <div>
              <label htmlFor="promo-val" className="block font-semibold text-slate-700">
                {promoForm.discountType === 'PERCENT' ? 'Nilai (%)' : 'Nominal (Rp)'}
              </label>
              <input
                id="promo-val"
                type="number"
                min={0}
                max={promoForm.discountType === 'PERCENT' ? 100 : undefined}
                value={promoForm.discountValue}
                onChange={(e) =>
                  setPromoForm((f) => ({
                    ...f,
                    discountValue: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="promo-max" className="block font-semibold text-slate-700">
                Maks. Potongan (Rp)
              </label>
              <input
                id="promo-max"
                type="number"
                min={0}
                value={promoForm.maxDiscountAmount ?? ''}
                onChange={(e) =>
                  setPromoForm((f) => ({
                    ...f,
                    maxDiscountAmount:
                      e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                placeholder="Tanpa batas"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          {/* Pemilih Sifat Promo: Berlaku Umum vs Ketentuan Berlaku */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="font-bold text-slate-900">Sifat &amp; Ketentuan Promo</span>
                <p className="text-[11px] text-slate-500">
                  Pilih apakah kode promo bebas dipakai siapa saja atau mengikuti ketentuan tertentu.
                </p>
              </div>
              <div
                role="group"
                aria-label="Pilih sifat promo"
                className="inline-flex rounded-lg bg-slate-200/80 p-1"
              >
                <button
                  type="button"
                  onClick={() =>
                    setPromoForm((f) => ({
                      ...f,
                      promoMode: 'UMUM',
                      targetScope: 'ALL_ITEMS',
                      customerScope: 'ALL_CUSTOMERS',
                      scheduleScope: 'ANY_DAY',
                      minSpend: 0,
                    }))
                  }
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    promoForm.promoMode === 'UMUM'
                      ? 'bg-[#0B5B43] text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  Berlaku Umum
                </button>
                <button
                  type="button"
                  onClick={() => setPromoForm((f) => ({ ...f, promoMode: 'BERSYARAT' }))}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    promoForm.promoMode === 'BERSYARAT'
                      ? 'bg-[#F99B17] text-slate-950'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  Ketentuan Berlaku
                </button>
              </div>
            </div>

            {promoForm.promoMode === 'UMUM' ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-950">
                <strong>Berlaku Umum:</strong> Dapat dimasukkan kasir untuk <strong>semua pelanggan</strong> (termasuk UMUM / Cash), <strong>semua barang/item</strong>, <strong>setiap hari</strong>, dan <strong>tanpa minimal belanja</strong>.
              </div>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Ketentuan Barang & Minimal Belanja */}
                <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="promo-target-scope" className="font-bold text-slate-800">
                      Ketentuan Barang
                    </label>
                    <select
                      id="promo-target-scope"
                      value={promoForm.targetScope}
                      onChange={(e) =>
                        setPromoForm((f) => ({
                          ...f,
                          targetScope: e.target.value as PromoTargetScope,
                        }))
                      }
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold focus:border-[#0B5B43] focus:outline-none"
                    >
                      <option value="ALL_ITEMS">Semua Item Nota</option>
                      <option value="PHYSICAL_ONLY">Khusus Penjualan Barang Fisik</option>
                      <option value="SPECIFIC_PRODUCTS">Hanya SKU Barang Tertentu</option>
                    </select>
                  </div>

                  {promoForm.targetScope === 'SPECIFIC_PRODUCTS' && (
                    <div className="space-y-2">
                      <input
                        type="text"
                        aria-label="Cari SKU barang promo"
                        value={promoProductQuery}
                        onChange={(e) => setPromoProductQuery(e.target.value)}
                        placeholder="Cari nama barang / SKU untuk dicentang..."
                        className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-[#0B5B43] focus:outline-none"
                      />
                      {filteredPromoProducts.length === 0 ? (
                        <div className="rounded border border-dashed border-slate-300 bg-white p-3 text-center text-[11px] text-slate-500">
                          Belum ada SKU barang aktif di Katalog Produk.
                        </div>
                      ) : (
                        <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                          {filteredPromoProducts.map((prod) => {
                            const checked = promoForm.targetProductIds.includes(prod.id);
                            return (
                              <label
                                key={prod.id}
                                className="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 hover:bg-emerald-50/50"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => togglePromoProduct(prod.id)}
                                    className="h-3.5 w-3.5 rounded border-slate-300 text-[#0B5B43]"
                                  />
                                  <span className="truncate font-medium text-slate-800">
                                    {prod.name}
                                  </span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-slate-500">
                                  {prod.sku} · {formatRupiah(prod.sellingPrice)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      <div className="text-[11px] font-semibold text-[#0B5B43]">
                        {promoForm.targetProductIds.length} barang terpilih
                      </div>
                    </div>
                  )}

                  <div>
                    <label htmlFor="promo-min" className="block text-[11px] font-semibold text-slate-600">
                      Minimal Belanja Item Promo (Rp)
                    </label>
                    <input
                      id="promo-min"
                      type="number"
                      min={0}
                      value={promoForm.minSpend}
                      onChange={(e) =>
                        setPromoForm((f) => ({
                          ...f,
                          minSpend: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="mt-1 h-8 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Ketentuan Pelanggan & Jadwal Berlaku */}
                <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="promo-cust-scope" className="font-bold text-slate-800">
                      Ketentuan Pelanggan
                    </label>
                    <select
                      id="promo-cust-scope"
                      value={promoForm.customerScope ?? 'ALL_CUSTOMERS'}
                      onChange={(e) =>
                        setPromoForm((f) => ({
                          ...f,
                          customerScope: e.target.value as PromoCustomerScope,
                        }))
                      }
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold focus:border-[#0B5B43] focus:outline-none"
                    >
                      <option value="ALL_CUSTOMERS">Semua Pelanggan (Termasuk UMUM)</option>
                      <option value="MEMBERS_ONLY">Hanya Member Terdaftar (Selain UMUM)</option>
                      <option value="SPECIFIC_LEVELS">Level Pelanggan Tertentu (BARU / LOYAL / VIP)</option>
                    </select>
                  </div>

                  {promoForm.customerScope === 'SPECIFIC_LEVELS' && (
                    <div className="flex flex-wrap gap-1.5">
                      {LEVELS.map((lvl) => {
                        const active = (promoForm.allowedCustomerLevels ?? []).includes(lvl);
                        return (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => togglePromoCustomerLevel(lvl)}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                              active
                                ? 'bg-[#0B5B43] text-white'
                                : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {CUSTOMER_LEVEL_LABELS[lvl]} ({lvl})
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <label htmlFor="promo-sched-scope" className="font-bold text-slate-800">
                      Jadwal Berlaku (WIB)
                    </label>
                    <select
                      id="promo-sched-scope"
                      value={promoForm.scheduleScope}
                      onChange={(e) =>
                        setPromoForm((f) => ({
                          ...f,
                          scheduleScope: e.target.value as PromoScheduleScope,
                        }))
                      }
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold focus:border-[#0B5B43] focus:outline-none"
                    >
                      <option value="ANY_DAY">Berlaku Setiap Hari</option>
                      <option value="SPECIFIC_DAYS">Hari Tertentu (Senin - Minggu)</option>
                      <option value="DATE_RANGE">Rentang Tanggal Tertentu</option>
                    </select>
                  </div>

                  {promoForm.scheduleScope === 'SPECIFIC_DAYS' && (
                    <div className="flex flex-wrap gap-1.5">
                      {JAKARTA_DAY_ORDER.map((dayIdx) => {
                        const active = promoForm.allowedDays.includes(dayIdx);
                        return (
                          <button
                            key={dayIdx}
                            type="button"
                            onClick={() => togglePromoDay(dayIdx)}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                              active
                                ? 'bg-[#0B5B43] text-white'
                                : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {JAKARTA_WEEKDAY_LABELS[dayIdx]}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {promoForm.scheduleScope === 'DATE_RANGE' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="promo-start" className="block text-[11px] font-semibold text-slate-600">
                          Mulai Tanggal
                        </label>
                        <input
                          id="promo-start"
                          type="date"
                          value={promoForm.startDate ?? ''}
                          onChange={(e) => setPromoForm((f) => ({ ...f, startDate: e.target.value }))}
                          className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="promo-end" className="block text-[11px] font-semibold text-slate-600">
                          Sampai Tanggal
                        </label>
                        <input
                          id="promo-end"
                          type="date"
                          value={promoForm.endDate ?? ''}
                          onChange={(e) => setPromoForm((f) => ({ ...f, endDate: e.target.value }))}
                          className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 pt-1">
              <div>
                <label htmlFor="promo-desc" className="block text-[11px] font-semibold text-slate-600">
                  Catatan / Keterangan Promo
                </label>
                <input
                  id="promo-desc"
                  type="text"
                  value={promoForm.description ?? ''}
                  onChange={(e) => setPromoForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Misal: Syarat & ketentuan tambahan untuk kasir"
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                />
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Ringkasan Ketentuan di Kasir POS
                </div>
                <div className="mt-0.5 text-[11px] font-medium text-slate-800">
                  {formatPromoTermsSummary({
                    id: 'preview',
                    ...promoForm,
                    targetScope: promoForm.promoMode === 'UMUM' ? 'ALL_ITEMS' : promoForm.targetScope,
                    customerScope:
                      promoForm.promoMode === 'UMUM' ? 'ALL_CUSTOMERS' : promoForm.customerScope,
                    scheduleScope:
                      promoForm.promoMode === 'UMUM' ? 'ANY_DAY' : promoForm.scheduleScope,
                    minSpend: promoForm.promoMode === 'UMUM' ? 0 : promoForm.minSpend,
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={promoForm.isActive}
                onChange={(e) => setPromoForm((f) => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Kode Promo Aktif Dipakai di Kasir POS</span>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPromoFormOpen(false)}
                className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : editingPromoId ? 'Simpan Kode Promo' : 'Simpan Kode Promo'}
              </button>
            </div>
          </div>
        </form>
      )}

      {showPromoSection && (
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Tag className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
                <span>Kode Promo Penjualan ({discountCodes.length})</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Buat kode promo <strong>Berlaku Umum</strong> atau dengan <strong>Ketentuan Berlaku</strong> (barang tertentu, pelanggan, hari/tanggal, min. belanja) yang langsung divalidasi di Kasir POS.
              </p>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={openAddPromo}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Buat Kode Promo</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Kode Promo</th>
                  <th className="px-4 py-3 font-semibold">Nama &amp; Sifat</th>
                  <th className="px-4 py-3 font-semibold">Ketentuan Berlaku / Umum</th>
                  <th className="px-4 py-3 font-semibold text-right">Potongan</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  {canManage && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {discountCodes.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      Belum ada kode promo penjualan. Klik &quot;Buat Kode Promo&quot; untuk membuat promo umum atau bersyarat.
                    </td>
                  </tr>
                ) : (
                  discountCodes.map((promo) => {
                    const targetPreview =
                      promo.targetScope === 'ALL_ITEMS'
                        ? 'Semua item nota'
                        : promo.targetScope === 'PHYSICAL_ONLY'
                        ? 'Khusus barang fisik'
                        : promo.targetProductIds.length === 0
                        ? 'Belum ada barang dipilih'
                        : promo.targetProductIds
                            .slice(0, 3)
                            .map((id) => productNameMap.get(id) ?? id)
                            .join(', ') +
                          (promo.targetProductIds.length > 3
                            ? ` (+${promo.targetProductIds.length - 3} lagi)`
                            : '');

                    const isUmum =
                      promo.promoMode === 'UMUM' ||
                      (promo.promoMode !== 'BERSYARAT' &&
                        promo.targetScope === 'ALL_ITEMS' &&
                        promo.scheduleScope === 'ANY_DAY' &&
                        (promo.minSpend ?? 0) === 0 &&
                        (promo.customerScope ?? 'ALL_CUSTOMERS') === 'ALL_CUSTOMERS');

                    return (
                      <tr key={promo.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-2.5 font-mono font-bold text-[#0B5B43] whitespace-nowrap">
                          {promo.code}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900">{promo.name}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                isUmum
                                  ? 'bg-emerald-100 text-[#0B5B43]'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {isUmum ? 'Umum' : 'Ketentuan Berlaku'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Target: <strong className="text-slate-700">{targetPreview}</strong>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">
                          <div className="flex items-start gap-1.5 text-[11px]">
                            <CalendarDays
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400"
                              aria-hidden="true"
                            />
                            <span>{formatPromoTermsSummary(promo)}</span>
                          </div>
                          {promo.description && (
                            <div className="mt-0.5 text-[10px] text-slate-500">
                              {promo.description}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="font-bold text-slate-900">
                            {promo.discountType === 'PERCENT'
                              ? `${promo.discountValue}%`
                              : formatRupiah(promo.discountValue)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Min. {formatRupiah(promo.minSpend)}
                            {promo.maxDiscountAmount
                              ? ` · Maks ${formatRupiah(promo.maxDiscountAmount)}`
                              : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                              promo.isActive
                                ? 'bg-emerald-100 text-[#0B5B43]'
                                : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {promo.isActive ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        {canManage && (
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            {confirmDelPromoId === promo.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const res = await deleteDiscountCode(promo.id);
                                    setConfirmDelPromoId(null);
                                    setFeedback({ ok: res.ok, text: res.message });
                                  }}
                                  className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                                >
                                  Ya, Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDelPromoId(null)}
                                  className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                                >
                                  Batal
                                </button>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`Edit kode promo ${promo.code}`}
                                  onClick={() => openEditPromo(promo)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Hapus kode promo ${promo.code}`}
                                  onClick={() => setConfirmDelPromoId(promo.id)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Bagian 2: Daftar & Form Pelanggan */}
      {showCustomersSection && custFormOpen && (
        <form
          onSubmit={handleSubmitCustomer}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {editingCustId ? 'Edit Data Pelanggan' : 'Tambah Pelanggan Baru'}
            </h2>
            <button
              type="button"
              aria-label="Tutup form pelanggan"
              onClick={() => setCustFormOpen(false)}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
            <div>
              <label htmlFor="cust-code" className="block font-semibold text-slate-700">
                Kode Pelanggan *
              </label>
              <input
                id="cust-code"
                type="text"
                required
                value={custForm.code}
                onChange={(e) => setCustForm((f) => ({ ...f, code: e.target.value }))}
                placeholder="PLG-005"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cust-name" className="block font-semibold text-slate-700">
                Nama Pelanggan *
              </label>
              <input
                id="cust-name"
                type="text"
                required
                value={custForm.name}
                onChange={(e) => setCustForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Nama lengkap / konter"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cust-phone" className="block font-semibold text-slate-700">
                Telepon / WhatsApp
              </label>
              <input
                id="cust-phone"
                type="text"
                value={custForm.phone}
                onChange={(e) => setCustForm((f) => ({ ...f, phone: e.target.value }))}
                placeholder="0812-xxxx-xxxx"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cust-level" className="block font-semibold text-slate-700">
                Level Pelanggan (3 Level) *
              </label>
              <select
                id="cust-level"
                value={custForm.level}
                onChange={(e) =>
                  setCustForm((f) => ({ ...f, level: e.target.value as CustomerLevel }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="BARU">Pelanggan Baru (BARU)</option>
                <option value="LOYAL">Pelanggan Loyal (LOYAL)</option>
                <option value="VIP">Pelanggan VIP (VIP)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cust-disc" className="block font-semibold text-slate-700">
                Diskon Tambahan (%)
              </label>
              <input
                id="cust-disc"
                type="number"
                min={0}
                max={100}
                step="0.5"
                value={custForm.customDiscountPercent}
                onChange={(e) =>
                  setCustForm((f) => ({
                    ...f,
                    customDiscountPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums focus:border-[#0B5B43] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={custForm.consentGranted}
                onChange={(e) => setCustForm((f) => ({ ...f, consentGranted: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0B5B43]"
              />
              <span>Persetujuan Promo WhatsApp / Struk Digital</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCustFormOpen(false)}
                className="h-9 rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                {submitting ? 'Menyimpan...' : editingCustId ? 'Simpan Perubahan' : 'Simpan Pelanggan'}
              </button>
            </div>
          </div>
        </form>
      )}

      {showCustomersSection && (
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Daftar Pelanggan ({customers.length} pelanggan)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Terintegrasi dengan halaman Pelanggan &amp; Poin serta perhitungan diskon otomatis di Kasir POS.
              </p>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={openAddCustomer}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah Pelanggan</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Kode</th>
                  <th className="px-4 py-3 font-semibold">Nama Pelanggan</th>
                  <th className="px-4 py-3 font-semibold">Level</th>
                  <th className="px-4 py-3 font-semibold text-right">Diskon Tambahan</th>
                  <th className="px-4 py-3 font-semibold text-right">Piutang</th>
                  {canManage && <th className="px-4 py-3 font-semibold text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.map((cust) => (
                  <tr key={cust.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {cust.code}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{cust.name}</div>
                      <div className="text-[11px] text-slate-500">{cust.phone}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0B5B43] whitespace-nowrap">
                      {CUSTOMER_LEVEL_LABELS[cust.level]}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {cust.customDiscountPercent}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatRupiah(cust.receivableBalance)}
                    </td>
                    {canManage && (
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {cust.code === 'UMUM' ? (
                          <span className="text-[11px] text-slate-400">Sistem</span>
                        ) : confirmDelCustId === cust.id ? (
                          <span className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await deleteCustomer(cust.id);
                                setConfirmDelCustId(null);
                                setFeedback({ ok: res.ok, text: res.message });
                              }}
                              className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white"
                            >
                              Ya, Hapus
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelCustId(null)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                            >
                              Batal
                            </button>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Edit pelanggan ${cust.code}`}
                              onClick={() => openEditCustomer(cust)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:border-[#0B5B43] hover:text-[#0B5B43]"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Hapus pelanggan ${cust.code}`}
                              onClick={() => setConfirmDelCustId(cust.id)}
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
      )}
    </div>
  );
}
