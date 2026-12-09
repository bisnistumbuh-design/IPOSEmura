import React, { useRef, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, RotateCcw, Upload } from 'lucide-react';
import { useEmuraData } from '../../context/EmuraDataContext';
import { formatNumberId, formatRupiah } from '../../utils/formatters';
import {
  downloadImportTemplate,
  IMPORT_ENTITY_CONFIG,
  parseSpreadsheetFile,
  type ImportEntityType,
  type ParsedImportResult,
} from '../../utils/spreadsheetImporter';

const ENTITY_ORDER: ImportEntityType[] = ['barang', 'deposit', 'kas', 'supplier', 'pelanggan'];

export function MasterImportTab() {
  const { importMasterBatch } = useEmuraData();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const parseSeqRef = useRef(0);

  const [entity, setEntity] = useState<ImportEntityType>('barang');
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedImportResult | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const meta = IMPORT_ENTITY_CONFIG[entity];

  const handleSelectEntity = (next: ImportEntityType) => {
    parseSeqRef.current += 1;
    setEntity(next);
    setParsed(null);
    setIsParsing(false);
    setSelectedFileName('');
    setFeedback(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const processSelectedFile = async (file: File) => {
    const seq = ++parseSeqRef.current;
    setFeedback(null);
    setParsed(null);
    setSelectedFileName(file.name);
    setIsParsing(true);
    try {
      const result = await parseSpreadsheetFile(entity, file);
      if (seq !== parseSeqRef.current) return;
      setParsed(result);
    } catch (err) {
      if (seq !== parseSeqRef.current) return;
      setParsed({
        entity,
        records: [],
        errors: [err instanceof Error ? err.message : 'Gagal membaca file spreadsheet.'],
      } as ParsedImportResult);
    } finally {
      if (seq === parseSeqRef.current) {
        setIsParsing(false);
      }
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    if (!file) return;
    try {
      await processSelectedFile(file);
    } finally {
      // Reset input value agar file dengan nama sama tetap memicu onChange setelah diedit
      inputEl.value = '';
    }
  };

  const handleDropFile = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await processSelectedFile(file);
  };

  const handleResetUpload = () => {
    parseSeqRef.current += 1;
    setParsed(null);
    setIsParsing(false);
    setSelectedFileName('');
    setFeedback(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleCommitImport = async () => {
    if (!parsed || parsed.records.length === 0) return;
    setSubmitting(true);
    setFeedback(null);
    const res = await importMasterBatch(parsed, { updateExisting });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setParsed(null);
      setSelectedFileName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <section className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Impor Massal Master Data (.xlsx / .csv)
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Unduh template resmi Excel/CSV, isi data awal Barang, Akun Deposit, Rekening KAS, Supplier, atau Pelanggan, unggah file, lalu klik tombol <strong>Import Data</strong> untuk menyimpan ke database.
          </p>
        </div>

        {/* Pilihan Jenis Data Impor */}
        <div className="flex flex-wrap gap-2">
          {ENTITY_ORDER.map((key) => {
            const cfg = IMPORT_ENTITY_CONFIG[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleSelectEntity(key)}
                className={`rounded-lg px-3.5 py-2 text-xs font-bold transition-colors ${
                  entity === key
                    ? 'bg-[#0B5B43] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* Detail Template & Unduh */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-slate-900">{meta.label}</div>
              <p className="mt-0.5 text-slate-600">{meta.description}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => downloadImportTemplate(entity, 'xlsx')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5B43] px-3 text-xs font-semibold text-white hover:bg-[#084432]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Unduh Template Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => downloadImportTemplate(entity, 'csv')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Unduh Template CSV (.csv)</span>
              </button>
            </div>
          </div>

          <div className="text-[11px] text-slate-500">
            Urutan kolom: <span className="font-mono text-slate-700">{meta.headers.join(' | ')}</span>
          </div>
        </div>

        {/* Upload Area (Klik atau Tarik & Lepas) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDropFile}
          className={`rounded-xl border-2 border-dashed p-5 text-center space-y-3 transition-colors ${
            isDragging
              ? 'border-[#0B5B43] bg-emerald-50/60'
              : 'border-slate-300 bg-white'
          }`}
        >
          <Upload className="mx-auto h-6 w-6 text-[#0B5B43]" aria-hidden="true" />
          <div className="space-y-2 text-xs text-slate-700">
            <div>
              Tarik &amp; lepas file Excel/CSV ke kotak ini atau pilih langsung untuk{' '}
              <span className="font-bold text-slate-900">{meta.label}</span>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <label
                htmlFor="master-import-file"
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#0B5B43] bg-emerald-50/60 px-4 text-xs font-bold text-[#0B5B43] hover:bg-emerald-100"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{selectedFileName ? 'Ganti File .xlsx / .csv' : 'Pilih File .xlsx atau .csv'}</span>
              </label>
              {selectedFileName && (
                <button
                  type="button"
                  onClick={handleResetUpload}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              )}
            </div>
            <input
              ref={fileInputRef}
              id="master-import-file"
              type="file"
              accept=".xlsx,.csv,.txt"
              onChange={handleFileChange}
              className="sr-only"
            />
            {selectedFileName && (
              <div className="pt-1 font-mono text-[11px] text-slate-600">
                File aktif: <span className="font-semibold text-slate-900">{selectedFileName}</span>
              </div>
            )}
          </div>
        </div>

        {/* Panel Aksi Impor Langsung Setelah File Diupload */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
          <div className="space-y-1.5 text-xs">
            <div className="font-bold text-slate-900">
              {isParsing
                ? `Membaca file ${selectedFileName}...`
                : parsed
                  ? parsed.records.length > 0
                    ? `${parsed.records.length} baris data ${meta.label} siap masuk ke sistem EMURA APP`
                    : 'File telah dibaca, namun belum ada baris data valid untuk diimpor'
                  : 'Unggah file .xlsx atau .csv di atas untuk mengaktifkan tombol Import Data'}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-700">
              <input
                type="checkbox"
                checked={updateExisting}
                onChange={(e) => setUpdateExisting(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-[#0B5B43] focus:ring-[#0B5B43]"
              />
              <span>
                Perbarui data jika Kode / SKU sudah terdaftar di sistem (jika tidak dicentang, duplikat akan dilewati)
              </span>
            </label>
          </div>

          <button
            type="button"
            disabled={isParsing || submitting || !parsed || parsed.records.length === 0}
            onClick={handleCommitImport}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white shadow-sm hover:bg-[#084432] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
          >
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Menyimpan...' : 'Import Data'}</span>
          </button>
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

        {/* Hasil Validasi & Pratinjau Impor */}
        {parsed && (
          <div className="space-y-4">
            {parsed.errors.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1.5">
                <div className="font-bold">Catatan Validasi ({parsed.errors.length}):</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {parsed.errors.slice(0, 8).map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
                {parsed.records.length === 0 && parsed.detectedHeaders && parsed.detectedHeaders.length > 0 && (
                  <div className="pt-1 text-[11px] text-amber-900">
                    Header terbaca di file:{' '}
                    <span className="font-mono font-semibold">
                      {parsed.detectedHeaders.filter(Boolean).join(' | ')}
                    </span>
                  </div>
                )}
              </div>
            )}

            {parsed.records.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Kode / SKU</th>
                      <th className="px-3 py-2 font-semibold">Nama</th>
                      <th className="px-3 py-2 font-semibold">Detail</th>
                      <th className="px-3 py-2 font-semibold text-right">Nilai / Stok</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parsed.records.slice(0, 15).map((rec, idx) => {
                      if (parsed.entity === 'barang') {
                        const r = parsed.records[idx];
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-mono">{r.sku}</td>
                            <td className="px-3 py-2 font-medium">{r.name}</td>
                            <td className="px-3 py-2 text-slate-600">
                              {r.categoryName} ({r.categoryCode}) ·{' '}
                              {r.jenisProduk ? `${r.jenisProduk} (${r.productType})` : r.productType}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              Gudang {formatNumberId(r.stockGudang ?? 0)} / Toko{' '}
                              {formatNumberId(r.stockToko ?? 0)} · Jual {formatRupiah(r.sellingPrice)}
                            </td>
                          </tr>
                        );
                      }
                      if (parsed.entity === 'deposit') {
                        const r = parsed.records[idx];
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-mono">{r.code}</td>
                            <td className="px-3 py-2 font-medium">{r.accountName}</td>
                            <td className="px-3 py-2 text-slate-600">{r.provider}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatRupiah(r.balance)}
                            </td>
                          </tr>
                        );
                      }
                      if (parsed.entity === 'kas') {
                        const r = parsed.records[idx];
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-mono">{r.code}</td>
                            <td className="px-3 py-2 font-medium">{r.name}</td>
                            <td className="px-3 py-2 text-slate-600">{r.type}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatRupiah(r.balance)}
                            </td>
                          </tr>
                        );
                      }
                      if (parsed.entity === 'supplier') {
                        const r = parsed.records[idx];
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-mono">{r.code}</td>
                            <td className="px-3 py-2 font-medium">{r.name}</td>
                            <td className="px-3 py-2 text-slate-600">
                              {r.phone} · Termin {r.paymentTermDays} hr
                            </td>
                            <td className="px-3 py-2 text-right text-slate-500">{r.address}</td>
                          </tr>
                        );
                      }
                      const r = rec as (typeof parsed.records)[number] & {
                        code: string;
                        name: string;
                        level: string;
                        receivableBalance: number;
                        pointsBalance: number;
                      };
                      return (
                        <tr key={idx}>
                          <td className="px-3 py-2 font-mono">{r.code}</td>
                          <td className="px-3 py-2 font-medium">{r.name}</td>
                          <td className="px-3 py-2 text-slate-600">Level {r.level}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            Piutang {formatRupiah(r.receivableBalance)} · {r.pointsBalance} poin
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
