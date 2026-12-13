import type {
  JournalEntryRecord,
  OpnameItemCheckStatus,
  ProductItem,
  StockAdjustmentItemRecord,
  StockAdjustmentRecord,
  StockAdjustmentStatus,
  StockLocation,
  StockTransferItemRecord,
  StockTransferRecord,
  StockTransferStatus,
} from '../types/emura';
import { roundCurrency } from './posCalculator';
import {
  aggregateStockTransferItems,
  buildStockAdjustmentJournalLines,
  resolveProductStocks,
} from './purchaseAndAccounting';

export function resolveStockTransferStatus(
  tr: Pick<StockTransferRecord, 'status'>
): StockTransferStatus {
  return tr.status ?? 'DIPROSES';
}

export function resolveStockAdjustmentStatus(
  adj: Pick<StockAdjustmentRecord, 'status'>
): StockAdjustmentStatus {
  return adj.status ?? 'DIPROSES';
}

export function isProcessedStockTransfer(tr: Pick<StockTransferRecord, 'status'>): boolean {
  return resolveStockTransferStatus(tr) === 'DIPROSES';
}

export function isProcessedStockAdjustment(adj: Pick<StockAdjustmentRecord, 'status'>): boolean {
  return resolveStockAdjustmentStatus(adj) === 'DIPROSES';
}

