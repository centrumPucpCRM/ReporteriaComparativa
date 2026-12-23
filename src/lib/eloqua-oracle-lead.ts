/**
 * Pasos del lead del flujo Eloqua → Oracle (server-only), uno por programa:
 *
 *   EXISTE_LEAD ── sí → ACTUALIZAR_LEAD
 *     └ no → (OBTENER_RDV) → CREAR_LEAD → … → Infobip
 *
 * Reemplazan ExisteLead2 / CrearLeadEloqua2 / EloquaActualizarLead del trigger Groovy
 * `ELOQUA_AntesDeActualizarContacto`, cuyo código no se conoce: los campos salen de CAMPOS_ELOQUA.lead
 * y de un lead real creado desde Eloqua (usuario FORMWEB2), y se verificaron con /leads/describe.
 * Los datos del cliente en el lead (documento, nombre, cartera, JP, territorio…) los completa Oracle.
 *
 * Un lead dado de baja (RETIRED) del mismo programa SÍ cuenta como existente (22/11/2026): se actualiza y sigue con
 * su dueño. Además Oracle no deja crear otro lead del mismo programa («El postulante ya está registrado…»). Lo mismo
 * con uno CONVERTED (ya pasó a oportunidad, 23/12/2026): Oracle rechazó crear otro las 5 veces (#143, #154), así que
 * si es el único se actualiza con su mismo dueño. Las marcas correo_valido / telefono_valido todavía no tienen
 * campo en Oracle.
 */
import { CAMPOS_ELOQUA, campoPayload, formularioDePayload } from "@/lib/eloqua-oracle";
import type { EventoPaso } from "@/lib/identidad/pasos";
import { actualizarLeadOracle, crearActividadOracle, crearLeadOracle, leadsDeContactoYPrograma, type LeadResumen } from "@/lib/oracle-crm";

/**
 * El lead del programa que se actualiza: primero uno vigente; si no, el dado de baja (RETIRED) más reciente; si no, el
 * convertido (CONVERTED) más reciente. Oracle no deja crear otro lead del programa mientras exista uno en cualquiera de
 * esos estados. `leads` viene del más reciente al más antiguo.
 */
export function leadQueSeActualiza(leads: LeadResumen[]): LeadResumen | undefined {
  return leads.find((l) => l.estado !== "RETIRED" && l.estado !== "CONVERTED") ?? leads.find((l) => l.estado === "RETIRED") ?? leads.find((l) => l.estado === "CONVERTED");
}

/** Llaves de Eloqua (Y/N) que van a booleanos obligatorios del lead. */
const BOOLEANOS = new Set(["CTRAsistoACharla_c", "CTRContactadoPorCallCenter_c"]);
const DEFAULTS: Record<string, unknown> = {
  CTREloquaOPFormulario_c: "MASINFO",
  CTRTipoDeVenta_c: "VENTA_NACIONAL",
  CTRAsistoACharla_c: false,
  CTRContactadoPorCallCenter_c: false,
};

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Fecha de Eloqua → YYYY-MM-DD (campo date de Oracle); null si no se entiende. */
function fecha(v: string): string | null {
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return dmy ? `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}` : null;
}

/**
 * Campos de Eloqua que van al lead (CAMPOS_ELOQUA.lead). Solo los que vinieron con valor; al crear se
 * completan los defaults (los tres booleanos son obligatorios en Oracle).
 */
export function camposLeadDePayload(payload: Record<string, unknown>, conDefaults: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of CAMPOS_ELOQUA.lead) {
    const v = campoPayload(payload, c.llave);
    if (!v) continue;
    if (BOOLEANOS.has(c.lead)) out[c.lead] = /^(y|yes|s|si|sí|true|1)$/i.test(v);
    else if (c.lead === "CTRFechaCharla_c") {
      const f = fecha(v);
      if (f) out[c.lead] = f;
    } else out[c.lead] = v;
  }
  // Sin tipo de formulario, el Detalle dice cuál es: un «ADMISIÓN» no se crea ni se deja como MASINFO.
  const formulario = formularioDePayload(payload);
  if (out.CTREloquaOPFormulario_c || formulario === "ADMISION") out.CTREloquaOPFormulario_c = formulario;
  return conDefaults ? { ...DEFAULTS, ...out } : out;
}

/* ── ¿Existe lead? ───────────────────────────────────────────────────────── */

