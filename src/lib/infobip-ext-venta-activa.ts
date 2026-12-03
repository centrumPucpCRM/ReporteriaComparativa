/**
 * Paso Infobip del flujo Eloqua → Oracle (server-only): una sola llamada a InfobipExt
 * `POST /api/v1/sales/active` (flujo de venta activa, sales_orchestrator.py) y su respuesta traducida
 * a los ocho pasos INFOBIP_* del lienzo.
 *
 *   INFOBIP_LLAMADA ── falla (timeout, 401, 422, 5xx) ─────────────────→ ERROR, se desconoce lo interno
 *     └ 200 → INFOBIP_NUMERO → INFOBIP_PERSONA ── falla ──────────────→ ERROR (correo al RDV en 3 de 4)
 *                                └ INFOBIP_CONVERSACION ── falla ─────→ ERROR (sin aviso)
 *                                    └ PLANTILLA → VINCULAR → REPORTERIA → ETIQUETAS (no detienen)
 *
 * InfobipExt responde 200 aunque falle: el resultado está en `success` / `error` / `content` del
 * cuerpo. Solo los pasos que detienen el flujo se pueden confirmar; INFOBIP_NUMERO y los cuatro
 * últimos quedan OK con `confirmado: false` hasta que InfobipExt devuelva el resultado de cada uno.
 *
 * Ojo: no hay modo de prueba. Cada llamada crea o reasigna una conversación real y le escribe al
 * cliente por WhatsApp.
 */
import type { TipoError } from "@/lib/eloqua-oracle";
import { config } from "@/lib/infobip-ext-api";
import type { EventoPaso } from "@/lib/identidad/pasos";

/** La llamada encadena Lambda, Oracle e Infobip (hasta 15 s cada una, con reintentos). */
const TIMEOUT_MS = 180_000;

export interface DatosVentaActiva {
  dni: string;
  /** PartyId / PartyNumber del contacto en Oracle. */
  contactoPartyId: string | null;
  contactoPartyNumber: string | null;
  /** Celular válido de Eloqua o, si no, el del contacto en Oracle. */
  telefono: string | null;
  rdvPartyId?: string | null;
  rdvPartyNumber: string | null;
  /** ProductGroupId del programa: define el número de Infobip y la cola. */
  codigoCrm: string;
  /** LeadNumber (no LeadId): InfobipExt lo usa en PATCH leads/{LeadNumber} y como llave de idempotencia. */
  leadNumber: string | null;
}

export interface ResultadoVentaActiva {
  eventos: EventoPaso[];
  ok: boolean;
  /** Paso donde se detuvo (null si terminó OK). */
  pasoError: EventoPaso["paso"] | null;
  errorTipo: TipoError | null;
  motivo: string | null;
  conversationId: string | null;
}

const NO_CONFIRMADO = { confirmado: false, nota: "InfobipExt no devuelve el resultado de este paso: si falló, siguió sin avisar" };
const MISMA_LLAMADA = "parte de la llamada a InfobipExt";

/** Errores de `success: false` que corresponden a INFOBIP_PERSONA (InfobipExt intentó correo al RDV en los tres primeros). */
const ERRORES_PERSONA: Record<string, { correo: boolean }> = {
  "People no tiene infobip_id sincronizado": { correo: true },
  "Falló la actualización del teléfono en Infobip": { correo: true },
  "No hay People para crear conversación": { correo: false },
};
const ERROR_CONVERSACION = "No se pudo crear u obtener la conversación en Infobip";

