/**
 * Actualiza el padrón de SUNAT desde Vercel, por pasos de menos de 300 s (server-only; tope de Vercel Hobby). Lo
 * lanzan el botón de la plataforma y el cron diario. Cada paso es una ejecución de `POST /api/identidad/padron/paso`
 * y lanza el siguiente: 16 de la etapa 1 (repartir: leer el zip al vuelo, subir `dni/` y `ruc/` de su cubeta y dejar
 * intermedios en `sync/tmp/`), 16 de la etapa 2 (juntar: armar y subir `nombres/` y `empresas/`) y publicar. El estado vive en Storage (`sync/padron.json`, solo lo escribe el
 * paso en curso o una acción cuando no hay paso corriendo) y las órdenes del usuario en `sync/control.json`
 * (pausar / cancelar), así un latido del paso nunca pisa una orden.
 *
 * Mientras dura, la validación sigue funcionando: cada archivo se reemplaza entero y una búsqueda lee uno solo.
 * El manifest (fecha y catálogos) se publica al final.
 */
import { createHmac } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { createAdminClient } from "@/lib/supabase/admin";
import { BUCKET_IDENTIDAD, leerManifest } from "./padron";
import { TRAMOS, URL_PADRON, armarManifest, comprimir, conteosVacios, juntar, repartir } from "./padron-tramos";
import { detenida, type Etapa, type SincronizacionPadron } from "./padron-sync";

const RUTA_ESTADO = "sync/padron.json";
const RUTA_CONTROL = "sync/control.json";
/** Configuración que se cambia desde la pantalla: si el cron diario actualiza o no. */
const RUTA_CONFIG = "sync/config.json";
/** Intermedios de la etapa 1 para la 2: `sync/tmp/b03-t11.txt.gz` = lo de la cubeta 3 para el tramo 11. */
const DIR_TMP = "sync/tmp";
const rutaTmp = (cubeta: number, tramo: number) => `${DIR_TMP}/b${String(cubeta).padStart(2, "0")}-t${String(tramo).padStart(2, "0")}.txt.gz`;
// Archivos subiendo a la vez. Con 16, Supabase se saturó (03/12/2026): la plataforma no cargaba y un paso pasó los 300 s.
const CONCURRENCIA = 4;
const LATIDO_MS = 5_000;

type Control = { id: string; orden: "PAUSAR" | "CANCELAR"; por: string | null; en: string } | null;

const storage = () => createAdminClient().storage.from(BUCKET_IDENTIDAD);
const ahora = () => new Date().toISOString();
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function leerJson<T>(ruta: string): Promise<T | null> {
  const { data, error } = await storage().download(ruta);
  if (error || !data) return null;
  try {
    return JSON.parse(await data.text()) as T;
  } catch {
    return null;
  }
}

async function escribirJson(ruta: string, valor: unknown): Promise<void> {
  const { error } = await storage().upload(ruta, Buffer.from(JSON.stringify(valor), "utf8"), { contentType: "application/json", upsert: true, cacheControl: "0" });
  if (error) throw new Error(`No se pudo guardar ${ruta}: ${error.message}`);
}

export const leerSincronizacion = () => leerJson<SincronizacionPadron>(RUTA_ESTADO);
const leerControl = () => leerJson<NonNullable<Control>>(RUTA_CONTROL);
const guardar = (s: SincronizacionPadron) => escribirJson(RUTA_ESTADO, { ...s, actualizadoEn: ahora() });

/** Token interno para que un paso lance el siguiente (derivado de la service role, como el de la cola). */
export function tokenPaso(): string {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!base) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
  return createHmac("sha256", base).update("identidad/padron/paso").digest("hex");
}

/**
 * A qué URL llamar para el siguiente paso. En producción, el dominio de producción del proyecto (variable de sistema
 * de Vercel): la URL propia de cada despliegue puede estar protegida (Deployment Protection) y responder 401.
 */
