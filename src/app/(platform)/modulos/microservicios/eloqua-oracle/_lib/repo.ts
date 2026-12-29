/**
 * Acceso a datos del módulo Eloqua → Oracle (server-only).
 *
 * - prod / test: Supabase con el service role, schema `Eloqua_oracle` / `Eloqua_oracle_test`.
 * - demo: datos de ejemplo en memoria (ver demo.ts); las escrituras no guardan nada.
 *
 * El ambiente sale de una cookie que fija el selector de la UI.
 */

import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { avisar } from "./aviso";
import {
  COOKIE_AMBIENTE,
  ESTADOS_REINTENTO_AUTOMATICO,
  PASOS_CONSTRUIDOS,
  PASOS_INSTANTANEOS,
  SCHEMA_POR_AMBIENTE,
  armarCola,
  infoFicha,
  origenSolicitud,
  type Ambiente,
  type Cola,
  type Control,
  type DetalleSolicitud,
  type DuplicadoDni,
  type EstadoSolicitud,
  type Evento,
  type FilaCola,
  type Resumen,
  type Solicitud,
  type SolicitudPrograma,
  type TiemposReales,
  variantesDni,
} from "@/lib/eloqua-oracle";
import { demoDetalles, demoDuplicados } from "./demo";
import { programasPorCodigo } from "@/lib/oracle-crm";

export async function leerAmbiente(): Promise<Ambiente> {
  const v = (await cookies()).get(COOKIE_AMBIENTE)?.value;
  return v === "test" || v === "demo" ? v : "prod";
}

// Códigos de PostgREST / Postgres cuando el schema no está expuesto o la tabla no existe.
const SIN_ESQUEMA = new Set(["PGRST106", "PGRST205", "42P01", "3F000"]);

function fallo(ambiente: Ambiente, error: { code?: string; message: string }): never {
  if (ambiente !== "demo" && (SIN_ESQUEMA.has(error.code ?? "") || /schema/i.test(error.message))) {
    const schema = SCHEMA_POR_AMBIENTE[ambiente];
    throw new Error(
      `El schema ${schema} aún no existe o no está expuesto en Supabase. ` +
        `Ejecutar IntegracionEloquaOracleSalesCloud/sql/001_eloqua_oracle.sql y agregarlo en ` +
        `Settings → API → Exposed schemas. Mientras tanto, cambia a "Demo" para ver el módulo con datos de ejemplo.`,
    );
  }
  throw new Error(error.message);
}

function db(ambiente: Exclude<Ambiente, "demo">) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createAdminClient().schema(SCHEMA_POR_AMBIENTE[ambiente]) as any;
}

const ESTADOS: EstadoSolicitud[] = ["PENDIENTE", "EN_PROCESO", "OK", "PARCIAL", "ERROR", "EN_ESPERA", "SIN_CONTACTO", "CODIGO_INACTIVO", "DESCARTADO"];

function inicioDelDiaLima(): string {
  const hoy = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Lima" });
  return new Date(`${hoy}T00:00:00-05:00`).toISOString();
}

// ─── Lecturas ────────────────────────────────────────────────────────────────

export async function obtenerResumen(ambiente: Ambiente): Promise<Resumen> {
  if (ambiente === "demo") {
    const ds = demoDetalles().map((d) => d.solicitud);
    const hoy = Object.fromEntries(ESTADOS.map((e) => [e, ds.filter((s) => s.estado === e).length])) as Resumen["hoy"];
    return {
      hoy,
      erroresPorPaso: agruparErrores(ds),
      duplicadosPendientes: demoDuplicados().filter((d) => !d.revisado).length,
      control: { pausado: false, motivo: null, pausado_at: null },
      recientes: ds.slice(0, 8),
    };
  }

  const q = db(ambiente);
  const desde = inicioDelDiaLima();
  const conteos = await Promise.all(
    ESTADOS.map((e) =>
      q.from("solicitud").select("id", { count: "exact", head: true }).eq("estado", e).is("payload->_archivada", null).gte("recibido_at", desde),
    ),
  );
  const hoy = {} as Resumen["hoy"];
  conteos.forEach((r, i) => {
    if (r.error) fallo(ambiente, r.error);
    hoy[ESTADOS[i]] = r.count ?? 0;
  });

  const [errores, duplicados, control, recientes] = await Promise.all([
    q.from("solicitud").select("error_paso").in("estado", ["ERROR", "PARCIAL"]).is("payload->_archivada", null).limit(5000),
    q.from("duplicado_dni").select("id", { count: "exact", head: true }).eq("revisado", false),
    q.from("control").select("pausado, motivo, pausado_at").eq("id", 1).maybeSingle(),
    q.from("solicitud").select("*").is("payload->_archivada", null).order("recibido_at", { ascending: false }).limit(8),
  ]);
  for (const r of [errores, duplicados, control, recientes]) if (r.error) fallo(ambiente, r.error);

  return {
    hoy,
    erroresPorPaso: agruparErrores(errores.data as Pick<Solicitud, "error_paso">[]),
    duplicadosPendientes: duplicados.count ?? 0,
    control: (control.data as Control | null) ?? { pausado: false, motivo: null, pausado_at: null },
    recientes: recientes.data as Solicitud[],
  };
}


