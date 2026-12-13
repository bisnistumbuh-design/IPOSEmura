import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Eye,
  FileSpreadsheet,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type {
  OpnameItemCheckStatus,
  StockAdjustmentRecord,
  StockAdjustmentStatus,
  StockLocation,
} from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import { paginateList, roundCurrency } from '../utils/posCalculator';
import { resolveProductStocks } from '../utils/purchaseAndAccounting';
import {
  canApproveStockOpname,
  canCancelProcessedStockOpname,
  canProcessStockOpname,
} from '../utils/rbac';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';
import {
  detectOpnameStaleStockConflicts,
  filterAndSortPhysicalProductsForOpname,
  resolveOpnameItemStatusCheck,
  resolveStockAdjustmentStatus,
} from '../utils/stockWorkflow';

interface OpnameDraftRow {
  rowKey: string;
  productId: string;
  expectedSystemQty: number;
  actualQtyInput: string;
  reason: string;
}

function getTodayJakartaYmd(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function makeRowKey(): string {
  return `opn-row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function OpnameDocStatusBadge({ status }: { status: StockAdjustmentStatus }) {
  const styles: Record<StockAdjustmentStatus, string> = {
    DRAFT: 'border-slate-200 bg-slate-100 text-slate-800',
    MENUNGGU_PERSETUJUAN: 'border-amber-200 bg-amber-50 text-amber-900',
    DISETUJUI: 'border-sky-200 bg-sky-50 text-sky-900',
    DITOLAK: 'border-rose-200 bg-rose-50 text-rose-800',
    DIPROSES: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    DIBATALKAN: 'border-slate-300 bg-slate-200 text-slate-600',
  };
  const labels: Record<StockAdjustmentStatus, string> = {
    DRAFT: 'DRAFT',
    MENUNGGU_PERSETUJUAN: 'MENUNGGU PERSETUJUAN',
    DISETUJUI: 'DISETUJUI',
    DITOLAK: 'DITOLAK',
    DIPROSES: 'DIPROSES',
    DIBATALKAN: 'DIBATALKAN',
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${styles[status]}`}
    >
      {labels[status]}
    </span>
  );
}