export type SalidaExisteLead = { existe: true; lead: LeadResumen } | { existe: false } | { error: string };

export async function existeLead(contactoPartyId: string, codigoCrm: string): Promise<{ evento: EventoPaso; salida: SalidaExisteLead }> {
  const t0 = Date.now();
  try {
    const leads = await leadsDeContactoYPrograma(contactoPartyId, codigoCrm);
    const abierto = leadQueSeActualiza(leads);
    const detalle: Record<string, unknown> = {
      contacto_party_id: contactoPartyId,
      codigo_crm: codigoCrm,
      existe: !!abierto,
      ...(abierto ? { LeadNumber: abierto.leadNumber, estado: abierto.estado, dueño: abierto.ownerPartyNumber } : {}),
      ...(abierto?.estado === "RETIRED" ? { dado_de_baja: true, nota_baja: "Estaba dado de baja: cuenta como existente y se actualiza con su mismo dueño" } : {}),
      ...(abierto?.estado === "CONVERTED" ? { convertido: true, nota: "Ya es oportunidad: Oracle no deja crear otro lead del programa, así que se actualiza este con su mismo dueño" } : {}),
    };
    return {
      evento: { paso: "EXISTE_LEAD", resultado: "OK", duracion_ms: Date.now() - t0, detalle },
      salida: abierto ? { existe: true, lead: abierto } : { existe: false },
    };
  } catch (e) {
    return {
      evento: { paso: "EXISTE_LEAD", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: mensaje(e), error_tipo: "TEMPORAL" } },
      salida: { error: mensaje(e) },
    };
  }
}

/* ── Crear lead ──────────────────────────────────────────────────────────── */

export interface NuevoLead {
  contactoPartyId: string;
  /** Nombre del cliente (oficial si la identidad lo validó) y del programa: arman el Name del lead. */
  nombreCliente: string;
  nombrePrograma: string;
  codigoCrm: string;
  /** ResourcePartyId del RDV (OBTENER_RDV). Sin él Oracle lo deja a sus reglas de asignación. */
  ownerId: string | null;
  payload: Record<string, unknown>;
}

export type SalidaCrearLead = { ok: true; leadId: string; leadNumber: string } | { ok: false; motivo: string };

export function camposCrearLead(n: NuevoLead): Record<string, unknown> {
  return {
    Name: `${n.nombreCliente} - ${n.nombrePrograma}`.toUpperCase().slice(0, 250),
    CustomerId: Number(n.contactoPartyId),
    PrimaryProductGroupId: Number(n.codigoCrm),
    CTRProductoAsociado_Id_c: Number(n.codigoCrm),
    ...(n.ownerId ? { OwnerId: Number(n.ownerId) } : {}),
    CTR_OrigenDelRegistro_c: "ELOQUA",
    CTRMedio_c: "ELOQUA",
    CTRImpactadoPorEloqua_c: true,
    ...camposLeadDePayload(n.payload, true),
  };
}

export async function crearLead(n: NuevoLead): Promise<{ evento: EventoPaso; salida: SalidaCrearLead }> {
  const t0 = Date.now();
  const campos = camposCrearLead(n);
  try {
    const r = await crearLeadOracle(campos);
    return {
      evento: { paso: "CREAR_LEAD", resultado: "OK", duracion_ms: Date.now() - t0, detalle: { LeadNumber: r.leadNumber, LeadId: r.leadId, enviado: campos } },
      salida: { ok: true, ...r },
    };
  } catch (e) {
    // 400 = Oracle rechazó un valor (p. ej. uno fuera de la lista de valores): reintentar no sirve. Salvo cuando el 400
    // viene del Groovy SincronizarInfobip de MklLeadVO (JBO-57001): ese llama a un servicio externo que a veces no
    // responde a tiempo (~20 s, 03/12/2026), y con los mismos datos el reintento sí crea el lead.
    const m = mensaje(e);
    const tipo = /respondió 400/.test(m) && !/SincronizarInfobip|JBO-57001/.test(m) ? "VALIDACION" : "TEMPORAL";
    return {
      evento: { paso: "CREAR_LEAD", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: mensaje(e), error_tipo: tipo, enviado: campos } },
      salida: { ok: false, motivo: mensaje(e) },
    };
  }
}

/* ── Actividad del lead ──────────────────────────────────────────────────── */

export interface NuevaActividad {
  leadId: string;
  leadNumber: string;
  contactoPartyNumber: string;
  /** actividad_vacaciones de la regla de ventas; null = no hay nada que registrar. */
  texto: string | null;
}

