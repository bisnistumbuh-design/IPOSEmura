import type {
  CashAccount,
  CustomerLevel,
  CustomerRecord,
  DepositAccount,
  ProductItem,
  ProductType,
  SupplierRecord,
} from '../types/emura';
import { normalizeImportReference } from './posCalculator';
import { downloadCsvFile, downloadXlsxFile, type SpreadsheetCell } from './reportExporter';

export type ImportEntityType = 'barang' | 'deposit' | 'kas' | 'supplier' | 'pelanggan';

export interface ImportEntityMeta {
  id: ImportEntityType;
  label: string;
  description: string;
  headers: string[];
  sampleRows: SpreadsheetCell[][];
}

export const IMPORT_ENTITY_CONFIG: Record<ImportEntityType, ImportEntityMeta> = {
  barang: {
    id: 'barang',
    label: 'Data Barang / SKU',
    description:
      'Kolom wajib: SKU, Nama Barang. Mendukung Jenis Produk custom, Mekanisme Stok (FISIK/SALDO_DIGITAL), pemetaan kategori format LABEL (KODE), stok Gudang & Toko, harga beli/jual, masa aktif & garansi.',
    headers: [
      'SKU',
      'Barcode',
      'Nama Barang',
      'Jenis Produk',
      'Mekanisme Stok (FISIK/SALDO_DIGITAL)',
      'Kategori',
      'Merek',
      'Satuan',
      'Supplier',
      'Harga Beli',
      'Harga Jual',
      'Stok Gudang',
      'Stok Toko',
      'Stok Minimum',
      'Lokasi Rak',
      'Masa Aktif (YYYY-MM-DD)',
      'Garansi (Bulan)',
    ],
    sampleRows: [
      [
        'PRD-TSEL-5G',
        '899000112233',
        'Perdana Telkomsel 5G 15GB',
        'Kartu Perdana',
        'FISIK',
        'PERDANA (PRD)',
        'TELKOMSEL',
        'PCS',
        'PT Graha Distribusi Utama',
        42000,
        49000,
        20,
        15,
        5,
        'RAK-A1',
        '2027-09-30',
        0,
      ],
      [
        'SLD-XL-50',
        '899000112244',
        'Pulsa XL Reguler 50K',
        'Pulsa & Paket Data',
        'SALDO_DIGITAL',
        'SALDO DIGITAL (SLD)',
        'XL',
        'UNIT',
        'Server Multi Billing',
        49100,
        51500,
        0,
        0,
        0,
        '-',
        '',
        0,
      ],
    ],
  },
  deposit: {
    id: 'deposit',
    label: 'Akun Deposit Server',
    description: 'Kolom wajib: Kode, Provider, Nama Akun, Saldo Awal.',
    headers: ['Kode', 'Provider', 'Nama Akun', 'Saldo Awal'],
    sampleRows: [
      ['DEP-XL02', 'AXIS / XL SIDOMPUL', 'Chip SIDOMPUL Cabang', 5000000],
      ['DEP-PLN', 'PPOB Nusantara', 'Akun Deposit Token PLN', 7500000],
    ],
  },
  kas: {
    id: 'kas',
    label: 'Rekening KAS & Bank',
    description: 'Kolom wajib: Kode, Nama Rekening, Jenis (TUNAI/BANK/EWALLET/QRIS), Saldo Awal.',
    headers: ['Kode', 'Nama Rekening', 'Jenis (TUNAI/BANK/EWALLET/QRIS)', 'Saldo Awal'],
    sampleRows: [
      ['KAS-CADANGAN', 'Kas Cadangan Brankas', 'TUNAI', 3000000],
      ['BANK-MANDIRI', 'Bank Mandiri Operasional', 'BANK', 12500000],
    ],
  },
  supplier: {
    id: 'supplier',
    label: 'Data Supplier',
    description: 'Kolom wajib: Kode, Nama Supplier. Mendukung telepon, alamat, dan termin hari kredit.',
    headers: ['Kode', 'Nama Supplier', 'Telepon', 'Alamat', 'Termin (Hari)'],
    sampleRows: [
      ['SUP-BARU01', 'PT Distribusi Digital Nusantara', '021-88991122', 'Jakarta Barat', 14],
    ],
  },
  pelanggan: {
    id: 'pelanggan',
    label: 'Data Pelanggan',
    description:
      'Kolom wajib: Kode, Nama Pelanggan. Level mendukung BARU / LOYAL / VIP beserta piutang & poin awal.',
    headers: [
      'Kode',
      'Nama Pelanggan',
      'Telepon',
      'Level (BARU/LOYAL/VIP)',
      'Diskon Khusus (%)',
      'Piutang Awal',
      'Poin Awal',
    ],
    sampleRows: [
      ['PLG-101', 'Konter Maju Makmur', '081234567890', 'VIP', 2, 0, 150],
    ],
  },
};

