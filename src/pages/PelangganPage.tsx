import React, { useEffect, useMemo, useState } from 'react';
import { Banknote, Gift, Tag, Ticket } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import { CUSTOMER_LEVEL_LABELS } from '../data/demoData';
import type { RewardType } from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { resolveProductStocks } from '../utils/purchaseAndAccounting';
import { canManageCustomersAndDiscounts } from '../utils/rbac';

function getTodayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function PelangganPage() {
  const { user } = useAuth();
  const {
    customers,
    discountRules,
    cashAccounts,
    products,
    customerPayments,
    rewardRedemptions,
    canAccessModule,
    submitCustomerPayment,
    redeemCustomerReward,
  } = useEmuraData();

  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [actionTab, setActionTab] = useState<'bayar' | 'poin'>('bayar');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // State Terima Pembayaran Piutang
  const [payCashId, setPayCashId] = useState('');
  const [payDate, setPayDate] = useState(() => getTodayYmd());
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // State Tukar Poin Reward (Keduanya: Voucher Potongan & Hadiah Barang)
  const [rewardType, setRewardType] = useState<RewardType>('DISKON_TAGIHAN');
  const [pointsUsed, setPointsUsed] = useState('10');
  const [discountAmount, setDiscountAmount] = useState('10000');
  const [giftProductId, setGiftProductId] = useState('');
  const [giftQty, setGiftQty] = useState('1');
  const [rewardNotes, setRewardNotes] = useState('');

  const rankedCustomers = useMemo(
    () =>
      customers
        .slice()
        .filter((c) => c.code !== 'UMUM')
        .sort((a, b) => b.totalPaid - a.totalPaid),
    [customers]
  );

  const selected =
    rankedCustomers.find((c) => c.id === selectedCustomerId) ?? rankedCustomers[0] ?? customers[0];

  const activeLevelRules = useMemo(
    () => discountRules.filter((r) => r.isActive && r.level === selected?.level),
    [discountRules, selected?.level]
  );

  const giftCandidates = useMemo(
    () =>
      products.filter((p) => {
        if (p.productType !== 'FISIK' || !p.isActive) return false;
        return resolveProductStocks(p).stockToko > 0;
      }),
    [products]
  );

  useEffect(() => {
    if (!payCashId && cashAccounts.length > 0) {
      setPayCashId(cashAccounts[0].id);
    }
  }, [cashAccounts, payCashId]);

  useEffect(() => {
    if (!giftProductId && giftCandidates.length > 0) {
      setGiftProductId(giftCandidates[0].id);
    }
  }, [giftCandidates, giftProductId]);

  useEffect(() => {
    if (selected) {
      setPayAmount(selected.receivableBalance > 0 ? String(selected.receivableBalance) : '');
    }
  }, [selected?.id, selected?.receivableBalance]);

  if (!user || !canAccessModule('pelanggan')) {
    return (
      <AccessDeniedView
        moduleName="Pelanggan, Piutang & Poin Loyalitas"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, KASIR"
      />
    );
  }

  const handlePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await submitCustomerPayment({
      customerId: selected.id,
      cashAccountId: payCashId,
      amount: Number(payAmount) || 0,
      paymentDate: payDate,
      notes: payNotes,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setPayNotes('');
    }
  };

  const handleRewardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await redeemCustomerReward({
      customerId: selected.id,
      rewardType,
      pointsUsed: Math.max(0, Math.floor(Number(pointsUsed) || 0)),
      discountAmount: rewardType === 'DISKON_TAGIHAN' ? Number(discountAmount) || 0 : 0,
      productId: rewardType === 'HADIAH_BARANG' ? giftProductId : null,
      qty: rewardType === 'HADIAH_BARANG' ? Math.max(1, Math.floor(Number(giftQty) || 1)) : 1,
      notes: rewardNotes,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setRewardNotes('');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pelanggan, Pembayaran Piutang &amp; Tukar Poin
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Terima pelunasan/cicilan piutang pelanggan langsung ke Rekening KAS dan tukar poin reward (Voucher Potongan Kasir atau Hadiah Barang Stok Toko).
          </p>
        </div>
        {canManageCustomersAndDiscounts(user.role) && (
          <Link
            to="/master?tab=promo"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-semibold text-white hover:bg-[#084432] whitespace-nowrap shrink-0"
          >
            <Ticket className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Buat Kode Promo</span>
          </Link>
        )}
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
        {/* Tabel Pelanggan */}
        <section className="rounded-xl border border-slate-200 bg-white xl:col-span-7">
          <div className="border-b border-slate-200 p-5">
            <h2 className="text-sm font-bold text-slate-900">
              Daftar Pelanggan Terdaftar ({rankedCustomers.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Klik salah satu pelanggan untuk menerima pembayaran piutang atau menukar poin.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Pelanggan</th>
                  <th className="px-4 py-3 font-semibold">Level</th>
                  <th className="px-4 py-3 font-semibold text-right">Total Dibayar</th>
                  <th className="px-4 py-3 font-semibold text-right">Sisa Piutang</th>
                  <th className="px-4 py-3 font-semibold text-right">Poin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rankedCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      Belum ada pelanggan terdaftar. Tambahkan pelanggan dari menu Master Data → Pelanggan &amp; Diskon.
                    </td>
                  </tr>
                ) : (
                  rankedCustomers.map((cust) => (
                    <tr
                      key={cust.id}
                      onClick={() => setSelectedCustomerId(cust.id)}
                      className={`cursor-pointer transition-colors hover:bg-slate-50 ${
                        selected?.id === cust.id ? 'bg-emerald-50/50' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{cust.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {cust.code} · {cust.phone}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-[#0B5B43]">
                        {CUSTOMER_LEVEL_LABELS[cust.level]}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                        {formatRupiah(cust.totalPaid)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700 tabular-nums">
                        {formatRupiah(cust.receivableBalance)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatNumberId(cust.pointsBalance)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Panel Aksi Pelanggan: Terima Piutang & Tukar Poin */}
        {selected && (
          <aside className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 xl:col-span-5">
            <div>
              <span className="font-mono text-xs text-slate-500">
                {selected.code} · {CUSTOMER_LEVEL_LABELS[selected.level]}
              </span>
              <h2 className="mt-1 text-base font-bold text-slate-900">{selected.name}</h2>
              <p className="text-xs text-slate-500">{selected.phone}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <span className="text-slate-500">Sisa Piutang (AR)</span>
                <div className="mt-0.5 font-mono text-sm font-bold text-amber-700 tabular-nums">
                  {formatRupiah(selected.receivableBalance)}
                </div>
              </div>
              <div>
                <span className="text-slate-500">Poin Reward Aktif</span>
                <div className="mt-0.5 font-mono text-sm font-bold text-[#0B5B43] tabular-nums">
                  {formatNumberId(selected.pointsBalance)} poin
                </div>
              </div>
            </div>

            <div className="flex justify-between text-[11px] text-slate-600">
              <span>
                Diskon Pelanggan: <strong>{selected.customDiscountPercent}%</strong>
              </span>
              <span>
                Program Level:{' '}
                <strong>{activeLevelRules.length > 0 ? activeLevelRules[0].name : 'Tidak ada'}</strong>
              </span>
            </div>

            {/* Switch Tab Aksi */}
            <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActionTab('bayar')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-2 text-xs font-bold ${
                  actionTab === 'bayar' ? 'bg-[#0B5B43] text-white' : 'text-slate-600'
                }`}
              >
                <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Terima Bayar Piutang</span>
              </button>
              <button
                type="button"
                onClick={() => setActionTab('poin')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-2 text-xs font-bold ${
                  actionTab === 'poin' ? 'bg-[#F99B17] text-slate-950' : 'text-slate-600'
                }`}
              >
                <Gift className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tukar Poin Reward</span>
              </button>
            </div>

            {actionTab === 'bayar' ? (
              <form onSubmit={handlePaymentSubmit} className="space-y-3 text-xs">
                <div>
                  <label htmlFor="ar-kas" className="block font-semibold text-slate-700">
                    Masuk ke Rekening KAS *
                  </label>
                  <select
                    id="ar-kas"
                    value={payCashId}
                    onChange={(e) => setPayCashId(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5"
                  >
                    {cashAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ar-date" className="block font-semibold text-slate-700">
                      Tanggal Bayar *
                    </label>
                    <input
                      id="ar-date"
                      type="date"
                      required
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="ar-amount" className="block font-semibold text-slate-700">
                        Nominal Bayar (Rp) *
                      </label>
                      {selected.receivableBalance > 0 && (
                        <button
                          type="button"
                          onClick={() => setPayAmount(String(selected.receivableBalance))}
                          className="text-[11px] font-semibold text-[#0B5B43] hover:underline"
                        >
                          Lunasi Semua
                        </button>
                      )}
                    </div>
                    <input
                      id="ar-amount"
                      type="number"
                      min={1}
                      max={Math.max(1, selected.receivableBalance)}
                      required
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="ar-notes" className="block font-semibold text-slate-700">
                    Catatan Pembayaran
                  </label>
                  <input
                    id="ar-notes"
                    type="text"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Opsional, misal transfer cicilan ke-1"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5"
                  />
                </div>

                <button
                  type="submit"
                  disabled={
                    submitting ||
                    selected.code === 'UMUM' ||
                    selected.receivableBalance <= 0 ||
                    cashAccounts.length === 0
                  }
                  className="h-10 w-full rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                >
                  {submitting ? 'Memproses Pembayaran...' : 'Simpan Pembayaran Piutang'}
                </button>
                <p className="text-[11px] text-slate-500">
                  Pelunasan piutang menambah saldo KAS, mengurangi piutang, memberi 1 poin per Rp10.000 dibayar, dan memposting Jurnal GL (D: KAS / K: Piutang).
                </p>
              </form>
            ) : (
              <form onSubmit={handleRewardSubmit} className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRewardType('DISKON_TAGIHAN')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold ${
                      rewardType === 'DISKON_TAGIHAN'
                        ? 'border-[#0B5B43] bg-emerald-50 text-[#0B5B43]'
                        : 'border-slate-200 text-slate-600'
                    }`}
                  >
                    <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Voucher Diskon POS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRewardType('HADIAH_BARANG')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold ${
                      rewardType === 'HADIAH_BARANG'
                        ? 'border-[#0B5B43] bg-emerald-50 text-[#0B5B43]'
                        : 'border-slate-200 text-slate-600'
                    }`}
                  >
                    <Gift className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Hadiah Barang Toko</span>
                  </button>
                </div>

                <div>
                  <label htmlFor="rw-points" className="block font-semibold text-slate-700">
                    Jumlah Poin Ditukar (Tersedia: {formatNumberId(selected.pointsBalance)}) *
                  </label>
                  <input
                    id="rw-points"
                    type="number"
                    min={1}
                    max={Math.max(1, selected.pointsBalance)}
                    required
                    value={pointsUsed}
                    onChange={(e) => setPointsUsed(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums"
                  />
                </div>

                {rewardType === 'DISKON_TAGIHAN' ? (
                  <div>
                    <label htmlFor="rw-discount" className="block font-semibold text-slate-700">
                      Nominal Voucher Potongan Belanja (Rp) *
                    </label>
                    <input
                      id="rw-discount"
                      type="number"
                      min={1}
                      required
                      value={discountAmount}
                      onChange={(e) => setDiscountAmount(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Voucher aktif otomatis muncul di layar Kasir POS saat pelanggan ini bertransaksi.
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label htmlFor="rw-product" className="block font-semibold text-slate-700">
                        Barang Hadiah (Stok Toko) *
                      </label>
                      <select
                        id="rw-product"
                        value={giftProductId}
                        onChange={(e) => setGiftProductId(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2"
                      >
                        {giftCandidates.length === 0 ? (
                          <option value="">Stok Toko kosong</option>
                        ) : (
                          giftCandidates.map((p) => {
                            const { stockToko } = resolveProductStocks(p);
                            return (
                              <option key={p.id} value={p.id}>
                                {p.name} (Toko: {stockToko})
                              </option>
                            );
                          })
                        )}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="rw-qty" className="block font-semibold text-slate-700">
                        Qty *
                      </label>
                      <input
                        id="rw-qty"
                        type="number"
                        min={1}
                        required
                        value={giftQty}
                        onChange={(e) => setGiftQty(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono tabular-nums"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="rw-notes" className="block font-semibold text-slate-700">
                    Catatan Penukaran
                  </label>
                  <input
                    id="rw-notes"
                    type="text"
                    value={rewardNotes}
                    onChange={(e) => setRewardNotes(e.target.value)}
                    placeholder="Opsional"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5"
                  />
                </div>

                <button
                  type="submit"
                  disabled={
                    submitting ||
                    selected.code === 'UMUM' ||
                    selected.pointsBalance <= 0 ||
                    (rewardType === 'HADIAH_BARANG' && giftCandidates.length === 0)
                  }
                  className="h-10 w-full rounded-lg bg-[#F99B17] px-4 text-xs font-bold text-slate-950 hover:bg-[#e18910] disabled:opacity-50"
                >
                  {submitting
                    ? 'Memproses Penukaran...'
                    : rewardType === 'DISKON_TAGIHAN'
                    ? 'Terbitkan Voucher Potongan Poin'
                    : 'Tukar Poin dengan Hadiah Barang'}
                </button>
              </form>
            )}
          </aside>
        )}
      </div>

      {/* Riwayat Pembayaran Piutang & Penukaran Poin */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-4">
            <h2 className="text-sm font-bold text-slate-900">
              Riwayat Pembayaran Piutang Pelanggan ({customerPayments.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">No. Bukti</th>
                  <th className="px-3 py-2.5 font-semibold">Pelanggan &amp; Kas</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Nominal</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Poin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customerPayments.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      Belum ada riwayat pembayaran piutang pelanggan.
                    </td>
                  </tr>
                ) : (
                  customerPayments.map((cp) => (
                    <tr key={cp.id}>
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                        {cp.paymentNumber}
                        <div className="text-[11px] font-normal text-slate-400">
                          {cp.paymentDate}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{cp.customerName}</div>
                        <div className="text-[11px] text-slate-500">{cp.cashAccountName}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                        {formatRupiah(cp.amount)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-700 tabular-nums">
                        +{cp.pointsEarned}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-4">
            <h2 className="text-sm font-bold text-slate-900">
              Riwayat Penukaran Poin &amp; Voucher ({rewardRedemptions.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Kode / Pelanggan</th>
                  <th className="px-3 py-2.5 font-semibold">Reward</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Poin</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rewardRedemptions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      Belum ada riwayat penukaran poin reward.
                    </td>
                  </tr>
                ) : (
                  rewardRedemptions.map((rw) => (
                    <tr key={rw.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-mono font-semibold text-slate-900">
                          {rw.voucherCode ?? rw.redemptionNumber}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {rw.customerName} · {formatJakartaDateTime(rw.createdAt)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {rw.rewardType === 'DISKON_TAGIHAN' ? (
                          <span className="font-medium text-[#0B5B43]">
                            Voucher {formatRupiah(rw.discountAmount)}
                          </span>
                        ) : (
                          <span className="font-medium text-slate-900">
                            Hadiah: {rw.productName} ({rw.qty}x)
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-700 tabular-nums">
                        -{formatNumberId(rw.pointsUsed)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {rw.rewardType === 'DISKON_TAGIHAN' ? (
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                              rw.isUsed
                                ? 'bg-slate-100 text-slate-500'
                                : 'bg-emerald-100 text-[#0B5B43]'
                            }`}
                          >
                            {rw.isUsed ? 'Sudah Dipakai' : 'Siap di POS'}
                          </span>
                        ) : (
                          <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                            Diserahkan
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
      </div>
    </div>
  );
}
