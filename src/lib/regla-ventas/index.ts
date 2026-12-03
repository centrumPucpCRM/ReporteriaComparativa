/**
 * Regla de Ventas (server-only): dado un programa y un contacto, decide la asesora. La lógica vive aquí
 * (`decidir.ts`). Lo que solo lee sigue en los Excel de S3; lo que escribe (esfuerzo, distribución,
 * prioridad y auditoría) está en Supabase. La Lambda sigue atendiendo a sus otros consumidores con sus
 * propios Excel.
 *
 * Decidir no escribe nada. Esfuerzo, distribución y flag del contacto se registran después de crear el
 * lead (`registrarAsignacion`): si el lead falla, ningún contador cambió.
 */
import { crearActividadLead } from "@/lib/eloqua-oracle-lead";
import type { EventoPaso } from "@/lib/identidad/pasos";
import { activarControlEvento, controlEventoContacto, historialLeadsContacto, listarVendedores, ownerIdDeVendedor, programaParaRegla } from "@/lib/oracle-crm";
import { ajustarEsfuerzo, esfuerzosDelPrograma, guardarAuditoria, insertarPrioridad, prioridadesDeLeads, sumarDistribucion, type FilaAuditoria } from "./datos";
import { aCartera, aTerritorio, aTipoAccion, claveTexto, decidirVendedora, descuentaEsfuerzo, historialVigente, resolverLink, type Auditoria, type TipoAccion, type TrazaRegla } from "./decidir";
import { ARCHIVOS, leerExcel } from "./s3";

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const aEvento = (t: TrazaRegla): EventoPaso => ({ paso: t.paso, resultado: t.resultado, duracion_ms: 0, detalle: { paso_a_paso: t.texto, ...t.detalle, duracion: "dentro de Obtener RDV" } });

/** Lo que `registrarAsignacion` necesita de la decisión. */
export interface Asignacion {
  codigoCrm: string;
  contactoPartyNumber: string;
  rdvPartyNumber: string;
  email: string;
  tipoAccion: TipoAccion;
  rdvLink: string | null;
  /** Control de evento leído al decidir; null = no se pudo leer. */
  controlEvento: boolean | null;
  /** Todos los vendedores del programa, incluidos los de vacaciones. */
  filas: { vendedor: string; ruleta: boolean; peso: number }[];
  vacaciones: string[];
}

export type SalidaObtenerRdv =
  | { ok: true; rdvPartyNumber: string; ownerId: string; prioridad: boolean; actividad: string | null; carteraJPKey: string | null; via: string; asignacion: Asignacion }
  | { ok: false; motivo: string };

export interface RdvObtenido {
  evento: EventoPaso;
  salida: SalidaObtenerRdv;
  /** El desglose REGLA_* para el lienzo. */
  pasos: EventoPaso[];
  /** Vendedores e historial tal como se evaluaron; null si falló antes de poder evaluar. */
  auditoria: Auditoria | null;
  traza: TrazaRegla[];
}

/**
 * OBTENER_RDV: la asesora del programa y su OwnerId. Sin asesora no se puede crear el lead. No escribe nada.
 * `origen` viene de Eloqua: CTRTipoDeAccion_c y CTREloquaRDV_c (asesor del link personalizado).
 */