function baseRelevo(origen: string): string {
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (process.env.VERCEL_ENV === "production" && prod) return `https://${prod.replace(/^https?:\/\//, "")}`;
  return origen;
}

/**
 * Lanza el siguiente paso en una ejecución nueva (con su propio tiempo). Solo espera la respuesta 202. Si falla, lo
 * deja anotado en el estado (`relevo`) para verlo en la pantalla; la pantalla abierta lo vuelve a intentar sola.
 */
export async function relanzarPaso(origen: string): Promise<{ ok: boolean; detalle: string }> {
  const url = `${baseRelevo(origen)}/api/identidad/padron/paso`;
  let detalle = "";
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenPaso()}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (r.ok) return { ok: true, detalle: `${url} respondió ${r.status}` };
    detalle = `${url} respondió ${r.status} ${(await r.text().catch(() => "")).slice(0, 160)}`.trim();
  } catch (e) {
    detalle = `${url}: ${mensaje(e)}`;
  }
  console.error("[identidad/padron] No se pudo lanzar el siguiente paso:", detalle);
  const s = await leerSincronizacion().catch(() => null);
  if (s?.estado === "EN_CURSO" && !s.actual) await guardar({ ...s, relevo: { en: ahora(), detalle } }).catch(() => {});
  return { ok: false, detalle };
}

/* ── SUNAT ───────────────────────────────────────────────────────────────── */

export interface RevisionSunat {
  ok: boolean;
  status: number | null;
  /** Fecha de publicación del zip (Last-Modified). */
  fecha: string | null;
  bytes: number | null;
  ms: number;
  error?: string;
}