export function downloadImportTemplate(entity: ImportEntityType, format: 'xlsx' | 'csv'): void {
  const meta = IMPORT_ENTITY_CONFIG[entity];
  const fileBase = `template-impor-${entity}-emura`;
  if (format === 'csv') {
    downloadCsvFile(fileBase, meta.headers, meta.sampleRows);
  } else {
    downloadXlsxFile(fileBase, [
      {
        name: meta.label.slice(0, 31),
        headers: meta.headers,
        rows: meta.sampleRows,
      },
    ]);
  }
}

export function parseCsvMatrix(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return [];

  const nonEmptyLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 5);

  const countOutsideQuotes = (lines: string[], target: string) => {
    let total = 0;
    for (const line of lines) {
      let inQ = false;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"') inQ = !inQ;
        else if (!inQ && line[i] === target) total += 1;
      }
    }
    return total;
  };

  const sampleLines = nonEmptyLines.length > 0 ? nonEmptyLines : [''];
  const commaCount = countOutsideQuotes(sampleLines, ',');
  const semiCount = countOutsideQuotes(sampleLines, ';');
  const tabCount = countOutsideQuotes(sampleLines, '\t');

  let delimiter = ',';
  if (semiCount > commaCount && semiCount >= tabCount) delimiter = ';';
  else if (tabCount > commaCount && tabCount > semiCount) delimiter = '\t';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') {
        i += 1;
      }
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&amp;/g, '&');
}