const entero = (v: string | null | undefined) => (v != null && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

/** Cuerpo de `ActiveSaleRequest` (InfobipExt/app/api/v1/endpoints/sales.py). */
export function cuerpoVentaActiva(d: DatosVentaActiva): Record<string, unknown> {
  return {
    osc_people_dni: d.dni,
    osc_people_party_id: entero(d.contactoPartyId),
    osc_people_party_number: entero(d.contactoPartyNumber),
    osc_people_telefono: d.telefono || null,
    osc_rdv_party_id: entero(d.rdvPartyId),
    osc_rdv_party_number: entero(d.rdvPartyNumber),
    osc_conversation_codigo_crm: d.codigoCrm,
    osc_conversation_lead_id: d.leadNumber,
  };
}

/**
 * Lo que InfobipExt necesita para no fallar con 500: el party del contacto (si es nuevo, lo exige) y
 * el party number del RDV (si falta lo busca en Oracle sin control de errores). Sin LeadNumber no
 * puede vincular el lead ni evitar duplicados al reintentar.
 */
export function faltantesVentaActiva(d: DatosVentaActiva): string[] {
  return [
    ...(d.dni ? [] : ["dni"]),
    ...(entero(d.contactoPartyId) == null ? ["PartyId del contacto"] : []),
    ...(entero(d.contactoPartyNumber) == null ? ["PartyNumber del contacto"] : []),
    ...(d.telefono ? [] : ["teléfono"]),
    ...(entero(d.rdvPartyNumber) == null ? ["PartyNumber del RDV"] : []),
    ...(d.codigoCrm ? [] : ["código CRM"]),
    ...(d.leadNumber ? [] : ["LeadNumber"]),
  ];
}

/** Traduce la respuesta HTTP de /sales/active a los eventos INFOBIP_*. Exportada para probarla sin red. */
export function interpretarVentaActiva(status: number, cuerpo: unknown, ms: number): ResultadoVentaActiva {
  const b = (cuerpo && typeof cuerpo === "object" ? cuerpo : {}) as Record<string, unknown>;
  const llamadaError = (tipo: TipoError, motivo: string): ResultadoVentaActiva => ({
    eventos: [{ paso: "INFOBIP_LLAMADA", resultado: "ERROR", duracion_ms: ms, detalle: { http: status, error_tipo: tipo, motivo, respuesta: cuerpo ?? null } }],
    ok: false,
    pasoError: "INFOBIP_LLAMADA",
    errorTipo: tipo,
    motivo,
    conversationId: null,
  });

  if (status === 401 || status === 403) return llamadaError("AUTENTICACION", "InfobipExt rechazó el token (INFOBIPEXT_API_TOKEN)");
  if (status === 422) return llamadaError("VALIDACION", "InfobipExt rechazó el payload (422)");
  if (status < 200 || status >= 300) {
    return llamadaError("TEMPORAL", `InfobipExt respondió ${status}: puede haber creado la conversación antes de fallar; revisar antes de reintentar`);
  }

  const llamada: EventoPaso = { paso: "INFOBIP_LLAMADA", resultado: "OK", duracion_ms: ms, detalle: { http: status } };
  const numero: EventoPaso = { paso: "INFOBIP_NUMERO", resultado: "OK", duracion_ms: 0, detalle: { ...NO_CONFIRMADO, duracion: MISMA_LLAMADA } };
  const personaOk = (extra: Record<string, unknown> = {}): EventoPaso => ({ paso: "INFOBIP_PERSONA", resultado: "OK", duracion_ms: 0, detalle: { duracion: MISMA_LLAMADA, ...extra } });
  const error = (paso: EventoPaso["paso"], tipo: TipoError, motivo: string, detalle: Record<string, unknown>): Omit<ResultadoVentaActiva, "eventos"> & { evento: EventoPaso } => ({
    evento: { paso, resultado: "ERROR", duracion_ms: 0, detalle: { duracion: MISMA_LLAMADA, error_tipo: tipo, motivo, ...detalle } },
    ok: false,
    pasoError: paso,
    errorTipo: tipo,
    motivo,
    conversationId: null,
  });
  const detenido = (previos: EventoPaso[], e: ReturnType<typeof error>): ResultadoVentaActiva => {
    const { evento, ...resto } = e;
    return { eventos: [...previos, evento], ...resto };
  };

  if (b.success === true) {
    const conv = (b.conversacion_activa && typeof b.conversacion_activa === "object" ? b.conversacion_activa : {}) as Record<string, unknown>;
    const conversationId = typeof conv.id === "string" ? conv.id : null;
    const persona = (b.people_a_usar && typeof b.people_a_usar === "object" ? b.people_a_usar : {}) as Record<string, unknown>;
    const sinConfirmar = (paso: EventoPaso["paso"], extra: Record<string, unknown> = {}): EventoPaso => ({
      paso,
      resultado: "OK",
      duracion_ms: 0,
      detalle: { ...NO_CONFIRMADO, duracion: MISMA_LLAMADA, ...extra },
    });
    return {
      eventos: [
        llamada,
        numero,
        personaOk({
          person_id: b.person_id ?? null,
          telefono_final: b.telefono_final ?? null,
          telefono_actualizado: b.telefono_actualizado ?? false,
          comentario: persona.comentario ?? null,
        }),
        {
          paso: "INFOBIP_CONVERSACION",
          resultado: "OK",
          duracion_ms: 0,
          detalle: { duracion: MISMA_LLAMADA, conversation_id: conversationId, estado: conv.status ?? null, cola: conv.queueId ?? null, agente: conv.agentId ?? null },
        },
        sinConfirmar("INFOBIP_PLANTILLA", { plantilla: "robot_saludo_automatico (respaldo crm_plantilla_utility); se omite si el lead ya estaba registrado" }),
        sinConfirmar("INFOBIP_VINCULAR", { CTRIdConversacionInfobip_c: conversationId }),
        sinConfirmar("INFOBIP_REPORTERIA"),
        sinConfirmar("INFOBIP_ETIQUETAS"),
      ],
      ok: true,
      pasoError: null,
      errorTipo: null,
      motivo: null,
      conversationId,
    };
  }

  // Sin coincidencia y teléfono inválido: responde {status: 200, content: ...} sin `success`.
  if (b.content === "No se pudo crear conversación") {
    return detenido(
      [llamada, numero],
      error("INFOBIP_PERSONA", "PERMANENTE", "Sin persona por PartyId ni por teléfono y la Lambda marca el teléfono como inválido: corregir el teléfono en el CRM (si la Lambda estaba caída, basta reintentar)", {
        correo_error: b.correo_enviado === true ? "enviado al RDV (cc gestordecuentascrmcentrum)" : "no enviado (el RDV no tiene correo en rdv_ext o falló el envío)",
        comentario: b.comentario ?? null,
      }),
    );
  }

  const textoError = typeof b.error === "string" ? b.error : "";
  if (b.success === false && textoError in ERRORES_PERSONA) {
    const { correo } = ERRORES_PERSONA[textoError];
    return detenido(
      [llamada, numero],
      error("INFOBIP_PERSONA", "TEMPORAL", `InfobipExt: ${textoError}`, {
        correo_error: correo ? "InfobipExt lo envía al RDV solo si tiene correo en rdv_ext (no confirma si salió)" : "no se envía",
        respuesta: b,
      }),
    );
  }
  if (b.success === false && textoError === ERROR_CONVERSACION) {
    return detenido(
      [llamada, numero, personaOk({ person_id: b.person_id ?? null, telefono_final: b.telefono_final ?? null })],
      error("INFOBIP_CONVERSACION", "PERMANENTE", "InfobipExt: Infobip no creó la conversación. Revisa que el dueño del lead pueda recibirla (un agente VIEW_ONLY_AGENT no puede): reintentar igual no ayuda", { respuesta: b }),
    );
  }

  return llamadaError("TEMPORAL", `Respuesta de InfobipExt no reconocida: ${textoError || JSON.stringify(cuerpo).slice(0, 200)}`);
}

/**
 * Vincula el lead con la conversación usando POST /sales/vincular-lead, que recibe el LeadId. Hace falta
 * porque /sales/active desplegado hace PATCH leads/{LeadNumber} y Oracle responde 404. Devuelve si quedó.
 */
export async function vincularLead(leadId: string, conversationId: string): Promise<boolean> {
  const { baseUrl, token } = config();
  const res = await fetch(`${baseUrl}/api/v1/sales/vincular-lead`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ lead_id: leadId, conversation_id: conversationId }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return false;
  const b = (await res.json().catch(() => null)) as { success?: unknown } | null;
  return b?.success === true;
}

/**
 * Ejecuta el flujo de venta activa para un lead ya creado. Si faltan datos no llama (evita los 500 de
 * InfobipExt) y deja INFOBIP_LLAMADA en ERROR de VALIDACION.
 */
export async function ventaActiva(d: DatosVentaActiva, timeoutMs = TIMEOUT_MS): Promise<ResultadoVentaActiva> {
  const faltan = faltantesVentaActiva(d);
  if (faltan.length) {
    const motivo = `Faltan datos para InfobipExt: ${faltan.join(", ")}`;
    return {
      eventos: [{ paso: "INFOBIP_LLAMADA", resultado: "ERROR", duracion_ms: 0, detalle: { error_tipo: "VALIDACION", motivo, faltan, llamado: false } }],
      ok: false,
      pasoError: "INFOBIP_LLAMADA",
      errorTipo: "VALIDACION",
      motivo,
      conversationId: null,
    };
  }

  const { baseUrl, token } = config();
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/v1/sales/active`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(cuerpoVentaActiva(d)),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const motivo = `InfobipExt no respondió (${e instanceof Error ? e.message : String(e)}): puede haber creado la conversación; revisar antes de reintentar`;
    return {
      eventos: [{ paso: "INFOBIP_LLAMADA", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error_tipo: "TEMPORAL", motivo } }],
      ok: false,
      pasoError: "INFOBIP_LLAMADA",
      errorTipo: "TEMPORAL",
      motivo,
      conversationId: null,
    };
  }
  const texto = await res.text();
  let cuerpo: unknown = texto;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    // se deja el texto tal cual: interpretarVentaActiva lo trata como respuesta no reconocida
  }
  return interpretarVentaActiva(res.status, cuerpo, Date.now() - t0);
}
