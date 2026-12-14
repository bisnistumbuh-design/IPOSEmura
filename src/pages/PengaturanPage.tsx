import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  DatabaseBackup,
  Download,
  FileCode2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { AccessChecklistSection } from '../components/settings/AccessChecklistSection';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import {
  downloadSqlMigration,
  getPendingSqlMigrations,
} from '../data/sqlMigrations';
import type { EmuraBackupPayload, EmuraRole, ModuleId } from '../types/emura';
import { downloadBackupJsonFile, parseAndValidateBackupJson } from '../utils/backupSerializer';
import { formatJakartaDateTime } from '../utils/formatters';
import { canResetMasterData, ROLE_PERMISSION_MATRIX } from '../utils/rbac';

export type PengaturanTab = 'akses' | 'backup' | 'reset' | 'sql' | 'audit';

const ROLES: EmuraRole[] = ['MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'];
const MODULES: { id: ModuleId; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'pos', label: 'Penjualan POS' },
  { id: 'penjualan', label: 'Daftar Penjualan' },
  { id: 'pembelian', label: 'Pembelian Barang' },
  { id: 'mutasi', label: 'Mutasi Stok (Gudang -> Toko)' },
  { id: 'stok_opname', label: 'Stok Opname' },
  { id: 'saldo_digital', label: 'Saldo Digital & Transfer' },
  { id: 'master', label: 'Master Data & Impor' },
  { id: 'akuntansi', label: 'Akuntansi & Biaya' },
  { id: 'laporan', label: 'Laporan' },
  { id: 'rekap_harian', label: 'Rekap Harian' },
  { id: 'kekurangan_kasir', label: 'Kekurangan Kasir' },
  { id: 'pelanggan', label: 'Pelanggan & Poin' },
  { id: 'pengaturan', label: 'Pengaturan & Akses' },
];

const VALID_PENGATURAN_TABS: PengaturanTab[] = ['akses', 'backup', 'reset', 'sql', 'audit'];

