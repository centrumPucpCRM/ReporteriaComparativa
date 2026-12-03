/** Lo que la regla de ventas lee y escribe en Supabase, schema "Regla_ventas" (sql/regla_ventas.sql). Server-only. */
import { createAdminClient } from "@/lib/supabase/admin";
import type { FilaDistribucion, FilaEsfuerzo } from "./cambios";
import type { Prioridad } from "./decidir";

const PAGINA = 1000;
const LOTE = 500;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => createAdminClient().schema("Regla_ventas") as any;

function revisar<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(`Supabase: ${r.error.message}`);
  return r.data;
}

async function leerTodas<T>(tabla: string, columnas: string, orden: string[]): Promise<T[]> {
  const filas: T[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    let q = db().from(tabla).select(columnas);
    for (const o of orden) q = q.order(o);
    const pagina = revisar<T[]>(await q.range(desde, desde + PAGINA - 1));
    filas.push(...pagina);
    if (pagina.length < PAGINA) return filas;
  }
}

export const leerEsfuerzos = () => leerTodas<FilaEsfuerzo>("esfuerzo", "codigo_crm, party_number, esfuerzo", ["codigo_crm", "party_number"]);
export const leerDistribucion = () =>
  leerTodas<FilaDistribucion>("distribucion", "codigo_crm, party_number, email, tr_marketing, tr_ventas, tr_reasignacion_a_favor, tr_reasignacion_en_contra", ["codigo_crm", "party_number"]);

async function guardarPorLotes<T>(filas: T[], escribir: (lote: T[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<void> {
  for (let i = 0; i < filas.length; i += LOTE) revisar(await escribir(filas.slice(i, i + LOTE)));
}

const conFecha = <T extends object>(filas: T[]) => {
  const ahora = new Date().toISOString();
  return filas.map((f) => ({ ...f, updated_at: ahora }));
};

export const guardarEsfuerzo = (filas: FilaEsfuerzo[]) => guardarPorLotes(conFecha(filas), (l) => db().from("esfuerzo").upsert(l, { onConflict: "codigo_crm,party_number" }));
export const guardarDistribucion = (filas: FilaDistribucion[]) => guardarPorLotes(conFecha(filas), (l) => db().from("distribucion").upsert(l, { onConflict: "codigo_crm,party_number" }));

export async function esfuerzosDelPrograma(codigoCrm: string): Promise<Map<string, number>> {
  const filas = revisar<{ party_number: string; esfuerzo: number }[]>(await db().from("esfuerzo").select("party_number, esfuerzo").eq("codigo_crm", codigoCrm));
  return new Map(filas.map((f) => [f.party_number, f.esfuerzo]));
}

/** Prioridades de esos leads en esa cartera, de la más reciente a la más antigua. */
export async function prioridadesDeLeads(clave: string, leadIds: string[]): Promise<Prioridad[]> {
  if (!leadIds.length) return [];
  const filas = revisar<{ lead_id: string }[]>(await db().from("prioridad").select("lead_id").eq("cartera_jp", clave).in("lead_id", leadIds).order("id", { ascending: false }));
  return filas.map((f) => ({ clave, leadId: f.lead_id }));
}

export async function ajustarEsfuerzo(codigoCrm: string, rdv: string, filas: { vendedor: string; ruleta: boolean; peso: number }[], vacaciones: string[]): Promise<string> {
  return revisar<string>(await db().rpc("ajustar_esfuerzo", { p_codigo: codigoCrm, p_rdv: rdv, p_filas: filas, p_vacaciones: vacaciones }));
}

export async function sumarDistribucion(codigoCrm: string, party: string, email: string, ventas: boolean): Promise<void> {
  revisar(await db().rpc(ventas ? "sumar_distribucion_ventas" : "sumar_distribucion", { p_codigo: codigoCrm, p_party: party, p_email: email }));
}

export interface FilaAuditoria {
  resultado: "ASIGNADA" | "LEAD_NO_CREADO" | "SIN_ASESORA";
  tipo_accion: string;
  codigo_crm: string;
  contacto_party_number: string;
  lead_id: string | null;
  lead_number: string | null;
  rdv_party_number: string | null;
  via: string | null;
  motivo: string | null;
  detalle: Record<string, unknown>;
}

export async function guardarAuditoria(fila: FilaAuditoria): Promise<void> {
  revisar(await db().from("auditoria").insert(fila));
}

export type RegistroAuditoria = FilaAuditoria & { id: number; created_at: string };

/** Las más recientes; `q` busca por LeadNumber, LeadId, contacto o código CRM exactos. */
export async function buscarAuditorias(q: string): Promise<RegistroAuditoria[]> {
  let consulta = db().from("auditoria").select("*").order("id", { ascending: false }).limit(50);
  const t = q.trim();
  if (/^\d+$/.test(t)) consulta = consulta.or(`lead_number.eq.${t},lead_id.eq.${t},contacto_party_number.eq.${t},codigo_crm.eq.${t}`);
  return revisar<RegistroAuditoria[]>(await consulta);
}

/** false = el lead ya estaba en la tabla. */
export async function insertarPrioridad(leadId: string, clave: string, party: string): Promise<boolean> {
  const filas = revisar<unknown[]>(
    await db().from("prioridad").upsert({ lead_id: leadId, cartera_jp: clave, party_number: party }, { onConflict: "lead_id", ignoreDuplicates: true }).select("lead_id"),
  );
  return filas.length > 0;
}