/** Pide solo las cabeceras del zip: si SUNAT responde desde aquí y de qué fecha es lo que publica. */
export async function revisarSunat(): Promise<RevisionSunat> {
  const t0 = Date.now();
  try {
    const r = await fetch(URL_PADRON, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const lm = r.headers.get("last-modified");
    const fecha = lm && !isNaN(new Date(lm).getTime()) ? new Date(lm).toISOString() : null;
    const largo = Number(r.headers.get("content-length") ?? NaN);
    return { ok: r.ok, status: r.status, fecha, bytes: Number.isFinite(largo) ? largo : null, ms: Date.now() - t0, ...(r.ok ? {} : { error: `SUNAT respondió ${r.status}` }) };
  } catch (e) {
    return { ok: false, status: null, fecha: null, bytes: null, ms: Date.now() - t0, error: mensaje(e) };
  }
}

/* ── Órdenes (botones) ───────────────────────────────────────────────────── */

export async function iniciarSincronizacion(origen: "manual" | "cron", por: string | null): Promise<SincronizacionPadron> {
  const previa = await leerSincronizacion();
  if (previa?.estado === "EN_CURSO" && !detenida(previa)) throw new Error("Ya hay una actualización del padrón en curso.");
  if (previa?.estado === "PAUSADO") throw new Error("Hay una actualización en pausa: reanúdala o cancélala antes de empezar otra.");
  const [manifest, sunat] = await Promise.all([leerManifest(), revisarSunat()]);
  if (!sunat.ok) throw new Error(`No se pudo llegar al padrón de SUNAT desde el servidor: ${sunat.error ?? "sin respuesta"}`);
  const s: SincronizacionPadron = {
    id: ahora(),
    origen,
    solicitadoPor: por,
    estado: "EN_CURSO",
    pausaSolicitada: false,
    totalTramos: TRAMOS,
    repartidos: [],
    juntados: [],
    actual: null,
    fechaFuente: sunat.fecha,
    // Solo se agregan valores al final: los índices de los archivos que aún no se reemplazan siguen valiendo.
    catalogo: { estados: [...(manifest?.estados ?? [])], condiciones: [...(manifest?.condiciones ?? [])] },
    conteos: conteosVacios(),
    bytes: 0,
    archivos: 0,
    iniciadoEn: ahora(),
    actualizadoEn: ahora(),
    terminadoEn: null,
    error: null,
    bitacora: [],
  };
  await storage().remove([RUTA_CONTROL]);
  await borrarTmp();
  await guardar(s);
  return s;
}

/** Borra los intermedios que quedaron (de esta o de una actualización anterior que no terminó). */
async function borrarTmp(): Promise<void> {
  const { data } = await storage().list(DIR_TMP, { limit: 1000 });
  const rutas = (data ?? []).filter((f) => f.name.endsWith(".gz")).map((f) => `${DIR_TMP}/${f.name}`);
  for (let i = 0; i < rutas.length; i += 100) await storage().remove(rutas.slice(i, i + 100));
}

/** Pausar o cancelar: si hay un paso corriendo, termina y la orden se aplica antes del siguiente. */
export async function ordenar(orden: "PAUSAR" | "CANCELAR", por: string | null): Promise<SincronizacionPadron | null> {
  const s = await leerSincronizacion();
  if (!s) throw new Error("No hay ninguna actualización del padrón.");
  if (orden === "PAUSAR" && s.estado !== "EN_CURSO") throw new Error("Solo se puede pausar una actualización en curso.");
  if (orden === "CANCELAR" && !["EN_CURSO", "PAUSADO", "ERROR"].includes(s.estado)) throw new Error("Esta actualización ya terminó.");
  // Sin paso corriendo (pausada, con error o detenida), la orden se aplica de inmediato.
  if (s.estado !== "EN_CURSO" || detenida(s)) {
    const final = { ...s, estado: orden === "PAUSAR" ? ("PAUSADO" as const) : ("CANCELADO" as const), actual: null, terminadoEn: orden === "CANCELAR" ? ahora() : null };
    await guardar(final);
    await storage().remove([RUTA_CONTROL]);
    return final;
  }
  await escribirJson(RUTA_CONTROL, { id: s.id, orden, por, en: ahora() });
  return { ...s, pausaSolicitada: true };
}

/** Reanudar una pausada o con error, o continuar una detenida: vuelve a EN_CURSO. Quien llama lanza el paso. */
export async function reanudar(): Promise<SincronizacionPadron> {
  const s = await leerSincronizacion();
  if (!s || !(s.estado === "PAUSADO" || s.estado === "ERROR" || detenida(s))) throw new Error("No hay una actualización pausada, con error o detenida.");
  await storage().remove([RUTA_CONTROL]);
  const r = { ...s, estado: "EN_CURSO" as const, pausaSolicitada: false, error: null, actual: null };
  await guardar(r);
  return r;
}

/** Estado para la pantalla: el guardado más la orden pendiente. */
export async function estadoSincronizacion(): Promise<SincronizacionPadron | null> {
  const [s, c] = await Promise.all([leerSincronizacion(), leerControl()]);
  if (!s) return null;
  return c && c.id === s.id && s.estado === "EN_CURSO" ? { ...s, pausaSolicitada: true } : s;
}

/* ── Un paso ─────────────────────────────────────────────────────────────── */

/** Corre el siguiente paso (repartir, juntar o publicar). "SEGUIR" = quien llama debe lanzar el siguiente. */
export async function ejecutarPaso(): Promise<"SEGUIR" | "FIN"> {
  const s = await leerSincronizacion();
  if (!s || s.estado !== "EN_CURSO") return "FIN";
  const c = await leerControl();
  if (c && c.id === s.id) {
    await guardar({ ...s, estado: c.orden === "PAUSAR" ? "PAUSADO" : "CANCELADO", actual: null, terminadoEn: c.orden === "CANCELAR" ? ahora() : null });
    await storage().remove([RUTA_CONTROL]);
    return "FIN";
  }
  const falta = (hechos: number[]) => Array.from({ length: s.totalTramos }, (_, i) => i).find((t) => !hechos.includes(t));
  const cubeta = falta(s.repartidos);
  const tramo = cubeta === undefined ? falta(s.juntados) : undefined;
  try {
    if (cubeta !== undefined) await correrReparto(s, cubeta);
    else if (tramo !== undefined) await correrJunta(s, tramo);
    else {
      await publicar(s);
      return "FIN";
    }
    return "SEGUIR";
  } catch (e) {
    const actual = (await leerSincronizacion()) ?? s;
    if (actual.id === s.id) await guardar({ ...actual, estado: "ERROR", error: mensaje(e), actual: null });
    console.error("[identidad/padron]", mensaje(e));
    return "FIN";
  }
}

/** Un intermedio que no existe es una cubeta sin líneas para ese tramo (mismo criterio que `padron.ts`). */
function noExiste(error: unknown): boolean {
  const e = error as { message?: string; status?: number } | null;
  const msg = e?.message ?? "";
  return e?.status === 400 || e?.status === 404 || /not.?found/i.test(msg) || msg === "{}" || !msg;
}

async function subirConReintentos(ruta: string, cuerpo: Buffer, tipo: string): Promise<string | null> {
  let err = "";
  for (let intento = 1; intento <= 4; intento++) {
    const { error } = await storage().upload(ruta, cuerpo, { contentType: tipo, upsert: true });
    if (!error) return null;
    err = error.message;
    await new Promise((r) => setTimeout(r, 500 * 2 ** intento));
  }
  return err;
}

/** Sube en paralelo (CONCURRENCIA) y cuenta; lanza si alguno no subió tras los reintentos. */
async function subirTodos(trabajos: { ruta: string; cuerpo: () => Buffer }[], alSubir: () => void): Promise<{ bytes: number; subidos: number }> {
  const cola = [...trabajos];
  const fallos: string[] = [];
  let bytes = 0;
  let subidos = 0;
  const trabajador = async () => {
    for (;;) {
      const t = cola.shift();
      if (!t) return;
      const cuerpo = t.cuerpo();
      const err = await subirConReintentos(t.ruta, cuerpo, "application/gzip");
      if (err) fallos.push(`${t.ruta}: ${err}`);
      else {
        bytes += cuerpo.length;
        subidos++;
      }
      alSubir();
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCIA }, trabajador));
  if (fallos.length) throw new Error(`${fallos.length} archivos no subieron (se repite el paso al reanudar). Primero: ${fallos[0]}`);
  return { bytes, subidos };
}

