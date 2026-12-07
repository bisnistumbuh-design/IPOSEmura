import React, { useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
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

  const [entity, setEntity] = useState<ImportEntityType>('barang');
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedImportResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const meta = IMPORT_ENTITY_CONFIG[entity];

  const handleSelectEntity = (next: ImportEntityType) => {
    setEntity(next);
    setParsed(null);
    setSelectedFileName('');
    setFeedback(null);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setFeedback(null);
    if (!file) return;
    setSelectedFileName(file.name);
    try {
      const result = await parseSpreadsheetFile(entity, file);
      setParsed(result);
    } catch (err) {
      setParsed({
        entity,
        records: [],
        errors: [err instanceof Error ? err.message : 'Gagal membaca file spreadsheet.'],
      } as ParsedImportResult);
    }
  };

  const handleCommitImport = async () => {
    if (!parsed || parsed.records.length === 0) return;
    setSubmitting(true);
    setFeedback(null);
    const res = await importMasterBatch(parsed);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setParsed(null);
      setSelectedFileName('');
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
            Unduh template resmi Excel/CSV, isi data awal Barang, Akun Deposit, Rekening KAS, Supplier, atau Pelanggan, lalu unggah untuk divalidasi dan disimpan massal.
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

        {/* Upload Area */}
        <div className="rounded-xl border-2 border-dashed border-slate-300 bg-white p-5 text-center space-y-3">
          <Upload className="mx-auto h-6 w-6 text-[#0B5B43]" aria-hidden="true" />
          <div className="text-xs text-slate-700">
            <label
              htmlFor="master-import-file"
              className="cursor-pointer font-bold text-[#0B5B43] hover:underline"
            >
              Pilih file .xlsx atau .csv untuk {meta.label}
            </label>
            <input
              id="master-import-file"
              type="file"
              accept=".xlsx,.csv,.txt"
              onChange={handleFileChange}
              className="sr-only"
            />
            {selectedFileName && (
              <div className="mt-1 font-mono text-[11px] text-slate-500">
                File dipilih: {selectedFileName}
              </div>
            )}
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

        {/* Hasil Validasi & Pratinjau Impor */}
        {parsed && (
          <div className="space-y-4">
            {parsed.errors.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1">
                <div className="font-bold">Catatan Validasi ({parsed.errors.length}):</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {parsed.errors.slice(0, 8).map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs font-semibold text-slate-800">
                Data siap diimpor: <span className="font-mono text-[#0B5B43]">{parsed.records.length} baris valid</span>
              </div>
              <button
                type="button"
                disabled={submitting || parsed.records.length === 0}
                onClick={handleCommitImport}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {submitting
                    ? 'Memproses Impor...'
                    : `Proses Impor Massal (${parsed.records.length} Data)`}
                </span>
              </button>
            </div>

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
