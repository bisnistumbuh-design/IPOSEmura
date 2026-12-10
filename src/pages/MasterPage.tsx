import { useEffect, useState } from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { MasterCashTab, MasterDepositTab } from '../components/master/MasterAccountsTab';
import { MasterCustomersDiscountsTab } from '../components/master/MasterCustomersDiscountsTab';
import { MasterImportTab } from '../components/master/MasterImportTab';
import { MasterProductsTab } from '../components/master/MasterProductsTab';
import { MasterSuppliersTab } from '../components/master/MasterSuppliersTab';
import { MasterUsersTab } from '../components/master/MasterUsersTab';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import { canResetMasterData } from '../utils/rbac';

type MasterTab =
  | 'barang'
  | 'deposit'
  | 'kas'
  | 'supplier'
  | 'pelanggan'
  | 'promo'
  | 'pengguna'
  | 'impor';

const VALID_MASTER_TABS: MasterTab[] = [
  'barang',
  'deposit',
  'kas',
  'supplier',
  'pelanggan',
  'promo',
  'pengguna',
  'impor',
];

export function MasterPage() {
  const navigate = useNavigate();
  const { user, isDemoMode } = useAuth();
  const {
    syncNotice,
    isResetV2Ready,
    products,
    depositAccounts,
    cashAccounts,
    suppliers,
    customers,
    discountRules,
    canAccessModule,
    resetTransactionsOnly,
    resetAllMasterData,
  } = useEmuraData();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryTab = searchParams.get('tab') as MasterTab | null;
  const [tab, setTab] = useState<MasterTab>(() =>
    queryTab && VALID_MASTER_TABS.includes(queryTab) ? queryTab : 'barang'
  );

  useEffect(() => {
    const qt = searchParams.get('tab') as MasterTab | null;
    if (qt && VALID_MASTER_TABS.includes(qt)) {
      setTab(qt);
    }
  }, [searchParams]);

  const [resetMode, setResetMode] = useState<'NONE' | 'TRX_ONLY' | 'ALL_ZERO'>('NONE');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!user || !canAccessModule('master')) {
    return (
      <AccessDeniedView
        moduleName="Master Data & Saldo Pembukaan"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, KEUANGAN, GUDANG"
      />
    );
  }

  const allowMasterReset = canResetMasterData(user.role);
  const totalMasterCount =
    products.length +
    depositAccounts.length +
    cashAccounts.length +
    suppliers.length +
    customers.length +
    discountRules.length;

  const expectedKeyword = resetMode === 'TRX_ONLY' ? 'HAPUS TRANSAKSI' : 'HAPUS SEMUA';
  const isTrxResetBlocked = resetMode === 'TRX_ONLY' && !isDemoMode && !isResetV2Ready;

  const handleConfirmReset = async () => {
    if (resetMode === 'NONE') return;
    if (isTrxResetBlocked) {
      setResetFeedback({
        ok: false,
        text: 'Blokir Keamanan Aktif: Jalankan SQL Migrasi 0017 terlebih dahulu melalui Pengaturan → SQL Migrasi 0017 sebelum menggunakan HAPUS TRANSAKSI.',
      });
      return;
    }
    if (resetConfirmText.trim().toUpperCase() !== expectedKeyword) {
      setResetFeedback({
        ok: false,
        text: `Ketik ${expectedKeyword} persis pada kotak konfirmasi sebelum melanjutkan.`,
      });
      return;
    }
    setIsResetting(true);
    try {
      const res =
        resetMode === 'TRX_ONLY' ? await resetTransactionsOnly() : await resetAllMasterData();
      setResetFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setResetMode('NONE');
        setResetConfirmText('');
      }
    } finally {
      setIsResetting(false);
    }
  };

  const tabs: { id: MasterTab; label: string }[] = [
    { id: 'barang', label: 'Barang & SKU' },
    { id: 'deposit', label: 'Akun Deposit' },
    { id: 'kas', label: 'Rekening KAS' },
    { id: 'supplier', label: 'Supplier' },
    { id: 'pelanggan', label: 'Pelanggan & Diskon' },
    { id: 'promo', label: 'Kode Promo' },
    { id: 'pengguna', label: 'Pengguna Aplikasi' },
    { id: 'impor', label: 'Impor Excel / CSV' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Master Data Terintegrasi
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Kelola SKU (stok Gudang &amp; Toko), akun deposit, rekening KAS, supplier, pelanggan, impor Excel/CSV massal, serta reset data.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDemoMode && (
              <span className="text-xs font-medium text-amber-800 whitespace-nowrap">
                Sesi Demo Lokal
              </span>
            )}
            {allowMasterReset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setResetMode((prev) => (prev === 'TRX_ONLY' ? 'NONE' : 'TRX_ONLY'));
                    setResetConfirmText('');
                    setResetFeedback(null);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hapus Data Transaksi Saja</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetMode((prev) => (prev === 'ALL_ZERO' ? 'NONE' : 'ALL_ZERO'));
                    setResetConfirmText('');
                    setResetFeedback(null);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hapus Semua dari 0</span>
                </button>
              </>
            )}
          </div>
        </div>

        {resetFeedback && (
          <div
            role="status"
            className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
              resetFeedback.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {resetFeedback.text}
          </div>
        )}

        {allowMasterReset && resetMode !== 'NONE' && (
          <div
            className={`rounded-xl border p-4 space-y-3 ${
              resetMode === 'TRX_ONLY'
                ? 'border-amber-300 bg-amber-50/70'
                : 'border-rose-300 bg-rose-50/70'
            }`}
          >
            <div className="flex items-start gap-2.5 text-xs text-slate-900">
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  resetMode === 'TRX_ONLY' ? 'text-amber-700' : 'text-rose-600'
                }`}
                aria-hidden="true"
              />
              <div>
                <p className="font-bold">
                  {resetMode === 'TRX_ONLY'
                    ? 'Konfirmasi Hapus Seluruh Data Transaksi Saja (Master Data Tetap Aman)'
                    : `Konfirmasi Hapus Semua Data Termasuk Master (${totalMasterCount} entri) — Mulai dari 0`}
                </p>
                <p className="mt-1 text-slate-700">
                  {resetMode === 'TRX_ONLY'
                    ? 'Menghapus seluruh nota POS, pembelian, mutasi stok, bayar piutang, tukar poin, top up deposit, biaya, dan jurnal GL sambil mempertahankan Master Barang, KAS, Deposit, Supplier, dan Pelanggan.'
                    : 'Menghapus seluruh data transaksi SEKALIGUS seluruh Master Barang, Akun Deposit, Rekening KAS, Supplier, Pelanggan, dan Aturan Diskon (akun login pengguna tetap aman) untuk memulai dari 0.'}
                </p>
              </div>
            </div>
            {isTrxResetBlocked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                <span>
                  <strong>HAPUS TRANSAKSI versi lama diblokir:</strong> SQL Migrasi <strong>0017</strong> belum aktif di Supabase, sehingga berisiko menghapus nota tanpa memulihkan saldo Deposit/KAS.
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/pengaturan?tab=sql')}
                  className="inline-flex h-8 items-center rounded-md bg-rose-700 px-3 text-[11px] font-semibold text-white hover:bg-rose-800 whitespace-nowrap shrink-0"
                >
                  Buka SQL Migrasi 0017
                </button>
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                aria-label={`Ketik ${expectedKeyword} untuk konfirmasi`}
                value={resetConfirmText}
                disabled={isTrxResetBlocked}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder={`Ketik: ${expectedKeyword}`}
                className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-mono uppercase focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100 sm:w-64"
              />
              <button
                type="button"
                disabled={isResetting || isTrxResetBlocked}
                onClick={handleConfirmReset}
                className={`inline-flex h-9 items-center justify-center rounded-lg px-4 text-xs font-bold text-white disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  resetMode === 'TRX_ONLY'
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {isResetting
                  ? 'Memproses Reset...'
                  : resetMode === 'TRX_ONLY'
                  ? 'Konfirmasi Hapus Transaksi'
                  : 'Konfirmasi Hapus Semua dari 0'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetMode('NONE');
                  setResetConfirmText('');
                }}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Batal
              </button>
            </div>
          </div>
        )}

        {syncNotice && (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"
          >
            {syncNotice}
          </div>
        )}

        <div
          role="tablist"
          aria-label="Kategori Master Data"
          className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
        >
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => {
                setTab(item.id);
                setSearchParams({ tab: item.id }, { replace: true });
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                tab === item.id
                  ? 'bg-[#0B5B43] text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'barang' && <MasterProductsTab />}
      {tab === 'deposit' && <MasterDepositTab />}
      {tab === 'kas' && <MasterCashTab />}
      {tab === 'supplier' && <MasterSuppliersTab />}
      {tab === 'pelanggan' && <MasterCustomersDiscountsTab sectionMode="customers" />}
      {tab === 'promo' && <MasterCustomersDiscountsTab sectionMode="promo" />}
      {tab === 'pengguna' && <MasterUsersTab />}
      {tab === 'impor' && <MasterImportTab />}
    </div>
  );
}
