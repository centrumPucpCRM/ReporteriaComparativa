/**
 * Actualiza el padrón de SUNAT desde Vercel, por tramos (server-only). Lo lanzan el botón de la plataforma y el
 * cron diario. Cada tramo es una ejecución de `POST /api/identidad/padron/paso`: lee el zip de SUNAT al vuelo,
 * sube sus ~510 archivos y lanza el siguiente. El estado vive en Storage (`sync/padron.json`, solo lo escribe el
 * paso en curso o una acción cuando no hay paso corriendo) y las órdenes del usuario en `sync/control.json`
 * (pausar / cancelar), así un latido del paso nunca pisa una orden.
 *
 * Mientras dura, la validación sigue funcionando: cada archivo se reemplaza entero y una búsqueda lee uno solo.
 * El manifest (fecha y catálogos) se publica al final.
 */
import { createHmac } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { BUCKET_IDENTIDAD, leerManifest } from "./padron";
import { TRAMOS, URL_PADRON, armarManifest, comprimir, conteosVacios, leerTramo } from "./padron-tramos";
import { detenida, type SincronizacionPadron } from "./padron-sync";

const RUTA_ESTADO = "sync/padron.json";
const RUTA_CONTROL = "sync/control.json";
const CONCURRENCIA = 16;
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

/** Lanza el siguiente paso en una ejecución nueva (con su propio tiempo). Solo espera la respuesta 202. */
export async function relanzarPaso(origen: string): Promise<void> {
  try {
    const r = await fetch(`${origen}/api/identidad/padron/paso`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenPaso()}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) console.error(`[identidad/padron] El siguiente paso respondió ${r.status}`);
  } catch (e) {
    console.error("[identidad/padron] No se pudo lanzar el siguiente paso:", mensaje(e));
  }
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
    tramosHechos: [],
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
  await guardar(s);
  return s;
}

/** Pausar o cancelar: si hay un tramo corriendo, termina y la orden se aplica antes del siguiente. */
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

/** Corre un tramo (o publica si ya están todos). "SEGUIR" = quien llama debe lanzar el siguiente paso. */
export async function ejecutarPaso(): Promise<"SEGUIR" | "FIN"> {
  const s = await leerSincronizacion();
  if (!s || s.estado !== "EN_CURSO") return "FIN";
  const c = await leerControl();
  if (c && c.id === s.id) {
    await guardar({ ...s, estado: c.orden === "PAUSAR" ? "PAUSADO" : "CANCELADO", actual: null, terminadoEn: c.orden === "CANCELAR" ? ahora() : null });
    await storage().remove([RUTA_CONTROL]);
    return "FIN";
  }
  const pendiente = Array.from({ length: s.totalTramos }, (_, i) => i).find((t) => !s.tramosHechos.includes(t));
  try {
    if (pendiente === undefined) {
      await publicar(s);
      return "FIN";
    }
    await correrTramo(s, pendiente);
    return "SEGUIR";
  } catch (e) {
    const actual = (await leerSincronizacion()) ?? s;
    if (actual.id === s.id) await guardar({ ...actual, estado: "ERROR", error: mensaje(e), actual: null });
    console.error("[identidad/padron]", mensaje(e));
    return "FIN";
  }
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

async function correrTramo(s: SincronizacionPadron, tramo: number): Promise<void> {
  const t0 = Date.now();
  const catalogo = { estados: [...s.catalogo.estados], condiciones: [...s.catalogo.condiciones] };
  let avance: NonNullable<SincronizacionPadron["actual"]> = { tramo, fase: "LEYENDO", hechos: 0, total: 0 };

  // Latido: guarda el avance cada 5 s (uno a la vez) para la barra y para saber que sigue vivo.
  let enVuelo: Promise<void> | null = null;
  const latido = setInterval(() => {
    if (enVuelo) return;
    enVuelo = guardar({ ...s, actual: { ...avance } })
      .catch((e) => console.error("[identidad/padron] latido:", mensaje(e)))
      .finally(() => (enVuelo = null));
  }, LATIDO_MS);

  let bytes = 0;
  let subidos = 0;
  let conteos = conteosVacios();
  try {
    await guardar({ ...s, actual: avance });
    const res = await fetch(URL_PADRON, { cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`SUNAT respondió ${res.status} al descargar el padrón`);
    avance.total = Number(res.headers.get("content-length") ?? 0);
    const r = await leerTramo(res.body as unknown as AsyncIterable<Uint8Array>, tramo, catalogo, (b) => (avance.hechos = b));
    conteos = r.conteos;

    const cola = [...r.archivos.keys()].sort();
    avance = { tramo, fase: "SUBIENDO", hechos: 0, total: cola.length };
    const fallos: string[] = [];
    const trabajador = async () => {
      for (;;) {
        const archivo = cola.shift();
        if (!archivo) return;
        const cuerpo = comprimir(r.archivos.get(archivo)!);
        r.archivos.delete(archivo); // libera memoria a medida que sube
        const err = await subirConReintentos(`${archivo}.txt.gz`, cuerpo, "application/gzip");
        if (err) fallos.push(`${archivo}: ${err}`);
        else {
          bytes += cuerpo.length;
          subidos++;
        }
        avance.hechos++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCIA }, trabajador));
    if (fallos.length) throw new Error(`${fallos.length} archivos del tramo ${tramo + 1} no subieron (se reintenta el tramo al reanudar). Primero: ${fallos[0]}`);
  } finally {
    clearInterval(latido);
    await (enVuelo as Promise<void> | null);
  }

  const actual = await leerSincronizacion();
  if (!actual || actual.id !== s.id || actual.tramosHechos.includes(tramo)) return;
  const c = actual.conteos;
  await guardar({
    ...actual,
    tramosHechos: [...actual.tramosHechos, tramo].sort((a, b) => a - b),
    catalogo,
    conteos: {
      lineas: Math.max(c.lineas, conteos.lineas),
      malFormadas: Math.max(c.malFormadas, conteos.malFormadas),
      dni: c.dni + conteos.dni,
      ruc: c.ruc + conteos.ruc,
      nombres: c.nombres + conteos.nombres,
      empresas: c.empresas + conteos.empresas,
    },
    bytes: actual.bytes + bytes,
    archivos: actual.archivos + subidos,
    actual: null,
    bitacora: [...actual.bitacora, { tramo, segundos: Math.round((Date.now() - t0) / 1000), archivos: subidos, en: ahora() }],
  });
}

async function publicar(s: SincronizacionPadron): Promise<void> {
  await guardar({ ...s, actual: { tramo: s.totalTramos - 1, fase: "PUBLICANDO", hechos: 0, total: 1 } });
  const manifest = armarManifest({ fechaFuente: s.fechaFuente, catalogo: s.catalogo, conteos: s.conteos, bytes: s.bytes, archivos: s.archivos });
  const err = await subirConReintentos("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"), "application/json");
  if (err) throw new Error(`Los archivos subieron pero el manifest falló: ${err}`);
  await guardar({ ...s, estado: "COMPLETADO", actual: null, terminadoEn: ahora() });
}

/* ── Cron ────────────────────────────────────────────────────────────────── */

/**
 * Cron diario: continúa una detenida; si no hay ninguna en curso ni en pausa y SUNAT publicó algo más nuevo que el
 * padrón cargado, empieza una. Devuelve qué hizo.
 */
export async function revisarCron(origen: string): Promise<string> {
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