export async function obtenerRdv(codigoCrm: string, contactoPartyNumber: string, origen: { tipoAccion?: unknown; rdvLink?: unknown } = {}): Promise<RdvObtenido> {
  const t0 = Date.now();
  const paso = "OBTENER_RDV";
  const error = (motivo: string, tipo: string, extra: Record<string, unknown> = {}): RdvObtenido => ({
    evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: motivo, error_tipo: tipo, ...extra } },
    salida: { ok: false, motivo },
    pasos: [],
    auditoria: null,
    traza: [],
  });

  let decision: ReturnType<typeof decidirVendedora>;
  let vacaciones: Set<string>;
  let delPrograma: ReturnType<typeof aTerritorio>[];
  let rdvLink: string | null;
  const tipoAccion = aTipoAccion(origen.tipoAccion);
  try {
    const [programa, vendedores, leads, controlEvento, territorios, carteras] = await Promise.all([
      programaParaRegla(codigoCrm),
      listarVendedores(),
      historialLeadsContacto(contactoPartyNumber),
      controlEventoContacto(contactoPartyNumber).catch(() => null),
      leerExcel(ARCHIVOS.territorios),
      leerExcel(ARCHIVOS.carteras),
    ]);
    if (!programa) return error(`El código ${codigoCrm} no existe en el catálogo de Oracle`, "PERMANENTE");
    const historial = historialVigente(leads);
    const [esfuerzos, prioridades] = await Promise.all([
      esfuerzosDelPrograma(codigoCrm),
      prioridadesDeLeads(`${programa.cartera} - ${programa.jp}`, historial.map((l) => l.leadId)),
    ]);
    vacaciones = new Set(vendedores.filter((v) => v.enVacaciones).map((v) => claveTexto(v.partyNumber)));
    const todos = territorios.map(aTerritorio);
    rdvLink = resolverLink(todos, origen.rdvLink);
    delPrograma = todos.filter((t) => t.codigo === codigoCrm).map((t) => ({ ...t, esfuerzo: esfuerzos.get(t.vendedor) ?? 0 }));
    decision = decidirVendedora({ codigoCrm, programa, territorios: delPrograma, carteras: carteras.map(aCartera), prioridades, historial, leadsLeidos: leads.length, tipoAccion, rdvLink, vacaciones, controlEvento });
  } catch (e) {
    // Un fallo leyendo el historial no puede acabar en ruleta: asignaría a otra asesora sin avisar.
    return error(`No se pudo calcular la regla de ventas: ${mensaje(e)}`, "TEMPORAL");
  }
  const rastro = { pasos: decision.traza.map(aEvento), auditoria: decision.auditoria, traza: decision.traza };
  if (!decision.ok) return { ...error(decision.motivo, "PERMANENTE"), ...rastro };

  let ownerId: string | null;
  try {
    ownerId = await ownerIdDeVendedor(decision.rdv);
  } catch (e) {
    return { ...error(`Oracle no respondió al buscar al vendedor ${decision.rdv}: ${mensaje(e)}`, "TEMPORAL"), ...rastro };
  }
  if (!ownerId) return { ...error(`El vendedor ${decision.rdv} que devolvió la regla no existe en Oracle`, "PERMANENTE"), ...rastro };

  return {
    ...rastro,
    evento: {
      paso,
      resultado: "OK",
      duracion_ms: Date.now() - t0,
      detalle: { tipo_accion: decision.auditoria.tipo_accion, partyNumber: decision.rdv, OwnerId: ownerId, via: decision.via, candidatos: decision.candidatos, prioridad: decision.prioridad, carteraJPKey: decision.carteraJPKey, actividad_vacaciones: decision.actividad, resumen_asesor: decision.resumenAsesor, vendedores: decision.auditoria.vendedores, historial: decision.auditoria.historial },
    },
    salida: {
      ok: true,
      rdvPartyNumber: decision.rdv,
      ownerId,
      prioridad: decision.prioridad,
      actividad: `${decision.actividad}\n\n${decision.resumenAsesor}`,
      carteraJPKey: decision.carteraJPKey,
      via: decision.via,
      asignacion: {
        codigoCrm,
        contactoPartyNumber,
        rdvPartyNumber: decision.rdv,
        email: decision.email,
        tipoAccion,
        rdvLink,
        controlEvento: decision.auditoria.control_evento,
        filas: delPrograma.map((f) => ({ vendedor: f.vendedor, ruleta: f.ruleta, peso: f.peso })),
        vacaciones: [...vacaciones],
      },
    },
  };
}

/** Tras CREAR_LEAD. Cada parte es independiente y nunca lanza: el lead ya existe. */
export async function registrarAsignacion(a: Asignacion): Promise<Record<string, unknown>> {
  const intentar = async (f: () => Promise<unknown>) => {
    try {
      return (await f()) ?? "actualizado";
    } catch (e) {
      return `ERROR: ${mensaje(e)}`;
    }
  };
  const [esfuerzo, distribucion, control_evento] = await Promise.all([
    intentar(async () => (descuentaEsfuerzo(a.tipoAccion, a.rdvPartyNumber, a.rdvLink) ? ajustarEsfuerzo(a.codigoCrm, a.rdvPartyNumber, a.filas, a.vacaciones) : "sin descuento: TR Ventas de su propio link")),
    intentar(() => sumarDistribucion(a.codigoCrm, a.rdvPartyNumber, a.email, a.tipoAccion === "TR_VENTAS")),
    intentar(async () => (a.controlEvento === true ? "ya estaba activo" : activarControlEvento(a.contactoPartyNumber))),
  ]);
  return { esfuerzo, distribucion, control_evento };
}

