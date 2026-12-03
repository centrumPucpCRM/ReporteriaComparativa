"use server";

import { headers } from "next/headers";
import { requireUser } from "@/components/data-table/createTableActions";
import { buscarDni, buscarRuc, leerManifest, type ManifestPadron } from "@/lib/identidad/padron";
import { cronometrar, fuentesExternas, probarFuenteExterna, type PruebaFuente } from "@/lib/identidad/externa";
import { dniValido, rucValido } from "@/lib/identidad/texto";
import {
  estadoSincronizacion,
  guardarConfigPadron,
  iniciarSincronizacion,
  leerConfigPadron,
  leerSincronizacion,
  ordenar,
  reanudar,
  relanzarPaso,
  revisarSunat,
  type ConfigPadron,
  type RevisionSunat,
} from "@/lib/identidad/sincronizar-padron";
import { sinRelevo, type SincronizacionPadron } from "@/lib/identidad/padron-sync";

async function origenApp(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface PanelPadron {
  sincronizacion: SincronizacionPadron | null;
  manifest: Pick<ManifestPadron, "fecha_fuente" | "generado_en" | "conteos"> | null;
  config: ConfigPadron;
}

/** Lo que muestra la pantalla del padrón (se vuelve a pedir cada pocos segundos). */
export async function leerPanelPadron(): Promise<PanelPadron> {
  await requireUser();
  const [sincronizacion, manifest, config] = await Promise.all([estadoSincronizacion(), leerManifest().catch(() => null), leerConfigPadron()]);
  return { sincronizacion, manifest: manifest ? { fecha_fuente: manifest.fecha_fuente, generado_en: manifest.generado_en, conteos: manifest.conteos } : null, config };
}

type Resultado = { ok: true } | { ok: false; error: string };

export async function actualizarPadron(): Promise<Resultado> {
  try {
    const user = await requireUser();
    await iniciarSincronizacion("manual", user.email ?? user.id);
    await relanzarPaso(await origenApp());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

/**
 * La pantalla abierta llama esto si ve la actualización en curso sin paso corriendo hace más de un minuto: el relevo
 * entre pasos falló y se lanza el siguiente desde aquí. No hace nada si ya arrancó.
 */
export async function empujarPadron(): Promise<{ empujado: boolean; detalle?: string }> {
  await requireUser();
  const s = await leerSincronizacion();
  if (!s || !sinRelevo(s)) return { empujado: false };
  const r = await relanzarPaso(await origenApp());
  return { empujado: r.ok, detalle: r.detalle };
}

/** Activa o desactiva la sincronización diaria (el cron). Desactivada, solo se actualiza con el botón. */
export async function cambiarCronDiario(activo: boolean): Promise<Resultado> {
  try {
    const user = await requireUser();
    await guardarConfigPadron(activo, user.email ?? user.id);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

export async function pausarPadron(): Promise<Resultado> {
  try {
    const user = await requireUser();
    await ordenar("PAUSAR", user.email ?? user.id);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

export async function cancelarPadron(): Promise<Resultado> {
  try {
    const user = await requireUser();
    await ordenar("CANCELAR", user.email ?? user.id);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

/** Reanudar una pausa, reintentar tras un error o continuar una detenida: sigue desde el primer tramo que falta. */
export async function reanudarPadron(): Promise<Resultado> {
  try {
    await requireUser();
    await reanudar();
    await relanzarPaso(await origenApp());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

export async function revisarPadronSunat(): Promise<RevisionSunat> {
  await requireUser();
  return revisarSunat();
}

/* ── Fuentes de DNI / RUC ────────────────────────────────────────────────── */

export interface Fuente {
  id: string;
  nombre: string;
  detalle: string;
  /** Gasta cuota de un servicio de pago. */
  pago: boolean;
  /** Qué documento acepta: las externas solo resuelven DNI; la descarga de SUNAT no usa el documento. */
  acepta: "DNI" | "DNI_RUC" | "NINGUNO";
}

/** Las fuentes que se pueden probar, en el orden en que el flujo las usa. */
export async function fuentesDisponibles(): Promise<Fuente[]> {
  await requireUser();
  return [
    { id: "PADRON", nombre: "Padrón de SUNAT (Supabase)", detalle: "La copia del padrón. Es lo primero que consulta el flujo, para DNI y RUC.", pago: false, acepta: "DNI_RUC" },
    ...fuentesExternas().map((f) => ({ ...f, acepta: "DNI" as const })),
    { id: "SUNAT", nombre: "Descarga del padrón de SUNAT", detalle: "Si el servidor llega al zip de SUNAT (lo que usa «Actualizar padrón»). Solo pide las cabeceras.", pago: false, acepta: "NINGUNO" },
  ];
}

export interface ResultadoFuentes {
  documento: string;
  tipo: "DNI" | "RUC";
  pruebas: PruebaFuente[];
  error?: string;
}

/**
 * Prueba un DNI o un RUC solo en las fuentes elegidas, desde el servidor donde corre la plataforma (en Vercel, lo que
 * de verdad funciona en producción). No escribe nada; cada token de la API gasta una consulta.
 */
export async function probarFuentes(documento: string, ids: string[]): Promise<ResultadoFuentes> {
  await requireUser();
  const crudo = documento.replace(/\D/g, "");
  const tipo = crudo.length === 11 ? "RUC" : "DNI";
  if (!ids.length) return { documento: crudo, tipo, pruebas: [], error: "Marca al menos una fuente." };
  const soloSunat = ids.every((id) => id === "SUNAT");
  const dni = tipo === "DNI" ? dniValido(crudo) : null;
  if (!soloSunat && tipo === "DNI" && !dni) return { documento: crudo, tipo, pruebas: [], error: "Escribe un DNI (5 a 8 dígitos) o un RUC (11 dígitos)." };

  const fuentes = await fuentesDisponibles();
  const pruebas = await Promise.all(
    ids.map(async (id): Promise<PruebaFuente> => {
      const f = fuentes.find((x) => x.id === id);
      if (!f) return { fuente: id, resultado: "ERROR", nombre: null, ms: 0, detalle: "Fuente desconocida." };
      if (id === "SUNAT") return pruebaDescargaSunat();
      if (tipo === "RUC" && f.acepta === "DNI") return { fuente: f.nombre, resultado: "NO_CONFIGURADA", nombre: null, ms: 0, detalle: "Esta fuente solo busca DNI." };
      if (id === "PADRON") return tipo === "RUC" ? pruebaPadronRuc(crudo) : pruebaPadronDni(dni!);
      return probarFuenteExterna(id, dni!);
    }),
  );
  return { documento: tipo === "DNI" && dni ? dni : crudo, tipo, pruebas };
}

const PADRON = "Padrón de SUNAT (Supabase)";

const pruebaPadronDni = (dni: string) =>
  cronometrar(PADRON, async () => {
    const f = await buscarDni(dni);
    return f
      ? { resultado: "ENCONTRADO", nombre: f.nombre, detalle: `Tiene RUC 10 · estado ${f.estado ?? "—"} · condición ${f.condicion ?? "—"}` }
      : { resultado: "NO_ENCONTRADO", nombre: null, detalle: "No está: nunca sacó RUC. El flujo lo busca en las fuentes externas." };
  });

const pruebaPadronRuc = (ruc: string) =>
  cronometrar(PADRON, async () => {
    const f = await buscarRuc(ruc);
    return f
      ? { resultado: "ENCONTRADO", nombre: f.razonSocial, detalle: `${f.tipo === "PERSONA" ? "Persona natural (RUC 10)" : "Empresa"} · estado ${f.estado ?? "—"} · condición ${f.condicion ?? "—"}` }
      : { resultado: "NO_ENCONTRADO", nombre: null, detalle: rucValido(ruc) ? "No está en el padrón cargado." : "No es un RUC válido (11 dígitos con dígito verificador correcto)." };
  });

async function pruebaDescargaSunat(): Promise<PruebaFuente> {
  const r = await revisarSunat();
  return {
    fuente: "Descarga del padrón de SUNAT",
    resultado: r.ok ? "ENCONTRADO" : "ERROR",
    nombre: null,
    ms: r.ms,
    detalle: r.ok
      ? `Responde. Publicado el ${r.fecha ? new Date(r.fecha).toLocaleString("es-PE", { timeZone: "America/Lima" }) : "—"} · ${r.bytes ? (r.bytes / 1e6).toFixed(0) + " MB" : "tamaño desconocido"}`
      : `No responde: ${r.error}`,
  };
}