function columnRefToIndex(ref: string): number {
  const match = /^[A-Z]+/i.exec(ref);
  if (!match) return -1;
  const letters = match[0].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

async function inflateZipEntry(compressionMethod: number, compressed: Uint8Array): Promise<Uint8Array> {
  if (compressionMethod === 0) {
    return compressed;
  }
  if (compressionMethod === 8) {
    if (compressed.byteLength === 0) {
      return new Uint8Array(0);
    }
    if (typeof DecompressionStream !== 'undefined') {
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      // Pipe readable Blob stream through DecompressionStream so readable & writable drain concurrently (no backpressure deadlock)
      const stream = new Blob([copy]).stream().pipeThrough(
        new DecompressionStream('deflate-raw')
      );
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    throw new Error('Browser tidak mendukung dekompresi DEFLATE untuk file XLSX ini.');
  }
  throw new Error(`Metode kompresi ZIP tidak didukung (kode ${compressionMethod}).`);
}

function extractXmlTextParts(xmlFragment: string): string {
  const withoutPhonetic = xmlFragment.replace(
    /<(?:[a-z0-9_-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[a-z0-9_-]+:)?rPh>/gi,
    ''
  );
  const tParts: string[] = [];
  const tRegex = /<(?:[a-z0-9_-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?t>/gi;
  let tMatch: RegExpExecArray | null;
  while ((tMatch = tRegex.exec(withoutPhonetic)) !== null) {
    tParts.push(decodeXmlEntities(tMatch[1]));
  }
  return tParts.join('');
}

function parseSharedStringsXml(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<(?:[a-z0-9_-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?si>/gi;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    result.push(extractXmlTextParts(siMatch[1]));
  }
  return result;
}

function parseWorksheetXmlMatrix(xml: string, sharedStrings: string[]): string[][] {
  const matrix: string[][] = [];
  const rowRegex =
    /<(?:[a-z0-9_-]+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?row>)/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowBody = rowMatch[1];
    if (!rowBody) continue;
    const rowCells: string[] = [];
    let fallbackCol = 0;

    // Support both self-closing (<c r="B2" s="1"/>) and standard (<c r="B2">...</c>) XML cells
    const cellRegex =
      /<(?:[a-z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?c>)/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const inner = cellMatch[2] ?? '';
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const colIdx = refMatch ? columnRefToIndex(refMatch[1]) : fallbackCol;
      fallbackCol = Math.max(fallbackCol + 1, colIdx + 1);

      if (!inner) {
        while (rowCells.length <= colIdx) rowCells.push('');
        continue;
      }

      const cellType = typeMatch ? typeMatch[1] : 'n';
      let value = '';

      if (cellType === 'inlineStr' || /<(?:[a-z0-9_-]+:)?is\b/i.test(inner)) {
        value = extractXmlTextParts(inner);
      } else {
        const vMatch = /<(?:[a-z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?v>/i.exec(inner);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number(rawV);
          value = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'TRUE' : 'FALSE';
        } else if (
          cellType === 'n' &&
          /^\d+(?:\.\d+)?e\+\d+$/i.test(rawV.trim())
        ) {
          const num = Number(rawV.trim());
          value = Number.isSafeInteger(num) ? String(num) : rawV;
        } else {
          value = rawV;
        }
      }

      while (rowCells.length <= colIdx) rowCells.push('');
      rowCells[colIdx] = value.trim();
    }

    if (rowCells.some((c) => c !== '')) {
      matrix.push(rowCells);
    }
  }

  return matrix;
}

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^(?:\.\.?\/)+/, '').replace(/^\/+/, '');
}

function resolveFirstWorksheetPath(
  files: Map<string, { method: number; compressedSize: number; localOffset: number }>,
  workbookXml: string | null,
  relsXml: string | null
): string | undefined {
  const keys = Array.from(files.keys());
  const findExact = (candidate: string) => {
    const norm = normalizeZipPath(candidate).toLowerCase();
    return keys.find((k) => k.toLowerCase() === norm);
  };

  if (workbookXml && relsXml) {
    const sheetTags: string[] = [];
    const sheetRegex = /<(?:[a-z0-9_-]+:)?sheet\b([^>]*?)\/?>/gi;
    let sMatch: RegExpExecArray | null;
    while ((sMatch = sheetRegex.exec(workbookXml)) !== null) {
      sheetTags.push(sMatch[1]);
    }
    const preferredSheet =
      sheetTags.find((attrs) => !/\bstate="hidden"/i.test(attrs) && !/\bstate="veryHidden"/i.test(attrs)) ??
      sheetTags[0];
    const idMatch = preferredSheet
      ? /\b(?:[a-z0-9_-]+:)?id="([^"]+)"/i.exec(preferredSheet)
      : null;

    if (idMatch) {
      const rId = idMatch[1];
      const relRegex = /<Relationship\b([^>]*)\/?>/gi;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(relsXml)) !== null) {
        const attrs = relMatch[1];
        const idM = /\bId="([^"]+)"/i.exec(attrs);
        const targetM = /\bTarget="([^"]+)"/i.exec(attrs);
        if (idM?.[1] === rId && targetM?.[1]) {
          const rawTarget = normalizeZipPath(targetM[1]);
          const fullTarget = rawTarget.startsWith('xl/') ? rawTarget : `xl/${rawTarget}`;
          const matched = findExact(fullTarget) ?? findExact(rawTarget);
          if (matched) return matched;
        }
      }
    }
  }

  return (
    findExact('xl/worksheets/sheet1.xml') ??
    keys.find((k) => /^xl\/worksheets\/sheet\d*\.xml$/i.test(k)) ??
    keys.find((k) => /worksheets\/[^/]+\.xml$/i.test(k))
  );
}