/** Guarda el registro de una decisión. Nunca lanza: devuelve "registrada" o el error, que queda en el evento. */
export async function registrarAuditoria(
  r: RdvObtenido,
  datos: { codigoCrm: string; contactoPartyNumber: string; resultado: FilaAuditoria["resultado"]; leadId?: string; leadNumber?: string; motivo?: string; asignacion?: Record<string, unknown> },
): Promise<string> {
  try {
    await guardarAuditoria({
      resultado: datos.resultado,
      tipo_accion: r.auditoria?.tipo_accion ?? "TR_MARKETING",
      codigo_crm: datos.codigoCrm,
      contacto_party_number: datos.contactoPartyNumber,
      lead_id: datos.leadId ?? null,
      lead_number: datos.leadNumber ?? null,
      rdv_party_number: r.salida.ok ? r.salida.rdvPartyNumber : null,
      via: r.salida.ok ? r.salida.via : null,
      motivo: datos.motivo ?? (r.salida.ok ? null : r.salida.motivo),
      detalle: { auditoria: r.auditoria, pasos: r.traza, asignacion: datos.asignacion ?? null },
    });
    return "registrada";
  } catch (e) {
    return `ERROR: ${mensaje(e)}`;
  }
}

export interface DatosLeadCreado {
  codigoCrm: string;
  contactoPartyNumber: string;
  leadId: string;
  leadNumber: string;
}

/**
 * Todo lo que sigue a CREAR_LEAD: contadores, actividad, prioridad y auditoría. Es el mismo camino para el
 * flujo de la plataforma y para el worker. Nunca lanza por un fallo parcial: el lead ya existe.
 */
export async function completarAsignacion(
  rdv: RdvObtenido,
  d: DatosLeadCreado,
  o: { trasAsignar?: (asignacion: Record<string, unknown>) => void; inicio?: (paso: EventoPaso["paso"]) => void; fin?: (evento: EventoPaso) => void } = {},
): Promise<{ asignacion: Record<string, unknown>; eventos: EventoPaso[] }> {
  if (!rdv.salida.ok) throw new Error("La regla de ventas no eligió asesora: no hay asignación que completar");
  const salida = rdv.salida;
  const asignacion = await registrarAsignacion(salida.asignacion);
  o.trasAsignar?.(asignacion);
  o.inicio?.("CREAR_ACTIVIDAD");
  const actividad = (await crearActividadLead({ leadId: d.leadId, leadNumber: d.leadNumber, contactoPartyNumber: d.contactoPartyNumber, texto: salida.actividad })).evento;
  o.fin?.(actividad);
  o.inicio?.("PRIORIDAD");
  const prioridad = (await registrarPrioridad({ prioridad: salida.prioridad, leadId: d.leadId, rdvPartyNumber: salida.rdvPartyNumber, carteraJPKey: salida.carteraJPKey })).evento;
  prioridad.detalle.auditoria_regla = await registrarAuditoria(rdv, {
    codigoCrm: d.codigoCrm,
    contactoPartyNumber: d.contactoPartyNumber,
    resultado: "ASIGNADA",
    leadId: d.leadId,
    leadNumber: d.leadNumber,
    asignacion: { ...asignacion, actividad: actividad.resultado, prioridad: prioridad.resultado },
  });
  o.fin?.(prioridad);
  return { asignacion, eventos: [actividad, prioridad] };
}

export interface NuevaPrioridad {
  prioridad: boolean;
  leadId: string;
  rdvPartyNumber: string;
  carteraJPKey: string | null;
}

export function camposPrioridad(p: NuevaPrioridad): Record<string, unknown> {
  return { partyNumber: p.rdvPartyNumber, carteraJPKey: p.carteraJPKey, leadId: p.leadId };
}

/** PRIORIDAD: agrega el lead a la tabla de prioridad. Si falla, el lead ya existe: no detiene el flujo. */
export async function registrarPrioridad(p: NuevaPrioridad): Promise<{ evento: EventoPaso }> {
  const t0 = Date.now();
  const paso = "PRIORIDAD";
  const error = (motivo: string, tipo: string) => ({
    evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: motivo, error_tipo: tipo } } satisfies EventoPaso,
  });
  if (!p.prioridad) return { evento: { paso, resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: "prioridad = false" } } };
  if (!p.carteraJPKey) return error("La regla de ventas no devolvió carteraJPKey", "PERMANENTE");
  const enviado = camposPrioridad(p);
  try {
    const insertado = await insertarPrioridad(p.leadId, p.carteraJPKey, p.rdvPartyNumber);
    return { evento: { paso, resultado: "OK", duracion_ms: Date.now() - t0, detalle: { enviado, ...(insertado ? {} : { nota: "El lead ya estaba en la tabla" }) } } };
  } catch (e) {
    return error(`No se pudo escribir la tabla de prioridad: ${mensaje(e)}`, "TEMPORAL");
  }
}