export function PengaturanPage({ initialTab = 'akses' }: { initialTab?: PengaturanTab }) {
  const { user, isDemoMode } = useAuth();
  const {
    auditLogs,
    schemaVersion,
    executedMigrationIds,
    isLoading,
    isResetV2Ready,
    refreshAll,
    canAccessModule,
    exportFullBackup,
    restoreFullBackupJson,
    resetTransactionsOnly,
    resetAllMasterData,
  } = useEmuraData();

  const [searchParams, setSearchParams] = useSearchParams();
  const queryTab = searchParams.get('tab') as PengaturanTab | null;
  const [tab, setTab] = useState<PengaturanTab>(() =>
    queryTab && VALID_PENGATURAN_TABS.includes(queryTab) ? queryTab : initialTab
  );

  useEffect(() => {
    const qt = searchParams.get('tab') as PengaturanTab | null;
    if (qt && VALID_PENGATURAN_TABS.includes(qt)) {
      setTab(qt);
    }
  }, [searchParams]);

  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Backup & Restore state
  const [pendingBackup, setPendingBackup] = useState<EmuraBackupPayload | null>(null);
  const [backupFileName, setBackupFileName] = useState('');
  const [restoring, setRestoring] = useState(false);

  // Reset 2 mode state
  const [trxConfirmInput, setTrxConfirmInput] = useState('');
  const [zeroConfirmInput, setZeroConfirmInput] = useState('');
  const [resetting, setResetting] = useState(false);

  // SQL Copy & auto-filtered pending migrations state
  const pendingMigrations = getPendingSqlMigrations(executedMigrationIds);
  const [selectedMigration, setSelectedMigration] = useState<string>(
    () => pendingMigrations[0]?.id ?? ''
  );
  const [sqlCopied, setSqlCopied] = useState(false);
  const [checkingSqlStatus, setCheckingSqlStatus] = useState(false);

  useEffect(() => {
    if (pendingMigrations.length === 0) {
      if (selectedMigration !== '') setSelectedMigration('');
      return;
    }
    if (!pendingMigrations.some((m) => m.id === selectedMigration)) {
      setSelectedMigration(pendingMigrations[0].id);
    }
  }, [pendingMigrations, selectedMigration]);

  useEffect(() => {
    if (tab === 'sql' && !isDemoMode) {
      void refreshAll();
    }
  }, [tab, isDemoMode, refreshAll]);

  if (!user || !canAccessModule('pengaturan')) {
    return (
      <AccessDeniedView
        moduleName="Pengaturan, Hak Akses, Backup & Reset"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER (atau akun dengan izin Pengaturan)"
      />
    );
  }

  const allowDestructiveOps = canResetMasterData(user.role);
  const isTrxResetBlocked = !isDemoMode && !isResetV2Ready;

  const handleDownloadBackupJson = () => {
    setFeedback(null);
    const payload = exportFullBackup();
    const filename = downloadBackupJsonFile(payload);
    setFeedback({
      ok: true,
      text: `Backup JSON lokal (${filename}) berhasil diunduh (${payload.counts.products} SKU, ${payload.counts.salesTransactions} nota). Tidak ada data disimpan ke Supabase Storage.`,
    });
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setFeedback(null);
    setPendingBackup(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupFileName(file.name);
    const rawText = await file.text();
    const parsed = parseAndValidateBackupJson(rawText);
    if (!parsed.ok) {
      setFeedback({ ok: false, text: parsed.message });
      return;
    }
    setPendingBackup(parsed.payload);
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup) return;
    setRestoring(true);
    setFeedback(null);
    const res = await restoreFullBackupJson(pendingBackup);
    setRestoring(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setPendingBackup(null);
      setBackupFileName('');
    }
  };

  const handleResetTransactions = async () => {
    if (isTrxResetBlocked) {
      setFeedback({
        ok: false,
        text: 'Blokir Keamanan Aktif: Jalankan SQL Migrasi 0019 di tab SQL Migrasi terlebih dahulu sebelum menggunakan HAPUS TRANSAKSI.',
      });
      return;
    }
    if (trxConfirmInput.trim().toUpperCase() !== 'HAPUS TRANSAKSI') {
      setFeedback({
        ok: false,
        text: 'Ketik HAPUS TRANSAKSI persis untuk menghapus seluruh data transaksi.',
      });
      return;
    }
    setResetting(true);
    setFeedback(null);
    const res = await resetTransactionsOnly();
    setResetting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) setTrxConfirmInput('');
  };

  const handleResetAllZero = async () => {
    if (zeroConfirmInput.trim().toUpperCase() !== 'RESET NOL') {
      setFeedback({
        ok: false,
        text: 'Ketik RESET NOL persis untuk menghapus seluruh data transaksi dan master dari 0.',
      });
      return;
    }
    setResetting(true);
    setFeedback(null);
    const res = await resetAllMasterData();
    setResetting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) setZeroConfirmInput('');
  };

  const activeMigration =
    pendingMigrations.find((m) => m.id === selectedMigration) ?? pendingMigrations[0] ?? null;
  const activeSqlFilename = activeMigration?.filename ?? '';
  const activeSqlContent = activeMigration?.content ?? '';

  const handleDownloadActiveSql = () => {
    if (!activeMigration) return;
    downloadSqlMigration(activeMigration.filename, activeMigration.content);
  };

  const handleCheckSqlStatus = async () => {
    setCheckingSqlStatus(true);
    setFeedback(null);
    await refreshAll();
    setCheckingSqlStatus(false);
  };

  const handleCopySql = async () => {
    if (!activeSqlContent) return;
    try {
      await navigator.clipboard.writeText(activeSqlContent);
      setSqlCopied(true);
      setTimeout(() => setSqlCopied(false), 2500);
    } catch {
      setFeedback({ ok: false, text: 'Browser menolak salin otomatis; gunakan tombol Download .sql.' });
    }
  };

  const tabs: Array<{ id: PengaturanTab; label: string }> = [
    { id: 'akses', label: 'Ceklist Hak Akses' },
    { id: 'backup', label: 'Backup & Restore JSON' },
    { id: 'reset', label: 'Reset Data (2 Mode)' },
    { id: 'sql', label: 'SQL Migrasi' },
    { id: 'audit', label: 'Matriks & Audit' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pengaturan, Hak Akses &amp; Backup Data
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Atur ceklist hak akses per akun, backup/restore file JSON lokal (hemat storage Supabase), reset data, dan jalankan migrasi SQL tertunda.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setSearchParams({ tab: item.id }, { replace: true });
                setFeedback(null);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === item.id ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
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

      {/* TAB 1: CEKLIST HAK AKSES SEDERHANA PER AKUN */}
      {tab === 'akses' && <AccessChecklistSection />}

      {/* TAB 2: BACKUP & RESTORE JSON LOKAL */}
      {tab === 'backup' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start gap-3">
              <DatabaseBackup className="mt-0.5 h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Backup Keseluruhan Data (File JSON Lokal)
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Mengekspor seluruh Master Data (Barang, KAS, Deposit, Supplier, Pelanggan, Diskon, Biaya Custom, Hak Akses) dan seluruh riwayat transaksi beserta Jurnal GL langsung ke perangkat Anda dalam bentuk file <code>.json</code> dengan checksum FNV-1a (0 KB terpakai di Supabase Storage).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDownloadBackupJson}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Download File Backup Lengkap (.json)</span>
            </button>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start gap-3">
              <Upload className="mt-0.5 h-5 w-5 text-[#F99B17]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Restore / Pulihkan Data dari File Backup JSON
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Unggah file <code>emura-backup-*.json</code>. Sistem memverifikasi format dan checksum integritas sebelum menimpa data aktif.
                </p>
              </div>
            </div>

            <div className="rounded-lg border-2 border-dashed border-slate-300 bg-slate-50/70 p-4 text-center text-xs">
              <label
                htmlFor="restore-json-input"
                className="cursor-pointer font-bold text-[#0B5B43] hover:underline"
              >
                Pilih file backup .json dari komputer Anda
              </label>
              <input
                id="restore-json-input"
                type="file"
                accept=".json,application/json"
                disabled={!allowDestructiveOps}
                onChange={handleBackupFileSelected}
                className="sr-only"
              />
              {backupFileName && (
                <div className="mt-1 font-mono text-[11px] text-slate-600">
                  File: {backupFileName}
                </div>
              )}
            </div>

            {pendingBackup && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-2 text-xs">
                <div className="font-bold text-[#0B5B43]">
                  Snapshot Terverifikasi ({pendingBackup.checksum})
                </div>
                <div className="text-slate-700">
                  Diekspor pada: {formatJakartaDateTime(pendingBackup.exportedAt)} oleh{' '}
                  <strong>{pendingBackup.exportedBy}</strong>
                </div>
                <div className="grid grid-cols-2 gap-1 font-mono text-[11px] text-slate-700">
                  <span>SKU Barang: {pendingBackup.counts.products}</span>
                  <span>Rekening KAS: {pendingBackup.counts.cashAccounts}</span>
                  <span>Akun Deposit: {pendingBackup.counts.depositAccounts}</span>
                  <span>Supplier: {pendingBackup.counts.suppliers}</span>
                  <span>Pelanggan: {pendingBackup.counts.customers}</span>
                  <span>Nota POS: {pendingBackup.counts.salesTransactions}</span>
                  <span>Pembelian: {pendingBackup.counts.purchases}</span>
                </div>
                <button
                  type="button"
                  disabled={restoring || !allowDestructiveOps}
                  onClick={handleConfirmRestore}
                  className="mt-2 inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#F99B17] px-4 text-xs font-bold text-slate-950 hover:bg-[#e18910] disabled:opacity-50"
                >
                  {restoring ? 'Memulihkan Data...' : 'Pulihkan Seluruh Data Sekarang'}
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: RESET DATA 2 MODE */}
      {tab === 'reset' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-amber-300 bg-amber-50/50 p-6 space-y-4">
            <div className="flex items-start gap-2.5">
              <RotateCcw className="mt-0.5 h-5 w-5 text-amber-700" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Mode 1: Hapus Semua Data Transaksi Saja
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-700">
                  Menghapus seluruh Nota POS, Pembelian, Mutasi Stok, Rekap Harian, Pembayaran Piutang, Tukar Poin, Top Up Deposit, Biaya, dan Jurnal GL serta <strong>otomatis mengembalikan Total Saldo KAS Konsolidasi, Saldo Digital, Stok &amp; Poin ke saldo awal sebelum transaksi</strong>. Master Barang, KAS, Deposit, Supplier, Pelanggan, dan Diskon tetap dipertahankan.
                </p>
              </div>
            </div>
            {isTrxResetBlocked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-900">
                <span>
                  <strong>HAPUS TRANSAKSI versi lama diblokir:</strong> Jalankan SQL Migrasi <strong>0019</strong> terlebih dahulu agar saldo Deposit/KAS dipulihkan dengan aman.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTab('sql');
                    setSearchParams({ tab: 'sql' }, { replace: true });
                  }}
                  className="inline-flex h-8 items-center rounded-md bg-rose-700 px-3 text-[11px] font-semibold text-white hover:bg-rose-800 whitespace-nowrap shrink-0"
                >
                  Buka SQL Migrasi
                </button>
              </div>
            )}
            <div className="space-y-2 text-xs">
              <label htmlFor="reset-trx-input" className="block font-semibold text-slate-700">
                Ketik <code>HAPUS TRANSAKSI</code> untuk konfirmasi:
              </label>
              <input
                id="reset-trx-input"
                type="text"
                value={trxConfirmInput}
                disabled={isTrxResetBlocked}
                onChange={(e) => setTrxConfirmInput(e.target.value)}
                placeholder="HAPUS TRANSAKSI"
                className="h-10 w-full rounded-lg border border-amber-300 bg-white px-3 font-mono uppercase disabled:bg-slate-100"
              />
              <button
                type="button"
                disabled={resetting || !allowDestructiveOps || isTrxResetBlocked}
                onClick={handleResetTransactions}
                className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-amber-700 px-4 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {resetting ? 'Menghapus Transaksi...' : 'Hapus Semua Data Transaksi'}
              </button>
            </div>
          </section>

          <section className="rounded-xl border border-rose-300 bg-rose-50/60 p-6 space-y-4">
            <div className="flex items-start gap-2.5">
              <Trash2 className="mt-0.5 h-5 w-5 text-rose-700" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-rose-950">
                  Mode 2: Hapus Semua Data Termasuk Master (Mulai dari 0)
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-rose-900">
                  Mengosongkan <strong>seluruh data transaksi DAN seluruh Master Data</strong> (Barang, Deposit, KAS, Supplier, Pelanggan, Aturan Diskon, Kategori Biaya Custom). Akun login pengguna tetap aman.
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-white/80 p-3 flex items-center gap-2 text-[11px] text-rose-900">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
              <span>Disarankan mengunduh Backup JSON terlebih dahulu sebelum memulai dari 0.</span>
            </div>
            <div className="space-y-2 text-xs">
              <label htmlFor="reset-zero-input" className="block font-semibold text-rose-900">
                Ketik <code>RESET NOL</code> untuk konfirmasi:
              </label>
              <input
                id="reset-zero-input"
                type="text"
                value={zeroConfirmInput}
                onChange={(e) => setZeroConfirmInput(e.target.value)}
                placeholder="RESET NOL"
                className="h-10 w-full rounded-lg border border-rose-300 bg-white px-3 font-mono uppercase"
              />
              <button
                type="button"
                disabled={resetting || !allowDestructiveOps}
                onClick={handleResetAllZero}
                className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-rose-700 px-4 text-xs font-bold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {resetting ? 'Mereset dari 0...' : 'Hapus Semua Data dari 0'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: SQL MIGRASI TERTUNDA (OTOMATIS MENGHAPUS MIGRASI YANG SUDAH DIJALANKAN) */}
      {tab === 'sql' && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-start gap-2.5">
              <FileCode2 className="mt-0.5 h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {activeMigration
                    ? `Migrasi Supabase: ${activeSqlFilename}`
                    : 'SQL Migrasi Supabase'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  {activeMigration
                    ? activeMigration.description
                    : 'Seluruh migrasi SQL yang telah dijalankan otomatis dihapus dari daftar ini agar tetap ringkas.'}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Versi skema terdeteksi:{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {schemaVersion ?? '0023'}
                  </span>{' '}
                  · Migrasi yang sudah dijalankan di database otomatis dihapus dari daftar.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCheckSqlStatus}
              disabled={checkingSqlStatus || isLoading}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingSqlStatus || isLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {checkingSqlStatus || isLoading ? 'Memeriksa DB...' : 'Cek Status Database'}
              </span>
            </button>
          </div>

          {activeMigration ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                  {pendingMigrations.map((mig, idx) => (
                    <button
                      key={mig.id}
                      type="button"
                      onClick={() => {
                        setSelectedMigration(mig.id);
                        setSqlCopied(false);
                      }}
                      className={`rounded-md px-2.5 py-1 ${
                        activeMigration.id === mig.id
                          ? 'bg-[#0B5B43] text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {mig.id}
                      {idx === 0 ? ' (Terbaru)' : ''}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadActiveSql}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3.5 text-xs font-bold text-white hover:bg-[#084432]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Download File .sql</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopySql}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {sqlCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
                        <span>Tersalin!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Salin Kode SQL</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <pre className="max-h-[460px] overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-emerald-200">
                {activeSqlContent}
              </pre>
            </>
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-5 flex items-start gap-3">
              <CheckCircle2 className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 text-xs text-emerald-950">
                <p className="font-bold text-sm">Semua Migrasi SQL Sudah Dijalankan</p>
                <p className="text-emerald-900">
                  Database Supabase Anda sudah sesuai dengan skema aplikasi terbaru. File migrasi
                  yang telah dijalankan otomatis dihapus dari daftar agar tidak menumpuk.
                </p>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 5: MATRIKS DEFAULT & LOG AUDIT */}
      {tab === 'audit' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-5">
              <h2 className="text-base font-bold text-slate-900">
                Matriks Hak Akses Default per Peran
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Dapat di-override per akun pada tab Ceklist Hak Akses.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Modul</th>
                    {ROLES.map((r) => (
                      <th key={r} className="px-4 py-3 font-semibold">
                        {r}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {MODULES.map((mod) => (
                    <tr key={mod.id}>
                      <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                        {mod.label}
                      </td>
                      {ROLES.map((r) => {
                        const actions = ROLE_PERMISSION_MATRIX[r][mod.id];
                        return (
                          <td key={r} className="px-4 py-3 font-mono text-[11px]">
                            {actions.length > 0 ? (
                              <span className="text-[#0B5B43] font-semibold">
                                {actions.join(', ')}
                              </span>
                            ) : (
                              <span className="text-slate-400">Diblokir</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-5">
              <h2 className="text-base font-bold text-slate-900">Log Audit Aktivitas</h2>
            </div>
            <div className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <div key={log.id} className="p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {log.actorName} ({log.actorRole})
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {formatJakartaDateTime(log.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-600">
                    {log.module} · <span className="font-mono">{log.action}</span> — {log.summary}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