/**
 * Corre `trabajo` guardando su avance cada 5 s (uno a la vez), para la barra y para saber que sigue vivo. Nadie más
 * escribe el estado mientras tanto: las órdenes del usuario van a `control.json`.
 */
async function conLatido<T>(s: SincronizacionPadron, avance: { valor: NonNullable<SincronizacionPadron["actual"]> }, trabajo: () => Promise<T>): Promise<T> {
  let enVuelo: Promise<void> | null = null;
  const latido = setInterval(() => {
    if (enVuelo) return;
    enVuelo = guardar({ ...s, relevo: null, actual: { ...avance.valor } })
      .catch((e) => console.error("[identidad/padron] latido:", mensaje(e)))
      .finally(() => (enVuelo = null));
  }, LATIDO_MS);
  try {
    await guardar({ ...s, relevo: null, actual: { ...avance.valor } });
    return await trabajo();
  } finally {
    clearInterval(latido);
    await (enVuelo as Promise<void> | null);
  }
}

/** Etapa 1: lee el zip de SUNAT, sube `dni/` y `ruc/` de la cubeta y deja sus intermedios por tramo. */
async function correrReparto(s: SincronizacionPadron, cubeta: number): Promise<void> {
  const t0 = Date.now();
  const catalogo = { estados: [...s.catalogo.estados], condiciones: [...s.catalogo.condiciones] };
  const avance = { valor: { etapa: "REPARTIR" as Etapa, tramo: cubeta, fase: "LEYENDO" as const, hechos: 0, total: 0 } as NonNullable<SincronizacionPadron["actual"]> };
  const r = await conLatido(s, avance, async () => {
    const res = await fetch(URL_PADRON, { cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`SUNAT respondió ${res.status} al descargar el padrón`);
    avance.valor.total = Number(res.headers.get("content-length") ?? 0);
    const rep = await repartir(res.body as unknown as AsyncIterable<Uint8Array>, cubeta, catalogo, (b) => (avance.valor.hechos = b));
    const trabajos = [
      ...[...rep.finales.keys()].map((archivo) => ({
        ruta: `${archivo}.txt.gz`,
        cuerpo: () => {
          const b = comprimir(rep.finales.get(archivo)!);
          rep.finales.delete(archivo); // libera memoria a medida que sube
          return b;
        },
      })),
      ...[...rep.intermedios.keys()].map((tramo) => ({
        ruta: rutaTmp(cubeta, tramo),
        cuerpo: () => {
          const b = gzipSync(Buffer.from(rep.intermedios.get(tramo)!.join("\n"), "latin1"), { level: 6 });
          rep.intermedios.delete(tramo);
          return b;
        },
      })),
    ];
    const finales = rep.finales.size;
    avance.valor = { etapa: "REPARTIR", tramo: cubeta, fase: "SUBIENDO", hechos: 0, total: trabajos.length };
    const subida = await subirTodos(trabajos, () => avance.valor.hechos++);
    return { conteos: rep.conteos, finales, bytes: subida.bytes };
  });

  const actual = await leerSincronizacion();
  if (!actual || actual.id !== s.id || actual.repartidos.includes(cubeta)) return;
  const c = actual.conteos;
  await guardar({
    ...actual,
    repartidos: [...actual.repartidos, cubeta].sort((a, b) => a - b),
    catalogo,
    conteos: {
      lineas: Math.max(c.lineas, r.conteos.lineas),
      malFormadas: c.malFormadas + r.conteos.malFormadas,
      dni: c.dni + r.conteos.dni,
      ruc: c.ruc + r.conteos.ruc,
      nombres: c.nombres + r.conteos.nombres,
      empresas: c.empresas + r.conteos.empresas,
    },
    archivos: actual.archivos + r.finales,
    actual: null,
    bitacora: [...actual.bitacora, { etapa: "REPARTIR", tramo: cubeta, segundos: Math.round((Date.now() - t0) / 1000), archivos: r.finales, en: ahora() }],
  });
}

/** Etapa 2: junta lo que cada cubeta dejó para este tramo y sube sus `nombres/` y `empresas/`. */
async function correrJunta(s: SincronizacionPadron, tramo: number): Promise<void> {
  const t0 = Date.now();
  const avance = { valor: { etapa: "JUNTAR" as Etapa, tramo, fase: "LEYENDO" as const, hechos: 0, total: s.totalTramos } as NonNullable<SincronizacionPadron["actual"]> };
  const r = await conLatido(s, avance, async () => {
    const lineas: string[] = [];
    for (let cubeta = 0; cubeta < s.totalTramos; cubeta++) {
      const { data, error } = await storage().download(rutaTmp(cubeta, tramo));
      if (data) {
        const texto = gunzipSync(Buffer.from(await data.arrayBuffer())).toString("latin1");
        for (const l of texto.split("\n")) if (l) lineas.push(l);
      } else if (error && !noExiste(error)) {
        throw new Error(`No se pudo leer ${rutaTmp(cubeta, tramo)}: ${(error as { message?: string }).message}`);
      }
      avance.valor.hechos++;
    }
    const archivos = juntar(lineas);
    lineas.length = 0;
    const trabajos = [...archivos.keys()].map((archivo) => ({
      ruta: `${archivo}.txt.gz`,
      cuerpo: () => {
        const b = comprimir(archivos.get(archivo)!);
        archivos.delete(archivo);
        return b;
      },
    }));
    avance.valor = { etapa: "JUNTAR", tramo, fase: "SUBIENDO", hechos: 0, total: trabajos.length };
    return subirTodos(trabajos, () => avance.valor.hechos++);
  });
  // Lo de este tramo ya no hace falta: el espacio temporal se va liberando.
  await storage().remove(Array.from({ length: s.totalTramos }, (_, cubeta) => rutaTmp(cubeta, tramo)));

  const actual = await leerSincronizacion();
  if (!actual || actual.id !== s.id || actual.juntados.includes(tramo)) return;
  await guardar({
    ...actual,
    juntados: [...actual.juntados, tramo].sort((a, b) => a - b),
    bytes: actual.bytes + r.bytes,
    archivos: actual.archivos + r.subidos,
    actual: null,
    bitacora: [...actual.bitacora, { etapa: "JUNTAR", tramo, segundos: Math.round((Date.now() - t0) / 1000), archivos: r.subidos, en: ahora() }],
  });
}

async function publicar(s: SincronizacionPadron): Promise<void> {
  await guardar({ ...s, actual: { etapa: "PUBLICAR", tramo: 0, fase: "SUBIENDO", hechos: 0, total: 1 } });
  const manifest = armarManifest({ fechaFuente: s.fechaFuente, catalogo: s.catalogo, conteos: s.conteos, bytes: s.bytes, archivos: s.archivos });
  const err = await subirConReintentos("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"), "application/json");
  if (err) throw new Error(`Los archivos subieron pero el manifest falló: ${err}`);
  await borrarTmp();
  await guardar({ ...s, estado: "COMPLETADO", actual: null, terminadoEn: ahora() });
}

