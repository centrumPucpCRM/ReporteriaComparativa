import { compararNombre, reglaNombre, veredictoNombre } from "@/lib/identidad/texto";

export interface FilaCandidato {
  documento: string;
  nombre: string;
  coincidencia: string;
  /** Personas: la palabra escrita de 4+ letras que menos se parece. */
  peor_palabra?: string;
  /** "sí" o "no: …" (las dos reglas). */
  pasa?: string;
  /** Solo en ¿Alguno ≥X% en Oracle?: qué se encontró en Oracle. */
  oracle?: string;
}

/**
 * Las filas de candidatos de un evento (Buscar … por nombre: `top`; ¿Alguno ≥X% en Oracle?: `candidatos`) y la
 * regla con que se juzgaron. Un evento de Buscar DNI por nombre anterior a que el log guardara la peor palabra
 * se recalcula con la misma regla (texto.ts) desde el nombre buscado: así nunca se ve solo el total.
 */
export function filasCandidatos(d: Record<string, unknown>, paso: string): { filas: FilaCandidato[]; regla?: string } {
  const filas = Array.isArray(d.top) ? (d.top as FilaCandidato[]) : Array.isArray(d.candidatos) ? (d.candidatos as FilaCandidato[]) : [];
  const regla = typeof d.regla === "string" ? d.regla : undefined;
  if (paso !== "BUSCAR_DNI_POR_NOMBRE" || !filas.length || filas.some((f) => f.pasa) || typeof d.busqueda !== "string") return { filas, regla };
  const busqueda = d.busqueda;
  return {
    regla: `${reglaNombre()} · recalculado: este evento es anterior a que el log guardara la peor palabra`,
    filas: filas.map((f) => {
      const c = compararNombre(busqueda, f.nombre);
      return { ...f, coincidencia: `${Math.round(c.puntaje * 100)}%`, peor_palabra: `${Math.round(c.peorPalabra * 100)}%`, pasa: veredictoNombre(c) };
    }),
  };
}

/** Candidatos con las dos reglas a la vista: total, peor palabra, si pasa y (al confirmar) qué hay en Oracle. */
export default function TablaCandidatos({ filas, regla }: { filas: FilaCandidato[]; regla?: string }) {
  if (!filas.length) return null;
  const conRegla = filas.some((f) => f.pasa);
  const conOracle = filas.some((f) => f.oracle && f.oracle !== "—");
  // Sin veredicto (p. ej. empresas) el total no se pinta como aprobado: solo el veredicto dice si pasa.
  return (
    <div className="space-y-1">
      {regla && <p className="text-[11px] text-gray-500">Regla: {regla}</p>}
      <div className="overflow-x-auto rounded-lg border border-gray-200">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 text-left font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-3 py-2">Documento</th>
              <th className="px-3 py-2">Nombre oficial</th>
              <th className="px-3 py-2 text-right">Total</th>
              {conRegla && <th className="px-3 py-2 text-right">Peor palabra</th>}
              {conRegla && <th className="px-3 py-2">¿Pasa?</th>}
              {conOracle && <th className="px-3 py-2">Oracle</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filas.map((f) => {
              const pasa = conRegla && f.pasa === "sí";
              return (
                <tr key={f.documento} className={f.oracle?.startsWith("ELEGIDO") ? "bg-emerald-50" : ""}>
                  <td className="px-3 py-1.5 font-mono text-gray-900">{f.documento}</td>
                  <td className="px-3 py-1.5 text-gray-700">{f.nombre}</td>
                  <td className={`px-3 py-1.5 text-right font-semibold ${pasa ? "text-emerald-700" : "text-gray-700"}`}>{f.coincidencia}</td>
                  {conRegla && (
                    <td className={`px-3 py-1.5 text-right ${parseInt(f.peor_palabra ?? "100") >= 80 ? "text-gray-700" : "font-semibold text-red-600"}`}>{f.peor_palabra}</td>
                  )}
                  {conRegla && <td className={`px-3 py-1.5 ${pasa ? "font-semibold text-emerald-700" : "text-red-600"}`}>{f.pasa}</td>}
                  {conOracle && <td className="px-3 py-1.5 text-gray-600">{f.oracle}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
