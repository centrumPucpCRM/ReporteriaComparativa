/**
 * Estado y procesamiento de los cierres (tabla "Infobip_ext".cierre_conversacion, SQL en
 * sql/infobip_ext_cierre_conversacion.sql). Reemplaza DynamoDB + SQS del servicio AWS: la ruta guarda la
 * solicitud y responde 202; `procesarCierre` corre después de responder (after()) con hasta 4 intentos.
 *
 * Cada paso queda en "Infobip_ext".cierre_conversacion_log (sql/infobip_ext_cierre_conversacion_log.sql).
 * El log, `cerrado_en` y `nota_id` se escriben aparte y nunca frenan un cierre: si esa tabla o esas
 * columnas aún no existen, el cierre sigue igual y solo se pierde ese registro.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { infobipRequest } from "@/lib/infobip";
import {
  A_REVISION, CierreInfobip, ErrorCierre, TERMINALES, telefono, type OpcionesNota,
  type EstadoCierre, type Llamar, type Solicitud,
} from "@/lib/infobip-cierre";

const TABLA = "cierre_conversacion";
const TABLA_LOG = "cierre_conversacion_log";
const db = () => createAdminClient().schema("Infobip_ext");
const ARRIENDO_MS = 6 * 60_000;
const INTENTOS = 4;

export type FilaCierre = {
  request_id: string;
  telefono_cliente: string;
  numero_centrum: string;
  id_mensaje_entrante: string;
  dry_run: boolean;
  estado: EstadoCierre;
  conversation_id: string | null;
  current_status: string | null;
  changed: boolean | null;
  error_code: string | null;
  upstream_status: number | null;
  intentos: number;
  lease_hasta: string | null;
  /** Instante en que se confirmó el cierre. Undefined si aún no se corrió el SQL del log. */
  cerrado_en?: string | null;
  /** Id de la nota interna que se dejó en Infobip ("" si Infobip no devolvió id). */
  nota_id?: string | null;
  created_at: string;
  updated_at: string;
};

/** Lo que ve quien llama (mismas claves que el servicio AWS). */
export function publico(f: FilaCierre) {
  return {
    requestId: f.request_id,
    status: f.estado,
    dry_run: f.dry_run,
    ...(f.conversation_id ? { conversationId: f.conversation_id } : {}),
    ...(f.changed !== null ? { changed: f.changed } : {}),
    ...(f.current_status ? { currentStatus: f.current_status } : {}),
    ...(f.error_code ? { errorCode: f.error_code } : {}),
    ...(f.upstream_status ? { upstreamStatus: f.upstream_status } : {}),
    ...(f.cerrado_en ? { closedAt: f.cerrado_en } : {}),
    ...(f.nota_id ? { noteId: f.nota_id } : {}),
    closed: f.estado === "CLOSED" || f.estado === "ALREADY_CLOSED",
    statusPath: `/api/infobip-ext/cerrar-conversacion/${f.request_id}`,
  };
}

/** Números WhatsApp de CENTRUM permitidos: los NI de la tabla colas. */
export async function numerosCentrum(): Promise<Set<string>> {
  const { data, error } = await db().from("colas").select("ni");
  if (error) throw new Error(`colas: ${error.message}`);
  const out = new Set<string>();
  for (const r of data ?? []) {
    try {
      out.add(telefono(String(r.ni ?? "")));
    } catch {
      // fila sin número válido
    }
  }
  return out;
}

export async function leerCierre(requestId: string): Promise<FilaCierre | null> {
  const { data, error } = await db().from(TABLA).select("*").eq("request_id", requestId).maybeSingle();
  if (error) throw new Error(`${TABLA}: ${error.message}`);
  return data as FilaCierre | null;
}