/** Cuántas solicitudes hay en curso o con error en cada paso (para el canvas del Resumen). */
export async function obtenerCola(ambiente: Ambiente): Promise<Cola> {
  let filas: FilaCola[];
  let archivadas: FilaCola[] = [];
  if (ambiente === "demo") {
    filas = demoDetalles().map((d) => d.solicitud);
  } else {
    // Nombre, programa, nota y origen (Fuente / Detalle) salen del payload (para el tooltip de cada ficha del lienzo), sin traer el payload entero.
    const columnas =
      "id, dni, estado, paso_actual, error_paso, error_motivo, recibido_at, nombre:payload->>FirstName, apellido:payload->>LastName, programa:payload->>CTRSalesPrograma_c, observacion:payload->>CTRObservacion_c, correo:payload->>EmailAddress, fuente:payload->>EloquaFuente_c, detalle:payload->>EloquaDetalle_c, formulario:payload->>CTREloquaTipoDeFormulario_c";
    const [vivas, fuera, arch] = await Promise.all([
      db(ambiente)
        .from("solicitud")
        .select(columnas)
        .in("estado", ["PENDIENTE", "EN_PROCESO", "ERROR", "PARCIAL", "EN_ESPERA", "CODIGO_INACTIVO"])
        .is("payload->_archivada", null)
        .order("recibido_at", { ascending: false })
        .limit(5000),
      // Las que salieron de la cola son finales: solo las de hoy, para que no se acumulen.
      db(ambiente)
        .from("solicitud")
        .select(columnas)
        .eq("estado", "SIN_CONTACTO")
        .is("payload->_archivada", null)
        .gte("recibido_at", inicioDelDiaLima())
        .order("recibido_at", { ascending: false })
        .limit(1000),
      // Archivadas a mano: fuera del lienzo, solo en la sección «Archivadas» del panel de su paso.
      db(ambiente)
        .from("solicitud")
        .select(`${columnas}, archivada_por:payload->_archivada->>por, archivada_en:payload->_archivada->>en`)
        .not("payload->_archivada", "is", null)
        .order("recibido_at", { ascending: false })
        .limit(500),
    ]);
    for (const r of [vivas, fuera, arch]) if (r.error) fallo(ambiente, r.error);
    filas = [...(vivas.data as FilaCola[]), ...(fuera.data as FilaCola[])];
    archivadas = arch.data as FilaCola[];
  }

  const cola = armarCola(filas);
  cola.archivadas = archivadas.map((f) => ({
    id: f.id,
    dni: f.dni,
    estado: f.estado,
    paso: f.error_paso ?? f.paso_actual ?? "",
    motivo: f.error_motivo,
    por: f.archivada_por ?? null,
    en: f.archivada_en ?? null,
    info: infoFicha(f),
  }));
  return conNombresDePrograma(cola, ambiente);
}

/** Nombres de programa por código CRM (catálogo de Oracle), 30 min en memoria: el dashboard se relee cada pocos segundos. */
const NOMBRES_PROGRAMA = new Map<string, { nombre: string | null; en: number }>();
const NOMBRE_VIGENTE_MS = 30 * 60_000;

/** «Nombre (código)» de cada código CRM; «No existe en Oracle (código)» si no está; el código solo si Oracle no responde. */
export async function nombresPrograma(codigos: string[]): Promise<Map<string, string>> {
  const ahora = Date.now();
  const faltan = [...new Set(codigos)].filter((c) => /^\d+$/.test(c) && !(NOMBRES_PROGRAMA.get(c) && ahora - NOMBRES_PROGRAMA.get(c)!.en < NOMBRE_VIGENTE_MS));
  if (faltan.length) {
    try {
      const cat = await programasPorCodigo(faltan);
      for (const c of faltan) NOMBRES_PROGRAMA.set(c, { nombre: cat.get(c)?.nombre ?? null, en: ahora });
    } catch {
      // Sin Oracle se muestra el código solo; se vuelve a intentar en la siguiente lectura.
    }
  }
  return new Map(
    codigos.map((c) => {
      const n = NOMBRES_PROGRAMA.get(c);
      return [c, !n ? c : n.nombre ? `${n.nombre} (${c})` : `No existe en Oracle (${c})`];
    }),
  );
}

/** Reemplaza los códigos de cada ficha por «Nombre (código)». En Demo los códigos son de mentira: quedan tal cual. */
async function conNombresDePrograma(cola: Cola, ambiente: Ambiente): Promise<Cola> {
  if (ambiente === "demo") return cola;
  const infos = [
    ...cola.enCola.map((s) => s.info),
    ...Object.values(cola.porPaso).flatMap((p) => p.muestras.map((m) => m.info)),
    ...(cola.archivadas ?? []).map((a) => a.info),
  ];
  const codigosDe = (programa: string) => programa.split(",").map((c) => c.trim()).filter(Boolean);
  const nombres = await nombresPrograma(infos.flatMap((i) => codigosDe(i.programa)));
  for (const i of infos) i.programa = codigosDe(i.programa).map((c) => nombres.get(c) ?? c).join(" · ");
  return cola;
}

/**
 * Tiempo de respuesta real de los pasos construidos: mediana de duracion_ms de sus últimos eventos.
 * Correo y teléfono se separan por resultado de la prueba (un teléfono sin WhatsApp espera hasta 25 s).
 * Demo no tiene eventos propios: lee los de Test. Si el schema no existe, devuelve vacío.
 */
export async function obtenerTiemposReales(ambiente: Ambiente): Promise<TiemposReales> {
  const desde = ambiente === "demo" ? "test" : ambiente;
  const pasos = PASOS_CONSTRUIDOS.filter((p) => !PASOS_INSTANTANEOS.includes(p));
  const { data, error } = await db(desde)
    .from("evento")
    .select("paso, duracion_ms, valido:detalle->valido")
    .in("paso", pasos)
    .neq("resultado", "OMITIDO")
    .order("id", { ascending: false })
    .limit(3000);
  if (error) return {};
  const grupos = new Map<string, number[]>();
  for (const e of data as { paso: string; duracion_ms: number | null; valido: boolean | null }[]) {
    if (e.duracion_ms == null) continue;
    const prueba = e.paso === "VALIDAR_CORREO" || e.paso === "VALIDAR_TELEFONO";
    const llave = prueba && e.valido === false ? `${e.paso}:invalido` : e.paso;
    const g = grupos.get(llave) ?? [];
    if (g.length < 200) g.push(e.duracion_ms);
    grupos.set(llave, g);
  }
  const out: TiemposReales = {};
  for (const [llave, ms] of grupos) {
    ms.sort((a, b) => a - b);
    out[llave] = { ms: ms[Math.floor(ms.length / 2)], n: ms.length };
  }
  return out;
}