/** Dueño fijo de estas actividades (OWNER_ID de la Lambda Crear-Actividad). */
const ACTIVIDAD_OWNER_ID = "300000001600221";
const hoyPeru = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());

/** Tarea interna ya completada en un lead: el cuerpo de la Lambda Crear-Actividad (common/oracle_client.py). */
export function camposTareaLead(t: { asunto: string; contactoPartyNumber: string; leadNumber: string; texto: string }): Record<string, unknown> {
  return {
    Subject: t.asunto,
    OwnerId: ACTIVIDAD_OWNER_ID,
    ActivityFunctionCode: "TASK",
    AccountNumber: t.contactoPartyNumber,
    ActivityDescription: Buffer.from(t.texto, "utf-8").toString("base64"),
    ActivityTypeCode: "INTERNAL",
    OutcomeCode: "NO_ANSWER",
    ResponseCode: "NOT_RESPONDED",
    LeadNumber: t.leadNumber,
    StatusCode: "COMPLETE",
    DueDate: hoyPeru(),
  };
}

export function camposActividad(a: NuevaActividad): Record<string, unknown> {
  return camposTareaLead({ asunto: `Seguimiento de lead ${a.leadId} [VAC2026]`, contactoPartyNumber: a.contactoPartyNumber, leadNumber: a.leadNumber, texto: a.texto ?? "" });
}

/** CREAR_ACTIVIDAD: tarea ya completada con el aviso de vacaciones. Si falla, el lead ya existe: no detiene el flujo. */
export async function crearActividadLead(a: NuevaActividad): Promise<{ evento: EventoPaso }> {
  const t0 = Date.now();
  const paso = "CREAR_ACTIVIDAD";
  if (!a.texto) return { evento: { paso, resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: "La regla de venta no devolvió actividad_vacaciones" } } };
  const campos = camposActividad(a);
  try {
    const r = await crearActividadOracle(campos);
    return { evento: { paso, resultado: "OK", duracion_ms: Date.now() - t0, detalle: { ActivityId: r.activityId, ActivityNumber: r.activityNumber, actividad_vacaciones: a.texto, enviado: campos } } };
  } catch (e) {
    const tipo = /respondió 400/.test(mensaje(e)) ? "VALIDACION" : "TEMPORAL";
    // /activities no responde a consultas en esta instancia: tras un timeout no se puede saber si se creó.
    const sinRespuesta = e instanceof Error && e.name === "TimeoutError";
    return { evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: mensaje(e), error_tipo: tipo, enviado: campos, ...(sinRespuesta ? { puede_haberse_creado: true } : {}) } } };
  }
}

/* ── Actualizar lead ─────────────────────────────────────────────────────── */

/**
 * Actualiza el lead existente con lo que trajo Eloqua (sin defaults: no pisa con N/MASINFO lo que el
 * RDV ya tenía) y suma 1 al contador de Eloqua. No cambia dueño, programa ni estado. No manda
 * CTRImpactadoPorEloqua_c: se fija al crear, y en un PATCH Oracle responde 500 (probado el 01/11/2026).
 */
export function camposActualizarLead(lead: LeadResumen, payload: Record<string, unknown>): Record<string, unknown> {
  return {
    ...camposLeadDePayload(payload, false),
    CTREloquaConteoDeActualizacion_c: lead.conteoEloqua + 1,
  };
}

export async function actualizarLead(lead: LeadResumen, payload: Record<string, unknown>): Promise<{ evento: EventoPaso; ok: boolean }> {
  const t0 = Date.now();
  const campos = camposActualizarLead(lead, payload);
  try {
    await actualizarLeadOracle(lead.leadId, campos);
    return { evento: { paso: "ACTUALIZAR_LEAD", resultado: "OK", duracion_ms: Date.now() - t0, detalle: { LeadNumber: lead.leadNumber, enviado: campos } }, ok: true };
  } catch (e) {
    const tipo = /respondió 400/.test(mensaje(e)) && !/SincronizarInfobip|JBO-57001/.test(mensaje(e)) ? "VALIDACION" : "TEMPORAL";
    return {
      evento: { paso: "ACTUALIZAR_LEAD", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { LeadNumber: lead.leadNumber, error: mensaje(e), error_tipo: tipo, enviado: campos } },
      ok: false,
    };
  }
}
