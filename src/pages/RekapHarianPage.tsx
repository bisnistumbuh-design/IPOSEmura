import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  History,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { DailyShiftCode } from '../types/emura';
import {
  buildDailyDigitalDepositReportRows,
  buildDailyDrawerReconciliation,
  buildDailyOperationalExpenses,
  buildDailyPhysicalStockReportRows,
  type DailyOperationalServerMovements,
  formatShiftLabel,
  parseOptionalNonNegativeInput,
  roundQty,
} from '../utils/dailyRecapCalculator';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { getJakartaDateParts, roundCurrency } from '../utils/posCalculator';

function getTodayJakartaYmd(): string {
  return getJakartaDateParts(new Date()).ymd;
}

const PAGE_SIZE = 20;

type DailyReportTab = 'SALDO' | 'BARANG';

export function RekapHarianPage() {
  const { user } = useAuth();
  const {
    appUsers,
    depositAccounts,
    products,
    salesTransactions,
    purchases,
    stockTransfers,
    stockAdjustments,
    rewardRedemptions,
    depositTopups,
    depositTransfers,
    depositBalanceAuditDeltas,
    expenses,
    cashAccounts,
    dailyCashierRecaps,
    dailyDepositChecks,
    dailyStockChecks,
    dailyCashExpenses,
    canAccessModule,
    fetchDailyOperationalMovements,
    saveDailyDepositCheck,
    saveDailyStockCheck,
    addDailyCashExpense,
    cancelDailyCashExpense,
    submitDailyOperationalRecap,
  } = useEmuraData();

  const isCashierOnly = user?.role === 'KASIR';
  const isMaster = user?.role === 'MASTER';

  // Header & Filters
  const [recapDate, setRecapDate] = useState<string>(() => getTodayJakartaYmd());
  const [selectedCashierId, setSelectedCashierId] = useState<string>(() =>
    user?.role === 'KASIR' ? user.id : 'ALL'
  );
  const [selectedShift, setSelectedShift] = useState<DailyShiftCode>('ALL');

  // Active Tab (Default: Laporan Saldo)
  const [activeTab, setActiveTab] = useState<DailyReportTab>('SALDO');
  const tabSaldoRef = useRef<HTMLButtonElement | null>(null);
  const tabBarangRef = useRef<HTMLButtonElement | null>(null);
  const [pendingScopeChange, setPendingScopeChange] = useState<{
    type: 'date' | 'cashier' | 'shift';
    value: string;
    label: string;
  } | null>(null);

  // Server movements aggregation (safe for KASIR & >1000 SKU)
  const [serverMovements, setServerMovements] =
    useState<DailyOperationalServerMovements | null>(null);
  const [loadingMovements, setLoadingMovements] = useState(false);

  // Section 1 (Digital Deposit) controls & draft inputs
  const [depSearch, setDepSearch] = useState('');
  const [depPage, setDepPage] = useState(1);
  const [depDrafts, setDepDrafts] = useState<Record<string, string>>({});
  const [depSavingId, setDepSavingId] = useState<string | null>(null);
  const [depNotice, setDepNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Section 2 (Physical Stock) controls & draft inputs
  const [physSearch, setPhysSearch] = useState('');
  const [physPage, setPhysPage] = useState(1);
  const [physDrafts, setPhysDrafts] = useState<Record<string, string>>({});
  const [physSavingId, setPhysSavingId] = useState<string | null>(null);
  const [physNotice, setPhysNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Section 3 (Daily Cash Expenses) controls & double-submit protection
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expSubmitting, setExpSubmitting] = useState(false);
  const expLockRef = useRef(false);
  const [expConfirmCancelId, setExpConfirmCancelId] = useState<string | null>(null);
  const [expCancellingId, setExpCancellingId] = useState<string | null>(null);
  const [showCancelledExp, setShowCancelledExp] = useState(false);
  const [expNotice, setExpNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Section 4 (Cash Drawer Reconciliation) controls
  const [openingDrawerInput, setOpeningDrawerInput] = useState('0');
  const [otherMutationInput, setOtherMutationInput] = useState('0');
  const [actualDrawerInput, setActualDrawerInput] = useState('');
  const [notes, setNotes] = useState('');
  const [closeShiftFlag, setCloseShiftFlag] = useState(false);
  const [savingRecap, setSavingRecap] = useState(false);
  const [recapFeedback, setRecapFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const effectiveCashierId = useMemo(() => {
    if (!user) return 'ALL';
    if (isCashierOnly) return user.id;
    return selectedCashierId || 'ALL';
  }, [isCashierOnly, selectedCashierId, user]);

  const effectiveCashierName = useMemo(() => {
    if (!user) return undefined;
    if (isCashierOnly) return user.fullName;
    if (effectiveCashierId === 'ALL') return undefined;
    return appUsers.find((u) => u.id === effectiveCashierId)?.fullName;
  }, [appUsers, effectiveCashierId, isCashierOnly, user]);

  const cashierOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const acc of appUsers) {
      if (acc.role === 'GUDANG') continue;
      map.set(acc.id, {
        id: acc.id,
        label: `${acc.fullName} (${acc.role})`,
      });
    }
    if (user && user.role !== 'GUDANG' && !map.has(user.id)) {
      map.set(user.id, {
        id: user.id,
        label: `${user.fullName} (${user.role})`,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [appUsers, user]);

  // Load server movements per tanggal
  const reloadMovements = async (targetDate: string) => {
    setLoadingMovements(true);
    try {
      const res = await fetchDailyOperationalMovements(targetDate);
      setServerMovements(res);
    } finally {
      setLoadingMovements(false);
    }
  };

  useEffect(() => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) return;
    let active = true;
    setLoadingMovements(true);
    void fetchDailyOperationalMovements(recapDate)
      .then((res) => {
        if (active) setServerMovements(res);
      })
      .finally(() => {
        if (active) setLoadingMovements(false);
      });
    return () => {
      active = false;
    };
  }, [
    recapDate,
    user,
    canAccessModule,
    fetchDailyOperationalMovements,
    salesTransactions.length,
    purchases.length,
    depositTopups.length,
    depositTransfers.length,
  ]);

  // Reset pagination & drafts cleanly on scope change (does NOT trigger on tab switch)
  useEffect(() => {
    setDepPage(1);
    setPhysPage(1);
    setDepDrafts({});
    setPhysDrafts({});
    setDepNotice(null);
    setPhysNotice(null);
    setExpNotice(null);
    setRecapFeedback(null);
    setPendingScopeChange(null);
  }, [recapDate, effectiveCashierId, selectedShift]);

  // Cek apakah shift terkunci CLOSED
  const closedShiftRecord = useMemo(() => {
    return dailyCashierRecaps.find((r) => {
      if (r.recapDate !== recapDate || r.shiftStatus !== 'CLOSED') return false;
      const rShift = r.shiftCode ?? 'ALL';
      if (selectedShift !== 'ALL' && rShift !== selectedShift && rShift !== 'ALL') return false;
      if (effectiveCashierId !== 'ALL' && r.cashierId !== effectiveCashierId) return false;
      return true;
    });
  }, [dailyCashierRecaps, recapDate, selectedShift, effectiveCashierId]);

  const isLockedForCurrentUser = Boolean(closedShiftRecord) && !isMaster;

  // BAGIAN 1: Laporan Penjualan Saldo Digital (seluruh akun saldo tampil secara default)
  const digitalReport = useMemo(
    () =>
      buildDailyDigitalDepositReportRows({
        recapDate,
        cashierId: effectiveCashierId,
        shiftCode: selectedShift,
        depositAccounts,
        products,
        salesTransactions,
        depositTopups,
        depositTransfers,
        depositBalanceAdjustments: depositBalanceAuditDeltas,
        depositChecks: dailyDepositChecks,
        serverMovements,
        searchQuery: depSearch,
        page: depPage,
        pageSize: PAGE_SIZE,
      }),
    [
      recapDate,
      effectiveCashierId,
      selectedShift,
      depositAccounts,
      products,
      salesTransactions,
      depositTopups,
      depositTransfers,
      depositBalanceAuditDeltas,
      dailyDepositChecks,
      serverMovements,
      depSearch,
      depPage,
    ]
  );

  // BAGIAN 2: Laporan Penjualan Barang Fisik (seluruh barang fisik tampil secara default)
  const physicalReport = useMemo(
    () =>
      buildDailyPhysicalStockReportRows({
        recapDate,
        cashierId: effectiveCashierId,
        shiftCode: selectedShift,
        products,
        salesTransactions,
        purchases,
        stockTransfers,
        stockAdjustments,
        rewardRedemptions,
        stockChecks: dailyStockChecks,
        serverMovements,
        searchQuery: physSearch,
        page: physPage,
        pageSize: PAGE_SIZE,
      }),
    [
      recapDate,
      effectiveCashierId,
      selectedShift,
      products,
      salesTransactions,
      purchases,
      stockTransfers,
      stockAdjustments,
      rewardRedemptions,
      dailyStockChecks,
      serverMovements,
      physSearch,
      physPage,
    ]
  );

  const dirtyDepositCount = useMemo(() => {
    let count = 0;
    for (const [depId, val] of Object.entries(depDrafts)) {
      const row = digitalReport.allRows.find((r) => r.depositAccountId === depId);
      const baseline = row && row.actualBalance !== null ? String(row.actualBalance) : '';
      if (val !== baseline) count += 1;
    }
    return count;
  }, [depDrafts, digitalReport.allRows]);

  const dirtyPhysicalCount = useMemo(() => {
    let count = 0;
    for (const [prodId, val] of Object.entries(physDrafts)) {
      const row = physicalReport.allRows.find((r) => r.productId === prodId);
      const baseline = row && row.actualQty !== null ? String(row.actualQty) : '';
      if (val !== baseline) count += 1;
    }
    return count;
  }, [physDrafts, physicalReport.allRows]);

  const totalUnsavedDraftCount = dirtyDepositCount + dirtyPhysicalCount;

  useEffect(() => {
    if (totalUnsavedDraftCount <= 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [totalUnsavedDraftCount]);

  const applyScopeChange = (type: 'date' | 'cashier' | 'shift', value: string) => {
    if (type === 'date') setRecapDate(value);
    else if (type === 'cashier') setSelectedCashierId(value);
    else setSelectedShift(value as DailyShiftCode);
  };

  const requestScopeChange = (
    type: 'date' | 'cashier' | 'shift',
    value: string,
    label: string
  ) => {
    if (totalUnsavedDraftCount > 0) {
      setPendingScopeChange({ type, value, label });
      return;
    }
    applyScopeChange(type, value);
  };

  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    current: DailyReportTab
  ) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const nextTab: DailyReportTab =
        e.key === 'Home'
          ? 'SALDO'
          : e.key === 'End'
            ? 'BARANG'
            : current === 'SALDO'
              ? 'BARANG'
              : 'SALDO';
      setActiveTab(nextTab);
      if (nextTab === 'SALDO') tabSaldoRef.current?.focus();
      else tabBarangRef.current?.focus();
    }
  };

  // BAGIAN 3: Biaya Pengeluaran
  const expensesReport = useMemo(
    () =>
      buildDailyOperationalExpenses({
        recapDate,
        shiftCode: selectedShift,
        cashierId: effectiveCashierId,
        cashierName: effectiveCashierName,
        dailyCashExpenses,
        expenses,
        cashAccounts,
      }),
    [
      recapDate,
      selectedShift,
      effectiveCashierId,
      effectiveCashierName,
      dailyCashExpenses,
      expenses,
      cashAccounts,
    ]
  );

  // BAGIAN 4: Jumlah Uang di Laci
  const parsedOpeningDrawer = useMemo(
    () => parseOptionalNonNegativeInput(openingDrawerInput),
    [openingDrawerInput]
  );
  const parsedActualDrawer = useMemo(
    () => parseOptionalNonNegativeInput(actualDrawerInput),
    [actualDrawerInput]
  );
  const otherMutationNum = useMemo(() => {
    const trimmed = otherMutationInput.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) ? roundCurrency(n) : 0;
  }, [otherMutationInput]);

  const drawerRecon = useMemo(
    () =>
      buildDailyDrawerReconciliation({
        recapDate,
        cashierId: effectiveCashierId,
        shiftCode: selectedShift,
        openingDrawerCash: parsedOpeningDrawer.valid ? (parsedOpeningDrawer.value ?? 0) : 0,
        otherCashMutation: otherMutationNum,
        actualDrawerCash: parsedActualDrawer.valid ? parsedActualDrawer.value : null,
        salesTransactions,
        cashExpensesTotal: expensesReport.totalCashExpenses,
      }),
    [
      recapDate,
      effectiveCashierId,
      selectedShift,
      parsedOpeningDrawer,
      otherMutationNum,
      parsedActualDrawer,
      salesTransactions,
      expensesReport.totalCashExpenses,
    ]
  );

  const dayHistoryRecaps = useMemo(() => {
    return dailyCashierRecaps.filter((rec) => {
      if (rec.recapDate !== recapDate) return false;
      if (isCashierOnly && user) {
        return rec.cashierId === user.id;
      }
      return true;
    });
  }, [dailyCashierRecaps, recapDate, isCashierOnly, user]);

  if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
    return (
      <AccessDeniedView
        moduleName="Laporan Pendapatan Harian"
        currentRole={user?.role ?? 'GUDANG'}
        allowedRolesHint="KASIR, KEUANGAN, ADMIN, OWNER, MASTER"
      />
    );
  }

  // Simpan Saldo Aktual (Bagian 1) — non-destruktif terhadap master saldo
  const handleSaveDepositActual = async (depositAccountId: string, rawOverride?: string) => {
    const row = digitalReport.allRows.find((r) => r.depositAccountId === depositAccountId);
    if (!row) return;
    const rawStr =
      rawOverride !== undefined
        ? rawOverride
        : depDrafts[depositAccountId] !== undefined
          ? depDrafts[depositAccountId]
          : row.actualBalance !== null
            ? String(row.actualBalance)
            : '';

    const parsed = parseOptionalNonNegativeInput(rawStr);
    if (!parsed.valid) {
      setDepNotice({ ok: false, text: `${row.accountName}: ${parsed.error}` });
      return;
    }

    setDepSavingId(depositAccountId);
    setDepNotice(null);
    const res = await saveDailyDepositCheck({
      recapDate,
      shiftCode: selectedShift,
      cashierScope: effectiveCashierId,
      depositAccountId: row.depositAccountId,
      systemOpeningBalance: row.openingBalance,
      systemInAmount: row.inAmount,
      systemSoldAmount: row.soldAmount,
      systemAdjustmentAmount: row.adjustmentAmount,
      systemClosingBalance: row.closingBalance,
      actualBalance: parsed.value,
    });
    setDepSavingId(null);
    setDepNotice({ ok: res.ok, text: res.message });
    if (res.ok) {
      setDepDrafts((prev) => {
        const next = { ...prev };
        delete next[depositAccountId];
        return next;
      });
    }
  };

  // Simpan Stok Aktual (Bagian 2) — non-destruktif terhadap master stok
  const handleSavePhysicalActual = async (productId: string, rawOverride?: string) => {
    const row = physicalReport.allRows.find((r) => r.productId === productId);
    if (!row) return;
    const rawStr =
      rawOverride !== undefined
        ? rawOverride
        : physDrafts[productId] !== undefined
          ? physDrafts[productId]
          : row.actualQty !== null
            ? String(row.actualQty)
            : '';

    const parsed = parseOptionalNonNegativeInput(rawStr);
    if (!parsed.valid) {
      setPhysNotice({ ok: false, text: `${row.itemName}: ${parsed.error}` });
      return;
    }

    setPhysSavingId(productId);
    setPhysNotice(null);
    const res = await saveDailyStockCheck({
      recapDate,
      shiftCode: selectedShift,
      cashierScope: effectiveCashierId,
      productId: row.productId,
      systemOpeningQty: row.openingQty,
      systemPurchasedQty: row.purchasedQty,
      systemSoldQty: row.soldQty,
      systemAdjustmentQty: row.adjustmentQty,
      systemClosingQty: row.closingQty,
      actualQty: parsed.value !== null ? roundQty(parsed.value) : null,
    });
    setPhysSavingId(null);
    setPhysNotice({ ok: res.ok, text: res.message });
    if (res.ok) {
      setPhysDrafts((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
    }
  };

  // Tambah Biaya Pengeluaran (Bagian 3) — idempotent & anti double-submit
  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (expLockRef.current || expSubmitting) return;
    const cleanDesc = expDesc.trim();
    const numericAmount = roundCurrency(Number(expAmount));
    if (!cleanDesc) {
      setExpNotice({ ok: false, text: 'Keterangan pengeluaran wajib diisi.' });
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setExpNotice({ ok: false, text: 'Nominal pengeluaran harus lebih besar dari Rp 0.' });
      return;
    }

    expLockRef.current = true;
    setExpSubmitting(true);
    setExpNotice(null);
    const idempotencyKey = `DCE-${recapDate}-${selectedShift}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    try {
      const res = await addDailyCashExpense({
        recapDate,
        shiftCode: selectedShift,
        cashierId: effectiveCashierId,
        description: cleanDesc,
        amount: numericAmount,
        idempotencyKey,
        paymentMethod: 'TUNAI',
      });
      setExpNotice({ ok: res.ok, text: res.message });
      if (res.ok) {
        setExpDesc('');
        setExpAmount('');
      }
    } finally {
      expLockRef.current = false;
      setExpSubmitting(false);
    }
  };

  const handleConfirmCancelExpense = async (expenseId: string) => {
    setExpCancellingId(expenseId);
    setExpNotice(null);
    const res = await cancelDailyCashExpense(
      expenseId,
      `Dibatalkan melalui Laporan Pendapatan Harian (${recapDate})`
    );
    setExpCancellingId(null);
    setExpConfirmCancelId(null);
    setExpNotice({ ok: res.ok, text: res.message });
  };

  // Simpan Rekap Operasional (Bagian 4) — hitung ulang terbaru saat klik Simpan
  const handleSaveOperationalRecap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedOpeningDrawer.valid) {
      setRecapFeedback({
        ok: false,
        text: `Saldo Awal Kas Laci tidak valid: ${parsedOpeningDrawer.error}`,
      });
      return;
    }
    if (!parsedActualDrawer.valid || parsedActualDrawer.value === null) {
      setRecapFeedback({
        ok: false,
        text: !parsedActualDrawer.valid
          ? `Uang Tunai Aktual di Laci tidak valid: ${parsedActualDrawer.error}`
          : 'Uang Tunai Aktual di Laci wajib diisi (isi 0 jika laci kosong) sebelum menyimpan rekap.',
      });
      return;
    }

    // Recompute fresh figures at save time so totals are never stale
    const freshDigital = buildDailyDigitalDepositReportRows({
      recapDate,
      cashierId: effectiveCashierId,
      shiftCode: selectedShift,
      depositAccounts,
      products,
      salesTransactions,
      depositTopups,
      depositTransfers,
      depositBalanceAdjustments: depositBalanceAuditDeltas,
      depositChecks: dailyDepositChecks,
      serverMovements,
      page: 1,
      pageSize: 500,
    });
    const freshExpenses = buildDailyOperationalExpenses({
      recapDate,
      shiftCode: selectedShift,
      cashierId: effectiveCashierId,
      cashierName: effectiveCashierName,
      dailyCashExpenses,
      expenses,
      cashAccounts,
    });
    const freshDrawer = buildDailyDrawerReconciliation({
      recapDate,
      cashierId: effectiveCashierId,
      shiftCode: selectedShift,
      openingDrawerCash: parsedOpeningDrawer.value ?? 0,
      otherCashMutation: otherMutationNum,
      actualDrawerCash: parsedActualDrawer.value,
      salesTransactions,
      cashExpensesTotal: freshExpenses.totalCashExpenses,
    });

    const targetCashierId = isCashierOnly
      ? user.id
      : effectiveCashierId === 'ALL'
        ? user.id
        : effectiveCashierId;

    setSavingRecap(true);
    setRecapFeedback(null);
    const res = await submitDailyOperationalRecap({
      recapDate,
      shiftCode: selectedShift,
      cashierId: targetCashierId,
      openingDrawerCash: freshDrawer.openingDrawerCash,
      cashSalesTotal: freshDrawer.cashSalesTotal,
      expensesTotal: freshDrawer.cashExpensesTotal,
      otherCashMutation: freshDrawer.otherCashMutation,
      drawerCashAmount: freshDrawer.actualDrawerCash,
      closeShift: closeShiftFlag,
      notes,
      point1Total: freshDigital.totals.totalSold,
      point1Details: freshDigital.allRows.map((d) => ({
        depositAccountId: d.depositAccountId,
        code: d.code,
        accountName: d.accountName,
        provider: d.provider,
        closingBalance: d.closingBalance,
        soldAmount: d.soldAmount,
        transactionCount: d.transactionCount,
      })),
      point2Details: [
        {
          jenisProduk: 'TUNAI PENJUALAN & KAS LACI',
          transactionCount: physicalReport.allRows.reduce(
            (acc, r) => acc + r.transactionCount,
            0
          ),
          totalQty: roundQty(
            physicalReport.allRows.reduce((acc, r) => acc + r.soldQty, 0)
          ),
          cashAmount: freshDrawer.cashSalesTotal,
        },
      ],
      point3Details: freshExpenses.activeRows
        .filter((x) => x.paymentMethod === 'TUNAI')
        .map((x) => ({
          expenseId: x.linkedExpenseId ?? x.id,
          expenseCode: x.source === 'DAILY_CASH' ? 'LACI' : 'AKN',
          entryDate: x.recapDate,
          entryType: 'OPERASIONAL',
          cashAccountId: '',
          cashAccountName: x.source === 'DAILY_CASH' ? 'Kas Laci Harian' : 'Akuntansi KAS',
          description: x.description,
          amount: x.amount,
        })),
      depositChecksSnapshot: dailyDepositChecks.filter(
        (c) =>
          c.recapDate === recapDate &&
          c.shiftCode === selectedShift &&
          c.cashierScope === effectiveCashierId
      ),
      stockChecksSnapshot: dailyStockChecks.filter(
        (s) =>
          s.recapDate === recapDate &&
          s.shiftCode === selectedShift &&
          s.cashierScope === effectiveCashierId
      ),
    });
    setSavingRecap(false);
    setRecapFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setNotes('');
      setCloseShiftFlag(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* A. Header & Filter Utama */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Laporan Pendapatan Harian
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Laporan saldo digital, penjualan barang fisik, biaya pengeluaran, dan pemeriksaan kas harian berdasarkan tanggal serta shift kasir.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3 shrink-0">
          <div>
            <label
              htmlFor="rekap-date-input"
              className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600"
            >
              <Calendar className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span>Tanggal Rekap</span>
            </label>
            <input
              id="rekap-date-input"
              type="date"
              value={recapDate}
              onChange={(e) =>
                requestScopeChange('date', e.target.value, `Tanggal ${e.target.value}`)
              }
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="rekap-cashier-select"
              className="mb-1 block text-xs font-semibold text-slate-600"
            >
              Kasir Aktif
            </label>
            {isCashierOnly ? (
              <div
                id="rekap-cashier-select"
                className="flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800"
              >
                {user.fullName} (KASIR)
              </div>
            ) : (
              <select
                id="rekap-cashier-select"
                value={effectiveCashierId}
                onChange={(e) => {
                  const chosen = cashierOptions.find((o) => o.id === e.target.value)?.label ?? 'Semua Kasir';
                  requestScopeChange('cashier', e.target.value, chosen);
                }}
                className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              >
                <option value="ALL">Semua Kasir</option>
                {cashierOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label
              htmlFor="rekap-shift-select"
              className="mb-1 block text-xs font-semibold text-slate-600"
            >
              Shift Operasional
            </label>
            <select
              id="rekap-shift-select"
              value={selectedShift}
              onChange={(e) =>
                requestScopeChange(
                  'shift',
                  e.target.value,
                  formatShiftLabel(e.target.value as DailyShiftCode)
                )
              }
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
            >
              <option value="ALL">Semua Shift</option>
              <option value="PAGI">Shift Pagi (&lt; 14:00)</option>
              <option value="SIANG">Shift Siang (14:00 - 19:59)</option>
              <option value="MALAM">Shift Malam (&gt;= 20:00)</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => void reloadMovements(recapDate)}
            disabled={loadingMovements}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            title="Muat ulang perhitungan saldo & stok harian"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingMovements ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Segarkan</span>
          </button>
        </div>
      </div>

      {/* Peringatan inline sebelum mengganti filter apabila masih ada input aktual belum disimpan */}
      {pendingScopeChange && (
        <div
          role="alertdialog"
          aria-labelledby="unsaved-scope-warning-title"
          className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <div id="unsaved-scope-warning-title" className="font-bold">
              Ada {totalUnsavedDraftCount} input pemeriksaan aktual yang belum disimpan
            </div>
            <p className="mt-0.5 text-amber-900">
              Mengubah filter ke <strong>{pendingScopeChange.label}</strong> akan menghapus draft yang belum disimpan. Simpan baris terlebih dahulu atau lanjutkan mengganti filter.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingScopeChange(null)}
              className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
            >
              Tetap di Filter Ini
            </button>
            <button
              type="button"
              onClick={() =>
                applyScopeChange(pendingScopeChange.type, pendingScopeChange.value)
              }
              className="rounded-lg bg-[#0B5B43] px-3 py-1.5 font-bold text-white hover:bg-[#084432]"
            >
              Ganti Filter
            </button>
          </div>
        </div>
      )}

      {/* Status Kunci Shift CLOSED */}
      {closedShiftRecord && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            isLockedForCurrentUser
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-slate-200 bg-slate-50 text-slate-800'
          }`}
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <strong>
              Shift Terkunci (CLOSED) — {closedShiftRecord.recapNumber}
            </strong>{' '}
            oleh {closedShiftRecord.cashierName} ({formatShiftLabel(selectedShift)} · {recapDate}).{' '}
            {isLockedForCurrentUser
              ? 'Data pemeriksaan dan biaya pada shift ini terkunci. Hubungi MASTER apabila diperlukan revisi.'
              : 'Anda masuk sebagai MASTER sehingga tetap dapat melakukan koreksi apabila diperlukan.'}
          </div>
        </div>
      )}

      {/* A2. NAVIGASI TAB UTAMA (LAPORAN SALDO / LAPORAN BARANG) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Pilih Tab Laporan Pendapatan Harian"
          className="inline-flex w-full sm:w-auto items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5"
        >
          <button
            ref={tabSaldoRef}
            id="tab-laporan-saldo"
            role="tab"
            type="button"
            aria-selected={activeTab === 'SALDO'}
            aria-controls="panel-laporan-saldo"
            tabIndex={activeTab === 'SALDO' ? 0 : -1}
            onClick={() => setActiveTab('SALDO')}
            onKeyDown={(e) => handleTabKeyDown(e, 'SALDO')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B5B43] ${
              activeTab === 'SALDO'
                ? 'bg-[#0B5B43] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span>Laporan Saldo</span>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                activeTab === 'SALDO' ? 'text-white/85' : 'text-slate-400'
              }`}
            >
              {digitalReport.allRows.length}
            </span>
          </button>

          <button
            ref={tabBarangRef}
            id="tab-laporan-barang"
            role="tab"
            type="button"
            aria-selected={activeTab === 'BARANG'}
            aria-controls="panel-laporan-barang"
            tabIndex={activeTab === 'BARANG' ? 0 : -1}
            onClick={() => setActiveTab('BARANG')}
            onKeyDown={(e) => handleTabKeyDown(e, 'BARANG')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B5B43] ${
              activeTab === 'BARANG'
                ? 'bg-[#0B5B43] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span>Laporan Barang</span>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                activeTab === 'BARANG' ? 'text-white/85' : 'text-slate-400'
              }`}
            >
              {physicalReport.allRows.length}
            </span>
          </button>
        </div>

        {totalUnsavedDraftCount > 0 && (
          <div
            role="status"
            className="text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2"
          >
            {totalUnsavedDraftCount} input aktual belum disimpan (tetap terjaga saat berpindah tab).
          </div>
        )}
      </div>

      {/* B. KONTEN TAB AKTIF (LEBAR PENUH 100%) */}
      {activeTab === 'SALDO' && (
        <section
          id="panel-laporan-saldo"
          role="tabpanel"
          aria-labelledby="tab-laporan-saldo"
          className="flex w-full flex-col rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="border-b border-slate-200 px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2
                  id="section-digital-heading"
                  className="text-base font-bold text-slate-900"
                >
                  1. Laporan Penjualan Saldo Digital
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Seluruh akun saldo dari Master Data ({digitalReport.allRows.length} akun ·{' '}
                  {formatShiftLabel(selectedShift)}). Saldo Aktual tidak mengubah saldo master.
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                Diperiksa: {digitalReport.totals.checkedCount}/{digitalReport.filteredRows.length}
                {dirtyDepositCount > 0 ? ` · ${dirtyDepositCount} belum simpan` : ''}
              </span>
            </div>

            <div className="relative w-full sm:max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={depSearch}
                onChange={(e) => {
                  setDepSearch(e.target.value);
                  setDepPage(1);
                }}
                placeholder="Cari nama saldo atau kode..."
                aria-label="Cari akun saldo digital"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            {depNotice && (
              <div
                role="status"
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  depNotice.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {depNotice.text}
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] lg:min-w-0 text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="min-w-[220px] lg:w-[26%] px-4 py-3 font-semibold">Nama Saldo</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Saldo Awal</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Saldo Masuk</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Saldo Terjual</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Saldo Akhir</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Saldo Aktual</th>
                  <th className="px-4 py-3 text-right font-semibold whitespace-nowrap">Selisih</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {digitalReport.pagedRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      Tidak ada akun saldo digital yang sesuai dengan pencarian saat ini.
                    </td>
                  </tr>
                ) : (
                  digitalReport.pagedRows.map((row) => {
                    const draftVal =
                      depDrafts[row.depositAccountId] !== undefined
                        ? depDrafts[row.depositAccountId]
                        : row.actualBalance !== null
                          ? String(row.actualBalance)
                          : '';
                    const isDirty =
                      depDrafts[row.depositAccountId] !== undefined &&
                      depDrafts[row.depositAccountId] !==
                        (row.actualBalance !== null ? String(row.actualBalance) : '');
                    const isSavingRow = depSavingId === row.depositAccountId;
                    const isKurang = row.status === 'KEKURANGAN';
                    const isLebih = row.status === 'KELEBIHAN';
                    const isSesuai = row.status === 'SESUAI';

                    return (
                      <tr key={row.depositAccountId} className="align-top hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{row.accountName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {row.code} · {row.provider}
                            {row.transactionCount > 0 ? ` · ${row.transactionCount} trx` : ''}
                          </div>
                          {row.adjustmentNote && (
                            <div className="mt-0.5 text-[11px] text-amber-700">
                              {row.adjustmentNote}
                            </div>
                          )}
                          {row.checkedByName && row.actualBalance !== null && (
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              Dicek {row.checkedByName}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums whitespace-nowrap">
                          {formatRupiah(row.openingBalance)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-emerald-700 tabular-nums whitespace-nowrap">
                          {formatRupiah(row.inAmount)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(row.soldAmount)}
                          {row.adjustmentAmount !== 0 && (
                            <div className="text-[10px] font-normal text-slate-500">
                              Penyesuaian {row.adjustmentAmount > 0 ? '+' : ''}
                              {formatRupiah(row.adjustmentAmount)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                          {formatRupiah(row.closingBalance)}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              disabled={isLockedForCurrentUser || isSavingRow}
                              value={draftVal}
                              placeholder="Belum Diisi"
                              aria-label={`Saldo Aktual ${row.accountName}`}
                              onChange={(e) =>
                                setDepDrafts((prev) => ({
                                  ...prev,
                                  [row.depositAccountId]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSaveDepositActual(row.depositAccountId);
                                }
                              }}
                              className="h-8 w-32 rounded-md border border-slate-300 bg-white px-2.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
                            />
                            <button
                              type="button"
                              disabled={isLockedForCurrentUser || isSavingRow}
                              onClick={() => void handleSaveDepositActual(row.depositAccountId)}
                              title="Simpan Saldo Aktual"
                              aria-label={`Simpan Saldo Aktual ${row.accountName}`}
                              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border text-xs transition-colors ${
                                isDirty
                                  ? 'border-[#0B5B43] bg-[#0B5B43] text-white hover:bg-[#084432]'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                              } disabled:opacity-40`}
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            isKurang
                              ? 'bg-red-600 text-white'
                              : isLebih
                                ? 'bg-emerald-50 text-emerald-800'
                                : isSesuai
                                  ? 'text-emerald-700'
                                  : 'text-slate-400 font-sans font-normal'
                          }`}
                        >
                          {row.actualBalance === null || row.varianceAmount === null ? (
                            'Belum Diperiksa'
                          ) : isSesuai ? (
                            'Sesuai (Rp 0)'
                          ) : isLebih ? (
                            `Kelebihan +${formatRupiah(row.varianceAmount)}`
                          ) : (
                            `Kekurangan -${formatRupiah(Math.abs(row.varianceAmount))}`
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination & Totals Footer Bagian 1 */}
          <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                <span>
                  Awal:{' '}
                  <strong className="font-mono text-slate-900 tabular-nums">
                    {formatRupiah(digitalReport.totals.totalOpening)}
                  </strong>
                </span>
                <span>
                  Masuk:{' '}
                  <strong className="font-mono text-emerald-700 tabular-nums">
                    {formatRupiah(digitalReport.totals.totalIn)}
                  </strong>
                </span>
                <span>
                  Terjual:{' '}
                  <strong className="font-mono text-slate-900 tabular-nums">
                    {formatRupiah(digitalReport.totals.totalSold)}
                  </strong>
                </span>
                <span>
                  Akhir:{' '}
                  <strong className="font-mono text-[#0B5B43] tabular-nums">
                    {formatRupiah(digitalReport.totals.totalClosing)}
                  </strong>
                </span>
              </div>

              {digitalReport.totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Menampilkan {(digitalReport.page - 1) * PAGE_SIZE + 1}–
                    {Math.min(digitalReport.page * PAGE_SIZE, digitalReport.totalItems)} dari{' '}
                    {digitalReport.totalItems} akun
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={digitalReport.page <= 1}
                      onClick={() => setDepPage((p) => Math.max(1, p - 1))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      aria-label="Halaman sebelumnya saldo digital"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <span className="font-mono text-xs text-slate-700 tabular-nums">
                      {digitalReport.page}/{digitalReport.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={digitalReport.page >= digitalReport.totalPages}
                      onClick={() => setDepPage((p) => Math.min(digitalReport.totalPages, p + 1))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      aria-label="Halaman berikutnya saldo digital"
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {activeTab === 'BARANG' && (
        <section
          id="panel-laporan-barang"
          role="tabpanel"
          aria-labelledby="tab-laporan-barang"
          className="flex w-full flex-col rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="border-b border-slate-200 px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2
                  id="section-physical-heading"
                  className="text-base font-bold text-slate-900"
                >
                  2. Laporan Penjualan Barang Fisik
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Seluruh barang fisik Master Data ({physicalReport.allRows.length} SKU · stok toko). Stok Aktual tidak mengubah master stok.
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                Diperiksa: {physicalReport.counts.checkedCount}/{physicalReport.filteredRows.length}
                {dirtyPhysicalCount > 0 ? ` · ${dirtyPhysicalCount} belum simpan` : ''}
              </span>
            </div>

            <div className="relative w-full sm:max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={physSearch}
                onChange={(e) => {
                  setPhysSearch(e.target.value);
                  setPhysPage(1);
                }}
                placeholder="Cari nama barang, SKU, atau barcode..."
                aria-label="Cari barang fisik"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none"
              />
            </div>

            {physNotice && (
              <div
                role="status"
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  physNotice.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {physNotice.text}
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] lg:min-w-0 text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="min-w-[240px] lg:w-[28%] px-4 py-3 font-semibold">Nama Barang</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Stok Awal</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Jumlah Barang Beli</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Jumlah Barang Terjual</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Jumlah Akhir</th>
                  <th className="px-3 py-3 text-right font-semibold whitespace-nowrap">Stok Aktual</th>
                  <th className="px-4 py-3 text-right font-semibold whitespace-nowrap">Selisih</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {physicalReport.pagedRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      Tidak ada produk fisik yang sesuai dengan pencarian saat ini.
                    </td>
                  </tr>
                ) : (
                  physicalReport.pagedRows.map((row) => {
                    const draftVal =
                      physDrafts[row.productId] !== undefined
                        ? physDrafts[row.productId]
                        : row.actualQty !== null
                          ? String(row.actualQty)
                          : '';
                    const isDirty =
                      physDrafts[row.productId] !== undefined &&
                      physDrafts[row.productId] !==
                        (row.actualQty !== null ? String(row.actualQty) : '');
                    const isSavingRow = physSavingId === row.productId;
                    const isKurang = row.status === 'KEKURANGAN';
                    const isLebih = row.status === 'KELEBIHAN';
                    const isSesuai = row.status === 'SESUAI';

                    return (
                      <tr key={row.productId} className="align-top hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{row.itemName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {row.sku}
                            {row.barcode ? ` · ${row.barcode}` : ''} · {row.unitName}
                          </div>
                          {row.adjustmentNote && (
                            <div className="mt-0.5 text-[11px] text-amber-700">
                              {row.adjustmentNote}
                            </div>
                          )}
                          {row.checkedByName && row.actualQty !== null && (
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              Dicek {row.checkedByName}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums whitespace-nowrap">
                          {formatNumberId(row.openingQty)} {row.unitName}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-emerald-700 tabular-nums whitespace-nowrap">
                          {formatNumberId(row.purchasedQty)} {row.unitName}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatNumberId(row.soldQty)} {row.unitName}
                          {row.adjustmentQty !== 0 && (
                            <div className="text-[10px] font-normal text-slate-500">
                              Penyesuaian {row.adjustmentQty > 0 ? '+' : ''}
                              {formatNumberId(row.adjustmentQty)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                          {formatNumberId(row.closingQty)} {row.unitName}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              disabled={isLockedForCurrentUser || isSavingRow}
                              value={draftVal}
                              placeholder="Belum Diisi"
                              aria-label={`Stok Aktual ${row.itemName}`}
                              onChange={(e) =>
                                setPhysDrafts((prev) => ({
                                  ...prev,
                                  [row.productId]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSavePhysicalActual(row.productId);
                                }
                              }}
                              className="h-8 w-28 rounded-md border border-slate-300 bg-white px-2.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
                            />
                            <button
                              type="button"
                              disabled={isLockedForCurrentUser || isSavingRow}
                              onClick={() => void handleSavePhysicalActual(row.productId)}
                              title="Simpan Stok Aktual"
                              aria-label={`Simpan Stok Aktual ${row.itemName}`}
                              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border text-xs transition-colors ${
                                isDirty
                                  ? 'border-[#0B5B43] bg-[#0B5B43] text-white hover:bg-[#084432]'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                              } disabled:opacity-40`}
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            isKurang
                              ? 'bg-red-600 text-white'
                              : isLebih
                                ? 'bg-emerald-50 text-emerald-800'
                                : isSesuai
                                  ? 'text-emerald-700'
                                  : 'text-slate-400 font-sans font-normal'
                          }`}
                        >
                          {row.actualQty === null || row.varianceQty === null ? (
                            'Belum Diperiksa'
                          ) : isSesuai ? (
                            `Sesuai (0 ${row.unitName})`
                          ) : isLebih ? (
                            `Kelebihan +${formatNumberId(row.varianceQty)} ${row.unitName}`
                          ) : (
                            `Kekurangan -${formatNumberId(Math.abs(row.varianceQty))} ${row.unitName}`
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination & Per-Unit Summary Footer Bagian 2 (tidak mencampur satuan berbeda) */}
          <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                <span>
                  Terjual: <strong className="text-slate-900">{physicalReport.counts.soldSkus} SKU</strong>
                </span>
                <span>
                  Tidak Terjual: <strong className="text-slate-700">{physicalReport.counts.unsoldSkus} SKU</strong>
                </span>
                {physicalReport.unitSummaries.slice(0, 6).map((u) => (
                  <span key={u.unitName} className="font-mono text-slate-700">
                    {u.unitName}: Terjual {formatNumberId(u.totalSold)} / Akhir {formatNumberId(u.totalClosing)}
                  </span>
                ))}
              </div>

              {physicalReport.totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Menampilkan {(physicalReport.page - 1) * PAGE_SIZE + 1}–
                    {Math.min(physicalReport.page * PAGE_SIZE, physicalReport.totalItems)} dari{' '}
                    {physicalReport.totalItems} SKU
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={physicalReport.page <= 1}
                      onClick={() => setPhysPage((p) => Math.max(1, p - 1))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      aria-label="Halaman sebelumnya barang fisik"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <span className="font-mono text-xs text-slate-700 tabular-nums">
                      {physicalReport.page}/{physicalReport.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={physicalReport.page >= physicalReport.totalPages}
                      onClick={() => setPhysPage((p) => Math.min(physicalReport.totalPages, p + 1))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      aria-label="Halaman berikutnya barang fisik"
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* BAGIAN 3: Biaya Pengeluaran */}
      <section
        aria-labelledby="section-expenses-heading"
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="section-expenses-heading" className="text-base font-bold text-slate-900">
              3. Biaya Pengeluaran
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Catat biaya operasional tunai harian kasir (uang laci). Otomatis tersinkronisasi tanpa hitung ganda dengan modul Akuntansi.
            </p>
          </div>
          {expensesReport.cancelledRows.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCancelledExp((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {showCancelledExp ? 'Tutup' : 'Riwayat Dibatalkan'} ({expensesReport.cancelledRows.length})
              </span>
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          <form
            onSubmit={handleAddExpense}
            className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end"
          >
            <div className="sm:col-span-6">
              <label
                htmlFor="daily-exp-desc"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Keterangan Pengeluaran
              </label>
              <input
                id="daily-exp-desc"
                type="text"
                disabled={isLockedForCurrentUser || expSubmitting}
                value={expDesc}
                onChange={(e) => setExpDesc(e.target.value)}
                placeholder="Misal: Beli kertas struk thermal, plastik kemasan, atau air galon"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div className="sm:col-span-3">
              <label
                htmlFor="daily-exp-amount"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Nominal Pengeluaran (Rp)
              </label>
              <input
                id="daily-exp-amount"
                type="number"
                min={1}
                step="100"
                disabled={isLockedForCurrentUser || expSubmitting}
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
                placeholder="0"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={isLockedForCurrentUser || expSubmitting}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{expSubmitting ? 'Menambahkan...' : 'Tambah Biaya Pengeluaran'}</span>
              </button>
            </div>
          </form>

          {expNotice && (
            <div
              role="status"
              className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                expNotice.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {expNotice.text}
            </div>
          )}

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="w-12 px-4 py-2.5 font-semibold">No.</th>
                  <th className="px-4 py-2.5 font-semibold">Keterangan</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Nominal</th>
                  <th className="w-40 px-4 py-2.5 text-right font-semibold">Aksi Hapus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expensesReport.activeRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      Belum ada biaya pengeluaran tercatat pada tanggal &amp; filter ini.
                    </td>
                  </tr>
                ) : (
                  expensesReport.activeRows.map((row, idx) => {
                    const isConfirming = expConfirmCancelId === row.id;
                    const isCancelling = expCancellingId === row.id;
                    return (
                      <tr key={row.id}>
                        <td className="px-4 py-2.5 font-mono text-slate-500 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{row.description}</div>
                          <div className="text-[11px] text-slate-500">
                            {row.source === 'AKUNTANSI' ? 'Dari Modul Akuntansi' : 'Kas Laci Harian'} ·{' '}
                            {formatShiftLabel(row.shiftCode)} · oleh {row.createdByName}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRupiah(row.amount)}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {!row.canCancel ? (
                            <span className="text-[11px] text-slate-400">Hapus via Akuntansi</span>
                          ) : isConfirming ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isCancelling || isLockedForCurrentUser}
                                onClick={() => void handleConfirmCancelExpense(row.id)}
                                className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"
                              >
                                {isCancelling ? '...' : 'Ya, Hapus'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpConfirmCancelId(null)}
                                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isLockedForCurrentUser}
                              onClick={() => setExpConfirmCancelId(row.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Hapus</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {showCancelledExp && expensesReport.cancelledRows.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="text-xs font-bold text-slate-700">
                Riwayat Biaya Dibatalkan (Soft Delete Beraudit)
              </div>
              <ul className="space-y-1 text-xs text-slate-600">
                {expensesReport.cancelledRows.map((c) => (
                  <li key={c.id} className="flex flex-wrap justify-between gap-2">
                    <span>
                      <span className="line-through">{c.description}</span> · Dibatalkan oleh{' '}
                      {c.deletedByName ?? 'Pengguna'} ({c.deleteReason ?? 'Dibatalkan'})
                    </span>
                    <span className="font-mono tabular-nums">{formatRupiah(c.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
            <span className="font-bold text-slate-800">Total Biaya Pengeluaran:</span>
            <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
              {formatRupiah(expensesReport.totalCashExpenses)}
            </span>
          </div>
        </div>
      </section>

      {/* BAGIAN 4: Jumlah Uang di Laci */}
      <form
        onSubmit={handleSaveOperationalRecap}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="border-b border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calculator className="h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-slate-900">4. Jumlah Uang di Laci</h2>
              <p className="text-xs text-slate-500">
                Hanya menghitung transaksi tunai (penjualan QRIS, Transfer, &amp; Piutang tidak masuk ke laci kasir).
              </p>
            </div>
          </div>
          <span className="text-xs font-medium text-slate-500">
            {formatShiftLabel(selectedShift)} · {recapDate}
          </span>
        </div>

        <div className="p-6 space-y-5">
          {recapFeedback && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                recapFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {recapFeedback.text}
            </div>
          )}

          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {/* Saldo Awal Kas Laci */}
            <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <label
                  htmlFor="opening-drawer-cash-input"
                  className="text-xs font-semibold text-slate-700"
                >
                  Saldo Awal Kas Laci
                </label>
                <p className="text-[11px] text-slate-500">
                  Modal uang kembalian awal di laci pada permulaan shift.
                </p>
              </div>
              <div className="w-full sm:w-56">
                <input
                  id="opening-drawer-cash-input"
                  type="number"
                  min={0}
                  step="100"
                  disabled={isLockedForCurrentUser}
                  value={openingDrawerInput}
                  onChange={(e) => setOpeningDrawerInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-right font-mono text-xs font-bold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
                />
              </div>
            </div>

            {/* Total Penjualan Tunai */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
              <div>
                <div className="font-medium text-slate-700">+ Total Penjualan Tunai</div>
                <div className="text-[11px] text-slate-500">
                  Non-tunai terpisah dari laci: QRIS {formatRupiah(drawerRecon.qrisSalesTotal)} ·
                  Transfer {formatRupiah(drawerRecon.transferSalesTotal)} · Piutang{' '}
                  {formatRupiah(drawerRecon.receivableSalesTotal)}
                </div>
              </div>
              <span className="font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                + {formatRupiah(drawerRecon.cashSalesTotal)}
              </span>
            </div>

            {/* Total Pengeluaran Tunai */}
            <div className="flex items-center justify-between px-4 py-3 text-xs">
              <span className="font-medium text-slate-700">
                &minus; Total Pengeluaran Tunai (Bagian 3)
              </span>
              <span className="font-mono text-sm font-semibold text-rose-700 tabular-nums">
                &minus; {formatRupiah(drawerRecon.cashExpensesTotal)}
              </span>
            </div>

            {/* Mutasi Kas Tunai Lainnya */}
            <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <label
                  htmlFor="other-cash-mutation-input"
                  className="text-xs font-medium text-slate-700"
                >
                  &plusmn; Mutasi Kas Tunai Lainnya (Opsional)
                </label>
                <p className="text-[11px] text-slate-500">
                  Isi positif (+) jika ada tambahan kas tunai laci, atau negatif (&minus;) jika ada setor kas di tengah shift.
                </p>
              </div>
              <div className="w-full sm:w-56">
                <input
                  id="other-cash-mutation-input"
                  type="number"
                  step="100"
                  disabled={isLockedForCurrentUser}
                  value={otherMutationInput}
                  onChange={(e) => setOtherMutationInput(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
                />
              </div>
            </div>

            {/* Uang Tunai Seharusnya */}
            <div className="flex items-center justify-between bg-slate-50 px-4 py-3.5 text-sm">
              <span className="font-bold text-slate-900">Uang Tunai Seharusnya</span>
              <span className="font-mono text-base font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(drawerRecon.expectedDrawerCash)}
              </span>
            </div>

            {/* Uang Tunai Aktual di Laci */}
            <div className="flex flex-col gap-3 bg-white px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <label
                  htmlFor="drawer-cash-input"
                  className="block text-sm font-bold text-slate-900"
                >
                  Uang Tunai Aktual di Laci
                </label>
                <p className="mt-0.5 text-xs text-slate-500">
                  Kosong berarti Belum Diperiksa. Isi nominal hasil hitung fisik uang kertas &amp; koin (isi 0 jika laci kosong).
                </p>
              </div>
              <div className="w-full sm:w-72">
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                    Rp
                  </span>
                  <input
                    id="drawer-cash-input"
                    type="number"
                    min={0}
                    step="100"
                    disabled={isLockedForCurrentUser}
                    value={actualDrawerInput}
                    placeholder="Belum Diperiksa"
                    onChange={(e) => {
                      setActualDrawerInput(e.target.value);
                      setRecapFeedback(null);
                    }}
                    className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-right font-mono text-base font-bold text-slate-900 tabular-nums placeholder:font-sans placeholder:text-xs placeholder:font-normal placeholder:text-slate-400 focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
                  />
                </div>
                {!parsedActualDrawer.valid && (
                  <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-rose-700">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    <span>{parsedActualDrawer.error}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Selisih Kas = Uang Aktual - Uang Tunai Seharusnya */}
            <div
              data-testid="variance-status-row"
              className={`flex flex-wrap items-center justify-between gap-3 px-4 py-4 transition-colors ${
                drawerRecon.status === 'KURANG'
                  ? 'bg-red-600 text-white'
                  : drawerRecon.status === 'LEBIH' || drawerRecon.status === 'SESUAI'
                    ? 'bg-emerald-50 text-emerald-950'
                    : 'bg-slate-100 text-slate-700'
              }`}
            >
              <div>
                <div className="text-sm font-bold">
                  Selisih Kas:{' '}
                  <span className="font-mono uppercase">
                    {drawerRecon.status === 'BELUM_DIPERIKSA'
                      ? 'Belum Diperiksa'
                      : drawerRecon.status === 'SESUAI'
                        ? 'Sesuai'
                        : drawerRecon.status === 'LEBIH'
                          ? 'Lebih'
                          : 'Kurang'}
                  </span>
                </div>
                <p
                  className={`mt-0.5 text-xs ${
                    drawerRecon.status === 'KURANG' ? 'text-white/90' : 'text-slate-600'
                  }`}
                >
                  Rumus: Uang Tunai Aktual &minus; Uang Tunai Seharusnya.
                </p>
              </div>
              <div className="text-right font-mono text-lg font-bold tabular-nums">
                {drawerRecon.status === 'BELUM_DIPERIKSA' || drawerRecon.drawerVariance === null
                  ? 'Belum Diperiksa'
                  : drawerRecon.status === 'SESUAI'
                    ? 'Rp 0 (Sesuai)'
                    : drawerRecon.status === 'LEBIH'
                      ? `+${formatRupiah(drawerRecon.drawerVariance)}`
                      : `-${formatRupiah(Math.abs(drawerRecon.drawerVariance))}`}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="recap-notes-input"
                className="mb-1 block text-xs font-semibold text-slate-600"
              >
                Catatan / Keterangan Shift (Opsional)
              </label>
              <input
                id="recap-notes-input"
                type="text"
                disabled={isLockedForCurrentUser}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Misal: Pecahan uang laci atau catatan serah terima shift"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-[#0B5B43] focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <label className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={isLockedForCurrentUser}
                checked={closeShiftFlag}
                onChange={(e) => setCloseShiftFlag(e.target.checked)}
                className="h-4 w-4 accent-[#0B5B43]"
              />
              <span>Tutup &amp; Kunci Shift (CLOSED)</span>
            </label>

            <button
              type="submit"
              disabled={isLockedForCurrentUser || savingRecap}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{savingRecap ? 'Menyimpan...' : 'Simpan Rekap'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Riwayat Rekap Operasional Tersimpan */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">
              Riwayat Rekap Shift Tersimpan ({recapDate})
            </h2>
          </div>
          <span className="font-mono text-xs text-slate-500">
            {dayHistoryRecaps.length} catatan
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">No. Rekap &amp; Shift</th>
                <th className="px-4 py-3 font-semibold">Kasir</th>
                <th className="px-4 py-3 text-right font-semibold">Saldo Terjual</th>
                <th className="px-4 py-3 text-right font-semibold">Biaya Tunai</th>
                <th className="px-4 py-3 text-right font-semibold">Uang Seharusnya</th>
                <th className="px-4 py-3 text-right font-semibold">Uang Aktual</th>
                <th className="px-4 py-3 text-right font-semibold">Selisih Kas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dayHistoryRecaps.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Belum ada rekap operasional tersimpan untuk tanggal {recapDate}.
                  </td>
                </tr>
              ) : (
                dayHistoryRecaps.map((rec) => {
                  const isKurang = rec.status === 'KURANG';
                  const isLebih = rec.status === 'LEBIH';
                  return (
                    <tr key={rec.id}>
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-slate-900">
                          {rec.recapNumber}
                          {rec.shiftStatus === 'CLOSED' ? ' · CLOSED' : ' · OPEN'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatShiftLabel(rec.shiftCode ?? 'ALL')} ·{' '}
                          {formatJakartaDateTime(rec.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{rec.cashierName}</div>
                        {rec.notes && (
                          <div className="text-[11px] text-slate-500">{rec.notes}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatRupiah(rec.point1Total)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatRupiah(rec.point3Total)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(rec.systemTargetTotal)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRupiah(rec.drawerCashAmount)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                          isKurang
                            ? 'bg-red-600 text-white'
                            : isLebih
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'text-emerald-700'
                        }`}
                      >
                        {isKurang
                          ? `Kurang -${formatRupiah(rec.varianceAmount)}`
                          : isLebih
                            ? `Lebih +${formatRupiah(Math.abs(rec.varianceAmount))}`
                            : 'Sesuai (Rp 0)'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