function agruparErrores(filas: Pick<Solicitud, "error_paso">[]): Resumen["erroresPorPaso"] {
  const m = new Map<string, number>();
  for (const f of filas) if (f.error_paso) m.set(f.error_paso, (m.get(f.error_paso) ?? 0) + 1);
  return [...m.entries()].map(([paso, total]) => ({ paso, total })).sort((a, b) => b.total - a.total);
}

export interface FiltroSolicitudes {
  /** true = solo las archivadas; si no, se excluyen. */
  archivadas?: boolean;
  estados: EstadoSolicitud[];
  paso?: string | null;
  /** Texto a buscar: DNI, correo o celular (también nombre). Vacío = todas. */
  buscar?: string;
  /** Solo las de esta Fuente (`EloquaFuente_c`, igual exacta). */
  fuente?: string | null;
  /** MASINFO (incluye las que no traen tipo) o ADMISION. */
  formulario?: "MASINFO" | "ADMISION" | null;
  page?: number;
  pageSize?: number;
}

/**
 * Búsqueda de la vista de solicitudes. Con «@» busca por correo; solo dígitos, por DNI (igualdad, con y sin ceros) o
 * por celular (contiene); con letras, por nombre, apellido o parte del correo. El texto se limpia para el filtro `or` de PostgREST.
 */
