/**
 * Puntaje de contactabilidad de un contacto (puro, sin red). Reglas acordadas el 08/11/2026 (CLAUDE.md, «Puntaje de
 * contactabilidad»), sobre sus **últimos 10 leads** y sus **últimas 10 oportunidades**:
 *
 *   Teléfono válido +65 (máx 1) · Correo válido +35 (máx 1)
 *   Leads:          convertido +10 c/u · dado de baja por próxima convocatoria +10 (máx 1) · dado de baja por otro
 *                   motivo −5 c/u · calificado y HOT +5 c/u · calificado y MEDIUM (WARM) −5 c/u · no grado WARM o
 *                   HOT +5 c/u. Los leads COOL no cuentan en las reglas que miran la calificación (22/11/2026).
 *   Oportunidades:  grado ganada −5 (máx 1) · grado perdida por próxima convocatoria +5 (máx 1) · grado otra −5 (máx 1)
 *                   · no grado +5 c/u
 *
 * En Oracle: grado = CTRGradoNoGrado_c GR1 (MBA, maestría, doctorado) · no grado = GR2. Próxima convocatoria =
 * RetireReasonCode PROX_CONVOCATORIA (lead) o ReasonWonLostCode CTR_TRASLADO_PROG_CC (oportunidad perdida).
 * Rango alcanzable: −60 a 300 (un lead tiene un solo estado: no puede estar convertido y calificado a la vez; el
 * −110 / 350 de la primera estimación los sumaba). Puede salir negativo (piso por confirmar).
 */

export interface LeadContactabilidad {
  numero: string;
  /** StatusCode: UNQUALIFIED, QUALIFIED, CONVERTED, RETIRED. */
  estado: string;
  /** Rank: HOT, WARM, COOL… */
  rank: string;
  /** RetireReasonCode (solo dados de baja). */
  motivoBaja: string;
  /** CTRGradoNoGrado_c: GR1 = grado, GR2 = no grado. */
  grado: string;
  /** LeadId (para el enlace al CRM), programa (ProductGroupName) y fecha de creación: solo para mostrarlos. */
  id?: string;
  programa?: string;
  fecha?: string;
}

export interface OportunidadContactabilidad {
  numero: string;
  /** StatusCode: OPEN, WON, LOST. */
  estado: string;
  /** SalesStage: «1 - Interés» … «4 - Cerrada/Ganada», «5 - Cerrada/Perdida». */
  etapa: string;
  /** ReasonWonLostCode. */
  motivo: string;
  grado: string;
}

export type Nivel = "ALTA" | "MEDIA" | "BAJA";

export interface Contactabilidad {
  puntaje: number;
  nivel: Nivel;
  /** Cada regla que sumó o restó, en el orden de las reglas. */
  desglose: { concepto: string; veces: number; puntos: number }[];
  /** Cuántos leads y oportunidades hay en cada etapa (de los últimos 10 de cada uno). */
  tabla: { leads: { etapa: string; cantidad: number }[]; oportunidades: { etapa: string; cantidad: number }[]; totalLeads: number; totalOportunidades: number };
}

export const PUNTAJE_MINIMO = -60;
export const PUNTAJE_MAXIMO = 300;
/** Desde cuánto es alta o media (con teléfono y correo válidos y sin historial se parte de 100). */
export const UMBRAL_ALTA = 120;
export const UMBRAL_MEDIA = 30;

const GRADO = "GR1";
const NO_GRADO = "GR2";
const BAJA_PROXIMA_CONVOCATORIA = "PROX_CONVOCATORIA";
const PERDIDA_PROXIMA_CONVOCATORIA = "CTR_TRASLADO_PROG_CC";
/** Oracle califica HOT, WARM o COOL (no hay MEDIUM). Los COOL no cuentan en las reglas que miran la calificación. */
const RANK_MEDIUM = new Set(["WARM", "MEDIUM"]);
const RANK_PROMETEDOR = new Set(["HOT", "WARM", "MEDIUM"]);

export const ETAPA_LEAD: Record<string, string> = {
  UNQUALIFIED: "Sin calificar",
  QUALIFIED: "Calificado",
  CONVERTED: "Convertido a oportunidad",
  RETIRED: "Dado de baja",
};

