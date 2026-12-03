/** Una fila de `detalle.campos` de Crear contacto / Actualizar contacto (ver FilaCampo en eloqua-oracle-contacto.ts). */
export interface FilaCampo {
  etiqueta: string;
  valor: string;
  resultado: "escrito" | "sin cambio" | "no enviado" | "falló";
  motivo?: string;
  original?: string;
  esencial?: boolean;
}

export function filasCampos(d: Record<string, unknown> | null | undefined): FilaCampo[] {
  return Array.isArray(d?.campos) ? (d!.campos as FilaCampo[]) : [];
}

const ESTILO: Record<FilaCampo["resultado"], { texto: string; clase: string }> = {
  escrito: { texto: "✔ escrito", clase: "text-emerald-700" },
  "sin cambio": { texto: "= sin cambio", clase: "text-gray-500" },
  "no enviado": { texto: "○ no se envió", clase: "text-amber-700" },
  falló: { texto: "✘ falló", clase: "font-semibold text-red-700" },
};

/** Cada campo del contacto con lo que pasó en Oracle y, si no se guardó, por qué (en palabras simples y el original). */
export default function TablaCampos({ filas, observaciones }: { filas: FilaCampo[]; observaciones?: string }) {
  if (!filas.length) return null;
  const malas = filas.filter((f) => f.resultado === "falló").length;
  return (
    <div className="space-y-1">
      {observaciones && <p className={`rounded-md px-2 py-1 text-[11px] ${malas ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-800"}`}>{observaciones}</p>}
      <div className="rounded-lg border border-gray-200">
        <table className="w-full table-fixed text-xs">
          <thead className="bg-gray-50 text-left font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-2 py-1.5">Campo · valor</th>
              <th className="px-2 py-1.5">Resultado</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filas.map((f, i) => (
              <tr key={`${f.etiqueta}-${i}`} className={`align-top ${f.resultado === "falló" ? "bg-red-50/60" : ""}`}>
                <td className="w-1/2 px-2 py-1.5">
                  <div className="text-gray-800">
                    {f.etiqueta}
                    {f.esencial && <span className="ml-1 text-[10px] text-gray-400">(esencial)</span>}
                  </div>
                  <div className="break-all font-mono text-[11px] text-gray-600">{f.valor || "—"}</div>
                </td>
                <td className="break-words px-2 py-1.5">
                  <span className={ESTILO[f.resultado]?.clase}>{ESTILO[f.resultado]?.texto ?? f.resultado}</span>
                  {f.motivo && <div className="text-[11px] text-gray-600">{f.motivo}</div>}
                  {f.original && (
                    <details className="text-[10px] text-gray-400">
                      <summary className="cursor-pointer">mensaje de Oracle</summary>
                      <span className="break-words font-mono">{f.original}</span>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