function criterioBusqueda(texto?: string): { filtro: string; texto: string; digitos: string } | null {
  const t = (texto ?? "").trim().replace(/[(),*"\\]/g, " ").replace(/\s+/g, " ");
  if (!t) return null;
  const digitos = t.replace(/\D/g, "");
  if (t.includes("@")) return { filtro: `payload->>EmailAddress.ilike.*${t}*`, texto: t, digitos };
  if (digitos && digitos.length === t.replace(/[\s+\-.]/g, "").length) {
    const dnis = variantesDni(digitos);
    const nueve = digitos.slice(-9);
    return { filtro: [...dnis.map((d) => `dni.eq.${d}`), `payload->>MobileNumber.ilike.*${nueve}*`].join(","), texto: t, digitos };
  }
  return { filtro: `payload->>FirstName.ilike.*${t}*,payload->>LastName.ilike.*${t}*,payload->>EmailAddress.ilike.*${t}*`, texto: t, digitos };
}

function coincideBusqueda(s: Solicitud, b: { texto: string; digitos: string }): boolean {
  const p = (s.payload ?? {}) as Record<string, unknown>;
  const de = (k: string) => String(p[k] ?? "").toLowerCase();
  const t = b.texto.toLowerCase();
  if (t.includes("@")) return de("EmailAddress").includes(t);
  if (b.digitos && /^[\d\s+\-.]+$/.test(b.texto)) return variantesDni(b.digitos).includes(s.dni) || de("MobileNumber").replace(/\D/g, "").includes(b.digitos.slice(-9));
  return de("FirstName").includes(t) || de("LastName").includes(t) || de("EmailAddress").includes(t);
}

export async function listarSolicitudes(
  ambiente: Ambiente,
  f: FiltroSolicitudes,
): Promise<{ filas: (Solicitud & { programas: SolicitudPrograma[] })[]; total: number }> {
  const page = Math.max(1, f.page ?? 1);
  const pageSize = Math.min(200, f.pageSize ?? 50);

  const b = criterioBusqueda(f.buscar);
  if (ambiente === "demo") {
    const todas = demoDetalles()
      .filter((d) => f.estados.includes(d.solicitud.estado))
      .filter((d) => !!d.solicitud.payload?._archivada === !!f.archivadas)
      .filter((d) => !f.paso || d.solicitud.error_paso === f.paso)
      .filter((d) => !b || coincideBusqueda(d.solicitud, b))
      .filter((d) => !f.fuente || origenSolicitud(d.solicitud.payload).fuente === f.fuente)
      .filter((d) => !f.formulario || origenSolicitud(d.solicitud.payload).formulario === f.formulario);
    return {
      filas: todas
        .slice((page - 1) * pageSize, page * pageSize)
        .map((d) => ({ ...d.solicitud, programas: d.programas })),
      total: todas.length,
    };
  }

  let query = db(ambiente)
    .from("solicitud")
    .select("*, programas:solicitud_programa(*)", { count: "exact" })
    .in("estado", f.estados)
    .order("recibido_at", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  query = f.archivadas ? query.not("payload->_archivada", "is", null) : query.is("payload->_archivada", null);
  if (f.paso) query = query.eq("error_paso", f.paso);
  if (b) query = query.or(b.filtro);
  if (f.fuente) query = query.eq("payload->>EloquaFuente_c", f.fuente);
  // Sin tipo, el Detalle decide (formularioDePayload): «ADMISIÓN» es admisión aunque el tipo venga vacío.
  if (f.formulario === "ADMISION") query = query.or("payload->>CTREloquaTipoDeFormulario_c.ilike.ADMISION,payload->>EloquaDetalle_c.ilike.*ADMISI*");
  if (f.formulario === "MASINFO") {
    query = query
      .or("payload->>CTREloquaTipoDeFormulario_c.is.null,payload->>CTREloquaTipoDeFormulario_c.not.ilike.ADMISION")
      .or("payload->>EloquaDetalle_c.is.null,payload->>EloquaDetalle_c.not.ilike.*ADMISI*");
  }
  const { data, count, error } = await query;
  if (error) fallo(ambiente, error);
  return { filas: data, total: count ?? 0 };
}

/** Las Fuentes que llegaron alguna vez (para el filtro de Procesados), sin las que Eloqua no reemplazó. */
export async function fuentesRecibidas(ambiente: Ambiente): Promise<string[]> {
  let valores: string[];
  if (ambiente === "demo") valores = demoDetalles().map((d) => origenSolicitud(d.solicitud.payload).fuente);
  else {
    const { data, error } = await db(ambiente).from("solicitud").select("fuente:payload->>EloquaFuente_c").order("id", { ascending: false }).limit(5000);
    if (error) fallo(ambiente, error);
    valores = ((data ?? []) as { fuente: string | null }[]).map((r) => origenSolicitud({ EloquaFuente_c: r.fuente }).fuente);
  }
  return [...new Set(valores.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
}

/** Los últimos eventos de una solicitud (el más reciente primero), para la tarjeta de su ficha en el lienzo. */
export async function ultimosEventos(ambiente: Ambiente, id: number, n = 3): Promise<Evento[]> {
  if (ambiente === "demo") {
    const d = demoDetalles().find((x) => x.solicitud.id === id);
    return d ? [...d.eventos].reverse().slice(0, n) : [];
  }
  const { data, error } = await db(ambiente).from("evento").select("*").eq("solicitud_id", id).order("id", { ascending: false }).limit(n);
  if (error) fallo(ambiente, error);
  return (data ?? []) as Evento[];
}

export async function obtenerDetalle(ambiente: Ambiente, id: number): Promise<DetalleSolicitud | null> {
  if (ambiente === "demo") return demoDetalles().find((d) => d.solicitud.id === id) ?? null;

  const q = db(ambiente);
  const [s, programas, eventos, duplicado] = await Promise.all([
    q.from("v_solicitud_auditoria").select("*").eq("id", id).maybeSingle(),
    q.from("solicitud_programa").select("*").eq("solicitud_id", id).order("orden"),
    q.from("evento").select("*").eq("solicitud_id", id).order("created_at"),
    q.from("duplicado_dni").select("*").eq("solicitud_id", id).order("detectado_at", { ascending: false }).limit(1),
  ]);
  for (const r of [s, programas, eventos, duplicado]) if (r.error) fallo(ambiente, r.error);
  if (!s.data) return null;
  return {
    solicitud: s.data as Solicitud,
    programas: programas.data as SolicitudPrograma[],
    eventos: eventos.data as Evento[],
    duplicado: ((duplicado.data as DuplicadoDni[])[0] ?? null),
  };
}

export async function buscarPorDni(
  ambiente: Ambiente,
  dni: string,
): Promise<(Solicitud & { programas: SolicitudPrograma[] })[]> {
  if (!dni.trim()) return [];
  // Igualdad exacta con y sin ceros a la izquierda: "3040421" encuentra "03040421" (y viceversa).
  const variantes = variantesDni(dni);

  if (ambiente === "demo") {
    return demoDetalles()
      .filter((d) => variantes.includes(d.solicitud.dni))
      .map((d) => ({ ...d.solicitud, programas: d.programas }));
  }

  const { data, error } = await db(ambiente)
    .from("v_solicitud_auditoria")
    .select("*")
    .in("dni", variantes)
    .order("recibido_at", { ascending: false })
    .limit(200);
  if (error) fallo(ambiente, error);
  const ids = (data as Solicitud[]).map((s) => s.id);
  const progs = ids.length
    ? await db(ambiente).from("solicitud_programa").select("*").in("solicitud_id", ids)
    : { data: [], error: null };
  if (progs.error) fallo(ambiente, progs.error);
  return (data as Solicitud[]).map((s) => ({
    ...s,
    programas: (progs.data as SolicitudPrograma[]).filter((p) => p.solicitud_id === s.id),
  }));
}

export async function listarDuplicados(ambiente: Ambiente, soloPendientes: boolean): Promise<DuplicadoDni[]> {
  if (ambiente === "demo") return demoDuplicados().filter((d) => !soloPendientes || !d.revisado);

  let query = db(ambiente).from("duplicado_dni").select("*").order("detectado_at", { ascending: false }).limit(500);
  if (soloPendientes) query = query.eq("revisado", false);
  const { data, error } = await query;
  if (error) fallo(ambiente, error);
  return data as DuplicadoDni[];
}

// ─── Escrituras ──────────────────────────────────────────────────────────────

/** Vuelve a encolar: el worker retoma cada una desde el paso que falló. */
export async function reintentar(ambiente: Ambiente, ids: number[]): Promise<number> {
  if (ambiente === "demo" || !ids.length) return ids.length;
  const { data, error } = await db(ambiente)
    .from("solicitud")
    .update({ estado: "PENDIENTE", updated_at: new Date().toISOString() })
    .in("id", ids)
    .in("estado", ["ERROR", "PARCIAL", "CODIGO_INACTIVO"])
    .select("id");
  if (error) fallo(ambiente, error);
  return (data as unknown[]).length;
}

/**
 * Corrige el código CRM de una solicitud en «Código CRM inactivo» (quien llama ya lo validó en Oracle): reemplaza
 * CTRSalesPrograma_c, guarda el antes y el después en `payload._correcciones_codigo` (nada se borra), registra el evento
 * y la devuelve a PENDIENTE para que el flujo la retome desde Validar, que vuelve a comprobar el código.
 */
export async function corregirCodigoCrm(ambiente: Exclude<Ambiente, "demo">, id: number, codigos: string[], usuario: string): Promise<EventoNuevo> {
  const q = db(ambiente);
  const { data, error } = await q.from("solicitud").select("estado, payload").eq("id", id).maybeSingle();
  if (error) fallo(ambiente, error);
  const s = data as { estado: string; payload: Record<string, unknown> } | null;
  if (!s) throw new Error(`La solicitud #${id} no existe.`);
  if (s.estado !== "CODIGO_INACTIVO") throw new Error(`La solicitud #${id} ya no está en «Código CRM inactivo» (está en ${s.estado}).`);
  const antes = String(s.payload.CTRSalesPrograma_c ?? "");
  const despues = codigos.join("::");
  const historial = Array.isArray(s.payload._correcciones_codigo) ? (s.payload._correcciones_codigo as unknown[]) : [];
  const payload = { ...s.payload, CTRSalesPrograma_c: despues, _correcciones_codigo: [...historial, { antes, despues, por: usuario, en: new Date().toISOString() }] };
  const { data: hecho, error: e2 } = await q
    .from("solicitud")
    .update({ payload, estado: "PENDIENTE", paso_actual: "VALIDAR", error_paso: null, error_tipo: null, error_motivo: null, error_detalle: null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("estado", "CODIGO_INACTIVO")
    .select("id");
  if (e2) fallo(ambiente, e2);
  if (!(hecho as unknown[]).length) throw new Error(`La solicitud #${id} cambió de estado mientras se corregía: vuelve a intentarlo.`);
  avisar(ambiente, { id, estado: "PENDIENTE" });
  // El evento lo registra quien llama, después de responder (para que el botón no espere).
  return { paso: "CODIGO_CRM_INACTIVO", resultado: "OK", duracion_ms: 0, detalle: { corregido: true, antes, despues, por: usuario, motivo: `Código CRM corregido a mano: ${antes || "—"} → ${despues}. Vuelve a Validar.` } };
}

/**
 * Archivar = sacarla del lienzo para que no haga ruido, sin cambiar su estado ni borrar nada (14/12/2026, pedido del
 * usuario). La marca vive en `payload._archivada` ({ por, en }), así no hace falta migración; `payload._archivos`
 * guarda el historial de archivar / desarchivar. Las archivadas no salen en el lienzo, en «Reintentar las N», en los
 * conteos del Resumen ni en las listas (Procesados las muestra solo con el filtro «Archivadas»).
 */
export async function cambiarArchivo(ambiente: Exclude<Ambiente, "demo">, id: number, archivar: boolean, usuario: string): Promise<EventoNuevo> {
  const q = db(ambiente);
  const { data, error } = await q.from("solicitud").select("estado, paso_actual, payload").eq("id", id).maybeSingle();
  if (error) fallo(ambiente, error);
  const s = data as { estado: string; paso_actual: string | null; payload: Record<string, unknown> | null } | null;
  if (!s) throw new Error(`La solicitud #${id} no existe.`);
  if (archivar && (s.estado === "PENDIENTE" || s.estado === "EN_PROCESO")) throw new Error(`La solicitud #${id} está en curso (${s.estado}): no se puede archivar ahora.`);
  const payload = { ...(s.payload ?? {}) };
  const ya = !!payload._archivada;
  if (archivar === ya) throw new Error(`La solicitud #${id} ${ya ? "ya está archivada" : "no está archivada"}.`);
  const en = new Date().toISOString();
  const historial = Array.isArray(payload._archivos) ? (payload._archivos as unknown[]) : [];
  payload._archivos = [...historial, { accion: archivar ? "ARCHIVAR" : "DESARCHIVAR", por: usuario, en }];
  if (archivar) payload._archivada = { por: usuario, en };
  else delete payload._archivada;
  const { data: hecho, error: e2 } = await q
    .from("solicitud")
    .update({ payload, updated_at: en })
    .eq("id", id)
    .eq("estado", s.estado)
    .select("id");
  if (e2) fallo(ambiente, e2);
  if (!(hecho as unknown[]).length) throw new Error(`La solicitud #${id} cambió de estado mientras tanto: vuelve a intentarlo.`);
  avisar(ambiente, { id });
  const motivo = archivar ? `Archivada a mano por ${usuario}: no se muestra en el lienzo.` : `Desarchivada por ${usuario}: vuelve al lienzo.`;
  return { paso: s.paso_actual ?? "VALIDAR", resultado: "OK", duracion_ms: 0, detalle: { archivada: archivar, por: usuario, motivo } };
}

/** Reintenta todas las solicitudes que se detuvieron en un paso (botón del canvas). Las archivadas no. */
export async function reintentarPorPaso(ambiente: Ambiente, paso: string): Promise<number> {
  if (ambiente === "demo") {
    return demoDetalles().filter((d) => ["ERROR", "PARCIAL", "CODIGO_INACTIVO"].includes(d.solicitud.estado) && d.solicitud.error_paso === paso).length;
  }
  const { data, error } = await db(ambiente)
    .from("solicitud")
    .update({ estado: "PENDIENTE", updated_at: new Date().toISOString() })
    .eq("error_paso", paso)
    .in("estado", ["ERROR", "PARCIAL", "CODIGO_INACTIVO"])
    .is("payload->_archivada", null)
    .select("id");
  if (error) fallo(ambiente, error);
  return (data as unknown[]).length;
}

/**
 * Cron de reintentos: devuelve a la cola todo lo detenido por un error del sistema, en cualquier paso. Quedan fuera las que
 * esperan al cliente (EN_ESPERA), las que salieron de la cola (SIN_CONTACTO, DESCARTADO) y las archivadas.
 */
export async function reintentarDetenidas(ambiente: AmbienteReal): Promise<number[]> {
  const { data, error } = await db(ambiente)
    .from("solicitud")
    .update({ estado: "PENDIENTE", updated_at: new Date().toISOString() })
    .in("estado", ESTADOS_REINTENTO_AUTOMATICO)
    .is("payload->_archivada", null)
    .select("id");
  if (error) fallo(ambiente, error);
  return (data as { id: number }[]).map((s) => s.id);
}

export async function descartar(ambiente: Ambiente, ids: number[]): Promise<number> {
  if (ambiente === "demo" || !ids.length) return ids.length;
  const { data, error } = await db(ambiente)
    .from("solicitud")
    .update({ estado: "DESCARTADO", updated_at: new Date().toISOString() })
    .in("id", ids)
    .in("estado", ["ERROR", "PARCIAL", "PENDIENTE", "EN_ESPERA", "CODIGO_INACTIVO"])
    .select("id");
  if (error) fallo(ambiente, error);
  return (data as unknown[]).length;
}

/**
 * Guarda lo que hizo Unificar duplicados. Un reintento de la misma solicitud reescribe su fila pendiente
 * en vez de agregar otra. UNIFICADO no necesita revisión: queda como revisado por el servicio.
 */
export async function guardarDuplicado(
  ambiente: Ambiente,
  solicitudId: number,
  dni: string,
  r: Pick<DuplicadoDni, "candidatos" | "elegido_party_id" | "estado">,
): Promise<void> {
  if (ambiente === "demo") return;
  const fila = {
    dni,
    solicitud_id: solicitudId,
    candidatos: r.candidatos,
    elegido_party_id: r.elegido_party_id,
    estado: r.estado,
    unificado_at: r.estado === "ERROR" ? null : new Date().toISOString(),
    revisado: r.estado === "UNIFICADO",
    revisado_por: r.estado === "UNIFICADO" ? "servicio (unificado completo)" : null,
  };
  const previa = await db(ambiente).from("duplicado_dni").select("id").eq("solicitud_id", solicitudId).eq("revisado", false).limit(1);
  if (previa.error) fallo(ambiente, previa.error);
  const id = (previa.data as { id: number }[])[0]?.id;
  const { error } = id ? await db(ambiente).from("duplicado_dni").update(fila).eq("id", id) : await db(ambiente).from("duplicado_dni").insert(fila);
  if (error) fallo(ambiente, error);
}

export async function marcarDuplicadoRevisado(ambiente: Ambiente, id: number, usuario: string): Promise<void> {
  if (ambiente === "demo") return;
  const { error } = await db(ambiente)
    .from("duplicado_dni")
    .update({ revisado: true, revisado_por: usuario })
    .eq("id", id);
  if (error) fallo(ambiente, error);
}

export async function reanudarCola(ambiente: Ambiente, usuario: string): Promise<void> {
  if (ambiente === "demo") return;
  const { error } = await db(ambiente)
    .from("control")
    .update({ pausado: false, motivo: null, pausado_at: null, actualizado_por: usuario, updated_at: new Date().toISOString() })
    .eq("id", 1);
  if (error) fallo(ambiente, error);
}

/**
 * Umbral configurado de "¿Alguno ≥X% en Oracle?" (0–1). null = no hay: se usa el 80%. Sin la
 * migración 005 (columna inexistente) también devuelve null para no romper el flujo.
 */
export async function leerUmbralDni(ambiente: Ambiente): Promise<number | null> {
  if (ambiente === "demo") return null;
  const { data, error } = await db(ambiente).from("control").select("umbral_dni").eq("id", 1).maybeSingle();
  if (error) {
    if (error.code === "42703") return null;
    fallo(ambiente, error);
  }
  const v = (data as { umbral_dni: number | string | null } | null)?.umbral_dni;
  return v == null ? null : Number(v);
}

/** Guarda el umbral (0–1) o lo borra (null = vuelve al 80%). */
export async function guardarUmbralDni(ambiente: Ambiente, umbral: number | null, usuario: string): Promise<void> {
  if (ambiente === "demo") return;
  const { error } = await db(ambiente)
    .from("control")
    .update({ umbral_dni: umbral, umbral_dni_por: usuario, umbral_dni_at: new Date().toISOString() })
    .eq("id", 1);
  if (error) {
    if (error.code === "42703") throw new Error("Falta correr la migración 005_umbral_dni.sql en Supabase");
    fallo(ambiente, error);
  }
}

// ─── Pasos de identidad ejecutados desde la plataforma ───────────────────────

/** Estados desde los que se puede mover una solicitud a un paso: no la está procesando nadie y no terminó OK. */
export const ESTADOS_MOVIBLES: EstadoSolicitud[] = ["PENDIENTE", "ERROR", "PARCIAL", "EN_ESPERA", "SIN_CONTACTO", "CODIGO_INACTIVO", "DESCARTADO"];

export type EventoNuevo = Pick<Evento, "paso" | "resultado" | "duracion_ms" | "detalle">;

/**
 * Toma la solicitud para ejecutarle un paso: la pasa a EN_PROCESO solo si sigue en el estado que
 * se leyó (si el worker la tomó en el medio, no se pisa). null = ya no se puede.
 */
export async function tomarSolicitud(ambiente: Exclude<Ambiente, "demo">, id: number, paso: string): Promise<Solicitud | null> {
  const q = db(ambiente);
  const { data: actual, error } = await q.from("solicitud").select("*").eq("id", id).maybeSingle();
  if (error) fallo(ambiente, error);
  const s = actual as Solicitud | null;
  if (!s || !ESTADOS_MOVIBLES.includes(s.estado)) return null;
  const ahora = new Date().toISOString();
  const { data, error: e2 } = await q
    .from("solicitud")
    .update({ estado: "EN_PROCESO", paso_actual: paso, iniciado_at: ahora, updated_at: ahora })
    .eq("id", id)
    .eq("estado", s.estado)
    .select("*");
  if (e2) fallo(ambiente, e2);
  const tomada = (data as Solicitud[])[0] ?? null;
  // Sin paso: quien la tomó avisa los pasos a medida que los corre.
  if (tomada) avisar(ambiente, { id, estado: "EN_PROCESO" });
  return tomada;
}

/** Eventos ya corridos, guardados juntos: solo avisa que algo cambió (los pasos ya se avisaron en vivo). */
export async function registrarEventos(ambiente: Exclude<Ambiente, "demo">, solicitudId: number, eventos: EventoNuevo[]): Promise<void> {
  if (!eventos.length) return;
  const { error } = await db(ambiente)
    .from("evento")
    .insert(eventos.map((e) => ({ ...e, solicitud_id: solicitudId, programa_id: null })));
  if (error) fallo(ambiente, error);
  avisar(ambiente, { id: solicitudId });
}

export async function actualizarSolicitud(
  ambiente: Exclude<Ambiente, "demo">,
  id: number,
  cambios: Partial<
    Pick<Solicitud, "estado" | "paso_actual" | "error_paso" | "error_tipo" | "error_motivo" | "error_detalle" | "payload" | "dni" | "correo_valido" | "telefono_valido" | "procesado_at"> & {
      telefono_prueba_id: string | null;
      /** Código de la corrección abierta con el cliente (sql/002_seguimiento_cliente.sql). */
      seguimiento: string | null;
    }
  >,
): Promise<void> {
  const { error } = await db(ambiente)
    .from("solicitud")
    .update({ ...cambios, updated_at: new Date().toISOString() })
    .eq("id", id);
  // 42703 = columna inexistente (correo_valido…) · 23514 = el check de estado no conoce EN_ESPERA / SIN_CONTACTO.
  if (error && (error.code === "42703" || error.code === "23514")) {
    throw new Error(
      `Faltan migraciones en el schema ${SCHEMA_POR_AMBIENTE[ambiente]}: ejecutar en Supabase → SQL Editor ` +
        `IntegracionEloquaOracleSalesCloud/sql/002_seguimiento_cliente.sql a 006_codigo_crm_inactivo.sql (${error.message}).`,
    );
  }
  if (error) fallo(ambiente, error);
  if (cambios.paso_actual || cambios.estado) {
    avisar(ambiente, { id, ...(cambios.paso_actual ? { paso: cambios.paso_actual } : {}), ...(cambios.estado ? { estado: cambios.estado } : {}) });
  }
}

/**
 * VALIDAR encontró códigos CRM inactivos junto con activos: crea el clon con solo los inactivos
 * (queda CODIGO_INACTIVO, `clonada_de` = la original) y deja en la original solo los activos
 * (`_programas_recibidos` guarda lo que mandó Eloqua). Devuelve el id del clon.
 */
export async function clonarCodigosInactivos(
  ambiente: Exclude<Ambiente, "demo">,
  s: Solicitud,
  activos: string[],
  inactivos: string[],
  motivo: string,
  eventos: EventoNuevo[],
): Promise<number> {
  const q = db(ambiente);
  const { data, error } = await q
    .from("solicitud")
    .insert({
      lote_id: s.lote_id,
      dni: s.dni,
      payload: { ...s.payload, CTRSalesPrograma_c: inactivos.join("::"), _programas_recibidos: s.payload?.CTRSalesPrograma_c ?? null },
      estado: "CODIGO_INACTIVO",
      paso_actual: "CODIGO_CRM_INACTIVO",
      error_paso: "CODIGO_CRM_INACTIVO",
      error_tipo: "VALIDACION",
      error_motivo: motivo,
      clonada_de: s.id,
    })
    .select("id")
    .single();
  if (error && (error.code === "42703" || error.code === "23514")) {
    throw new Error(`Falta correr IntegracionEloquaOracleSalesCloud/sql/006_codigo_crm_inactivo.sql en ${SCHEMA_POR_AMBIENTE[ambiente]} (${error.message}).`);
  }
  if (error) fallo(ambiente, error);
  const clon = (data as { id: number }).id;
  await registrarEventos(ambiente, clon, eventos);
  const { error: e2 } = await q
    .from("solicitud")
    .update({
      payload: { ...s.payload, CTRSalesPrograma_c: activos.join("::"), _programas_recibidos: s.payload?.CTRSalesPrograma_c ?? null },
      updated_at: new Date().toISOString(),
    })
    .eq("id", s.id);
  if (e2) fallo(ambiente, e2);
  return clon;
}

// ─── Procesamiento de la cola (_lib/procesador) ──────────────────────────────

type AmbienteReal = Exclude<Ambiente, "demo">;

/** Guarda un envío en la cola como PENDIENTE: una solicitud por registro. */
export async function encolar(ambiente: AmbienteReal, origen: string, registros: { dni: string; payload: Record<string, unknown> }[]): Promise<number[]> {
  const q = db(ambiente);
  const { data: lote, error } = await q.from("lote").insert({ origen, total: registros.length }).select("id").single();
  if (error) fallo(ambiente, error);
  const { data, error: e2 } = await q
    .from("solicitud")
    .insert(registros.map((r) => ({ ...r, lote_id: (lote as { id: number }).id, estado: "PENDIENTE" })))
    .select("id");
  if (e2) fallo(ambiente, e2);
  const ids = (data as { id: number }[]).map((f) => f.id);
  avisar(ambiente, ...ids.map((id) => ({ id, estado: "PENDIENTE" })));
  return ids;
}

/** La siguiente PENDIENTE, de una en una y nunca dos del mismo DNI (función SQL de la cola). */
export async function reclamarSolicitud(ambiente: AmbienteReal): Promise<Solicitud | null> {
  const { data, error } = await db(ambiente).rpc("reclamar_solicitud");
  if (error) fallo(ambiente, error);
  const s = (data as Solicitud[])[0] ?? null;
  if (s) avisar(ambiente, { id: s.id, estado: "EN_PROCESO", reinicio: true });
  return s;
}

/** Devuelve a PENDIENTE las que quedaron EN_PROCESO porque se cortó la ejecución. */
export async function liberarHuerfanas(ambiente: AmbienteReal, minutos: number): Promise<void> {
  const { error } = await db(ambiente).rpc("liberar_huerfanas", { minutos });
  if (error) fallo(ambiente, error);
}

export async function hayPendientes(ambiente: AmbienteReal): Promise<boolean> {
  const { count, error } = await db(ambiente).from("solicitud").select("id", { count: "exact", head: true }).eq("estado", "PENDIENTE");
  if (error) fallo(ambiente, error);
  return (count ?? 0) > 0;
}

export async function colaPausada(ambiente: AmbienteReal): Promise<boolean> {
  const { data, error } = await db(ambiente).from("control").select("pausado").eq("id", 1).maybeSingle();
  if (error) fallo(ambiente, error);
  return !!(data as { pausado: boolean } | null)?.pausado;
}

export interface ProgramaCola {
  id: number;
  codigo_crm: string;
  estado: string;
}

export async function programasDeSolicitud(ambiente: AmbienteReal, solicitudId: number): Promise<ProgramaCola[]> {
  const { data, error } = await db(ambiente).from("solicitud_programa").select("id,codigo_crm,estado").eq("solicitud_id", solicitudId);
  if (error) fallo(ambiente, error);
  return data as ProgramaCola[];
}

/** La fila del programa, creada o reutilizada en un reintento, ya EN_PROCESO. */
export async function iniciarPrograma(ambiente: AmbienteReal, solicitudId: number, codigoCrm: string, orden: number): Promise<number> {
  const { data, error } = await db(ambiente)
    .from("solicitud_programa")
    .upsert({ solicitud_id: solicitudId, codigo_crm: codigoCrm, orden, estado: "EN_PROCESO", error_paso: null, error_motivo: null, updated_at: new Date().toISOString() }, { onConflict: "solicitud_id,codigo_crm" })
    .select("id")
    .single();
  if (error) fallo(ambiente, error);
  avisar(ambiente, { id: solicitudId, programa: true });
  return (data as { id: number }).id;
}

export async function actualizarPrograma(ambiente: AmbienteReal, id: number, cambios: Record<string, unknown>): Promise<void> {
  const { error } = await db(ambiente).from("solicitud_programa").update({ ...cambios, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) fallo(ambiente, error);
}

export async function registrarEventoPrograma(ambiente: AmbienteReal, solicitudId: number, programaId: number | null, evento: EventoNuevo): Promise<void> {
  const { error } = await db(ambiente).from("evento").insert({ ...evento, solicitud_id: solicitudId, programa_id: programaId });
  if (error) fallo(ambiente, error);
  avisar(ambiente, { id: solicitudId, paso: evento.paso, resultado: evento.resultado });
}

/** Crea una solicitud de prueba (lote propio, origen "plataforma") ya tomada en el paso indicado. */
export async function crearSolicitudPrueba(
  ambiente: Exclude<Ambiente, "demo">,
  dni: string,
  payload: Record<string, unknown>,
  paso: string,
): Promise<Solicitud> {
  const q = db(ambiente);
  const { data: lote, error } = await q.from("lote").insert({ origen: "plataforma", total: 1 }).select("id").single();
  if (error) fallo(ambiente, error);
  const ahora = new Date().toISOString();
  const { data, error: e2 } = await q
    .from("solicitud")
    .insert({ lote_id: (lote as { id: number }).id, dni, payload, estado: "EN_PROCESO", paso_actual: paso, iniciado_at: ahora, intentos: 1 })
    .select("*")
    .single();
  if (e2) fallo(ambiente, e2);
  return data as Solicitud;
}

/* ── Corrección por el cliente (sql/002_seguimiento_cliente.sql) ─────────── */

export interface Seguimiento {
  codigo: string;
  solicitud_original_id: number;
  dni: string;
  motivo: "DNI" | "RUC";
  intentos: number;
  estado: "ABIERTO" | "RESUELTO" | "DESCARTADO";
  resuelto_por_id: number | null;
  created_at: string;
  updated_at: string;
}

export async function leerSolicitud(ambiente: AmbienteReal, id: number): Promise<Solicitud | null> {
  const { data, error } = await db(ambiente).from("solicitud").select("*").eq("id", id).maybeSingle();
  if (error) fallo(ambiente, error);
  return (data as Solicitud | null) ?? null;
}

export async function crearSeguimiento(ambiente: AmbienteReal, s: { codigo: string; solicitudId: number; dni: string; motivo: "DNI" | "RUC" }): Promise<void> {
  const { error } = await db(ambiente).from("seguimiento").insert({ codigo: s.codigo, solicitud_original_id: s.solicitudId, dni: s.dni, motivo: s.motivo });
  if (error) fallo(ambiente, error);
}

export async function leerSeguimiento(ambiente: AmbienteReal, codigo: string): Promise<Seguimiento | null> {
  const { data, error } = await db(ambiente).from("seguimiento").select("*").eq("codigo", codigo).maybeSingle();
  if (error) fallo(ambiente, error);
  return (data as Seguimiento | null) ?? null;
}

export async function actualizarSeguimiento(ambiente: AmbienteReal, codigo: string, cambios: Partial<Pick<Seguimiento, "intentos" | "estado" | "resuelto_por_id">>): Promise<void> {
  const { error } = await db(ambiente).from("seguimiento").update({ ...cambios, updated_at: new Date().toISOString() }).eq("codigo", codigo);
  if (error) fallo(ambiente, error);
}

export async function registrarNotificacion(
  ambiente: AmbienteReal,
  n: { seguimiento: string; solicitudId: number; intento: number; canal: "CORREO" | "WHATSAPP"; destino: string; resultado: "ENVIADO" | "ERROR"; detalle: Record<string, unknown> },
): Promise<void> {
  const { error } = await db(ambiente).from("notificacion").insert({ seguimiento: n.seguimiento, solicitud_id: n.solicitudId, intento: n.intento, canal: n.canal, destino: n.destino, resultado: n.resultado, detalle: n.detalle });
  if (error) fallo(ambiente, error);
}

/** El enlace del correo no dice el ambiente: el código se busca en Prod y luego en Test. */
export async function buscarSeguimiento(codigo: string): Promise<{ ambiente: AmbienteReal; seguimiento: Seguimiento } | null> {
  for (const ambiente of ["prod", "test"] as const) {
    const seguimiento = await leerSeguimiento(ambiente, codigo);
    if (seguimiento) return { ambiente, seguimiento };
  }
  return null;
}