export async function parseXlsxMatrix(bytes: Uint8Array): Promise<string[][]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  const minScan = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minScan; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('File bukan arsip XLSX/ZIP yang valid.');
  }

  const centralCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const files = new Map<string, { method: number; compressedSize: number; localOffset: number }>();

  for (let i = 0; i < centralCount; i += 1) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const rawName = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    files.set(normalizeZipPath(rawName), { method, compressedSize, localOffset });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  const readText = async (targetPath: string): Promise<string | null> => {
    const normalizedTarget = normalizeZipPath(targetPath).toLowerCase();
    const matchedKey = Array.from(files.keys()).find((k) => k.toLowerCase() === normalizedTarget);
    const entry = matchedKey ? files.get(matchedKey) : undefined;
    if (!entry) return null;
    const off = entry.localOffset;
    if (off + 30 > bytes.length || view.getUint32(off, true) !== 0x04034b50) {
      return null;
    }
    const lNameLen = view.getUint16(off + 26, true);
    const lExtraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + lNameLen + lExtraLen;
    if (dataStart + entry.compressedSize > bytes.length) {
      throw new Error(`Entri ZIP '${matchedKey}' terpotong atau rusak.`);
    }
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    const raw = await inflateZipEntry(entry.method, compressed);
    return decoder.decode(raw);
  };

  const sharedXml = await readText('xl/sharedStrings.xml');
  const sharedStrings = sharedXml ? parseSharedStringsXml(sharedXml) : [];
  const workbookXml = await readText('xl/workbook.xml');
  const relsXml = await readText('xl/_rels/workbook.xml.rels');

  const worksheetKey = resolveFirstWorksheetPath(files, workbookXml, relsXml);
  if (!worksheetKey) {
    throw new Error('Sheet worksheet tidak ditemukan di dalam file XLSX.');
  }
  const sheetXml = await readText(worksheetKey);
  if (!sheetXml) {
    throw new Error('Gagal membaca worksheet XLSX.');
  }
  return parseWorksheetXmlMatrix(sheetXml, sharedStrings);
}

