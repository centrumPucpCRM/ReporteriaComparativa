import { etiquetaPaso, formatoFecha, type PasoId } from "@/lib/eloqua-oracle";
import { buscarAuditorias, type RegistroAuditoria } from "@/lib/regla-ventas/datos";
import type { Auditoria, TrazaRegla } from "@/lib/regla-ventas/decidir";
import { AvisoError, Encabezado, Tarjeta } from "../_components/ui";

export const dynamic = "force-dynamic";

const ESTILO_RESULTADO: Record<RegistroAuditoria["resultado"], string> = {
  ASIGNADA: "bg-emerald-100 text-emerald-800",
  LEAD_NO_CREADO: "bg-amber-100 text-amber-800",
  SIN_ASESORA: "bg-red-100 text-red-800",
};

const celda = "px-2 py-1.5 align-top";
const cabecera = "px-2 py-1.5 text-left font-semibold text-gray-500";
const resaltar = (t: string) => (t.startsWith("ELEGID") ? "font-semibold text-emerald-700" : "text-gray-700");

function Registro({ r, abierto }: { r: RegistroAuditoria; abierto: boolean }) {
  const { auditoria, pasos, asignacion } = r.detalle as { auditoria: Auditoria | null; pasos: TrazaRegla[]; asignacion: Record<string, unknown> | null };
  return (
    <details open={abierto} className="rounded-xl border border-gray-200 bg-white">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${ESTILO_RESULTADO[r.resultado]}`}>{r.resultado}</span>
        <span className="font-semibold text-gray-900">{r.lead_number ? `Lead ${r.lead_number}` : "Sin lead"}</span>
        <span className="text-gray-500">{r.tipo_accion}</span>
        <span className="text-gray-500">Programa {r.codigo_crm}</span>
        <span className="text-gray-500">Contacto {r.contacto_party_number}</span>
        {r.rdv_party_number && <span className="text-gray-700">Asesora {r.rdv_party_number} · {r.via}</span>}
        <span className="ml-auto text-xs text-gray-400">{formatoFecha(r.created_at)}</span>
      </summary>

      <div className="space-y-5 border-t border-gray-100 px-4 py-4">
        {r.motivo && <p className="text-sm text-red-700">{r.motivo}</p>}

        <section>
          <h4 className="mb-2 text-sm font-bold text-gray-900">Camino de la regla</h4>
          <ol className="space-y-1.5">
            {pasos.map((p, i) => (
              <li key={`${p.paso}-${i}`} className="flex gap-2 text-sm">
                <span className="w-5 shrink-0 text-right text-gray-400">{i + 1}.</span>
                <span className={p.resultado === "ERROR" ? "text-red-700" : "text-gray-800"}>
                  <span className="font-semibold">{etiquetaPaso(p.paso as PasoId)}:</span> {p.texto}
                </span>
              </li>
            ))}
          </ol>
          {!pasos.length && <p className="text-sm text-gray-500">La regla falló antes de evaluar.</p>}
        </section>

        {auditoria && (
          <>
            <p className="text-xs text-gray-500">
              Cartera + JP: <span className="font-mono">{auditoria.clave}</span> · Grado {auditoria.programa.grado} · Control de evento: {String(auditoria.control_evento)}
            </p>

            <section className="overflow-x-auto">
              <h4 className="mb-2 text-sm font-bold text-gray-900">Vendedores ({auditoria.vendedores.length})</h4>
              <table className="w-full text-xs">
                <thead className="border-b border-gray-200">
                  <tr>
                    <th className={cabecera}>Vendedor</th>
                    <th className={cabecera}>Estado</th>
                    <th className={cabecera}>Ruleta</th>
                    <th className={cabecera}>Peso</th>
                    <th className={cabecera}>Esfuerzo</th>
                    <th className={cabecera}>Qué pasó</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {auditoria.vendedores.map((v) => (
                    <tr key={v.vendedor}>
                      <td className={celda}>{v.nombre} <span className="font-mono text-gray-400">{v.vendedor}</span></td>
                      <td className={celda}>{v.estado}</td>
                      <td className={celda}>{v.ruleta ? "Sí" : "No"}</td>
                      <td className={celda}>{v.peso}</td>
                      <td className={celda}>{v.esfuerzo}</td>
                      <td className={`${celda} ${resaltar(v.resultado)}`}>{v.resultado}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="overflow-x-auto">
              <h4 className="mb-2 text-sm font-bold text-gray-900">Historial del contacto ({auditoria.historial.length} de {auditoria.leads_leidos} leídos)</h4>
              {auditoria.historial.length ? (
                <table className="w-full text-xs">
                  <thead className="border-b border-gray-200">
                    <tr>
                      <th className={cabecera}>LeadId</th>
                      <th className={cabecera}>Creado</th>
                      <th className={cabecera}>Dueño</th>
                      <th className={cabecera}>Cartera - JP</th>
                      <th className={cabecera}>Prioridad</th>
                      <th className={cabecera}>Qué pasó</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {auditoria.historial.map((l) => (
                      <tr key={l.lead_id}>
                        <td className={`${celda} font-mono`}>{l.lead_id}</td>
                        <td className={celda}>{formatoFecha(l.creado)}</td>
                        <td className={`${celda} font-mono`}>{l.dueno}</td>
                        <td className={celda}>{l.cartera} - {l.jp}</td>
                        <td className={celda}>{l.posicion_prioridad === null ? "—" : `#${l.posicion_prioridad + 1}`}</td>
                        <td className={`${celda} ${resaltar(l.resultado)}`}>{l.resultado}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-500">El contacto no tiene leads en el último año.</p>
              )}
            </section>
          </>
        )}

        {asignacion && (
          <section>
            <h4 className="mb-2 text-sm font-bold text-gray-900">Después de crear el lead</h4>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-5">
              {Object.entries(asignacion).map(([k, v]) => (
                <div key={k}>
                  <dt className="text-gray-400">{k}</dt>
                  <dd className={String(v).startsWith("ERROR") ? "text-red-700" : "text-gray-800"}>{String(v)}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
    </details>
  );
}

export default async function AuditoriaReglaPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  let registros: RegistroAuditoria[] = [];
  let error: string | null = null;
  try {
    registros = await buscarAuditorias(q);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <Encabezado titulo="Auditoría de la regla de ventas" descripcion="Cómo se decidió la asesora de cada lead: camino recorrido, vendedores considerados e historial evaluado." />
      <Tarjeta className="p-4">
        <form className="flex flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q}
            inputMode="numeric"
            placeholder="LeadNumber, LeadId, contacto o código CRM"
            className="min-w-64 flex-1 rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100"
          />
          <button className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700">Buscar</button>
        </form>
      </Tarjeta>

      {error && <AvisoError mensaje={error} />}
      <div className="space-y-3">
        {registros.map((r, i) => (
          <Registro key={r.id} r={r} abierto={i === 0 && !!q} />
        ))}
        {!error && !registros.length && <p className="text-sm text-gray-500">{q ? "Sin registros para esa búsqueda." : "Todavía no hay decisiones registradas."}</p>}
      </div>
    </div>
  );
}
