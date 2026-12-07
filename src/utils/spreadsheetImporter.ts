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

  const firstLine = cleaned.split(/\r?\n/)[0] ?? '';
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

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
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      await writer.write(copy);
      await writer.close();
      const ab = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(ab);
    }
    throw new Error('Browser tidak mendukung dekompresi DEFLATE untuk file XLSX ini.');
  }
  throw new Error(`Metode kompresi ZIP tidak didukung (kode ${compressionMethod}).`);
}

function parseSharedStringsXml(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const tParts: string[] = [];
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      tParts.push(decodeXmlEntities(tMatch[1]));
    }
    result.push(tParts.join(''));
  }
  return result;
}

function parseWorksheetXmlMatrix(xml: string, sharedStrings: string[]): string[][] {
  const matrix: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let fallbackCol = 0;

    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const colIdx = refMatch ? columnRefToIndex(refMatch[1]) : fallbackCol;
      fallbackCol = Math.max(fallbackCol + 1, colIdx + 1);

      const cellType = typeMatch ? typeMatch[1] : 'n';
      let value = '';

      if (cellType === 'inlineStr') {
        const tParts: string[] = [];
        const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(inner)) !== null) {
          tParts.push(decodeXmlEntities(tMatch[1]));
        }
        value = tParts.join('');
      } else {
        const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number(rawV);
          value = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'TRUE' : 'FALSE';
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
    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    files.set(name, { method, compressedSize, localOffset });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  const readText = async (targetPath: string): Promise<string | null> => {
    const entry = files.get(targetPath);
    if (!entry) return null;
    const off = entry.localOffset;
    if (off + 30 > bytes.length || view.getUint32(off, true) !== 0x04034b50) {
      return null;
    }
    const lNameLen = view.getUint16(off + 26, true);
    const lExtraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + lNameLen + lExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    const raw = await inflateZipEntry(entry.method, compressed);
    return decoder.decode(raw);
  };

  const sharedXml = await readText('xl/sharedStrings.xml');
  const sharedStrings = sharedXml ? parseSharedStringsXml(sharedXml) : [];

  const worksheetKey =
    files.has('xl/worksheets/sheet1.xml')
      ? 'xl/worksheets/sheet1.xml'
      : Array.from(files.keys()).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));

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
  const cleaned = raw.replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export type ParsedImportResult =
  | {
      entity: 'barang';
      records: Array<Omit<ProductItem, 'id' | 'soldQty' | 'soldRevenue'>>;
      errors: string[];
    }
  | {
      entity: 'deposit';
      records: Array<Omit<DepositAccount, 'id'>>;
      errors: string[];
    }
  | {
      entity: 'kas';
      records: Array<Omit<CashAccount, 'id'>>;
      errors: string[];
    }
  | {
      entity: 'supplier';
      records: Array<Omit<SupplierRecord, 'id'>>;
      errors: string[];
    }
  | {
      entity: 'pelanggan';
      records: Array<Omit<CustomerRecord, 'id' | 'invoiceCount' | 'totalBilled' | 'totalPaid'>>;
      errors: string[];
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
    } as ParsedImportResult;
  }

  const headers = matrix[0].map(normalizeHeader);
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
    for (let r = 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const sku = (row[idxSku] ?? '').trim().toUpperCase();
      const name = (row[idxName] ?? '').trim();
      if (!sku || !name) {
        errors.push(`Baris ${r + 1}: SKU dan Nama Barang wajib diisi.`);
        continue;
      }

      const rawJenis = (idxJenis >= 0 ? row[idxJenis] : '').trim();
      const rawType = (idxType >= 0 ? row[idxType] : '').trim().toUpperCase();
      const rawCat = idxCat >= 0 ? row[idxCat] : '';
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

      const brandNorm = normalizeImportReference(idxBrand >= 0 ? row[idxBrand] : 'UMUM');
      const supNorm = normalizeImportReference(idxSup >= 0 ? row[idxSup] : '');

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

      const rawExpiry = idxExp >= 0 ? (row[idxExp] ?? '').trim() : '';
      const validExpiry = /^\d{4}-\d{2}-\d{2}$/.test(rawExpiry) ? rawExpiry : undefined;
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
    return { entity: 'barang', records, errors };
  }

  if (entity === 'deposit') {
    const idxCode = findCol('kode');
    const idxProv = findCol('provider');
    const idxName = findCol('namaakun', 'nama');
    const idxBal = findCol('saldo');
    if (idxCode < 0 || idxName < 0) {
      return {
        entity: 'deposit',
        records: [],
        errors: ['Kolom wajib Kode dan Nama Akun tidak ditemukan.'],
      };
    }
    const records: Array<Omit<DepositAccount, 'id'>> = [];
    for (let r = 1; r < matrix.length; r += 1) {
      const row = matrix[r];
      const code = (row[idxCode] ?? '').trim().toUpperCase();
      const accountName = (row[idxName] ?? '').trim();
      const provider = (idxProv >= 0 ? row[idxProv] : '').trim() || accountName;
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
    return { entity: 'deposit', records, errors };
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
      };
    }
    const records: Array<Omit<CashAccount, 'id'>> = [];
    for (let r = 1; r < matrix.length; r += 1) {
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
    return { entity: 'kas', records, errors };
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
      };
    }
    const records: Array<Omit<SupplierRecord, 'id'>> = [];
    for (let r = 1; r < matrix.length; r += 1) {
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
    return { entity: 'supplier', records, errors };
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
    };
  }

  const records: Array<Omit<CustomerRecord, 'id' | 'invoiceCount' | 'totalBilled' | 'totalPaid'>> = [];
  for (let r = 1; r < matrix.length; r += 1) {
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
  return { entity: 'pelanggan', records, errors };
}

export async function parseSpreadsheetFile(
  entity: ImportEntityType,
  file: { name: string; text?: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }
): Promise<ParsedImportResult> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const content = file.text
      ? await file.text()
      : new TextDecoder('utf-8').decode(await file.arrayBuffer());
    const matrix = parseCsvMatrix(content);
    return mapMatrixToImportRecords(entity, matrix);
  }
  if (lower.endsWith('.xlsx')) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const matrix = await parseXlsxMatrix(buf);
    return mapMatrixToImportRecords(entity, matrix);
  }
  return {
    entity,
    records: [],
    errors: ['Format file tidak didukung. Gunakan file Excel (.xlsx) atau CSV (.csv).'],
  } as ParsedImportResult;
}