export const nivelDe = (puntaje: number): Nivel => (puntaje >= UMBRAL_ALTA ? "ALTA" : puntaje >= UMBRAL_MEDIA ? "MEDIA" : "BAJA");

/** Cuenta por etapa respetando el orden en que aparecen las etapas conocidas. */
function porEtapa(etapas: string[], orden: string[]): { etapa: string; cantidad: number }[] {
  const c = new Map<string, number>();
  for (const e of etapas) c.set(e, (c.get(e) ?? 0) + 1);
  return [...c.entries()]
    .sort(([a], [b]) => (orden.indexOf(a) + 1 || 99) - (orden.indexOf(b) + 1 || 99) || a.localeCompare(b, "es"))
    .map(([etapa, cantidad]) => ({ etapa, cantidad }));
}

export function calcularContactabilidad(e: {
  telefonoValido: boolean | null;
  correoValido: boolean | null;
  leads: LeadContactabilidad[];
  oportunidades: OportunidadContactabilidad[];
}): Contactabilidad {
  const leads = e.leads.slice(0, 10);
  const ops = e.oportunidades.slice(0, 10);
  const desglose: Contactabilidad["desglose"] = [];
  /** `tope` = cuántas veces cuenta como máximo (1 = «máximo 1»). */
  const regla = (concepto: string, veces: number, puntos: number, tope = Infinity) => {
    if (veces > 0) desglose.push({ concepto, veces, puntos: Math.min(veces, tope) * puntos });
  };

  regla("Teléfono válido", e.telefonoValido ? 1 : 0, 65, 1);
  regla("Correo válido", e.correoValido ? 1 : 0, 35, 1);

  regla("Leads convertidos a oportunidad", leads.filter((l) => l.estado === "CONVERTED").length, 10);
  const bajas = leads.filter((l) => l.estado === "RETIRED");
  regla("Dado de baja por próxima convocatoria", bajas.filter((l) => l.motivoBaja === BAJA_PROXIMA_CONVOCATORIA).length, 10, 1);
  regla("Dado de baja por otro motivo", bajas.filter((l) => l.motivoBaja !== BAJA_PROXIMA_CONVOCATORIA).length, -5);
  const calificados = leads.filter((l) => l.estado === "QUALIFIED");
  regla("Calificado y HOT", calificados.filter((l) => l.rank === "HOT").length, 5);
  regla("Calificado y MEDIUM (WARM)", calificados.filter((l) => RANK_MEDIUM.has(l.rank)).length, -5);
  regla("Leads no grado WARM o HOT", leads.filter((l) => l.grado === NO_GRADO && RANK_PROMETEDOR.has(l.rank)).length, 5);

  const grado = ops.filter((o) => o.grado === GRADO);
  const ganadas = grado.filter((o) => o.estado === "WON");
  const perdidasConvocatoria = grado.filter((o) => o.estado === "LOST" && o.motivo === PERDIDA_PROXIMA_CONVOCATORIA);
  regla("Oportunidad de grado ganada", ganadas.length, -5, 1);
  regla("Oportunidad de grado perdida por próxima convocatoria", perdidasConvocatoria.length, 5, 1);
  regla("Oportunidad de grado (otra)", grado.length - ganadas.length - perdidasConvocatoria.length, -5, 1);
  regla("Oportunidades de programas no grado", ops.filter((o) => o.grado === NO_GRADO).length, 5);

  const puntaje = desglose.reduce((s, d) => s + d.puntos, 0);
  return {
    puntaje,
    nivel: nivelDe(puntaje),
    desglose,
    tabla: {
      leads: porEtapa(
        leads.map((l) => ETAPA_LEAD[l.estado] ?? (l.estado || "Sin estado")),
        Object.values(ETAPA_LEAD),
      ),
      oportunidades: porEtapa(
        ops.map((o) => o.etapa || o.estado || "Sin etapa"),
        [],
      ),
      totalLeads: leads.length,
      totalOportunidades: ops.length,
    },
  };
}