/* ── Configuración ───────────────────────────────────────────────────────── */

export interface ConfigPadron {
  /** true = el cron diario actualiza si SUNAT publicó uno nuevo; false = solo con el botón. */
  cronDiario: boolean;
  cambiadoPor: string | null;
  cambiadoEn: string | null;
}

/** Sin archivo de configuración, el cron diario está activo (lo que se pidió al crearlo). */
export async function leerConfigPadron(): Promise<ConfigPadron> {
  const c = await leerJson<Partial<ConfigPadron>>(RUTA_CONFIG);
  return { cronDiario: c?.cronDiario ?? true, cambiadoPor: c?.cambiadoPor ?? null, cambiadoEn: c?.cambiadoEn ?? null };
}

export async function guardarConfigPadron(cronDiario: boolean, por: string | null): Promise<ConfigPadron> {
  const c: ConfigPadron = { cronDiario, cambiadoPor: por, cambiadoEn: ahora() };
  await escribirJson(RUTA_CONFIG, c);
  return c;
}

/* ── Cron ────────────────────────────────────────────────────────────────── */

/**
 * Cron diario (si está activado en la pantalla): continúa una detenida; si no hay ninguna en curso ni en pausa y SUNAT
 * publicó algo más nuevo que el padrón cargado, empieza una. Devuelve qué hizo.
 */
