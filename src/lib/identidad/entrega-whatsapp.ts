/**
 * Reportes de entrega del WhatsApp de prueba de Validar teléfono (server-only).
 *
 * Por qué existe (11/12/2026): el registro de Infobip (`/messages-api/1/logs`) a veces tarda más de 25 s en mostrar un
 * mensaje que WhatsApp entregó en 2–3 s (Prod #20 y #22: DELIVERED_TO_HANDSET a los 2 s, «sin log aún» durante 26 s), y el
 * teléfono quedaba inválido. Ahora el envío lleva `notifyUrl`: Infobip empuja el reporte apenas lo tiene a
 * `POST /api/identidad/entrega-whatsapp?t=<token>`, que lo guarda en Storage (`identidad/entregas/{messageId}.json`).
 * `estadoEntrega` mira primero ese reporte y después el registro.
 */
import { createHmac } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDeliveryStatus, type EstadoEntrega } from "@/lib/infobip";
import { urlPropia } from "@/lib/url-propia";
import { BUCKET_IDENTIDAD } from "./padron";

const ruta = (messageId: string) => `entregas/${messageId.replace(/[^A-Za-z0-9_-]/g, "")}.json`;

/** Token del enlace de aviso: derivado de la service role (no hace falta otra variable). */
export function tokenEntrega(): string {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  return base ? createHmac("sha256", base).update("identidad/entrega-whatsapp").digest("hex") : "";
}

/** URL que se le pasa a Infobip como `notifyUrl`; null si no hay cómo firmarla. Local no sirve (Infobip no llega). */
export function urlAvisoEntrega(): string | null {
  const t = tokenEntrega();
  const base = urlPropia("");
  if (!t || base.startsWith("http://localhost")) return null;
  return `${base}/api/identidad/entrega-whatsapp?t=${t}`;
}

type ReporteInfobip = {
  messageId?: string;
  status?: { groupName?: string; name?: string };
  error?: { id?: number; name?: string; description?: string };
};

/** Guarda cada reporte que manda Infobip. Devuelve cuántos guardó. */
export async function guardarReportes(results: ReporteInfobip[]): Promise<number> {
  const storage = createAdminClient().storage.from(BUCKET_IDENTIDAD);
  let n = 0;
  for (const r of results) {
    if (!r.messageId || !r.status?.groupName) continue;
    const errorId = r.error?.id ?? null;
    const estado: EstadoEntrega & { recibido: string } = {
      grupo: r.status.groupName,
      nombre: r.status.name ?? "",
      errorId: errorId && errorId !== 0 ? errorId : null,
      errorNombre: errorId ? r.error?.name ?? null : null,
      errorDescripcion: errorId ? r.error?.description ?? null : null,
      recibido: new Date().toISOString(),
    };
    const { error } = await storage.upload(ruta(r.messageId), Buffer.from(JSON.stringify(estado), "utf8"), { contentType: "application/json", upsert: true });
    if (!error) n++;
  }
  return n;
}

async function reporteGuardado(messageId: string): Promise<EstadoEntrega | null> {
  try {
    const { data } = await createAdminClient().storage.from(BUCKET_IDENTIDAD).download(ruta(messageId));
    if (!data) return null;
    const j = JSON.parse(await data.text()) as EstadoEntrega;
    return j.grupo ? j : null;
  } catch {
    return null;
  }
}

/**
 * Estado de entrega de un mensaje: el reporte que empujó Infobip y, si no hay, el registro. `fuente` dice de dónde salió.
 * null = todavía nadie sabe nada.
 */
export async function estadoEntrega(messageId: string): Promise<(EstadoEntrega & { fuente: "aviso" | "registro" }) | null> {
  const aviso = await reporteGuardado(messageId);
  if (aviso && aviso.grupo !== "PENDING") return { ...aviso, fuente: "aviso" };
  const log = (await getDeliveryStatus([messageId]).catch(() => null))?.get(messageId) ?? null;
  if (log) return { ...log, fuente: "registro" };
  return aviso ? { ...aviso, fuente: "aviso" } : null;
}