/** Guarda la solicitud si es nueva y devuelve la fila (la existente si el mismo body ya llegó antes). */
export async function registrarCierre(requestId: string, s: Solicitud): Promise<FilaCierre> {
  const { error } = await db().from(TABLA).upsert(
    { request_id: requestId, telefono_cliente: s.telefono_cliente, numero_centrum: s.numero_centrum,
      id_mensaje_entrante: s.id_mensaje_entrante, dry_run: s.dry_run, estado: "PENDING" },
    { onConflict: "request_id", ignoreDuplicates: true });
  if (error) throw new Error(`${TABLA}: ${error.message}`);
  const fila = await leerCierre(requestId);
  if (!fila) throw new Error(`${TABLA}: no se pudo leer la solicitud recién guardada`);
  return fila;
}

/** ¿Hay que (re)lanzar el procesamiento? No si ya terminó o si otro proceso la tiene tomada. */
export function hayQueProcesar(f: FilaCierre, ahora = Date.now()): boolean {
  if (TERMINALES.includes(f.estado)) return false;
  if (f.estado === "PROCESSING" && f.lease_hasta && new Date(f.lease_hasta).getTime() > ahora) return false;
  return true;
}

export type EventoLog = { at: string; evento: string; detalle: Record<string, unknown> | null };

/** Agrega un paso al log. Nunca lanza: el log no puede frenar un cierre. */
export async function registrarLog(requestId: string, evento: string, detalle: Record<string, unknown> = {}): Promise<void> {
  console.log(JSON.stringify({ evento: `cierre_${evento}`, requestId, ...detalle }));
  try {
    const { error } = await db().from(TABLA_LOG).insert({ request_id: requestId, evento, detalle });
    if (error) console.error(`[${TABLA_LOG}] ${error.message}`);
  } catch (e) {
    console.error(`[${TABLA_LOG}]`, e);
  }
}

/** Pasos de una solicitud, del más antiguo al más nuevo ([] si la tabla del log no existe). */
export async function leerLog(requestId: string): Promise<EventoLog[]> {
  const { data, error } = await db().from(TABLA_LOG).select("creado_en, evento, detalle")
    .eq("request_id", requestId).order("id", { ascending: true }).limit(200);
  if (error) {
    console.error(`[${TABLA_LOG}] ${error.message}`);
    return [];
  }
  return (data ?? []).map((r) => ({ at: r.creado_en as string, evento: r.evento as string, detalle: r.detalle as EventoLog["detalle"] }));
}