function parseNumericCell(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const hasCurrencyPrefix = /rp/i.test(trimmed);
  let numStr = trimmed.replace(/[^0-9.,-]/g, '');
  if (!numStr) return fallback;

  const hasComma = numStr.includes(',');
  const hasDot = numStr.includes('.');

  if (hasComma && hasDot) {
    const lastComma = numStr.lastIndexOf(',');
    const lastDot = numStr.lastIndexOf('.');
    if (lastComma > lastDot) {
      // Indonesian format: 1.250.000,50
      numStr = numStr.replace(/\./g, '').replace(',', '.');
    } else {
      // Standard format: 1,250,000.50
      numStr = numStr.replace(/,/g, '');
    }
  } else if (hasComma) {
    const commaParts = numStr.split(',');
    if (commaParts.length === 2 && commaParts[1].length > 0 && commaParts[1].length <= 2) {
      numStr = numStr.replace(',', '.');
    } else {
      numStr = numStr.replace(/,/g, '');
    }
  } else if (hasDot) {
    const dotParts = numStr.split('.');
    if (dotParts.length > 2) {
      // Multiple thousand separators: 1.250.000
      numStr = numStr.replace(/\./g, '');
    } else if (hasCurrencyPrefix && dotParts.length === 2 && dotParts[1].length === 3) {
      // Currency text like "Rp 42.000"
      numStr = numStr.replace(/\./g, '');
    }
  }

  const parsed = Number(numStr);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseExpiryDateCell(raw: string | undefined): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const dmyMatch = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(trimmed);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    if (Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31) {
      return `${year}-${month}-${day}`;
    }
  }

  const numericSerial = Number(trimmed);
  if (Number.isFinite(numericSerial) && numericSerial >= 20000 && numericSerial <= 80000) {
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(numericSerial) * 86_400_000;
    const d = new Date(utcMs);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  return undefined;
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function detectHeaderRowIndex(entity: ImportEntityType, matrix: string[][]): number {
  const maxScan = Math.min(matrix.length, 15);
  for (let r = 0; r < maxScan; r += 1) {
    const norm = matrix[r].map(normalizeHeader);
    const has = (...keys: string[]) => norm.some((h) => keys.some((k) => h.includes(k)));
    if (entity === 'barang' && has('sku') && has('namabarang', 'nama')) return r;
    if (entity === 'deposit' && has('kode') && (has('namaakun', 'nama', 'provider') || has('saldo'))) return r;
    if (entity === 'kas' && has('kode') && has('namarekening', 'nama')) return r;
    if (entity === 'supplier' && has('kode') && has('namasupplier', 'nama')) return r;
    if (entity === 'pelanggan' && has('kode') && has('namapelanggan', 'nama')) return r;
  }
  return 0;
}

export type ParsedImportResult =
  | {
      entity: 'barang';
      records: Array<Omit<ProductItem, 'id' | 'soldQty' | 'soldRevenue'>>;
      errors: string[];
      detectedHeaders?: string[];
    }
  | {
      entity: 'deposit';
      records: Array<Omit<DepositAccount, 'id'>>;
      errors: string[];
      detectedHeaders?: string[];
    }
  | {
      entity: 'kas';
      records: Array<Omit<CashAccount, 'id'>>;
      errors: string[];
      detectedHeaders?: string[];
    }
  | {
      entity: 'supplier';
      records: Array<Omit<SupplierRecord, 'id'>>;
      errors: string[];
      detectedHeaders?: string[];
    }
  | {
      entity: 'pelanggan';
      records: Array<Omit<CustomerRecord, 'id' | 'invoiceCount' | 'totalBilled' | 'totalPaid'>>;
      errors: string[];
      detectedHeaders?: string[];
    };

export function mapMatrixToImportRecords(
  entity: ImportEntityType,
  matrix: string[][]
): ParsedImportResult {
  if (matrix.length < 2) {
    return {
      entity,
      records: [],
      errors: ['File harus memiliki minimal 1 baris header dan 1 baris data.'],
      detectedHeaders: matrix[0] ?? [],
    } as ParsedImportResult;
  }

  const headerRowIndex = detectHeaderRowIndex(entity, matrix);
  const rawHeaders = matrix[headerRowIndex] ?? [];
  const headers = rawHeaders.map(normalizeHeader);
  const findCol = (...candidates: string[]) =>
    headers.findIndex((h) => candidates.some((c) => h.includes(c)));

  const errors: string[] = [];

  if (entity === 'barang') {
    const idxSku = findCol('sku');
    const idxBarcode = findCol('barcode');
    const idxName = findCol('namabarang', 'nama');
    const idxJenis = findCol('jenisproduk', 'jenis');
    const idxType = findCol('mekanismestok', 'mekanisme', 'tipe', 'producttype');
    const idxCat = findCol('kategori');
    const idxBrand = findCol('merek', 'brand');
    const idxUnit = findCol('satuan', 'unit');
    const idxSup = findCol('supplier');
    const idxBuy = findCol('hargabeli', 'beli', 'hpp');
    const idxSell = findCol('hargajual', 'jual');
    const idxGudang = findCol('stokgudang', 'gudang');
    const idxToko = findCol('stoktoko', 'toko');
    const idxTotalStok = findCol('stokawal', 'stokqty', 'stok');
    const idxMin = findCol('minimum', 'min');
    const idxRack = findCol('rak', 'lokasi');
    const idxExp = findCol('masaaktif', 'expiry', 'kedaluwarsa');
    const idxWar = findCol('garansi', 'warranty');
    const idxDeposit = findCol('akundeposit', 'deposit');

    if (idxSku < 0 || idxName < 0) {
      return {
        entity: 'barang',
        records: [],
        errors: ['Kolom wajib SKU dan Nama Barang tidak ditemukan pada header.'],
        detectedHeaders: rawHeaders,
      };
    }

    const resolveImportedCategory = (rawCat: string, isDigital: boolean) => {
      const catNorm = normalizeImportReference(rawCat);
      const upperLabel = catNorm.label.toUpperCase();
      const upperCode = catNorm.code.toUpperCase();
      if (isDigital || upperCode === 'SLD' || upperLabel.includes('SALDO DIGITAL')) {
        return { code: 'SLD', name: 'Saldo Digital' };
      }
      if (upperCode === 'PRD' || upperLabel.includes('PERDANA')) {
        return { code: 'PRD', name: 'Perdana' };
      }
      if (upperCode === 'VCR' || upperLabel.includes('VOUCHER')) {
        return { code: 'VCR', name: 'Voucher Data' };
      }
      if (upperCode === 'AKS' || upperLabel.includes('AKSESORIS')) {
        return { code: 'AKS', name: 'Aksesoris' };
      }
      const cleanLabel = rawCat.replace(/\s*\([^)]+\)\s*$/, '').trim();
      const titleLabel = cleanLabel
        ? cleanLabel
            .toLowerCase()
            .replace(/\b\w/g, (ch) => ch.toUpperCase())
        : 'Umum';
      return {
        code: upperCode || 'UMM',
        name: titleLabel,
      };
    };

    const records: Array<Omit<ProductItem, 'id' | 'soldQty' | 'soldRevenue'>> = [];
    for (let r = headerRowIndex + 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const sku = (row[idxSku] ?? '').trim().toUpperCase();
      const name = (row[idxName] ?? '').trim();
      if (!sku || !name) {
        errors.push(`Baris ${r + 1}: SKU dan Nama Barang wajib diisi.`);
        continue;
      }

      const rawJenis = (idxJenis >= 0 ? row[idxJenis] : '').trim();
      const rawType = (idxType >= 0 ? row[idxType] : '').trim().toUpperCase();
      const rawCat = idxCat >= 0 ? row[idxCat] ?? '' : '';
      const catNorm = normalizeImportReference(rawCat);
      const isDigital =
        rawType.includes('DIGITAL') ||
        rawType === 'SLD' ||
        rawJenis.toUpperCase().includes('SALDO DIGITAL') ||
        catNorm.code === 'SLD' ||
        catNorm.label.includes('SALDO DIGITAL');
      const productType: ProductType = isDigital ? 'SALDO_DIGITAL' : 'FISIK';
      const resolvedCat = resolveImportedCategory(rawCat, isDigital);
      const cleanJenisProduk =
        rawJenis && rawJenis.toUpperCase() !== 'FISIK' && rawJenis.toUpperCase() !== 'SALDO_DIGITAL'
          ? rawJenis
          : resolvedCat.name;

      const brandNorm = normalizeImportReference(idxBrand >= 0 ? row[idxBrand] ?? 'UMUM' : 'UMUM');
      const supNorm = normalizeImportReference(idxSup >= 0 ? row[idxSup] ?? '' : '');

      const stockGudang = isDigital
        ? 0
        : Math.max(0, parseNumericCell(idxGudang >= 0 ? row[idxGudang] : undefined, 0));
      const fallbackStok =
        idxTotalStok >= 0 ? Math.max(0, parseNumericCell(row[idxTotalStok], 0)) : 0;
      const stockToko = isDigital
        ? 0
        : Math.max(
            0,
            parseNumericCell(idxToko >= 0 ? row[idxToko] : undefined, idxGudang >= 0 ? 0 : fallbackStok)
          );

      const validExpiry = parseExpiryDateCell(idxExp >= 0 ? row[idxExp] : undefined);
      const warrantyMonths = Math.max(
        0,
        Math.floor(parseNumericCell(idxWar >= 0 ? row[idxWar] : undefined, 0))
      );
      const depositHint = idxDeposit >= 0 ? (row[idxDeposit] ?? '').trim() : '';

      records.push({
        sku,
        barcode: (idxBarcode >= 0 ? row[idxBarcode] : '') || sku,
        name,
        jenisProduk: cleanJenisProduk,
        productType,
        categoryCode: resolvedCat.code,
        categoryName: resolvedCat.name,
        depositAccountName: isDigital && depositHint ? depositHint : undefined,
        brandName: brandNorm.label || 'UMUM',
        unitName: (idxUnit >= 0 ? row[idxUnit] : '') || (isDigital ? 'TRX' : 'PCS'),
        supplierName: supNorm.label || '-',
        purchasePrice: Math.max(0, parseNumericCell(idxBuy >= 0 ? row[idxBuy] : undefined, 0)),
        sellingPrice: Math.max(0, parseNumericCell(idxSell >= 0 ? row[idxSell] : undefined, 0)),
        stockGudang,
        stockToko,
        stockQty: isDigital ? 0 : stockGudang + stockToko,
        minimumStock: isDigital ? 0 : Math.max(0, parseNumericCell(idxMin >= 0 ? row[idxMin] : undefined, 0)),
        rackLocation: isDigital ? '-' : (idxRack >= 0 ? row[idxRack] : '') || 'TOKO',
        expiryDate: isDigital ? undefined : validExpiry,
        warrantyMonths: isDigital ? 0 : warrantyMonths,
        isActive: true,
      });
    }
    return { entity: 'barang', records, errors, detectedHeaders: rawHeaders };
  }

  if (entity === 'deposit') {
    const idxCode = findCol('kode');
    const idxProv = findCol('provider');
    const idxName = findCol('namaakun', 'nama', 'namasaldo');
    const idxBal = findCol('saldo');
    if (idxCode < 0 || (idxName < 0 && idxProv < 0)) {
      return {
        entity: 'deposit',
        records: [],
        errors: ['Kolom wajib Kode dan Nama Akun / Provider tidak ditemukan.'],
        detectedHeaders: rawHeaders,
      };
    }
    const records: Array<Omit<DepositAccount, 'id'>> = [];
    for (let r = headerRowIndex + 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const code = (row[idxCode] ?? '').trim().toUpperCase();
      const rawName = idxName >= 0 ? (row[idxName] ?? '').trim() : '';
      const rawProv = idxProv >= 0 ? (row[idxProv] ?? '').trim() : '';
      const accountName = rawName || rawProv;
      const provider = rawProv || accountName;
      if (!code || !accountName) {
        errors.push(`Baris ${r + 1}: Kode dan Nama Akun wajib diisi.`);
        continue;
      }
      records.push({
        code,
        provider,
        accountName,
        balance: Math.max(0, parseNumericCell(idxBal >= 0 ? row[idxBal] : undefined, 0)),
        isActive: true,
      });
    }
    return { entity: 'deposit', records, errors, detectedHeaders: rawHeaders };
  }

  if (entity === 'kas') {
    const idxCode = findCol('kode');
    const idxName = findCol('namarekening', 'nama');
    const idxType = findCol('jenis', 'tipe');
    const idxBal = findCol('saldo');
    if (idxCode < 0 || idxName < 0) {
      return {
        entity: 'kas',
        records: [],
        errors: ['Kolom wajib Kode dan Nama Rekening tidak ditemukan.'],
        detectedHeaders: rawHeaders,
      };
    }
    const records: Array<Omit<CashAccount, 'id'>> = [];
    for (let r = headerRowIndex + 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const code = (row[idxCode] ?? '').trim().toUpperCase();
      const name = (row[idxName] ?? '').trim();
      const rawType = (idxType >= 0 ? row[idxType] : 'BANK').trim().toUpperCase();
      const type: CashAccount['type'] =
        rawType === 'TUNAI' || rawType === 'EWALLET' || rawType === 'QRIS'
          ? rawType
          : 'BANK';
      if (!code || !name) {
        errors.push(`Baris ${r + 1}: Kode dan Nama Rekening wajib diisi.`);
        continue;
      }
      records.push({
        code,
        name,
        type,
        balance: Math.max(0, parseNumericCell(idxBal >= 0 ? row[idxBal] : undefined, 0)),
        isActive: true,
      });
    }
    return { entity: 'kas', records, errors, detectedHeaders: rawHeaders };
  }

  if (entity === 'supplier') {
    const idxCode = findCol('kode');
    const idxName = findCol('namasupplier', 'nama');
    const idxPhone = findCol('telepon', 'hp', 'telp');
    const idxAddr = findCol('alamat');
    const idxTerm = findCol('termin', 'hari');
    if (idxCode < 0 || idxName < 0) {
      return {
        entity: 'supplier',
        records: [],
        errors: ['Kolom wajib Kode dan Nama Supplier tidak ditemukan.'],
        detectedHeaders: rawHeaders,
      };
    }
    const records: Array<Omit<SupplierRecord, 'id'>> = [];
    for (let r = headerRowIndex + 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const code = (row[idxCode] ?? '').trim().toUpperCase();
      const name = (row[idxName] ?? '').trim();
      if (!code || !name) {
        errors.push(`Baris ${r + 1}: Kode dan Nama Supplier wajib diisi.`);
        continue;
      }
      records.push({
        code,
        name,
        phone: (idxPhone >= 0 ? row[idxPhone] : '') || '-',
        address: (idxAddr >= 0 ? row[idxAddr] : '') || '-',
        paymentTermDays: Math.max(0, Math.floor(parseNumericCell(idxTerm >= 0 ? row[idxTerm] : undefined, 0))),
        isActive: true,
      });
    }
    return { entity: 'supplier', records, errors, detectedHeaders: rawHeaders };
  }

  const idxCode = findCol('kode');
  const idxName = findCol('namapelanggan', 'nama');
  const idxPhone = findCol('telepon', 'hp', 'telp');
  const idxLevel = findCol('level');
  const idxDisc = findCol('diskon');
  const idxPiutang = findCol('piutang');
  const idxPoin = findCol('poin');
  if (idxCode < 0 || idxName < 0) {
    return {
      entity: 'pelanggan',
      records: [],
      errors: ['Kolom wajib Kode dan Nama Pelanggan tidak ditemukan.'],
      detectedHeaders: rawHeaders,
    };
  }

  const records: Array<Omit<CustomerRecord, 'id' | 'invoiceCount' | 'totalBilled' | 'totalPaid'>> = [];
  for (let r = headerRowIndex + 1; r < matrix.length; r += 1) {
    const row = matrix[r];
    const code = (row[idxCode] ?? '').trim().toUpperCase();
    const name = (row[idxName] ?? '').trim();
    const rawLevel = (idxLevel >= 0 ? row[idxLevel] : 'BARU').trim().toUpperCase();
    const level: CustomerLevel =
      rawLevel === 'LOYAL' || rawLevel === 'VIP' ? rawLevel : 'BARU';
    if (!code || !name) {
      errors.push(`Baris ${r + 1}: Kode dan Nama Pelanggan wajib diisi.`);
      continue;
    }
    records.push({
      code,
      name,
      phone: (idxPhone >= 0 ? row[idxPhone] : '') || '-',
      level,
      customDiscountPercent: Math.min(
        50,
        Math.max(0, parseNumericCell(idxDisc >= 0 ? row[idxDisc] : undefined, 0))
      ),
      receivableBalance: Math.max(0, parseNumericCell(idxPiutang >= 0 ? row[idxPiutang] : undefined, 0)),
      pointsBalance: Math.max(0, Math.floor(parseNumericCell(idxPoin >= 0 ? row[idxPoin] : undefined, 0))),
      consentGranted: true,
      isActive: true,
    });
  }
  return { entity: 'pelanggan', records, errors, detectedHeaders: rawHeaders };
}

export async function parseSpreadsheetFile(
  entity: ImportEntityType,
  file: { name: string; text?: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }
): Promise<ParsedImportResult> {
  const lower = file.name.toLowerCase();
  const ab = await file.arrayBuffer();
  const buf = new Uint8Array(ab);

  const isZipMagic =
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06));

  const isLegacyXlsMagic =
    buf.length >= 4 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0;

  if (isLegacyXlsMagic || (lower.endsWith('.xls') && !isZipMagic)) {
    return {
      entity,
      records: [],
      errors: [
        'Format Excel lama (.xls) tidak didukung. Simpan ulang file sebagai Excel (.xlsx) atau CSV (.csv).',
      ],
    } as ParsedImportResult;
  }

  if (lower.endsWith('.xlsx') || isZipMagic) {
    const matrix = await parseXlsxMatrix(buf);
    return mapMatrixToImportRecords(entity, matrix);
  }

  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const content = new TextDecoder('utf-8').decode(buf);
    const matrix = parseCsvMatrix(content);
    return mapMatrixToImportRecords(entity, matrix);
  }

  return {
    entity,
    records: [],
    errors: ['Format file tidak didukung. Gunakan file Excel (.xlsx) atau CSV (.csv).'],
  } as ParsedImportResult;
}
