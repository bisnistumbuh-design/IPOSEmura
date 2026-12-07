import { formatRupiah } from '../utils/formatters';

interface DoughnutChartProps {
  saldoDigital: number;
  barangFisik: number;
  periodLabel: string;
}

export function DoughnutChart({
  saldoDigital,
  barangFisik,
  periodLabel,
}: DoughnutChartProps) {
  const total = Math.max(0, saldoDigital + barangFisik);
  const digitalPct = total > 0 ? (saldoDigital / total) * 100 : 0;
  const fisikPct = total > 0 ? 100 - digitalPct : 0;

  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-slate-900">
            Komposisi Pendapatan
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Saldo Digital vs Barang Fisik · {periodLabel}
          </p>
        </div>
      </div>

      <div className="my-5 flex flex-col items-center gap-6 sm:flex-row sm:justify-around">
        <div className="relative h-48 w-48 shrink-0">
          <svg
            viewBox="0 0 192 192"
            className="h-full w-full -rotate-90"
            role="img"
            aria-label={`Komposisi pendapatan: Saldo Digital ${digitalPct.toFixed(1)}%, Barang Fisik ${fisikPct.toFixed(1)}%`}
          >
            <circle
              cx="96"
              cy="96"
              r={72}
              fill="none"
              stroke="#F99B17"
              strokeWidth="20"
            />
            <circle
              cx="96"
              cy="96"
              r={72}
              fill="none"
              stroke="#0B5B43"
              strokeWidth="20"
              strokeDasharray={`${(digitalPct / 100) * (2 * Math.PI * 72)} ${2 * Math.PI * 72}`}
              strokeLinecap="butt"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
            <span className="text-[11px] font-medium text-slate-500">Total Omzet</span>
            <span className="mt-0.5 font-mono text-[11px] font-bold text-slate-900 tabular-nums">
              {formatRupiah(total)}
            </span>
          </div>
        </div>

        <div className="w-full max-w-xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div className="flex items-center gap-2.5">
              <span className="h-3 w-3 rounded-sm bg-[#0B5B43]" aria-hidden="true" />
              <span className="text-sm font-medium text-slate-700">Saldo Digital</span>
            </div>
            <div className="text-right">
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatRupiah(saldoDigital)}
              </div>
              <div className="font-mono text-xs text-slate-500 tabular-nums">
                {digitalPct.toFixed(1)}%
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span className="h-3 w-3 rounded-sm bg-[#F99B17]" aria-hidden="true" />
              <span className="text-sm font-medium text-slate-700">Barang Fisik</span>
            </div>
            <div className="text-right">
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatRupiah(barangFisik)}
              </div>
              <div className="font-mono text-xs text-slate-500 tabular-nums">
                {fisikPct.toFixed(1)}%
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