export function getNextStockTransferNumber(
  existing: Pick<StockTransferRecord, 'transferNumber'>[],
  dateYmd: string
): string {
  const cleanDate = dateYmd.replace(/-/g, '').slice(0, 8) || new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `MTS-${cleanDate}-`;
  let maxSeq = 0;
  for (const row of existing) {
    const no = String(row.transferNumber || '');
    if (no.startsWith(prefix)) {
      const suffix = no.slice(prefix.length);
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isFinite(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function getNextStockAdjustmentNumber(
  existing: Pick<StockAdjustmentRecord, 'adjustmentNumber'>[],
  dateYmd: string
): string {
  const cleanDate = dateYmd.replace(/-/g, '').slice(0, 8) || new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `OPN-${cleanDate}-`;
  let maxSeq = 0;
  for (const row of existing) {
    const no = String(row.adjustmentNumber || '');
    if (no.startsWith(prefix)) {
      const suffix = no.slice(prefix.length);
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isFinite(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function matchProductSearchTokens(
  product: Pick<ProductItem, 'name' | 'sku' | 'barcode'>,
  rawQuery: string
): boolean {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${product.name} ${product.sku} ${product.barcode}`.toLowerCase();
  return tokens.every((tok) => haystack.includes(tok));
}

export function scoreProductMatch(
  product: Pick<ProductItem, 'name' | 'sku' | 'barcode'>,
  rawQuery: string
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;
  const sku = product.sku.toLowerCase();
  const barcode = product.barcode.toLowerCase();
  const name = product.name.toLowerCase();
  if (sku === q || barcode === q) return 100;
  if (sku.startsWith(q) || barcode.startsWith(q)) return 80;
  if (name.startsWith(q)) return 65;
  if (name.includes(q)) return 45;
  return 20;
}

export function filterAndSortPhysicalProductsForMutasi(
  products: ProductItem[],
  query: string
): ProductItem[] {
  const physical = products.filter((p) => p.productType === 'FISIK' && p.isActive);
  const filtered = physical.filter((p) => matchProductSearchTokens(p, query));
  return filtered.sort((a, b) => {
    const scoreDiff = scoreProductMatch(b, query) - scoreProductMatch(a, query);
    if (scoreDiff !== 0) return scoreDiff;
    const stockA = resolveProductStocks(a).stockGudang;
    const stockB = resolveProductStocks(b).stockGudang;
    if ((stockA > 0) !== (stockB > 0)) return stockB > 0 ? 1 : -1;
    return a.name.localeCompare(b.name, 'id');
  });
}

export function filterAndSortPhysicalProductsForOpname(
  products: ProductItem[],
  query: string
): ProductItem[] {
  const physical = products.filter((p) => p.productType === 'FISIK' && p.isActive);
  const filtered = physical.filter((p) => matchProductSearchTokens(p, query));
  return filtered.sort((a, b) => {
    const scoreDiff = scoreProductMatch(b, query) - scoreProductMatch(a, query);
    if (scoreDiff !== 0) return scoreDiff;
    return a.name.localeCompare(b.name, 'id');
  });
}

export interface MutasiKpiSummary {
  validDocumentCount: number;
  draftDocumentCount: number;
  cancelledDocumentCount: number;
  totalMutatedUnits: number;
  totalGudangStock: number;
  totalTokoReceivedViaMutasi: number;
}

export function computeMutasiKpiSummary(
  transfers: StockTransferRecord[],
  products: ProductItem[]
): MutasiKpiSummary {
  let validDocumentCount = 0;
  let draftDocumentCount = 0;
  let cancelledDocumentCount = 0;
  let totalMutatedUnits = 0;
  let totalTokoReceivedViaMutasi = 0;

  for (const tr of transfers) {
    const st = resolveStockTransferStatus(tr);
    const docQty =
      typeof tr.totalQty === 'number' && tr.totalQty > 0
        ? tr.totalQty
        : tr.items.reduce((s, it) => s + Math.max(0, Number(it.qty) || 0), 0);
    if (st === 'DIPROSES') {
      validDocumentCount += 1;
      totalMutatedUnits = Math.round((totalMutatedUnits + docQty) * 1000) / 1000;
      if (tr.toLocation === 'TOKO') {
        totalTokoReceivedViaMutasi = Math.round((totalTokoReceivedViaMutasi + docQty) * 1000) / 1000;
      }
    } else if (st === 'DRAFT') {
      draftDocumentCount += 1;
    } else if (st === 'DIBATALKAN') {
      cancelledDocumentCount += 1;
    }
  }

  const totalGudangStock = Math.round(
    products
      .filter((p) => p.productType === 'FISIK')
      .reduce((sum, p) => sum + resolveProductStocks(p).stockGudang, 0) * 1000
  ) / 1000;

  return {
    validDocumentCount,
    draftDocumentCount,
    cancelledDocumentCount,
    totalMutatedUnits,
    totalGudangStock,
    totalTokoReceivedViaMutasi,
  };
}

export function resolveOpnameItemStatusCheck(
  systemQty: number,
  actualQty: number | null | undefined
): OpnameItemCheckStatus {
  if (actualQty === null || actualQty === undefined || !Number.isFinite(actualQty)) {
    return 'BELUM_DIPERIKSA';
  }
  const diff = Math.round((actualQty - systemQty) * 1000) / 1000;
  if (Math.abs(diff) < 0.0005) return 'SESUAI';
  return diff > 0 ? 'KELEBIHAN' : 'KEKURANGAN';
}

export interface OpnameDraftItemInput {
  productId: string;
  actualQty: number | null;
  reason?: string;
  expectedSystemQty?: number;
}

export interface StaleStockConflictItem {
  productId: string;
  sku: string;
  itemName: string;
  snapshotSystemQty: number;
  liveSystemQty: number;
}

export function detectOpnameStaleStockConflicts(params: {
  location: StockLocation;
  items: Array<{ productId: string; systemQty: number; actualQty: number | null }>;
  products: ProductItem[];
}): StaleStockConflictItem[] {
  const prodById = new Map(params.products.map((p) => [p.id, p]));
  const conflicts: StaleStockConflictItem[] = [];
  for (const item of params.items) {
    if (item.actualQty === null || item.actualQty === undefined) continue;
    const prod = prodById.get(item.productId);
    if (!prod) continue;
    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const liveQty = params.location === 'GUDANG' ? stockGudang : stockToko;
    if (Math.abs(liveQty - item.systemQty) >= 0.0005) {
      conflicts.push({
        productId: prod.id,
        sku: prod.sku,
        itemName: prod.name,
        snapshotSystemQty: item.systemQty,
        liveSystemQty: liveQty,
      });
    }
  }
  return conflicts;
}

export function saveOrUpdateMutasiDraftLocal(params: {
  transferId?: string | null;
  transferDate: string;
  notes?: string;
  items: Array<{ productId: string; qty: number }>;
  products: ProductItem[];
  transfers: StockTransferRecord[];
  actorName: string;
  actorUsername?: string;
  actorRole?: StockTransferRecord['createdByRole'];
  idempotencyKey?: string;
}):
  | { ok: true; transfers: StockTransferRecord[]; record: StockTransferRecord; message: string }
  | { ok: false; message: string } {
  if (params.idempotencyKey && !params.transferId) {
    const existing = params.transfers.find((t) => t.idempotencyKey === params.idempotencyKey);
    if (existing) {
      return {
        ok: true,
        transfers: params.transfers,
        record: existing,
        message: `Draft ${existing.transferNumber} sudah tersimpan sebelumnya.`,
      };
    }
  }

  const agg = aggregateStockTransferItems(params.items, params.products);
  if (!agg.ok) return { ok: false, message: agg.message };

  const nowIso = new Date().toISOString();
  const dateStr = params.transferDate || nowIso.slice(0, 10);

  if (params.transferId) {
    const target = params.transfers.find((t) => t.id === params.transferId);
    if (!target) return { ok: false, message: 'Dokumen mutasi tidak ditemukan.' };
    if (resolveStockTransferStatus(target) !== 'DRAFT') {
      return {
        ok: false,
        message: `Dokumen ${target.transferNumber} berstatus ${resolveStockTransferStatus(target)} dan tidak bisa disimpan sebagai draft.`,
      };
    }

    const updatedItems: StockTransferItemRecord[] = agg.items.map((r, idx) => ({
      id: `${target.id}-item-${idx + 1}`,
      productId: r.product.id,
      sku: r.product.sku,
      itemName: r.product.name,
      qty: r.qty,
      beforeGudang: r.beforeGudang,
      afterGudang: r.beforeGudang,
      beforeToko: r.beforeToko,
      afterToko: r.beforeToko,
    }));

    const updatedRecord: StockTransferRecord = {
      ...target,
      transferDate: dateStr,
      fromLocation: 'GUDANG',
      toLocation: 'TOKO',
      status: 'DRAFT',
      notes: params.notes?.trim() || '',
      totalQty: agg.totalQty,
      updatedAt: nowIso,
      updatedBy: params.actorName,
      items: updatedItems,
    };

    return {
      ok: true,
      transfers: params.transfers.map((t) => (t.id === target.id ? updatedRecord : t)),
      record: updatedRecord,
      message: `Draft mutasi ${updatedRecord.transferNumber} berhasil diperbarui (${agg.totalQty} unit, stok belum berubah).`,
    };
  }

  const newId = `mts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const transferNumber = getNextStockTransferNumber(params.transfers, dateStr);
  const draftItems: StockTransferItemRecord[] = agg.items.map((r, idx) => ({
    id: `${newId}-item-${idx + 1}`,
    productId: r.product.id,
    sku: r.product.sku,
    itemName: r.product.name,
    qty: r.qty,
    beforeGudang: r.beforeGudang,
    afterGudang: r.beforeGudang,
    beforeToko: r.beforeToko,
    afterToko: r.beforeToko,
  }));

  const record: StockTransferRecord = {
    id: newId,
    transferNumber,
    transferDate: dateStr,
    fromLocation: 'GUDANG',
    toLocation: 'TOKO',
    status: 'DRAFT',
    idempotencyKey: params.idempotencyKey,
    notes: params.notes?.trim() || '',
    createdBy: params.actorName,
    createdByUsername: params.actorUsername,
    createdByRole: params.actorRole,
    totalQty: agg.totalQty,
    createdAt: nowIso,
    items: draftItems,
  };

  return {
    ok: true,
    transfers: [record, ...params.transfers],
    record,
    message: `Draft mutasi ${transferNumber} berhasil disimpan (${agg.totalQty} unit, stok Gudang/Toko belum berubah).`,
  };
}

export function processStockTransferLocal(params: {
  transferId?: string | null;
  transferDate?: string;
  notes?: string;
  items?: Array<{ productId: string; qty: number }>;
  products: ProductItem[];
  transfers: StockTransferRecord[];
  actorName: string;
  actorUsername?: string;
  actorRole?: StockTransferRecord['createdByRole'];
  idempotencyKey?: string;
}):
  | {
      ok: true;
      products: ProductItem[];
      transfers: StockTransferRecord[];
      record: StockTransferRecord;
      message: string;
    }
  | { ok: false; message: string } {
  if (params.idempotencyKey && !params.transferId) {
    const existing = params.transfers.find((t) => t.idempotencyKey === params.idempotencyKey);
    if (existing && resolveStockTransferStatus(existing) === 'DIPROSES') {
      return {
        ok: true,
        products: params.products,
        transfers: params.transfers,
        record: existing,
        message: `Mutasi ${existing.transferNumber} sudah diproses sebelumnya.`,
      };
    }
  }

  const target = params.transferId
    ? params.transfers.find((t) => t.id === params.transferId)
    : undefined;
  if (params.transferId && !target) {
    return { ok: false, message: 'Dokumen mutasi stok tidak ditemukan.' };
  }
  if (target) {
    const curStatus = resolveStockTransferStatus(target);
    if (curStatus === 'DIPROSES') {
      return {
        ok: true,
        products: params.products,
        transfers: params.transfers,
        record: target,
        message: `Mutasi ${target.transferNumber} sudah diproses sebelumnya.`,
      };
    }
    if (curStatus === 'DIBATALKAN') {
      return {
        ok: false,
        message: `Mutasi ${target.transferNumber} sudah dibatalkan dan tidak dapat diproses ulang.`,
      };
    }
  }

  const rawItems =
    params.items && params.items.length > 0
      ? params.items
      : (target?.items ?? []).map((it) => ({ productId: it.productId, qty: it.qty }));

  const agg = aggregateStockTransferItems(rawItems, params.products);
  if (!agg.ok) return { ok: false, message: agg.message };

  const nowIso = new Date().toISOString();
  const dateStr = params.transferDate || target?.transferDate || nowIso.slice(0, 10);
  const trId = target?.id ?? `mts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const transferNumber = target?.transferNumber ?? getNextStockTransferNumber(params.transfers, dateStr);

  const transferItems: StockTransferItemRecord[] = agg.items.map((r, idx) => ({
    id: `${trId}-item-${idx + 1}`,
    productId: r.product.id,
    sku: r.product.sku,
    itemName: r.product.name,
    qty: r.qty,
    beforeGudang: r.beforeGudang,
    afterGudang: r.afterGudang,
    beforeToko: r.beforeToko,
    afterToko: r.afterToko,
  }));

  const movedById = new Map(agg.items.map((r) => [r.product.id, r]));
  const updatedProducts = params.products.map((p) => {
    const moved = movedById.get(p.id);
    if (!moved) return p;
    return {
      ...p,
      stockGudang: moved.afterGudang,
      stockToko: moved.afterToko,
      stockQty: roundCurrency(moved.afterGudang + moved.afterToko),
    };
  });

  const record: StockTransferRecord = {
    id: trId,
    transferNumber,
    transferDate: dateStr,
    fromLocation: 'GUDANG',
    toLocation: 'TOKO',
    status: 'DIPROSES',
    idempotencyKey: params.idempotencyKey ?? target?.idempotencyKey,
    notes: params.notes?.trim() ?? target?.notes ?? '',
    createdBy: target?.createdBy ?? params.actorName,
    createdByUsername: target?.createdByUsername ?? params.actorUsername,
    createdByRole: target?.createdByRole ?? params.actorRole,
    totalQty: agg.totalQty,
    createdAt: target?.createdAt ?? nowIso,
    processedAt: nowIso,
    processedBy: params.actorName,
    items: transferItems,
  };

  const updatedTransfers = target
    ? params.transfers.map((t) => (t.id === target.id ? record : t))
    : [record, ...params.transfers];

  return {
    ok: true,
    products: updatedProducts,
    transfers: updatedTransfers,
    record,
    message: `Mutasi ${transferNumber} berhasil memindahkan ${agg.totalQty} unit (${transferItems.length} SKU) dari Gudang ke Toko.`,
  };
}

export function updateStockTransferLocal(params: {
  transferId: string;
  transferDate: string;
  notes?: string;
  items: Array<{ productId: string; qty: number }>;
  products: ProductItem[];
  transfers: StockTransferRecord[];
  actorName: string;
}):
  | {
      ok: true;
      products: ProductItem[];
      transfers: StockTransferRecord[];
      record: StockTransferRecord;
      message: string;
    }
  | { ok: false; message: string } {
  const target = params.transfers.find((t) => t.id === params.transferId);
  if (!target) return { ok: false, message: 'Dokumen mutasi stok tidak ditemukan.' };
  const status = resolveStockTransferStatus(target);
  if (status === 'DIBATALKAN') {
    return { ok: false, message: `Mutasi ${target.transferNumber} sudah dibatalkan dan tidak dapat diedit.` };
  }
  if (status === 'DRAFT') {
    const res = saveOrUpdateMutasiDraftLocal({
      transferId: target.id,
      transferDate: params.transferDate,
      notes: params.notes,
      items: params.items,
      products: params.products,
      transfers: params.transfers,
      actorName: params.actorName,
    });
    if (!res.ok) return res;
    return { ...res, products: params.products };
  }

  // DIPROSES: hitung selisih delta aman agar tidak membuat Gudang atau Toko negatif
  if (!params.items || params.items.length === 0) {
    return { ok: false, message: 'Minimal 1 barang wajib ada dalam dokumen mutasi.' };
  }

  const productById = new Map(params.products.map((p) => [p.id, p]));
  const newMap = new Map<string, number>();
  let totalQty = 0;

  for (const row of params.items) {
    const pid = (row.productId ?? '').trim();
    const qty = Math.round((Number(row.qty) || 0) * 1000) / 1000;
    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      return { ok: false, message: 'Setiap baris mutasi wajib memilih barang dan qty > 0.' };
    }
    const prod = productById.get(pid);
    if (!prod || prod.productType === 'SALDO_DIGITAL') {
      return { ok: false, message: 'Hanya barang fisik aktif yang dapat dimutasikan.' };
    }
    newMap.set(pid, Math.round(((newMap.get(pid) ?? 0) + qty) * 1000) / 1000);
    totalQty = Math.round((totalQty + qty) * 1000) / 1000;
  }

  const oldMap = new Map<string, number>();
  for (const it of target.items) {
    oldMap.set(it.productId, Math.round(((oldMap.get(it.productId) ?? 0) + it.qty) * 1000) / 1000);
  }

  const allProductIds = new Set([...oldMap.keys(), ...newMap.keys()]);
  const afterStockMap = new Map<string, { afterGudang: number; afterToko: number }>();

  for (const pid of allProductIds) {
    const prod = productById.get(pid);
    if (!prod) continue;
    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const oldQ = oldMap.get(pid) ?? 0;
    const newQ = newMap.get(pid) ?? 0;
    const afterG = Math.round((stockGudang + oldQ - newQ) * 1000) / 1000;
    const afterT = Math.round((stockToko - oldQ + newQ) * 1000) / 1000;
    if (afterG < -0.0005) {
      return {
        ok: false,
        message: `Stok Gudang ${prod.name} tidak mencukupi untuk revisi mutasi (Gudang saat ini ${stockGudang}, sebelumnya ${oldQ}, diminta ${newQ}).`,
      };
    }
    if (afterT < -0.0005) {
      return {
        ok: false,
        message: `Stok Toko ${prod.name} hanya tersisa ${stockToko}, tidak dapat mengurangi mutasi dari ${oldQ} ke ${newQ} karena sebagian stok sudah terjual di kasir.`,
      };
    }
    afterStockMap.set(pid, {
      afterGudang: Math.max(0, afterG),
      afterToko: Math.max(0, afterT),
    });
  }

  const nowIso = new Date().toISOString();
  const updatedProducts = params.products.map((p) => {
    const next = afterStockMap.get(p.id);
    if (!next) return p;
    return {
      ...p,
      stockGudang: next.afterGudang,
      stockToko: next.afterToko,
      stockQty: roundCurrency(next.afterGudang + next.afterToko),
    };
  });

  const newItems: StockTransferItemRecord[] = Array.from(newMap.entries()).map(([pid, qty], idx) => {
    const prod = productById.get(pid)!;
    const next = afterStockMap.get(pid)!;
    return {
      id: `${target.id}-item-${idx + 1}`,
      productId: pid,
      sku: prod.sku,
      itemName: prod.name,
      qty,
      beforeGudang: Math.round((next.afterGudang + qty) * 1000) / 1000,
      afterGudang: next.afterGudang,
      beforeToko: Math.max(0, Math.round((next.afterToko - qty) * 1000) / 1000),
      afterToko: next.afterToko,
    };
  });

  const updatedRecord: StockTransferRecord = {
    ...target,
    transferDate: params.transferDate || target.transferDate,
    notes: params.notes?.trim() || '',
    totalQty,
    updatedAt: nowIso,
    updatedBy: params.actorName,
    items: newItems,
  };

  return {
    ok: true,
    products: updatedProducts,
    transfers: params.transfers.map((t) => (t.id === target.id ? updatedRecord : t)),
    record: updatedRecord,
    message: `Mutasi ${target.transferNumber} berhasil diperbarui (${totalQty} unit) dan stok Gudang/Toko disesuaikan aman.`,
  };
}

export function cancelStockTransferLocal(params: {
  transferId: string;
  reason?: string;
  products: ProductItem[];
  transfers: StockTransferRecord[];
  actorName: string;
}):
  | {
      ok: true;
      products: ProductItem[];
      transfers: StockTransferRecord[];
      record: StockTransferRecord;
      message: string;
    }
  | { ok: false; message: string } {
  const target = params.transfers.find((t) => t.id === params.transferId);
  if (!target) return { ok: false, message: 'Dokumen mutasi stok tidak ditemukan.' };
  const status = resolveStockTransferStatus(target);
  if (status === 'DIBATALKAN') {
    return { ok: false, message: `Mutasi ${target.transferNumber} sudah dibatalkan sebelumnya.` };
  }

  let nextProducts = params.products;
  if (status === 'DIPROSES') {
    const prodById = new Map(params.products.map((p) => [p.id, p]));
    const rollbackQtyMap = new Map<string, number>();
    for (const item of target.items) {
      rollbackQtyMap.set(
        item.productId,
        Math.round(((rollbackQtyMap.get(item.productId) ?? 0) + item.qty) * 1000) / 1000
      );
    }

    for (const [pid, qty] of rollbackQtyMap.entries()) {
      const prod = prodById.get(pid);
      if (!prod) continue;
      const { stockToko } = resolveProductStocks(prod);
      if (stockToko + 0.0005 < qty) {
        return {
          ok: false,
          message: `Tidak dapat membatalkan mutasi ${target.transferNumber}: stok Toko ${prod.name} hanya tersisa ${stockToko} (dibutuhkan ${qty} untuk dikembalikan ke Gudang karena sebagian sudah terjual).`,
        };
      }
    }

    nextProducts = params.products.map((p) => {
      const qty = rollbackQtyMap.get(p.id);
      if (!qty) return p;
      const { stockGudang, stockToko } = resolveProductStocks(p);
      const nextGudang = Math.round((stockGudang + qty) * 1000) / 1000;
      const nextToko = Math.max(0, Math.round((stockToko - qty) * 1000) / 1000);
      return {
        ...p,
        stockGudang: nextGudang,
        stockToko: nextToko,
        stockQty: roundCurrency(nextGudang + nextToko),
      };
    });
  }

  const nowIso = new Date().toISOString();
  const updatedRecord: StockTransferRecord = {
    ...target,
    status: 'DIBATALKAN',
    cancelledAt: nowIso,
    cancelledBy: params.actorName,
    cancelReason: params.reason?.trim() || 'Dibatalkan oleh pengguna',
  };

  return {
    ok: true,
    products: nextProducts,
    transfers: params.transfers.map((t) => (t.id === target.id ? updatedRecord : t)),
    record: updatedRecord,
    message:
      status === 'DIPROSES'
        ? `Mutasi ${target.transferNumber} dibatalkan dan stok dikembalikan dari Toko ke Gudang.`
        : `Draft mutasi ${target.transferNumber} dibatalkan tanpa mengubah stok.`,
  };
}

export function saveOrUpdateOpnameDraftLocal(params: {
  adjustmentId?: string | null;
  adjustmentDate: string;
  location: StockLocation;
  notes?: string;
  items: OpnameDraftItemInput[];
  products: ProductItem[];
  adjustments: StockAdjustmentRecord[];
  actorName: string;
  actorUsername?: string;
  actorRole?: StockAdjustmentRecord['createdByRole'];
  idempotencyKey?: string;
}):
  | {
      ok: true;
      adjustments: StockAdjustmentRecord[];
      record: StockAdjustmentRecord;
      message: string;
    }
  | { ok: false; message: string } {
  if (!params.items || params.items.length === 0) {
    return { ok: false, message: 'Minimal 1 barang fisik wajib dipilih untuk Stok Opname.' };
  }

  const existingIdem =
    params.idempotencyKey && !params.adjustmentId
      ? params.adjustments.find((a) => a.idempotencyKey === params.idempotencyKey)
      : undefined;
  if (existingIdem) {
    return {
      ok: true,
      adjustments: params.adjustments,
      record: existingIdem,
      message: `Draft opname ${existingIdem.adjustmentNumber} sudah tersimpan.`,
    };
  }

  const target = params.adjustmentId
    ? params.adjustments.find((a) => a.id === params.adjustmentId)
    : undefined;
  if (params.adjustmentId && !target) {
    return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
  }
  if (target) {
    const st = resolveStockAdjustmentStatus(target);
    if (st === 'DIPROSES' || st === 'DIBATALKAN') {
      return { ok: false, message: `Dokumen Opname berstatus ${st} tidak dapat diedit.` };
    }
  }

  const prodById = new Map(params.products.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();
  const dateStr = params.adjustmentDate || nowIso.slice(0, 10);
  const adjId = target?.id ?? `opn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const adjustmentNumber =
    target?.adjustmentNumber ?? getNextStockAdjustmentNumber(params.adjustments, dateStr);

  let totalPlusQty = 0;
  let totalMinusQty = 0;
  let netValueDelta = 0;
  const builtItems: StockAdjustmentItemRecord[] = [];

  for (let idx = 0; idx < params.items.length; idx += 1) {
    const row = params.items[idx];
    const pid = (row.productId ?? '').trim();
    if (!pid) return { ok: false, message: 'Setiap baris Stok Opname wajib memilih barang.' };
    if (seen.has(pid)) {
      return { ok: false, message: 'Terdapat duplikasi SKU pada daftar Stok Opname.' };
    }
    seen.add(pid);

    const prod = prodById.get(pid);
    if (!prod || prod.productType === 'SALDO_DIGITAL') {
      return { ok: false, message: 'Hanya barang fisik aktif yang dapat diperiksa dalam Stok Opname.' };
    }

    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const systemQty = params.location === 'GUDANG' ? stockGudang : stockToko;
    const unitCost = roundCurrency(Math.max(0, Number(prod.purchasePrice) || 0));

    let actualQty: number | null = null;
    let diffQty = 0;
    let valueDelta = 0;
    let statusCheck: OpnameItemCheckStatus = 'BELUM_DIPERIKSA';

    if (row.actualQty !== null && row.actualQty !== undefined && Number.isFinite(row.actualQty)) {
      const roundedActual = Math.round(row.actualQty * 1000) / 1000;
      if (roundedActual < 0) {
        return { ok: false, message: `Stok fisik aktual untuk ${prod.name} tidak boleh negatif.` };
      }
      actualQty = roundedActual;
      diffQty = Math.round((actualQty - systemQty) * 1000) / 1000;
      if (Math.abs(diffQty) < 0.0005) {
        diffQty = 0;
        valueDelta = 0;
        statusCheck = 'SESUAI';
      } else {
        valueDelta = roundCurrency(diffQty * unitCost);
        if (diffQty > 0) {
          statusCheck = 'KELEBIHAN';
          totalPlusQty = Math.round((totalPlusQty + diffQty) * 1000) / 1000;
        } else {
          statusCheck = 'KEKURANGAN';
          totalMinusQty = Math.round((totalMinusQty + Math.abs(diffQty)) * 1000) / 1000;
        }
        netValueDelta = roundCurrency(netValueDelta + valueDelta);
      }
    }

    builtItems.push({
      id: `${adjId}-item-${idx + 1}`,
      productId: prod.id,
      sku: prod.sku,
      itemName: prod.name,
      location: params.location,
      systemQty,
      actualQty,
      diffQty,
      unitCost,
      valueDelta,
      reason: (row.reason ?? '').trim(),
      statusCheck,
      snapshotUpdatedAt: nowIso,
    });
  }

  const record: StockAdjustmentRecord = {
    id: adjId,
    adjustmentNumber,
    adjustmentDate: dateStr,
    location: params.location,
    status: 'DRAFT',
    idempotencyKey: params.idempotencyKey ?? target?.idempotencyKey,
    stockSnapshotAt: nowIso,
    notes: params.notes?.trim() || '',
    totalPlusQty,
    totalMinusQty,
    netValueDelta,
    createdBy: target?.createdBy ?? params.actorName,
    createdByUsername: target?.createdByUsername ?? params.actorUsername,
    createdByRole: target?.createdByRole ?? params.actorRole,
    createdAt: target?.createdAt ?? nowIso,
    updatedAt: target ? nowIso : undefined,
    updatedBy: target ? params.actorName : undefined,
    items: builtItems,
  };

  return {
    ok: true,
    adjustments: target
      ? params.adjustments.map((a) => (a.id === target.id ? record : a))
      : [record, ...params.adjustments],
    record,
    message: `Draft Stok Opname ${adjustmentNumber} (${params.location}) berhasil disimpan.`,
  };
}

export function processStockAdjustmentLocal(params: {
  adjustmentId?: string | null;
  adjustmentDate?: string;
  location?: StockLocation;
  notes?: string;
  items?: OpnameDraftItemInput[];
  products: ProductItem[];
  adjustments: StockAdjustmentRecord[];
  journalEntries: JournalEntryRecord[];
  actorName: string;
  actorUsername?: string;
  actorRole?: StockAdjustmentRecord['createdByRole'];
  idempotencyKey?: string;
}):
  | {
      ok: true;
      products: ProductItem[];
      adjustments: StockAdjustmentRecord[];
      journalEntries: JournalEntryRecord[];
      record: StockAdjustmentRecord;
      message: string;
    }
  | { ok: false; conflicts?: StaleStockConflictItem[]; message: string } {
  const target = params.adjustmentId
    ? params.adjustments.find((a) => a.id === params.adjustmentId)
    : undefined;

  if (params.adjustmentId && !target) {
    return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
  }
  if (target) {
    const st = resolveStockAdjustmentStatus(target);
    if (st === 'DIPROSES') {
      return {
        ok: true,
        products: params.products,
        adjustments: params.adjustments,
        journalEntries: params.journalEntries,
        record: target,
        message: `Stok Opname ${target.adjustmentNumber} sudah diproses sebelumnya.`,
      };
    }
    if (st === 'DIBATALKAN' || st === 'DITOLAK') {
      return {
        ok: false,
        message: `Dokumen Opname ${target.adjustmentNumber} berstatus ${st} dan tidak dapat diproses.`,
      };
    }
  }

  const location = target?.location ?? params.location ?? 'TOKO';
  const prodById = new Map(params.products.map((p) => [p.id, p]));

  // Deteksi konflik stok berubah terhadap snapshot yang diperiksa
  if (target) {
    const conflicts = detectOpnameStaleStockConflicts({
      location,
      items: target.items,
      products: params.products,
    });
    if (conflicts.length > 0) {
      const first = conflicts[0];
      return {
        ok: false,
        conflicts,
        message: `Konflik Stok Berubah untuk ${first.itemName} (${first.sku}): stok sistem saat opname ${first.snapshotSystemQty}, kini ${first.liveSystemQty}. Klik Sinkron Ulang Stok Sistem sebelum memproses.`,
      };
    }
  } else if (params.items) {
    const snapshotItems = params.items
      .filter((it) => typeof it.expectedSystemQty === 'number' && it.actualQty !== null)
      .map((it) => ({
        productId: it.productId,
        systemQty: it.expectedSystemQty as number,
        actualQty: it.actualQty,
      }));
    const conflicts = detectOpnameStaleStockConflicts({
      location,
      items: snapshotItems,
      products: params.products,
    });
    if (conflicts.length > 0) {
      const first = conflicts[0];
      return {
        ok: false,
        conflicts,
        message: `Konflik Stok Berubah untuk ${first.itemName} (${first.sku}): stok sistem berubah dari ${first.snapshotSystemQty} menjadi ${first.liveSystemQty}. Muat ulang stok sistem terlebih dahulu.`,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const dateStr = params.adjustmentDate || target?.adjustmentDate || nowIso.slice(0, 10);
  const adjId = target?.id ?? `opn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const adjustmentNumber =
    target?.adjustmentNumber ?? getNextStockAdjustmentNumber(params.adjustments, dateStr);

  const sourceItems: Array<{
    id?: string;
    productId: string;
    actualQty: number | null;
    reason?: string;
  }> = target
    ? target.items.map((it) => ({
        id: it.id,
        productId: it.productId,
        actualQty: it.actualQty,
        reason: it.reason,
      }))
    : (params.items ?? []);

  let totalPlusQty = 0;
  let totalMinusQty = 0;
  let totalGainValue = 0;
  let totalLossValue = 0;
  let changedCount = 0;
  const stockUpdateMap = new Map<string, { afterGudang: number; afterToko: number }>();
  const finalItems: StockAdjustmentItemRecord[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < sourceItems.length; idx += 1) {
    const row = sourceItems[idx];
    if (seen.has(row.productId)) {
      return { ok: false, message: 'Barang terduplikasi pada daftar Stok Opname.' };
    }
    seen.add(row.productId);
    const prod = prodById.get(row.productId);
    if (!prod || prod.productType === 'SALDO_DIGITAL') {
      return { ok: false, message: 'Hanya barang fisik aktif yang dapat disesuaikan melalui Stok Opname.' };
    }
    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const systemQty = location === 'GUDANG' ? stockGudang : stockToko;
    const unitCost = roundCurrency(Math.max(0, Number(prod.purchasePrice) || 0));

    if (row.actualQty === null || row.actualQty === undefined || !Number.isFinite(row.actualQty)) {
      if (target) {
        finalItems.push({
          id: row.id ?? `${adjId}-item-${idx + 1}`,
          productId: prod.id,
          sku: prod.sku,
          itemName: prod.name,
          location,
          systemQty,
          actualQty: null,
          diffQty: 0,
          unitCost,
          valueDelta: 0,
          reason: row.reason ?? '',
          statusCheck: 'BELUM_DIPERIKSA',
        });
      }
      continue;
    }

    const actualQty = Math.round(row.actualQty * 1000) / 1000;
    if (actualQty < 0) {
      return { ok: false, message: `Stok fisik opname untuk ${prod.name} tidak boleh negatif.` };
    }

    const diffQty = Math.round((actualQty - systemQty) * 1000) / 1000;
    if (Math.abs(diffQty) < 0.0005) {
      if (target) {
        finalItems.push({
          id: row.id ?? `${adjId}-item-${idx + 1}`,
          productId: prod.id,
          sku: prod.sku,
          itemName: prod.name,
          location,
          systemQty,
          actualQty,
          diffQty: 0,
          unitCost,
          valueDelta: 0,
          reason: row.reason ?? '',
          statusCheck: 'SESUAI',
        });
      }
      continue;
    }

    const valueDelta = roundCurrency(diffQty * unitCost);
    const afterGudang = location === 'GUDANG' ? actualQty : stockGudang;
    const afterToko = location === 'TOKO' ? actualQty : stockToko;
    const reason = (row.reason ?? '').trim() || (diffQty < 0 ? 'Stok Minus Opname' : 'Stok Lebih Opname');

    stockUpdateMap.set(prod.id, { afterGudang, afterToko });
    if (diffQty > 0) {
      totalPlusQty = Math.round((totalPlusQty + diffQty) * 1000) / 1000;
      totalGainValue = roundCurrency(totalGainValue + valueDelta);
    } else {
      totalMinusQty = Math.round((totalMinusQty + Math.abs(diffQty)) * 1000) / 1000;
      totalLossValue = roundCurrency(totalLossValue + Math.abs(valueDelta));
    }
    changedCount += 1;

    finalItems.push({
      id: row.id ?? `${adjId}-item-${idx + 1}`,
      productId: prod.id,
      sku: prod.sku,
      itemName: prod.name,
      location,
      systemQty,
      actualQty,
      diffQty,
      unitCost,
      valueDelta,
      reason,
      statusCheck: diffQty > 0 ? 'KELEBIHAN' : 'KEKURANGAN',
    });
  }

  if (changedCount === 0) {
    return {
      ok: false,
      message: 'Tidak ada selisih stok untuk disesuaikan (semua item sesuai sistem atau Belum Diperiksa).',
    };
  }

  const netValueDelta = roundCurrency(totalGainValue - totalLossValue);
  const nextProducts = params.products.map((p) => {
    const upd = stockUpdateMap.get(p.id);
    if (!upd) return p;
    return {
      ...p,
      stockGudang: upd.afterGudang,
      stockToko: upd.afterToko,
      stockQty: roundCurrency(upd.afterGudang + upd.afterToko),
    };
  });

  const record: StockAdjustmentRecord = {
    id: adjId,
    adjustmentNumber,
    adjustmentDate: dateStr,
    location,
    status: 'DIPROSES',
    idempotencyKey: params.idempotencyKey ?? target?.idempotencyKey,
    stockSnapshotAt: target?.stockSnapshotAt ?? nowIso,
    notes: params.notes?.trim() ?? target?.notes ?? '',
    totalPlusQty,
    totalMinusQty,
    netValueDelta,
    createdBy: target?.createdBy ?? params.actorName,
    createdByUsername: target?.createdByUsername ?? params.actorUsername,
    createdByRole: target?.createdByRole ?? params.actorRole,
    createdAt: target?.createdAt ?? nowIso,
    submittedAt: target?.submittedAt,
    submittedBy: target?.submittedBy,
    approvedAt: target?.approvedAt ?? nowIso,
    approvedBy: target?.approvedBy ?? params.actorName,
    processedAt: nowIso,
    processedBy: params.actorName,
    items: finalItems,
  };

  const journal = buildStockAdjustmentJournalLines({
    idPrefix: `jr-opn-${adjId}`,
    location,
    totalGainValue,
    totalLossValue,
  });

  const nextJournals =
    journal.lines.length > 0
      ? [
          {
            id: `je-opn-${adjId}`,
            entryDate: dateStr,
            referenceType: 'STOCK_OPNAME' as const,
            referenceId: adjId,
            referenceNumber: adjustmentNumber,
            description: `Penyesuaian Stok Opname ${location} (${changedCount} SKU: +${totalPlusQty} / -${totalMinusQty} unit)`,
            totalDebit: journal.totalDebit,
            totalCredit: journal.totalCredit,
            lines: journal.lines,
            createdBy: params.actorName,
            createdAt: nowIso,
          },
          ...params.journalEntries,
        ]
      : params.journalEntries;

  return {
    ok: true,
    products: nextProducts,
    adjustments: target
      ? params.adjustments.map((a) => (a.id === target.id ? record : a))
      : [record, ...params.adjustments],
    journalEntries: nextJournals,
    record,
    message: `Stok Opname ${adjustmentNumber} (${location}, ${changedCount} SKU disesuaikan) berhasil diproses ke Stok & Jurnal GL.`,
  };
}

export function cancelStockAdjustmentLocal(params: {
  adjustmentId: string;
  reason?: string;
  products: ProductItem[];
  adjustments: StockAdjustmentRecord[];
  journalEntries: JournalEntryRecord[];
  actorName: string;
}):
  | {
      ok: true;
      products: ProductItem[];
      adjustments: StockAdjustmentRecord[];
      journalEntries: JournalEntryRecord[];
      record: StockAdjustmentRecord;
      message: string;
    }
  | { ok: false; message: string } {
  const target = params.adjustments.find((a) => a.id === params.adjustmentId);
  if (!target) return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
  const status = resolveStockAdjustmentStatus(target);
  if (status === 'DIBATALKAN') {
    return { ok: false, message: `Dokumen Opname ${target.adjustmentNumber} sudah dibatalkan.` };
  }

  let nextProducts = params.products;
  let nextJournals = params.journalEntries;

  if (status === 'DIPROSES') {
    const prodById = new Map(params.products.map((p) => [p.id, p]));
    const reverseMap = new Map<string, number>();
    for (const it of target.items) {
      if (it.actualQty === null || it.actualQty === undefined) continue;
      if (Math.abs(it.diffQty) < 0.0005) continue;
      reverseMap.set(
        it.productId,
        Math.round(((reverseMap.get(it.productId) ?? 0) + it.diffQty) * 1000) / 1000
      );
    }

    for (const [pid, diff] of reverseMap.entries()) {
      const prod = prodById.get(pid);
      if (!prod) continue;
      const { stockGudang, stockToko } = resolveProductStocks(prod);
      const liveQty = target.location === 'GUDANG' ? stockGudang : stockToko;
      if (liveQty - diff < -0.0005) {
        return {
          ok: false,
          message: `Tidak dapat membatalkan Opname ${target.adjustmentNumber}: stok ${prod.name} di ${target.location} (${liveQty}) tidak mencukupi untuk membalik selisih +${diff}.`,
        };
      }
    }

    nextProducts = params.products.map((p) => {
      const diff = reverseMap.get(p.id);
      if (!diff) return p;
      const { stockGudang, stockToko } = resolveProductStocks(p);
      const afterGudang =
        target.location === 'GUDANG' ? Math.max(0, Math.round((stockGudang - diff) * 1000) / 1000) : stockGudang;
      const afterToko =
        target.location === 'TOKO' ? Math.max(0, Math.round((stockToko - diff) * 1000) / 1000) : stockToko;
      return {
        ...p,
        stockGudang: afterGudang,
        stockToko: afterToko,
        stockQty: roundCurrency(afterGudang + afterToko),
      };
    });

    nextJournals = params.journalEntries.filter(
      (j) => !(j.referenceType === 'STOCK_OPNAME' && j.referenceId === target.id)
    );
  }

  const nowIso = new Date().toISOString();
  const updatedRecord: StockAdjustmentRecord = {
    ...target,
    status: 'DIBATALKAN',
    cancelledAt: nowIso,
    cancelledBy: params.actorName,
    cancelReason: params.reason?.trim() || 'Dibatalkan oleh pengguna',
  };

  return {
    ok: true,
    products: nextProducts,
    adjustments: params.adjustments.map((a) => (a.id === target.id ? updatedRecord : a)),
    journalEntries: nextJournals,
    record: updatedRecord,
    message:
      status === 'DIPROSES'
        ? `Stok Opname ${target.adjustmentNumber} dibatalkan, stok ${target.location} dan Jurnal GL dikembalikan.`
        : `Dokumen Opname ${target.adjustmentNumber} dibatalkan tanpa memengaruhi stok.`,
  };
}
