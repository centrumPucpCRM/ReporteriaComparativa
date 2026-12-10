/**
 * Estado y procesamiento de los cierres (tabla "Infobip_ext".cierre_conversacion, SQL en
 * sql/infobip_ext_cierre_conversacion.sql). Reemplaza DynamoDB + SQS del servicio AWS: la ruta guarda la
 * solicitud y responde 202; `procesarCierre` corre después de responder (after()) con hasta 4 intentos.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { infobipRequest } from "@/lib/infobip";
import {
  A_REVISION, CierreInfobip, ErrorCierre, TERMINALES, telefono,
  type EstadoCierre, type Llamar, type Solicitud,
} from "@/lib/infobip-cierre";

const TABLA = "cierre_conversacion";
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
    const s: Solicitud = { telefono_cliente: fila.telefono_cliente, numero_centrum: fila.numero_centrum,
      id_mensaje_entrante: fila.id_mensaje_entrante, accion: "no_interesado", dry_run: fila.dry_run };
    try {
      if (Date.now() - new Date(fila.created_at).getTime() > 86_400_000) throw new ErrorCierre("REQUEST_EXPIRED");
      const cliente = new CierreInfobip(llamar, { limite: Math.min(limiteTotal, Date.now() + 200_000) });
      const cid = fila.conversation_id || (await cliente.resolver(s, new Date(fila.created_at)));
      // Se guarda el id antes del PATCH para no volver a buscar si se pierde la respuesta.
      if (!fila.conversation_id) await guardar(requestId, { conversation_id: cid });
      const r = await cliente.verificarYCerrar(cid, s);
      await guardar(requestId, { estado: r.status, conversation_id: r.conversationId, changed: r.changed,
        current_status: r.currentStatus ?? null, error_code: null, upstream_status: null, lease_hasta: null });
      console.log(JSON.stringify({ evento: "cierre_terminado", requestId, estado: r.status }));
      return;
    } catch (e) {
      const err = e instanceof ErrorCierre ? e : new ErrorCierre("INTERNAL_ERROR", true);
      if (!(e instanceof ErrorCierre)) console.error(`[cierre ${requestId}]`, e);
      const espera = 15_000 * n;
      const reintentar = err.reintentable && n < INTENTOS && Date.now() + espera + 30_000 < limiteTotal;
      const estado: EstadoCierre = reintentar ? "RETRYING" : A_REVISION.has(err.codigo) ? "REVIEW_REQUIRED" : "FAILED";
      await guardar(requestId, { estado, error_code: err.codigo, upstream_status: err.statusInfobip ?? null, lease_hasta: null });
      console.log(JSON.stringify({ evento: reintentar ? "cierre_reintento" : "cierre_fallido", requestId, errorCode: err.codigo }));
      if (!reintentar) return;
      await dormir(espera);
    }
  }
}