function OpnameItemCheckBadge({ status }: { status: OpnameItemCheckStatus }) {
  if (status === 'BELUM_DIPERIKSA') {
    return (
      <span className="inline-flex items-center rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap">
        Belum Diperiksa
      </span>
    );
  }
  if (status === 'SESUAI') {
    return (
      <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 whitespace-nowrap">
        Sesuai
      </span>
    );
  }
  if (status === 'KELEBIHAN') {
    return (
      <span className="inline-flex items-center rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 whitespace-nowrap">
        Kelebihan (+)
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 whitespace-nowrap">
      Kekurangan (-)
    </span>
  );
}

export function StokOpnamePage() {
  const { user } = useAuth();
  const {
    products,
    stockAdjustments,
    canAccessModule,
    canViewSensitiveFinance,
    saveStockAdjustmentDraft,
    submitStockAdjustmentApproval,
    reviewStockAdjustment,
    resyncStockAdjustmentSnapshot,
    processStockAdjustment,
    cancelStockAdjustment,
  } = useEmuraData();

  // Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [location, setLocation] = useState<StockLocation>('TOKO');
  const [pendingLocationSwitch, setPendingLocationSwitch] = useState<StockLocation | null>(null);
  const [adjustmentDate, setAdjustmentDate] = useState(() => getTodayJakartaYmd());
  const [notes, setNotes] = useState('');
  const [draftLines, setDraftLines] = useState<OpnameDraftRow[]>([]);
  const [productQuery, setProductQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  // Action & modal state
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [detailRecord, setDetailRecord] = useState<StockAdjustmentRecord | null>(null);
  const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // History filter & pagination state
  const [historySearch, setHistorySearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | StockAdjustmentStatus>('ALL');
  const [locationFilter, setLocationFilter] = useState<'ALL' | StockLocation>('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 12;

  const editingRecord = useMemo(
    () => (editingId ? stockAdjustments.find((a) => a.id === editingId) ?? null : null),
    [editingId, stockAdjustments]
  );

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const physicalProducts = useMemo(
    () => products.filter((p) => p.productType === 'FISIK' && p.isActive),
    [products]
  );

  const searchResults = useMemo(
    () => filterAndSortPhysicalProductsForOpname(products, productQuery).slice(0, 35),
    [products, productQuery]
  );

  const kpi = useMemo(() => {
    let processedCount = 0;
    let pendingApprovalCount = 0;
    let checkedSkuCount = 0;
    let matchedSkuCount = 0;
    let discrepancySkuCount = 0;

    for (const adj of stockAdjustments) {
      const st = resolveStockAdjustmentStatus(adj);
      if (st === 'DIBATALKAN') continue;
      if (st === 'DIPROSES') processedCount += 1;
      if (st === 'MENUNGGU_PERSETUJUAN') pendingApprovalCount += 1;

      for (const it of adj.items) {
        if (it.actualQty === null || it.actualQty === undefined) continue;
        checkedSkuCount += 1;
        if (Math.abs(it.diffQty) < 0.0005) matchedSkuCount += 1;
        else discrepancySkuCount += 1;
      }
    }

    return {
      processedCount,
      pendingApprovalCount,
      checkedSkuCount,
      matchedSkuCount,
      discrepancySkuCount,
    };
  }, [stockAdjustments]);

  const parsedLines = useMemo(() => {
    return draftLines.map((row) => {
      const prod = productMap.get(row.productId);
      const { stockGudang, stockToko } = prod
        ? resolveProductStocks(prod)
        : { stockGudang: 0, stockToko: 0 };
      const liveSystemQty = location === 'GUDANG' ? stockGudang : stockToko;
      const snapshotSystemQty = row.expectedSystemQty;
      const trimmed = row.actualQtyInput.trim();
      let actualQty: number | null = null;
      let isNegative = false;
      if (trimmed !== '') {
        const num = Number(trimmed);
        if (Number.isFinite(num)) {
          if (num < 0) isNegative = true;
          else actualQty = Math.round(num * 1000) / 1000;
        }
      }
      const diffQty =
        actualQty !== null ? Math.round((actualQty - liveSystemQty) * 1000) / 1000 : 0;
      const statusCheck = resolveOpnameItemStatusCheck(liveSystemQty, actualQty);
      const unitCost = roundCurrency(Math.max(0, Number(prod?.purchasePrice ?? 0)));
      const valueDelta =
        actualQty !== null && Math.abs(diffQty) >= 0.0005
          ? roundCurrency(diffQty * unitCost)
          : 0;
      const hasConflict =
        actualQty !== null && Math.abs(liveSystemQty - snapshotSystemQty) >= 0.0005;

      return {
        ...row,
        prod,
        liveSystemQty,
        snapshotSystemQty,
        actualQty,
        isNegative,
        diffQty,
        statusCheck,
        unitCost,
        valueDelta,
        hasConflict,
      };
    });
  }, [draftLines, productMap, location]);

  const draftConflicts = useMemo(
    () =>
      detectOpnameStaleStockConflicts({
        location,
        items: parsedLines.map((l) => ({
          productId: l.productId,
          systemQty: l.snapshotSystemQty,
          actualQty: l.actualQty,
        })),
        products,
      }),
    [location, parsedLines, products]
  );

  const draftSummary = useMemo(() => {
    let checked = 0;
    let unchecked = 0;
    let matched = 0;
    let surplus = 0;
    let shortage = 0;
    let netVal = 0;
    let hasNegative = false;

    for (const l of parsedLines) {
      if (l.isNegative) hasNegative = true;
      if (l.actualQty === null) {
        unchecked += 1;
        continue;
      }
      checked += 1;
      if (l.statusCheck === 'SESUAI') matched += 1;
      else if (l.statusCheck === 'KELEBIHAN') surplus += 1;
      else if (l.statusCheck === 'KEKURANGAN') shortage += 1;
      netVal = roundCurrency(netVal + l.valueDelta);
    }

    return { checked, unchecked, matched, surplus, shortage, netVal, hasNegative };
  }, [parsedLines]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return stockAdjustments.filter((adj) => {
      const st = resolveStockAdjustmentStatus(adj);
      if (statusFilter !== 'ALL' && st !== statusFilter) return false;
      if (locationFilter !== 'ALL' && adj.location !== locationFilter) return false;
      if (startDate && adj.adjustmentDate < startDate) return false;
      if (endDate && adj.adjustmentDate > endDate) return false;
      if (!q) return true;
      if (
        adj.adjustmentNumber.toLowerCase().includes(q) ||
        adj.adjustmentDate.toLowerCase().includes(q) ||
        adj.location.toLowerCase().includes(q) ||
        adj.createdBy.toLowerCase().includes(q) ||
        (adj.createdByUsername ?? '').toLowerCase().includes(q) ||
        adj.notes.toLowerCase().includes(q)
      ) {
        return true;
      }
      return adj.items.some(
        (it) =>
          it.sku.toLowerCase().includes(q) ||
          it.itemName.toLowerCase().includes(q) ||
          (it.reason ?? '').toLowerCase().includes(q)
      );
    });
  }, [stockAdjustments, statusFilter, locationFilter, startDate, endDate, historySearch]);

  const paginatedHistory = useMemo(
    () => paginateList(filteredHistory, page, pageSize),
    [filteredHistory, page]
  );

  useEffect(() => {
    setPage(1);
  }, [historySearch, statusFilter, locationFilter, startDate, endDate]);

  if (!user || !canAccessModule('stok_opname') || user.role === 'KEUANGAN') {
    return (
      <AccessDeniedView
        moduleName="Stok Opname (Gudang & Toko)"
        currentRole={user?.role ?? 'KEUANGAN'}
        allowedRolesHint="MASTER, OWNER, ADMIN, GUDANG, KASIR"
      />
    );
  }

  const canApprove = canApproveStockOpname(user.role);
  const canProcess = canProcessStockOpname(user.role);
  const canCancelProcessed = canCancelProcessedStockOpname(user.role);
  const showFinanceCost = canViewSensitiveFinance();

  const applyLocationSwitch = (nextLoc: StockLocation) => {
    setLocation(nextLoc);
    setPendingLocationSwitch(null);
    setDraftLines((prev) =>
      prev.map((row) => {
        const prod = productMap.get(row.productId);
        const sysQty = prod
          ? nextLoc === 'GUDANG'
            ? resolveProductStocks(prod).stockGudang
            : resolveProductStocks(prod).stockToko
          : 0;
        return {
          ...row,
          expectedSystemQty: sysQty,
          actualQtyInput: '',
          reason: '',
        };
      })
    );
  };

  const handleRequestLocationSwitch = (nextLoc: StockLocation) => {
    if (nextLoc === location) return;
    if (editingRecord) {
      setFeedback({
        ok: false,
        text: `Lokasi terkunci pada ${editingRecord.location} selama mengedit dokumen ${editingRecord.adjustmentNumber}. Klik Batal Edit untuk membuat opname lokasi lain.`,
      });
      return;
    }
    const hasTypedValues = draftLines.some((l) => l.actualQtyInput.trim() !== '');
    if (hasTypedValues) {
      setPendingLocationSwitch(nextLoc);
      return;
    }
    applyLocationSwitch(nextLoc);
  };

  const handleSelectProduct = (productId: string) => {
    const prod = productMap.get(productId);
    if (!prod) return;
    if (draftLines.some((r) => r.productId === productId)) {
      setFeedback({
        ok: false,
        text: `Barang ${prod.name} (${prod.sku}) sudah ada di daftar opname.`,
      });
      return;
    }
    setFeedback(null);
    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const sysQty = location === 'GUDANG' ? stockGudang : stockToko;
    setDraftLines((prev) => [
      ...prev,
      {
        rowKey: makeRowKey(),
        productId,
        expectedSystemQty: sysQty,
        actualQtyInput: '',
        reason: '',
      },
    ]);
    setProductQuery('');
    setDropdownOpen(false);
  };

  const handleLoadAllPhysical = () => {
    if (physicalProducts.length === 0) return;
    const existingIds = new Set(draftLines.map((l) => l.productId));
    const additions: OpnameDraftRow[] = [];
    for (const p of physicalProducts) {
      if (existingIds.has(p.id)) continue;
      const { stockGudang, stockToko } = resolveProductStocks(p);
      additions.push({
        rowKey: makeRowKey(),
        productId: p.id,
        expectedSystemQty: location === 'GUDANG' ? stockGudang : stockToko,
        actualQtyInput: '',
        reason: '',
      });
    }
    if (additions.length === 0) {
      setFeedback({ ok: true, text: 'Semua SKU barang fisik aktif sudah dimuat di tabel opname.' });
      return;
    }
    setDraftLines((prev) => [...prev, ...additions]);
    setFeedback({
      ok: true,
      text: `${additions.length} SKU barang fisik ditambahkan ke daftar opname ${location} (status awal: Belum Diperiksa).`,
    });
  };

  const handleSyncDraftSnapshots = async () => {
    if (editingRecord) {
      setSubmitting(true);
      const res = await resyncStockAdjustmentSnapshot(editingRecord.id);
      setSubmitting(false);
      setFeedback({ ok: res.ok, text: res.message });
    }
    setDraftLines((prev) =>
      prev.map((row) => {
        const prod = productMap.get(row.productId);
        if (!prod) return row;
        const { stockGudang, stockToko } = resolveProductStocks(prod);
        return {
          ...row,
          expectedSystemQty: location === 'GUDANG' ? stockGudang : stockToko,
        };
      })
    );
    if (!editingRecord) {
      setFeedback({
        ok: true,
        text: `Stok sistem ${location} pada daftar opname diperbarui ke angka terbaru tanpa menghapus input fisik Anda.`,
      });
    }
  };

  const handleResetForm = () => {
    setEditingId(null);
    setAdjustmentDate(getTodayJakartaYmd());
    setNotes('');
    setDraftLines([]);
    setProductQuery('');
    setDropdownOpen(false);
    setPendingLocationSwitch(null);
  };

  const handleStartEdit = (adj: StockAdjustmentRecord) => {
    const st = resolveStockAdjustmentStatus(adj);
    if (st === 'DIPROSES' || st === 'DIBATALKAN') return;
    setFeedback(null);
    setEditingId(adj.id);
    setLocation(adj.location);
    setAdjustmentDate(adj.adjustmentDate);
    setNotes(adj.notes ?? '');
    setDraftLines(
      adj.items.map((it) => ({
        rowKey: makeRowKey(),
        productId: it.productId,
        expectedSystemQty: it.systemQty,
        actualQtyInput:
          it.actualQty !== null && it.actualQty !== undefined ? String(it.actualQty) : '',
        reason: it.reason ?? '',
      }))
    );
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const buildPayloadItems = () =>
    parsedLines.map((l) => ({
      productId: l.productId,
      actualQty: l.actualQty,
      reason: l.reason,
      expectedSystemQty: l.snapshotSystemQty,
    }));

  const handleSaveDraft = async () => {
    setFeedback(null);
    if (draftLines.length === 0) {
      setFeedback({ ok: false, text: 'Tambahkan minimal 1 barang fisik untuk menyimpan draft.' });
      return;
    }
    if (draftSummary.hasNegative) {
      setFeedback({ ok: false, text: 'Stok fisik aktual tidak boleh bernilai negatif.' });
      return;
    }
    setSubmitting(true);
    const res = await saveStockAdjustmentDraft({
      adjustmentId: editingRecord?.id ?? null,
      adjustmentDate,
      location,
      notes,
      items: buildPayloadItems(),
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      handleResetForm();
    }
  };

  const handleProcessForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!canProcess) {
      setFeedback({
        ok: false,
        text: 'Peran Anda hanya dapat menyimpan Draft dan mengajukan persetujuan Stok Opname.',
      });
      return;
    }
    if (draftLines.length === 0) {
      setFeedback({ ok: false, text: 'Tambahkan minimal 1 barang fisik untuk Stok Opname.' });
      return;
    }
    if (draftSummary.hasNegative) {
      setFeedback({ ok: false, text: 'Stok fisik aktual tidak boleh bernilai negatif.' });
      return;
    }
    if (draftConflicts.length > 0) {
      setFeedback({
        ok: false,
        text: `Konflik Stok Berubah terdeteksi pada ${draftConflicts.length} barang. Klik "Sinkron Ulang Stok Sistem" sebelum memproses.`,
      });
      return;
    }

    setSubmitting(true);
    if (editingRecord) {
      const saveRes = await saveStockAdjustmentDraft({
        adjustmentId: editingRecord.id,
        adjustmentDate,
        location,
        notes,
        items: buildPayloadItems(),
      });
      if (!saveRes.ok) {
        setSubmitting(false);
        setFeedback({ ok: false, text: saveRes.message });
        return;
      }
      const procRes = await processStockAdjustment({ adjustmentId: editingRecord.id });
      setSubmitting(false);
      setFeedback({ ok: procRes.ok, text: procRes.message });
      if (procRes.ok) handleResetForm();
      return;
    }

    const res = await processStockAdjustment({
      adjustmentDate,
      location,
      notes,
      items: buildPayloadItems(),
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) handleResetForm();
  };

  const handleSubmitApprovalRow = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await submitStockAdjustmentApproval(adjId);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleApproveRow = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await reviewStockAdjustment(adjId, 'DISETUJUI');
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleRejectRow = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await reviewStockAdjustment(adjId, 'DITOLAK', rejectReason);
    setSubmitting(false);
    setRejectTargetId(null);
    setRejectReason('');
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleProcessRow = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await processStockAdjustment({ adjustmentId: adjId });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleResyncRow = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await resyncStockAdjustmentSnapshot(adjId);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleConfirmCancel = async (adjId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await cancelStockAdjustment(adjId, cancelReason);
    setSubmitting(false);
    setCancelTargetId(null);
    setCancelReason('');
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok && editingId === adjId) {
      handleResetForm();
    }
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    const headers = showFinanceCost
      ? [
          'No. Opname',
          'Tanggal',
          'Lokasi',
          'Status',
          'Stok Lebih (+)',
          'Stok Minus (-)',
          'Dampak Nilai HPP (Rp)',
          'Rincian SKU (Sistem -> Fisik | Selisih)',
          'Pelaksana',
          'Disetujui Oleh',
          'Diproses Oleh',
          'Catatan',
        ]
      : [
          'No. Opname',
          'Tanggal',
          'Lokasi',
          'Status',
          'Stok Lebih (+)',
          'Stok Minus (-)',
          'Rincian SKU (Sistem -> Fisik | Selisih)',
          'Pelaksana',
          'Disetujui Oleh',
          'Diproses Oleh',
          'Catatan',
        ];

    const rows: SpreadsheetCell[][] = filteredHistory.map((adj) => {
      const st = resolveStockAdjustmentStatus(adj);
      const detail = adj.items
        .map((it) => {
          const actualLabel =
            it.actualQty === null || it.actualQty === undefined
              ? 'Belum Diperiksa'
              : String(it.actualQty);
          const sign = it.diffQty > 0 ? `+${it.diffQty}` : `${it.diffQty}`;
          return `${it.sku} ${it.itemName} (Sys ${it.systemQty} → Fisik ${actualLabel} | ${sign})`;
        })
        .join('; ');

      return showFinanceCost
        ? [
            adj.adjustmentNumber,
            adj.adjustmentDate,
            adj.location,
            st,
            adj.totalPlusQty,
            adj.totalMinusQty,
            adj.netValueDelta,
            detail,
            adj.createdBy,
            adj.approvedBy || '-',
            adj.processedBy || '-',
            adj.notes || '-',
          ]
        : [
            adj.adjustmentNumber,
            adj.adjustmentDate,
            adj.location,
            st,
            adj.totalPlusQty,
            adj.totalMinusQty,
            detail,
            adj.createdBy,
            adj.approvedBy || '-',
            adj.processedBy || '-',
            adj.notes || '-',
          ];
    });

    const base = `emura_stok_opname_${getTodayJakartaYmd()}`;
    if (format === 'csv') {
      downloadCsvFile(`${base}.csv`, headers, rows);
    } else {
      downloadXlsxFile(`${base}.xlsx`, [{ name: 'Stok Opname', headers, rows }]);
    }
    setFeedback({
      ok: true,
      text: `Ekspor ${format.toUpperCase()} Stok Opname berhasil diunduh (${filteredHistory.length} dokumen).`,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Stok Opname (Gudang &amp; Toko)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Audit stok fisik aktual vs stok sistem per lokasi secara terpisah (<strong>Gudang</strong> dan <strong>Toko</strong> tidak pernah digabungkan).
          </p>
        </div>

        {/* Selector Lokasi Terpisah */}
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
          <button
            type="button"
            onClick={() => handleRequestLocationSwitch('TOKO')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
              location === 'TOKO' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stok Opname TOKO
          </button>
          <button
            type="button"
            onClick={() => handleRequestLocationSwitch('GUDANG')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
              location === 'GUDANG' ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stok Opname GUDANG
          </button>
        </div>
      </div>

      {/* Peringatan Konfirmasi Pindah Lokasi */}
      {pendingLocationSwitch && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <div>
            <strong>Konfirmasi Ganti Lokasi Opname:</strong> Anda memiliki input hitung fisik yang belum disimpan pada lokasi <strong>{location}</strong>. Pindah ke <strong>{pendingLocationSwitch}</strong> akan mereset input fisik saat ini agar stok Gudang dan Toko tidak tercampur.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => applyLocationSwitch(pendingLocationSwitch)}
              className="rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
            >
              Ya, Pindah ke {pendingLocationSwitch}
            </button>
            <button
              type="button"
              onClick={() => setPendingLocationSwitch(null)}
              className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-900"
            >
              Tetap di {location}
            </button>
          </div>
        </div>
      )}

      {/* 5 KPI Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Dokumen Diproses</span>
          <div className="mt-2 font-mono text-2xl font-bold text-[#0B5B43] tabular-nums">
            {formatNumberId(kpi.processedCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Telah memperbarui stok &amp; GL
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">SKU Diperiksa</span>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(kpi.checkedSkuCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Total item yang telah dihitung
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Stok Sesuai Sistem</span>
          <div className="mt-2 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatNumberId(kpi.matchedSkuCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Selisih fisik = 0 unit
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">SKU Berselisih (+/-)</span>
          <div className="mt-2 font-mono text-2xl font-bold text-rose-700 tabular-nums">
            {formatNumberId(kpi.discrepancySkuCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Memiliki kelebihan atau minus
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Menunggu Persetujuan</span>
          <div className="mt-2 font-mono text-2xl font-bold text-[#F99B17] tabular-nums">
            {formatNumberId(kpi.pendingApprovalCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Antrean review Master/Owner/Admin
          </span>
        </div>
      </div>

      {!canProcess && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900">
          <strong>Info Hak Akses ({user.role}):</strong> Anda dapat mencatat hitung fisik sebagai <strong>Draft</strong> dan menekan <strong>Ajukan Persetujuan</strong>. Posting perubahan stok &amp; jurnal GL disetujui oleh MASTER, OWNER, atau ADMIN.
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Form Tambah / Edit Stok Opname */}
      <form
        onSubmit={handleProcessForm}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingRecord
                ? `Edit Dokumen Opname (${editingRecord.adjustmentNumber} · ${editingRecord.location})`
                : `Formulir Pemeriksaan Stok Opname — Lokasi ${location}`}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Kolom kosong berarti <strong>Belum Diperiksa</strong> (tidak dianggap 0). Ketik angka <strong>0</strong> hanya jika stok fisik benar-benar kosong.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadAllPhysical}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <ListChecks className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span>Muat Semua Barang Fisik ({physicalProducts.length})</span>
            </button>
            {editingRecord && (
              <button
                type="button"
                onClick={handleResetForm}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Batal Edit</span>
              </button>
            )}
          </div>
        </div>

        {/* Metadata */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700">No. Dokumen Opname</label>
            <input
              type="text"
              readOnly
              value={editingRecord ? editingRecord.adjustmentNumber : 'Otomatis (OPN-YYYYMMDD-XXXX)'}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-700"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700">Lokasi Stok Diperiksa</label>
            <input
              type="text"
              readOnly
              value={location === 'GUDANG' ? 'GUDANG (Stok Gudang Saja)' : 'TOKO (Stok Etalase Toko Saja)'}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-emerald-50/70 px-3 text-xs font-bold text-[#0B5B43]"
            />
          </div>

          <div>
            <label htmlFor="opn-date" className="block font-semibold text-slate-700">
              Tanggal Opname
            </label>
            <input
              id="opn-date"
              type="date"
              value={adjustmentDate}
              onChange={(e) => setAdjustmentDate(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
            />
          </div>

          <div>
            <label htmlFor="opn-notes" className="block font-semibold text-slate-700">
              Catatan Opname (Opsional)
            </label>
            <input
              id="opn-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Misal: Audit mingguan rak perdana & voucher"
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
            />
          </div>
        </div>

        {/* Konflik Stok Berubah Banner */}
        {draftConflicts.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-bold">
                  Konflik Stok Berubah Terdeteksi ({draftConflicts.length} SKU)
                </div>
                <p className="mt-0.5 text-amber-900">
                  {draftConflicts
                    .slice(0, 3)
                    .map(
                      (c) =>
                        `${c.itemName} (${c.sku}: sistem awal ${formatNumberId(c.snapshotSystemQty)} → kini ${formatNumberId(c.liveSystemQty)})`
                    )
                    .join('; ')}
                  {draftConflicts.length > 3 ? ` dan ${draftConflicts.length - 3} lainnya.` : '.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSyncDraftSnapshots}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 text-xs font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sinkron Ulang Stok Sistem</span>
            </button>
          </div>
        )}

        {/* Pencarian Barang Fisik (termasuk stok 0 & belum pernah terjual) */}
        <div className="relative">
          <label htmlFor="opn-search-product" className="block text-xs font-semibold text-slate-700">
            Cari &amp; Tambahkan Barang Fisik untuk Opname {location} (termasuk barang stok 0)
          </label>
          <div className="relative mt-1.5">
            <Search
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="opn-search-product"
              type="text"
              value={productQuery}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setProductQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchResults.length > 0) {
                  e.preventDefault();
                  handleSelectProduct(searchResults[0].id);
                } else if (e.key === 'Escape') {
                  setDropdownOpen(false);
                }
              }}
              placeholder="Ketik nama barang, SKU, atau scan barcode..."
              className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-10 text-xs focus:border-[#0B5B43] focus:outline-none"
            />
            {productQuery && (
              <button
                type="button"
                onClick={() => setProductQuery('')}
                className="absolute right-2.5 top-2.5 rounded p-0.5 text-slate-400 hover:text-slate-700"
                aria-label="Hapus kata pencarian"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {dropdownOpen && (
            <div className="mt-1.5 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
                <span>Menampilkan {searchResults.length} barang fisik (lokasi aktif: {location})</span>
                <button
                  type="button"
                  onClick={() => setDropdownOpen(false)}
                  className="font-semibold text-slate-600 hover:text-slate-900"
                >
                  Tutup
                </button>
              </div>
              {searchResults.length === 0 ? (
                <div className="px-4 py-4 text-center text-xs text-slate-500">
                  Tidak ada barang fisik aktif yang cocok dengan &ldquo;{productQuery}&rdquo;.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {searchResults.map((p) => {
                    const { stockGudang, stockToko } = resolveProductStocks(p);
                    const locStock = location === 'GUDANG' ? stockGudang : stockToko;
                    const alreadyAdded = draftLines.some((l) => l.productId === p.id);
                    return (
                      <div
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                            <span className="font-mono">{p.sku}</span>
                            {p.barcode && <span className="font-mono">· {p.barcode}</span>}
                            <span>· {p.unitName}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right font-mono text-[11px] tabular-nums">
                            <div className="font-bold text-[#0B5B43]">
                              Sistem {location}: {formatNumberId(locStock)}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={alreadyAdded}
                            onClick={() => handleSelectProduct(p.id)}
                            className={`inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap ${
                              alreadyAdded
                                ? 'border border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                : 'bg-[#0B5B43] text-white hover:bg-[#084432]'
                            }`}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{alreadyAdded ? 'Sudah Dipilih' : 'Pilih'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Tabel Item Opname */}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 font-semibold">SKU &amp; Barang Fisik</th>
                <th className="px-3 py-2.5 font-semibold text-right">Stok Sistem ({location})</th>
                <th className="px-3 py-2.5 font-semibold w-36 text-right">Stok Fisik Aktual</th>
                <th className="px-3 py-2.5 font-semibold text-right">Selisih</th>
                <th className="px-3 py-2.5 font-semibold">Status</th>
                {showFinanceCost && (
                  <th className="px-3 py-2.5 font-semibold text-right">Dampak Nilai HPP</th>
                )}
                <th className="px-3 py-2.5 font-semibold">Alasan Selisih</th>
                <th className="px-3 py-2.5 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {parsedLines.length === 0 ? (
                <tr>
                  <td colSpan={showFinanceCost ? 8 : 7} className="px-4 py-8 text-center text-slate-500">
                    Belum ada barang dipilih. Gunakan pencarian di atas atau klik &ldquo;Muat Semua Barang Fisik&rdquo;.
                  </td>
                </tr>
              ) : (
                parsedLines.map((row) => (
                  <tr
                    key={row.rowKey}
                    className={
                      row.isNegative
                        ? 'bg-rose-50/70'
                        : row.hasConflict
                          ? 'bg-amber-50/60'
                          : ''
                    }
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-900">{row.prod?.name ?? '-'}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {row.prod?.sku ?? '-'} · {row.prod?.unitName ?? 'PCS'}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-800 tabular-nums">
                      {formatNumberId(row.liveSystemQty)}
                      {row.hasConflict && (
                        <div className="text-[10px] font-semibold text-amber-700">
                          (Snapshot awal: {formatNumberId(row.snapshotSystemQty)})
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-2.5 text-right">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        placeholder="Belum Diperiksa"
                        value={row.actualQtyInput}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((l) =>
                              l.rowKey === row.rowKey
                                ? { ...l, actualQtyInput: e.target.value }
                                : l
                            )
                          )
                        }
                        className={`h-8 w-32 rounded border px-2 text-right font-mono text-xs tabular-nums placeholder:font-sans placeholder:text-[11px] placeholder:text-slate-400 ${
                          row.isNegative ? 'border-rose-400 bg-white text-rose-700' : 'border-slate-300'
                        }`}
                      />
                    </td>

                    <td
                      className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${
                        row.actualQty === null
                          ? 'text-slate-400'
                          : row.diffQty > 0
                            ? 'text-sky-700'
                            : row.diffQty < 0
                              ? 'text-rose-700'
                              : 'text-emerald-700'
                      }`}
                    >
                      {row.actualQty === null
                        ? '-'
                        : row.diffQty > 0
                          ? `+${formatNumberId(row.diffQty)}`
                          : formatNumberId(row.diffQty)}
                    </td>

                    <td className="px-3 py-2.5">
                      <OpnameItemCheckBadge status={row.statusCheck} />
                    </td>

                    {showFinanceCost && (
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                          row.valueDelta > 0
                            ? 'text-sky-700'
                            : row.valueDelta < 0
                              ? 'text-rose-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {row.actualQty === null ? '-' : formatRupiah(row.valueDelta)}
                      </td>
                    )}

                    <td className="px-3 py-2.5">
                      <input
                        type="text"
                        value={row.reason}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((l) =>
                              l.rowKey === row.rowKey ? { ...l, reason: e.target.value } : l
                            )
                          )
                        }
                        placeholder="Keterangan selisih..."
                        className="h-8 w-44 rounded border border-slate-200 px-2 text-[11px]"
                      />
                    </td>

                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) => prev.filter((l) => l.rowKey !== row.rowKey))
                        }
                        className="inline-flex h-8 items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Hapus</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Ringkasan & Tombol Aksi Form */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span>
              Diperiksa: <strong className="font-mono text-slate-900">{draftSummary.checked}</strong>
            </span>
            <span>
              Belum Diperiksa: <strong className="font-mono text-slate-600">{draftSummary.unchecked}</strong>
            </span>
            <span>
              Sesuai: <strong className="font-mono text-emerald-700">{draftSummary.matched}</strong>
            </span>
            <span>
              Lebih/Minus:{' '}
              <strong className="font-mono text-rose-700">
                +{draftSummary.surplus} / -{draftSummary.shortage}
              </strong>
            </span>
            {showFinanceCost && (
              <span>
                Dampak Netto HPP:{' '}
                <strong className="font-mono text-slate-900">{formatRupiah(draftSummary.netVal)}</strong>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting || draftLines.length === 0 || draftSummary.hasNegative}
              onClick={handleSaveDraft}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <ClipboardCheck className="h-4 w-4 text-[#0B5B43]" aria-hidden="true" />
              <span>{editingRecord ? 'Simpan Perubahan Draft' : 'Simpan Draft Opname'}</span>
            </button>

            {canProcess && (
              <button
                type="submit"
                disabled={
                  submitting ||
                  draftLines.length === 0 ||
                  draftSummary.hasNegative ||
                  draftConflicts.length > 0
                }
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Memproses...' : 'Proses Penyesuaian Stok & GL'}</span>
              </button>
            )}
          </div>
        </div>
      </form>

      {/* Riwayat Dokumen Stok Opname */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Dokumen Stok Opname ({filteredHistory.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Alur status: Draft → Menunggu Persetujuan → Disetujui / Ditolak → Diproses (atau Dibatalkan dengan rollback stok &amp; jurnal GL).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleExport('csv')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('xlsx')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-100 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export Excel</span>
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 text-xs">
            <div className="relative lg:col-span-2">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Cari No. Opname, SKU, Barang, Pelaksana..."
                className="h-9 w-full rounded-lg border border-slate-200 pl-8 pr-3 text-xs"
              />
            </div>

            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value as 'ALL' | StockLocation)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
            >
              <option value="ALL">Semua Lokasi</option>
              <option value="TOKO">TOKO</option>
              <option value="GUDANG">GUDANG</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | StockAdjustmentStatus)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
            >
              <option value="ALL">Semua Status</option>
              <option value="DIPROSES">Diproses</option>
              <option value="MENUNGGU_PERSETUJUAN">Menunggu Persetujuan</option>
              <option value="DISETUJUI">Disetujui</option>
              <option value="DITOLAK">Ditolak</option>
              <option value="DRAFT">Draft</option>
              <option value="DIBATALKAN">Dibatalkan</option>
            </select>

            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="Tanggal Mulai"
              className="h-9 rounded-lg border border-slate-200 px-3 font-mono text-xs"
            />

            <div className="flex items-center gap-2">
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                aria-label="Tanggal Akhir"
                className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
              />
              {(historySearch ||
                locationFilter !== 'ALL' ||
                statusFilter !== 'ALL' ||
                startDate ||
                endDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistorySearch('');
                    setLocationFilter('ALL');
                    setStatusFilter('ALL');
                    setStartDate('');
                    setEndDate('');
                  }}
                  className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">No. Opname &amp; Lokasi</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Selisih Unit</th>
                {showFinanceCost && (
                  <th className="px-4 py-3 font-semibold text-right">Dampak HPP</th>
                )}
                <th className="px-4 py-3 font-semibold">Ringkasan SKU</th>
                <th className="px-4 py-3 font-semibold">Pelaksana</th>
                <th className="px-4 py-3 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedHistory.items.length === 0 ? (
                <tr>
                  <td colSpan={showFinanceCost ? 7 : 6} className="px-4 py-10 text-center text-slate-500">
                    Tidak ada dokumen Stok Opname yang sesuai filter.
                  </td>
                </tr>
              ) : (
                paginatedHistory.items.map((adj) => {
                  const st = resolveStockAdjustmentStatus(adj);
                  const rowConflicts =
                    st === 'DIPROSES' || st === 'DIBATALKAN'
                      ? []
                      : detectOpnameStaleStockConflicts({
                          location: adj.location,
                          items: adj.items,
                          products,
                        });
                  const checkedItems = adj.items.filter(
                    (it) => it.actualQty !== null && it.actualQty !== undefined
                  ).length;

                  return (
                    <tr key={adj.id} className={st === 'DIBATALKAN' ? 'bg-slate-50/70 opacity-80' : ''}>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-900">
                          {adj.adjustmentNumber}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {adj.adjustmentDate} · {formatJakartaDateTime(adj.createdAt)}
                        </div>
                        <span className="mt-1 inline-block rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {adj.location}
                        </span>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <OpnameDocStatusBadge status={st} />
                        {rowConflicts.length > 0 && (
                          <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800">
                            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                            <span>Stok berubah ({rowConflicts.length})</span>
                          </div>
                        )}
                        {st === 'DITOLAK' && adj.rejectedReason && (
                          <div className="mt-1 max-w-[180px] text-[10px] text-rose-700">
                            Alasan: {adj.rejectedReason}
                          </div>
                        )}
                        {st === 'DIBATALKAN' && adj.cancelReason && (
                          <div className="mt-1 max-w-[180px] text-[10px] text-slate-600">
                            Batal: {adj.cancelReason}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right font-mono tabular-nums align-top whitespace-nowrap">
                        <div className="font-bold text-sky-700">
                          +{formatNumberId(adj.totalPlusQty)}
                        </div>
                        <div className="font-bold text-rose-700">
                          -{formatNumberId(adj.totalMinusQty)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {checkedItems}/{adj.items.length} SKU diperiksa
                        </div>
                      </td>

                      {showFinanceCost && (
                        <td
                          className={`px-4 py-3 text-right font-mono font-bold tabular-nums align-top whitespace-nowrap ${
                            adj.netValueDelta > 0
                              ? 'text-sky-700'
                              : adj.netValueDelta < 0
                                ? 'text-rose-700'
                                : 'text-slate-600'
                          }`}
                        >
                          {formatRupiah(adj.netValueDelta)}
                        </td>
                      )}

                      <td className="px-4 py-3 align-top max-w-sm">
                        <div className="space-y-1">
                          {adj.items.slice(0, 3).map((it) => (
                            <div key={it.id} className="text-[11px] text-slate-700">
                              <span className="font-mono font-semibold">{it.sku}</span> · {it.itemName}{' '}
                              <span className="font-mono text-slate-600">
                                ({it.systemQty} →{' '}
                                {it.actualQty === null || it.actualQty === undefined
                                  ? 'Belum Diperiksa'
                                  : it.actualQty}
                                )
                              </span>
                            </div>
                          ))}
                          {adj.items.length > 3 && (
                            <div className="text-[10px] font-semibold text-slate-500">
                              +{adj.items.length - 3} barang lainnya...
                            </div>
                          )}
                          {adj.notes && (
                            <div className="text-[11px] italic text-slate-500">
                              Catatan: {adj.notes}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-medium text-slate-800">{adj.createdBy}</div>
                        {adj.createdByRole && (
                          <div className="text-[10px] text-slate-500">{adj.createdByRole}</div>
                        )}
                        {adj.approvedBy && (
                          <div className="text-[10px] text-emerald-700">
                            Acc: {adj.approvedBy}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        {rejectTargetId === adj.id ? (
                          <div className="flex flex-col items-end gap-1.5">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Alasan penolakan (wajib)..."
                              className="h-8 w-52 rounded border border-rose-300 px-2 text-[11px]"
                            />
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={submitting || !rejectReason.trim()}
                                onClick={() => handleRejectRow(adj.id)}
                                className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                              >
                                Konfirmasi Tolak
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectTargetId(null);
                                  setRejectReason('');
                                }}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600"
                              >
                                Batal
                              </button>
                            </div>
                          </div>
                        ) : cancelTargetId === adj.id ? (
                          <div className="flex flex-col items-end gap-1.5">
                            <input
                              type="text"
                              value={cancelReason}
                              onChange={(e) => setCancelReason(e.target.value)}
                              placeholder="Alasan pembatalan (opsional)"
                              className="h-8 w-52 rounded border border-rose-300 px-2 text-[11px]"
                            />
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleConfirmCancel(adj.id)}
                                className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                              >
                                Ya, Batalkan
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelTargetId(null);
                                  setCancelReason('');
                                }}
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600"
                              >
                                Tutup
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDetailRecord(adj)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              <span>Detail</span>
                            </button>

                            {rowConflicts.length > 0 && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleResyncRow(adj.id)}
                                className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                              >
                                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                <span>Sinkron Stok</span>
                              </button>
                            )}

                            {(st === 'DRAFT' || st === 'DITOLAK') && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleSubmitApprovalRow(adj.id)}
                                className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                              >
                                <Send className="h-3 w-3" aria-hidden="true" />
                                <span>Ajukan</span>
                              </button>
                            )}

                            {st === 'MENUNGGU_PERSETUJUAN' && canApprove && (
                              <>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => handleApproveRow(adj.id)}
                                  className="inline-flex items-center gap-1 rounded bg-sky-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-sky-800"
                                >
                                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                  <span>Setujui</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectTargetId(adj.id);
                                    setRejectReason('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  <XCircle className="h-3 w-3" aria-hidden="true" />
                                  <span>Tolak</span>
                                </button>
                              </>
                            )}

                            {(st === 'DRAFT' || st === 'DISETUJUI') && canProcess && (
                              <button
                                type="button"
                                disabled={submitting || rowConflicts.length > 0}
                                onClick={() => handleProcessRow(adj.id)}
                                className="inline-flex items-center gap-1 rounded bg-[#0B5B43] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#084432] disabled:opacity-40"
                              >
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                <span>Proses</span>
                              </button>
                            )}

                            {st !== 'DIPROSES' && st !== 'DIBATALKAN' && (
                              <button
                                type="button"
                                onClick={() => handleStartEdit(adj)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                                <span>Edit</span>
                              </button>
                            )}

                            {st !== 'DIBATALKAN' && (st !== 'DIPROSES' || canCancelProcessed) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelTargetId(adj.id);
                                  setCancelReason('');
                                }}
                                className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>Batalkan</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {paginatedHistory.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span>
              Halaman {paginatedHistory.page} dari {paginatedHistory.totalPages} ({paginatedHistory.totalItems} dokumen)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={paginatedHistory.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
              >
                Sebelumnya
              </button>
              <button
                type="button"
                disabled={paginatedHistory.page >= paginatedHistory.totalPages}
                onClick={() => setPage((p) => Math.min(paginatedHistory.totalPages, p + 1))}
                className="rounded border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Modal Detail Audit Opname */}
      {detailRecord && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold text-slate-900 font-mono">
                    {detailRecord.adjustmentNumber}
                  </h3>
                  <OpnameDocStatusBadge status={resolveStockAdjustmentStatus(detailRecord)} />
                  <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-700">
                    {detailRecord.location}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Tanggal: {detailRecord.adjustmentDate} · Dibuat oleh {detailRecord.createdBy} ({formatJakartaDateTime(detailRecord.createdAt)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailRecord(null)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                aria-label="Tutup detail"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <div className="text-slate-500">Pengajuan</div>
                <div className="font-semibold text-slate-800">
                  {detailRecord.submittedBy
                    ? `${detailRecord.submittedBy} (${formatJakartaDateTime(detailRecord.submittedAt ?? '')})`
                    : '-'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Review Persetujuan</div>
                <div className="font-semibold text-slate-800">
                  {detailRecord.approvedBy
                    ? `Disetujui ${detailRecord.approvedBy}`
                    : detailRecord.rejectedBy
                      ? `Ditolak ${detailRecord.rejectedBy}: ${detailRecord.rejectedReason || '-'}`
                      : '-'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Diproses ke Stok &amp; GL</div>
                <div className="font-semibold text-slate-800">
                  {detailRecord.processedBy
                    ? `${detailRecord.processedBy} (${formatJakartaDateTime(detailRecord.processedAt ?? '')})`
                    : resolveStockAdjustmentStatus(detailRecord) === 'DIPROSES'
                      ? detailRecord.createdBy
                      : '-'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Pembatalan</div>
                <div className="font-semibold text-rose-700">
                  {detailRecord.cancelledBy
                    ? `${detailRecord.cancelledBy} (${detailRecord.cancelReason || '-'})`
                    : '-'}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">SKU &amp; Barang</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Stok Sistem</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Stok Fisik</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Selisih</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    {showFinanceCost && (
                      <th className="px-3 py-2.5 font-semibold text-right">Dampak HPP</th>
                    )}
                    <th className="px-3 py-2.5 font-semibold">Alasan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detailRecord.items.map((it) => {
                    const itemStatus =
                      it.statusCheck ?? resolveOpnameItemStatusCheck(it.systemQty, it.actualQty);
                    return (
                      <tr key={it.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">{it.itemName}</div>
                          <div className="font-mono text-[11px] text-slate-500">{it.sku}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                          {formatNumberId(it.systemQty)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">
                          {it.actualQty === null || it.actualQty === undefined
                            ? 'Belum Diperiksa'
                            : formatNumberId(it.actualQty)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${
                            it.actualQty === null || it.actualQty === undefined
                              ? 'text-slate-400'
                              : it.diffQty > 0
                                ? 'text-sky-700'
                                : it.diffQty < 0
                                  ? 'text-rose-700'
                                  : 'text-emerald-700'
                          }`}
                        >
                          {it.actualQty === null || it.actualQty === undefined
                            ? '-'
                            : it.diffQty > 0
                              ? `+${formatNumberId(it.diffQty)}`
                              : formatNumberId(it.diffQty)}
                        </td>
                        <td className="px-3 py-2.5">
                          <OpnameItemCheckBadge status={itemStatus} />
                        </td>
                        {showFinanceCost && (
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                            {it.actualQty === null || it.actualQty === undefined
                              ? '-'
                              : formatRupiah(it.valueDelta)}
                          </td>
                        )}
                        <td className="px-3 py-2.5 text-slate-600">{it.reason || '-'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