export async function revisarCron(origen: string): Promise<string> {
  // Apagado desde la pantalla: el cron no hace nada (ni continúa una detenida); solo queda el botón.
  if (!(await leerConfigPadron()).cronDiario) return "La sincronización diaria está desactivada: solo se actualiza con el botón.";
  const s = await leerSincronizacion();
  if (s?.estado === "EN_CURSO") {
    if (!detenida(s)) return "Hay una actualización en curso: no se hace nada.";
    await relanzarPaso(origen);
    return "Había una actualización detenida: se continuó.";
  }
  if (s?.estado === "PAUSADO") return "Hay una actualización en pausa: no se toca.";
  const [sunat, manifest] = await Promise.all([revisarSunat(), leerManifest()]);
  if (!sunat.ok) return `SUNAT no respondió: ${sunat.error}`;
  if (sunat.fecha && manifest?.fecha_fuente && new Date(sunat.fecha).getTime() <= new Date(manifest.fecha_fuente).getTime()) {
    return `El padrón cargado ya es el último de SUNAT (${manifest.fecha_fuente}).`;
  }
  await iniciarSincronizacion("cron", null);
  await relanzarPaso(origen);
  return `Se empezó a cargar el padrón de SUNAT del ${sunat.fecha ?? "día"}.`;
}
