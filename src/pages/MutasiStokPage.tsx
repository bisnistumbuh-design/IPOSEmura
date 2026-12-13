import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { StockTransferRecord, StockTransferStatus } from '../types/emura';
import { formatJakartaDateTime, formatNumberId } from '../utils/formatters';
import { paginateList } from '../utils/posCalculator';
import { aggregateStockTransferItems, resolveProductStocks } from '../utils/purchaseAndAccounting';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from '../utils/reportExporter';
import {
  computeMutasiKpiSummary,
  filterAndSortPhysicalProductsForMutasi,
  resolveStockTransferStatus,
} from '../utils/stockWorkflow';

interface TransferDraftRow {
  rowKey: string;
  productId: string;
  qty: string;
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
  return `mts-row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function StatusBadge({ status }: { status: StockTransferStatus }) {
  if (status === 'DIPROSES') {
    return (
      <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 whitespace-nowrap">
        DIPROSES
      </span>
    );
  }
  if (status === 'DRAFT') {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">
        DRAFT
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800 whitespace-nowrap">
      DIBATALKAN
    </span>
  );
}

export function MutasiStokPage() {
  const { user } = useAuth();
  const {
    products,
    stockTransfers,
    canAccessModule,
    saveStockTransferDraft,
    processStockTransfer,
    updateStockTransfer,
    cancelStockTransfer,
  } = useEmuraData();

  const [searchParams] = useSearchParams();

  // Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [transferDate, setTransferDate] = useState(() => getTodayJakartaYmd());
  const [notes, setNotes] = useState('');
  const [draftLines, setDraftLines] = useState<TransferDraftRow[]>([]);
  const [productQuery, setProductQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  // Action & modal state
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [detailRecord, setDetailRecord] = useState<StockTransferRecord | null>(null);
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // History filter & pagination state
  const [historySearch, setHistorySearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | StockTransferStatus>('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 12;

  const editingRecord = useMemo(
    () => (editingId ? stockTransfers.find((t) => t.id === editingId) ?? null : null),
    [editingId, stockTransfers]
  );

  const editingOldQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!editingRecord || resolveStockTransferStatus(editingRecord) !== 'DIPROSES') return map;
    for (const it of editingRecord.items) {
      map.set(it.productId, (map.get(it.productId) ?? 0) + it.qty);
    }
    return map;
  }, [editingRecord]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const searchResults = useMemo(
    () => filterAndSortPhysicalProductsForMutasi(products, productQuery).slice(0, 30),
    [products, productQuery]
  );

  const kpi = useMemo(
    () => computeMutasiKpiSummary(stockTransfers, products),
    [stockTransfers, products]
  );

  // Preselect SKU/productId from URL query parameter if navigated from Master/POS
  useEffect(() => {
    const reqProdId = searchParams.get('productId');
    const reqSku = searchParams.get('sku')?.trim().toUpperCase();
    if (!reqProdId && !reqSku) return;
    const match =
      products.find((p) => p.productType === 'FISIK' && p.id === reqProdId) ??
      products.find((p) => p.productType === 'FISIK' && p.sku.toUpperCase() === reqSku);
    if (match && resolveProductStocks(match).stockGudang > 0) {
      setDraftLines((prev) =>
        prev.some((l) => l.productId === match.id)
          ? prev
          : [{ rowKey: makeRowKey(), productId: match.id, qty: '1' }, ...prev]
      );
    }
  }, [searchParams, products]);

  const parsedSubmitItems = useMemo(
    () =>
      draftLines.map((l) => ({
        productId: l.productId,
        qty: Math.round((Number(l.qty) || 0) * 1000) / 1000,
      })),
    [draftLines]
  );

  const formValidation = useMemo(() => {
    if (draftLines.length === 0) {
      return { ok: false as const, message: 'Tambahkan minimal 1 barang fisik dari pencarian di atas.' };
    }
    if (editingRecord && resolveStockTransferStatus(editingRecord) === 'DIPROSES') {
      const seen = new Set<string>();
      for (const row of parsedSubmitItems) {
        if (row.qty <= 0) {
          const prod = productMap.get(row.productId);
          return {
            ok: false as const,
            message: `Qty mutasi ${prod?.name ?? 'barang'} harus lebih dari 0.`,
          };
        }
        if (seen.has(row.productId)) {
          return { ok: false as const, message: 'Terdapat duplikasi SKU pada daftar mutasi.' };
        }
        seen.add(row.productId);
        const prod = productMap.get(row.productId);
        if (!prod) continue;
        const { stockGudang, stockToko } = resolveProductStocks(prod);
        const oldQ = editingOldQtyMap.get(row.productId) ?? 0;
        if (stockGudang + oldQ - row.qty < -0.0005) {
          return {
            ok: false as const,
            message: `Stok Gudang ${prod.name} tidak mencukupi (tersedia maksimal ${stockGudang + oldQ} ${prod.unitName}).`,
          };
        }
        if (stockToko - oldQ + row.qty < -0.0005) {
          return {
            ok: false as const,
            message: `Stok Toko ${prod.name} tersisa ${stockToko}; tidak bisa menurunkan mutasi dari ${oldQ} ke ${row.qty}.`,
          };
        }
      }
      return { ok: true as const, totalQty: parsedSubmitItems.reduce((s, i) => s + i.qty, 0) };
    }

    const res = aggregateStockTransferItems(parsedSubmitItems, products);
    if (!res.ok) return { ok: false as const, message: res.message };
    return { ok: true as const, totalQty: res.totalQty };
  }, [draftLines.length, editingRecord, parsedSubmitItems, productMap, editingOldQtyMap, products]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return stockTransfers.filter((tr) => {
      const st = resolveStockTransferStatus(tr);
      if (statusFilter !== 'ALL' && st !== statusFilter) return false;
      if (startDate && tr.transferDate < startDate) return false;
      if (endDate && tr.transferDate > endDate) return false;
      if (!q) return true;
      if (
        tr.transferNumber.toLowerCase().includes(q) ||
        tr.transferDate.toLowerCase().includes(q) ||
        tr.createdBy.toLowerCase().includes(q) ||
        (tr.createdByUsername ?? '').toLowerCase().includes(q) ||
        tr.notes.toLowerCase().includes(q)
      ) {
        return true;
      }
      return tr.items.some(
        (it) => it.sku.toLowerCase().includes(q) || it.itemName.toLowerCase().includes(q)
      );
    });
  }, [stockTransfers, statusFilter, startDate, endDate, historySearch]);

  const paginatedHistory = useMemo(
    () => paginateList(filteredHistory, page, pageSize),
    [filteredHistory, page]
  );

  useEffect(() => {
    setPage(1);
  }, [historySearch, statusFilter, startDate, endDate]);

  if (!user || !canAccessModule('mutasi') || user.role === 'KASIR' || user.role === 'KEUANGAN') {
    return (
      <AccessDeniedView
        moduleName="Mutasi Stok (Gudang → Toko)"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, ADMIN, GUDANG"
      />
    );
  }

  const handleSelectProduct = (productId: string) => {
    const prod = productMap.get(productId);
    if (!prod) return;
    const { stockGudang } = resolveProductStocks(prod);
    const oldHeadroom = editingOldQtyMap.get(productId) ?? 0;
    if (stockGudang + oldHeadroom <= 0) {
      setFeedback({
        ok: false,
        text: `Stok Gudang ${prod.name} (${prod.sku}) sedang kosong (0 ${prod.unitName}) dan tidak dapat dimutasikan ke Toko.`,
      });
      return;
    }
    setFeedback(null);
    setDraftLines((prev) => {
      if (prev.some((r) => r.productId === productId)) {
        setFeedback({
          ok: false,
          text: `Barang ${prod.name} (${prod.sku}) sudah ada di daftar mutasi. Ubah Qty langsung pada baris yang tersedia.`,
        });
        return prev;
      }
      return [...prev, { rowKey: makeRowKey(), productId, qty: '1' }];
    });
    setProductQuery('');
    setDropdownOpen(false);
  };

  const handleResetForm = () => {
    setEditingId(null);
    setTransferDate(getTodayJakartaYmd());
    setNotes('');
    setDraftLines([]);
    setProductQuery('');
    setDropdownOpen(false);
  };

  const handleStartEdit = (tr: StockTransferRecord) => {
    const st = resolveStockTransferStatus(tr);
    if (st === 'DIBATALKAN') return;
    setFeedback(null);
    setCancelTargetId(null);
    setEditingId(tr.id);
    setTransferDate(tr.transferDate);
    setNotes(tr.notes ?? '');
    setDraftLines(
      tr.items.map((it) => ({
        rowKey: makeRowKey(),
        productId: it.productId,
        qty: String(it.qty),
      }))
    );
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSaveDraft = async () => {
    setFeedback(null);
    if (!formValidation.ok) {
      setFeedback({ ok: false, text: formValidation.message });
      return;
    }
    setSubmitting(true);
    const res =
      editingRecord && resolveStockTransferStatus(editingRecord) === 'DIPROSES'
        ? await updateStockTransfer(editingRecord.id, {
            transferDate,
            notes,
            items: parsedSubmitItems,
          })
        : await saveStockTransferDraft({
            transferId: editingRecord?.id ?? null,
            transferDate,
            notes,
            items: parsedSubmitItems,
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
    if (!formValidation.ok) {
      setFeedback({ ok: false, text: formValidation.message });
      return;
    }
    setSubmitting(true);
    const res =
      editingRecord && resolveStockTransferStatus(editingRecord) === 'DIPROSES'
        ? await updateStockTransfer(editingRecord.id, {
            transferDate,
            notes,
            items: parsedSubmitItems,
          })
        : await processStockTransfer({
            transferId: editingRecord?.id ?? null,
            transferDate,
            notes,
            items: parsedSubmitItems,
          });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      handleResetForm();
    }
  };

  const handleProcessDraftRow = async (tr: StockTransferRecord) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await processStockTransfer({ transferId: tr.id });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleConfirmCancel = async (transferId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await cancelStockTransfer(transferId, cancelReason);
    setSubmitting(false);
    setCancelTargetId(null);
    setCancelReason('');
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok && editingId === transferId) {
      handleResetForm();
    }
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    const headers = [
      'No. Mutasi',
      'Tanggal Mutasi',
      'Status',
      'Asal',
      'Tujuan',
      'Total Unit',
      'Rincian SKU & Pergerakan Stok',
      'Pelaksana',
      'Diproses Oleh',
      'Catatan',
    ];
    const rows: SpreadsheetCell[][] = filteredHistory.map((tr) => {
      const st = resolveStockTransferStatus(tr);
      const totalQty =
        typeof tr.totalQty === 'number' && tr.totalQty > 0
          ? tr.totalQty
          : tr.items.reduce((s, it) => s + it.qty, 0);
      const detail = tr.items
        .map((it) => {
          const snap =
            st === 'DIPROSES' &&
            typeof it.beforeGudang === 'number' &&
            typeof it.afterGudang === 'number' &&
            typeof it.beforeToko === 'number' &&
            typeof it.afterToko === 'number'
              ? ` [Gudang ${it.beforeGudang}→${it.afterGudang}, Toko ${it.beforeToko}→${it.afterToko}]`
              : '';
          return `${it.sku} ${it.itemName} (${it.qty} unit)${snap}`;
        })
        .join('; ');
      return [
        tr.transferNumber,
        tr.transferDate,
        st,
        'GUDANG',
        'TOKO',
        totalQty,
        detail,
        tr.createdBy,
        tr.processedBy || '-',
        tr.notes || '-',
      ];
    });
    const base = `emura_mutasi_stok_gudang_ke_toko_${getTodayJakartaYmd()}`;
    if (format === 'csv') {
      downloadCsvFile(`${base}.csv`, headers, rows);
    } else {
      downloadXlsxFile(`${base}.xlsx`, [{ name: 'Mutasi Stok', headers, rows }]);
    }
    setFeedback({
      ok: true,
      text: `Ekspor ${format.toUpperCase()} Mutasi Stok berhasil diunduh (${filteredHistory.length} dokumen).`,
    });
  };

  const isEditingProcessed =
    editingRecord !== null && resolveStockTransferStatus(editingRecord) === 'DIPROSES';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Mutasi Stok (Gudang → Toko)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Pindahkan stok barang fisik dari <strong>Gudang</strong> ke <strong>Toko</strong> sebelum dijual di Kasir POS. Arah perpindahan terkunci hanya Gudang → Toko.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 shrink-0">
          <Lock className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
          <span>Arah Tetap: Gudang</span>
          <ArrowRight className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
          <span>Toko</span>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Dokumen Mutasi Diproses</span>
          <div className="mt-2 font-mono text-2xl font-bold text-[#0B5B43] tabular-nums">
            {formatNumberId(kpi.validDocumentCount)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {kpi.draftDocumentCount} draft · {kpi.cancelledDocumentCount} dibatalkan
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Unit Dimutasikan</span>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(kpi.totalMutatedUnits)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Hanya menghitung dokumen berstatus Diproses
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Stok Gudang Saat Ini</span>
          <div className="mt-2 font-mono text-2xl font-bold text-[#F99B17] tabular-nums">
            {formatNumberId(kpi.totalGudangStock)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Akumulasi stok fisik siap mutasi di Gudang
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Unit Diterima di Toko</span>
          <div className="mt-2 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatNumberId(kpi.totalTokoReceivedViaMutasi)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Total stok masuk etalase Toko dari mutasi Gudang
          </span>
        </div>
      </div>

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

      {/* Form Tambah / Edit Mutasi Stok */}
      <form
        onSubmit={handleProcessForm}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingRecord
                ? `Edit Dokumen Mutasi (${editingRecord.transferNumber} · ${resolveStockTransferStatus(editingRecord)})`
                : 'Formulir Mutasi Stok Baru (Gudang → Toko)'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {isEditingProcessed
                ? 'Mengubah mutasi yang sudah diproses akan menyesuaikan selisih stok Gudang & Toko dengan validasi anti-minus.'
                : 'Simpan sebagai Draft terlebih dahulu jika belum siap memindahkan stok, atau klik Proses Mutasi untuk memindahkan stok langsung.'}
            </p>
          </div>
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

        {/* Metadata Baris Atas */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700">No. Dokumen Mutasi</label>
            <input
              type="text"
              readOnly
              value={editingRecord ? editingRecord.transferNumber : 'Otomatis (MTS-YYYYMMDD-XXXX)'}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-700"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700">Asal → Tujuan (Terkunci)</label>
            <div className="mt-1.5 flex h-10 items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800">
              <span>GUDANG</span>
              <ArrowRight className="h-3.5 w-3.5 text-[#0B5B43]" aria-hidden="true" />
              <span className="text-[#0B5B43]">TOKO</span>
            </div>
          </div>

          <div>
            <label htmlFor="mts-date" className="block font-semibold text-slate-700">
              Tanggal Mutasi
            </label>
            <input
              id="mts-date"
              type="date"
              value={transferDate}
              onChange={(e) => setTransferDate(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
            />
          </div>

          <div>
            <label htmlFor="mts-notes" className="block font-semibold text-slate-700">
              Catatan Mutasi (Opsional)
            </label>
            <input
              id="mts-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Misal: Restock etalase kasir pagi"
              className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
            />
          </div>
        </div>

        {/* Pencarian Barang Cepat */}
        <div className="relative">
          <label htmlFor="mts-search-product" className="block text-xs font-semibold text-slate-700">
            Cari &amp; Tambahkan Barang Fisik (Nama Barang, Kode SKU, atau Barcode)
          </label>
          <div className="relative mt-1.5">
            <Search
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="mts-search-product"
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
                  const availableFirst =
                    searchResults.find(
                      (p) =>
                        resolveProductStocks(p).stockGudang + (editingOldQtyMap.get(p.id) ?? 0) > 0
                    ) ?? searchResults[0];
                  handleSelectProduct(availableFirst.id);
                } else if (e.key === 'Escape') {
                  setDropdownOpen(false);
                }
              }}
              placeholder="Ketik nama barang, SKU, atau scan barcode (misal: telkomsel, VCR-001)..."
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
                <span>Menampilkan {searchResults.length} barang fisik yang cocok</span>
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
                    const headroom = stockGudang + (editingOldQtyMap.get(p.id) ?? 0);
                    const isOut = headroom <= 0;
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
                            <span>· Satuan {p.unitName}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right font-mono text-[11px] tabular-nums">
                            <div className={isOut ? 'font-bold text-rose-600' : 'font-bold text-[#0B5B43]'}>
                              Gudang: {formatNumberId(stockGudang)}
                            </div>
                            <div className="text-slate-500">Toko: {formatNumberId(stockToko)}</div>
                          </div>

                          <button
                            type="button"
                            disabled={isOut || alreadyAdded}
                            onClick={() => handleSelectProduct(p.id)}
                            className={`inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap ${
                              isOut
                                ? 'border border-rose-200 bg-rose-50 text-rose-600 cursor-not-allowed'
                                : alreadyAdded
                                  ? 'border border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                  : 'bg-[#0B5B43] text-white hover:bg-[#084432]'
                            }`}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {isOut ? 'Stok Kosong' : alreadyAdded ? 'Sudah Dipilih' : 'Pilih'}
                            </span>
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

        {/* Tabel Item Mutasi */}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Barang Fisik &amp; SKU</th>
                <th className="px-3 py-2.5 font-semibold text-right">Stok Gudang</th>
                <th className="px-3 py-2.5 font-semibold text-right">Stok Toko</th>
                <th className="px-3 py-2.5 font-semibold w-32 text-right">Qty Mutasi</th>
                <th className="px-3 py-2.5 font-semibold text-right">Estimasi Gudang</th>
                <th className="px-3 py-2.5 font-semibold text-right">Estimasi Toko</th>
                <th className="px-3 py-2.5 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draftLines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Belum ada barang dipilih. Gunakan kolom pencarian di atas untuk memilih barang dari Gudang.
                  </td>
                </tr>
              ) : (
                draftLines.map((row) => {
                  const prod = productMap.get(row.productId);
                  const { stockGudang, stockToko } = prod
                    ? resolveProductStocks(prod)
                    : { stockGudang: 0, stockToko: 0 };
                  const oldQ = editingOldQtyMap.get(row.productId) ?? 0;
                  const qtyNum = Math.max(0, Number(row.qty) || 0);
                  const estGudang = isEditingProcessed
                    ? Math.round((stockGudang + oldQ - qtyNum) * 1000) / 1000
                    : Math.round((stockGudang - qtyNum) * 1000) / 1000;
                  const estToko = isEditingProcessed
                    ? Math.round((stockToko - oldQ + qtyNum) * 1000) / 1000
                    : Math.round((stockToko + qtyNum) * 1000) / 1000;
                  const invalidStock = estGudang < -0.0005 || estToko < -0.0005 || qtyNum <= 0;

                  return (
                    <tr key={row.rowKey} className={invalidStock ? 'bg-rose-50/50' : ''}>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900">{prod?.name ?? '-'}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {prod?.sku ?? '-'} · {prod?.unitName ?? 'PCS'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {formatNumberId(stockGudang)}
                        {isEditingProcessed && oldQ > 0 && (
                          <div className="text-[10px] text-slate-400">
                            (Awal doc: {formatNumberId(oldQ)})
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {formatNumberId(stockToko)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <input
                          type="number"
                          min={0.001}
                          step="any"
                          value={row.qty}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((l) =>
                                l.rowKey === row.rowKey ? { ...l, qty: e.target.value } : l
                              )
                            )
                          }
                          className={`h-8 w-24 rounded border px-2 text-right font-mono text-xs tabular-nums ${
                            invalidStock ? 'border-rose-400 bg-white text-rose-700' : 'border-slate-300'
                          }`}
                        />
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                          estGudang < 0 ? 'text-rose-700' : 'text-slate-700'
                        }`}
                      >
                        {formatNumberId(estGudang)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${
                          estToko < 0 ? 'text-rose-700' : 'text-[#0B5B43]'
                        }`}
                      >
                        {formatNumberId(estToko)}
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
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {!formValidation.ok && draftLines.length > 0 && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {formValidation.message}
          </div>
        )}

        {/* Tombol Simpan Draft & Proses */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-xs text-slate-600">
            Total Item: <strong className="font-mono">{draftLines.length} SKU</strong> · Total Unit:{' '}
            <strong className="font-mono text-[#0B5B43]">
              {formatNumberId(formValidation.ok ? formValidation.totalQty : 0)}
            </strong>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isEditingProcessed && (
              <button
                type="button"
                disabled={submitting || !formValidation.ok}
                onClick={handleSaveDraft}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <span>{editingRecord ? 'Simpan Perubahan Draft' : 'Simpan Draft'}</span>
              </button>
            )}

            <button
              type="submit"
              disabled={submitting || !formValidation.ok}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>
                {submitting
                  ? 'Memproses...'
                  : isEditingProcessed
                    ? 'Simpan Revisi Mutasi'
                    : 'Proses Mutasi (Gudang → Toko)'}
              </span>
            </button>
          </div>
        </div>
      </form>

      {/* Riwayat Mutasi Stok */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Dokumen Mutasi Stok ({filteredHistory.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Audit lengkap dokumen Draft, Diproses, dan Dibatalkan. Pembatalan otomatis mengembalikan stok Toko ke Gudang jika belum terjual.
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

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
            <div className="relative lg:col-span-2">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Cari No. Mutasi, SKU, Nama Barang, Catatan, Pelaksana..."
                className="h-9 w-full rounded-lg border border-slate-200 pl-8 pr-3 text-xs"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | StockTransferStatus)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
            >
              <option value="ALL">Semua Status</option>
              <option value="DIPROSES">Diproses</option>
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
              {(historySearch || statusFilter !== 'ALL' || startDate || endDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistorySearch('');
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
                <th className="px-4 py-3 font-semibold">No. Mutasi &amp; Tanggal</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Total Unit</th>
                <th className="px-4 py-3 font-semibold">Rincian Barang</th>
                <th className="px-4 py-3 font-semibold">Pelaksana</th>
                <th className="px-4 py-3 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedHistory.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    Tidak ada dokumen mutasi stok yang sesuai filter.
                  </td>
                </tr>
              ) : (
                paginatedHistory.items.map((tr) => {
                  const st = resolveStockTransferStatus(tr);
                  const totalQty =
                    typeof tr.totalQty === 'number' && tr.totalQty > 0
                      ? tr.totalQty
                      : tr.items.reduce((s, it) => s + it.qty, 0);

                  return (
                    <tr key={tr.id} className={st === 'DIBATALKAN' ? 'bg-slate-50/70 opacity-80' : ''}>
                      <td className="px-4 py-3 whitespace-nowrap align-top">
                        <div className="font-mono font-bold text-slate-900">{tr.transferNumber}</div>
                        <div className="text-[11px] text-slate-500">
                          {tr.transferDate} · {formatJakartaDateTime(tr.createdAt)}
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-[#0B5B43]">
                          Gudang → Toko
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <StatusBadge status={st} />
                        {st === 'DIBATALKAN' && tr.cancelReason && (
                          <div className="mt-1 max-w-[160px] text-[10px] text-rose-700">
                            Alasan: {tr.cancelReason}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums align-top">
                        {formatNumberId(totalQty)}
                        <div className="text-[10px] font-normal text-slate-500">
                          {tr.items.length} SKU
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top max-w-sm">
                        <div className="space-y-1">
                          {tr.items.slice(0, 3).map((it) => (
                            <div key={it.id} className="text-[11px] text-slate-700">
                              <span className="font-mono font-semibold">{it.sku}</span> · {it.itemName}{' '}
                              <span className="font-mono font-bold text-[#0B5B43]">
                                ({formatNumberId(it.qty)})
                              </span>
                            </div>
                          ))}
                          {tr.items.length > 3 && (
                            <div className="text-[10px] font-semibold text-slate-500">
                              +{tr.items.length - 3} barang lainnya...
                            </div>
                          )}
                          {tr.notes && (
                            <div className="text-[11px] italic text-slate-500">
                              Catatan: {tr.notes}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-medium text-slate-800">{tr.createdBy}</div>
                        {tr.createdByRole && (
                          <div className="text-[10px] text-slate-500">{tr.createdByRole}</div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        {cancelTargetId === tr.id ? (
                          <div className="flex flex-col items-end gap-1.5">
                            <input
                              type="text"
                              value={cancelReason}
                              onChange={(e) => setCancelReason(e.target.value)}
                              placeholder="Alasan pembatalan (opsional)"
                              className="h-8 w-48 rounded border border-rose-300 px-2 text-[11px]"
                            />
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleConfirmCancel(tr.id)}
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
                              onClick={() => setDetailRecord(tr)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              <span>Detail</span>
                            </button>

                            {st === 'DRAFT' && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleProcessDraftRow(tr)}
                                className="inline-flex items-center gap-1 rounded bg-[#0B5B43] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#084432]"
                              >
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                <span>Proses</span>
                              </button>
                            )}

                            {st !== 'DIBATALKAN' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(tr)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  <Pencil className="h-3 w-3" aria-hidden="true" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCancelTargetId(tr.id);
                                    setCancelReason('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                  <span>Batalkan</span>
                                </button>
                              </>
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

      {/* Modal Detail Audit Mutasi */}
      {detailRecord && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold text-slate-900 font-mono">
                    {detailRecord.transferNumber}
                  </h3>
                  <StatusBadge status={resolveStockTransferStatus(detailRecord)} />
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Tanggal: {detailRecord.transferDate} · Gudang → Toko · Dibuat oleh {detailRecord.createdBy} ({formatJakartaDateTime(detailRecord.createdAt)})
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

            <div className="grid gap-3 sm:grid-cols-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <div className="text-slate-500">Diproses</div>
                <div className="font-semibold text-slate-800">
                  {detailRecord.processedBy
                    ? `${detailRecord.processedBy} (${formatJakartaDateTime(detailRecord.processedAt ?? detailRecord.createdAt)})`
                    : resolveStockTransferStatus(detailRecord) === 'DIPROSES'
                      ? `${detailRecord.createdBy} (${formatJakartaDateTime(detailRecord.createdAt)})`
                      : 'Belum diproses'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Pembaruan Terakhir</div>
                <div className="font-semibold text-slate-800">
                  {detailRecord.updatedBy
                    ? `${detailRecord.updatedBy} (${formatJakartaDateTime(detailRecord.updatedAt ?? '')})`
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
                    <th className="px-3 py-2.5 font-semibold text-right">Qty Mutasi</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Gudang (Sblm → Ssdh)</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Toko (Sblm → Ssdh)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detailRecord.items.map((it) => (
                    <tr key={it.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900">{it.itemName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{it.sku}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums">
                        {formatNumberId(it.qty)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {typeof it.beforeGudang === 'number' && typeof it.afterGudang === 'number'
                          ? `${formatNumberId(it.beforeGudang)} → ${formatNumberId(it.afterGudang)}`
                          : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {typeof it.beforeToko === 'number' && typeof it.afterToko === 'number'
                          ? `${formatNumberId(it.beforeToko)} → ${formatNumberId(it.afterToko)}`
                          : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