/** Texto de la nota interna en Infobip. */
export function textoNota(instante: Date, s: Solicitud, requestId: string): string {
  const lima = new Intl.DateTimeFormat("es-PE", {
    timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(instante);
  return `Conversación cerrada automáticamente: el cliente eligió «No estoy interesado/a» (Moments). `
    + `Instante de cierre: ${lima} hora Lima (${instante.toISOString()}). `
    + `Cliente ${s.telefono_cliente}, mensaje ${s.id_mensaje_entrante}. Solicitud ${requestId}.`;
}

/** Escribe columnas que agrega el SQL del log (cerrado_en, nota_id). Nunca lanza. */
async function guardarExtra(requestId: string, valores: Pick<FilaCierre, "cerrado_en" | "nota_id">) {
  try {
    const { error } = await db().from(TABLA).update(valores).eq("request_id", requestId);
    if (error) console.error(`[${TABLA}] ${error.message}`);
  } catch (e) {
    console.error(`[${TABLA}]`, e);
  }
}

async function guardar(requestId: string, valores: Partial<FilaCierre>) {
  const { error } = await db().from(TABLA).update({ ...valores, updated_at: new Date().toISOString() }).eq("request_id", requestId);
  if (error) throw new Error(`${TABLA}: ${error.message}`);
}

/** Toma la solicitud de forma atómica (PENDING/RETRYING, o PROCESSING con el arriendo vencido). */
async function tomar(f: FilaCierre): Promise<FilaCierre | null> {
  const ahora = new Date();
  const { data, error } = await db().from(TABLA)
    .update({ estado: "PROCESSING", lease_hasta: new Date(ahora.getTime() + ARRIENDO_MS).toISOString(),
              intentos: f.intentos + 1, updated_at: ahora.toISOString() })
    .eq("request_id", f.request_id)
    .or(`estado.in.(PENDING,RETRYING),and(estado.eq.PROCESSING,lease_hasta.lt.${ahora.toISOString()})`)
    .select("*");
  if (error) throw new Error(`${TABLA}: ${error.message}`);
  return (data?.[0] as FilaCierre) ?? null;
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Procesa una solicitud: busca la conversación, la verifica y la cierra (o PREVIEW con dry_run).
 * Reintenta los fallos temporales (mensaje aún no visible, 5xx, red) hasta 4 veces dentro de ~4 minutos.
 */
export async function procesarCierre(requestId: string, llamar: Llamar = infobipRequest as Llamar): Promise<void> {
  const limiteTotal = Date.now() + 250_000;
  for (let n = 1; n <= INTENTOS; n++) {
    const actual = await leerCierre(requestId);
    if (!actual || !hayQueProcesar(actual)) return;
    const fila = await tomar(actual);
    if (!fila) return; // otro proceso la tomó
    await registrarLog(requestId, "intento", { intento: fila.intentos, dry_run: fila.dry_run });
    const s: Solicitud = { telefono_cliente: fila.telefono_cliente, numero_centrum: fila.numero_centrum,
      id_mensaje_entrante: fila.id_mensaje_entrante, accion: "no_interesado", dry_run: fila.dry_run };
    try {
      if (Date.now() - new Date(fila.created_at).getTime() > 86_400_000) throw new ErrorCierre("REQUEST_EXPIRED");
      const cliente = new CierreInfobip(llamar, { limite: Math.min(limiteTotal, Date.now() + 200_000) });
      const cid = fila.conversation_id || (await cliente.resolver(s, new Date(fila.created_at)));
      // Se guarda el id antes del PATCH para no volver a buscar si se pierde la respuesta.
      if (!fila.conversation_id) {
        await guardar(requestId, { conversation_id: cid });
        await registrarLog(requestId, "conversacion_encontrada", { conversationId: cid });
      }
      const nota: OpcionesNota = {
        texto: (instante) => textoNota(instante, s, requestId),
        yaCreada: !!fila.nota_id,
        alTerminar: async ({ notaId, error, texto }) => {
          if (notaId !== null) await guardarExtra(requestId, { nota_id: notaId });
          await registrarLog(requestId, notaId !== null ? "nota_creada" : "nota_fallida", { conversationId: cid, notaId, error, texto });
        },
      };
      const r = await cliente.verificarYCerrar(cid, s, nota);
      await guardar(requestId, { estado: r.status, conversation_id: r.conversationId, changed: r.changed,
        current_status: r.currentStatus ?? null, error_code: null, upstream_status: null, lease_hasta: null });
      if (r.cerradoEn) await guardarExtra(requestId, { cerrado_en: r.cerradoEn.toISOString() });
      await registrarLog(requestId, r.status.toLowerCase(), {
        conversationId: r.conversationId, changed: r.changed,
        ...(r.cerradoEn ? { cerradoEn: r.cerradoEn.toISOString() } : {}),
        ...(r.currentStatus ? { currentStatus: r.currentStatus } : {}),
      });
      return;
    } catch (e) {
      const err = e instanceof ErrorCierre ? e : new ErrorCierre("INTERNAL_ERROR", true);
      if (!(e instanceof ErrorCierre)) console.error(`[cierre ${requestId}]`, e);
      const espera = 15_000 * n;
      const reintentar = err.reintentable && n < INTENTOS && Date.now() + espera + 30_000 < limiteTotal;
      const estado: EstadoCierre = reintentar ? "RETRYING" : A_REVISION.has(err.codigo) ? "REVIEW_REQUIRED" : "FAILED";
      await guardar(requestId, { estado, error_code: err.codigo, upstream_status: err.statusInfobip ?? null, lease_hasta: null });
      await registrarLog(requestId, reintentar ? "reintento" : estado.toLowerCase(), {
        errorCode: err.codigo, ...(err.statusInfobip ? { upstreamStatus: err.statusInfobip } : {}),
        ...(reintentar ? { esperaSegundos: espera / 1000 } : {}),
      });
      if (!reintentar) return;
      await dormir(espera);
    }
  }
}
