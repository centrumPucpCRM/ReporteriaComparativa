"use server";

import { headers } from "next/headers";
import { requireUser } from "@/components/data-table/createTableActions";
import { buscarDni, buscarRuc, leerManifest, type ManifestPadron } from "@/lib/identidad/padron";
import { probarFuentesExternas, type PruebaFuente } from "@/lib/identidad/externa";
import { dniValido, rucValido } from "@/lib/identidad/texto";
import {
  estadoSincronizacion,
  guardarConfigPadron,
  iniciarSincronizacion,
  leerConfigPadron,
  ordenar,
  reanudar,
  relanzarPaso,
  revisarSunat,
  type ConfigPadron,
  type RevisionSunat,
} from "@/lib/identidad/sincronizar-padron";
import type { SincronizacionPadron } from "@/lib/identidad/padron-sync";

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

export interface ResultadoFuentes {
  documento: string;
  tipo: "DNI" | "RUC";
  pruebas: PruebaFuente[];
  error?: string;
}

/**
 * Prueba un DNI o un RUC en cada fuente por separado, desde el servidor donde corre la plataforma (en Vercel, lo
 * que de verdad funciona en producción). No escribe nada; con `conApi` gasta una consulta por token.
 */
export async function probarFuentes(documento: string, conApi: boolean): Promise<ResultadoFuentes> {
  await requireUser();
  const crudo = documento.replace(/\D/g, "");
  const esRuc = crudo.length === 11;
  if (esRuc) {
    const ruc = rucValido(crudo);
    const t0 = Date.now();
    const padron: PruebaFuente = await buscarRuc(crudo)
      .then((f): PruebaFuente =>
        f
          ? { fuente: "Padrón de SUNAT (Supabase)", resultado: "ENCONTRADO", nombre: f.razonSocial, ms: Date.now() - t0, detalle: `${f.tipo === "PERSONA" ? "Persona natural (RUC 10)" : "Empresa"} · estado ${f.estado ?? "—"} · condición ${f.condicion ?? "—"}` }
          : { fuente: "Padrón de SUNAT (Supabase)", resultado: "NO_ENCONTRADO", nombre: null, ms: Date.now() - t0, detalle: ruc ? "No está en el padrón cargado." : "No es un RUC válido (11 dígitos con dígito verificador correcto)." },
      )
      .catch((e): PruebaFuente => ({ fuente: "Padrón de SUNAT (Supabase)", resultado: "ERROR", nombre: null, ms: Date.now() - t0, detalle: mensaje(e) }));
    return { documento: crudo, tipo: "RUC", pruebas: [padron, await pruebaDescargaSunat()] };
  }
  const dni = dniValido(crudo);
  if (!dni) return { documento: crudo, tipo: "DNI", pruebas: [], error: "Escribe un DNI (5 a 8 dígitos) o un RUC (11 dígitos)." };
  const t0 = Date.now();
  const padron = buscarDni(dni)
    .then((f): PruebaFuente =>
      f
        ? { fuente: "Padrón de SUNAT (Supabase)", resultado: "ENCONTRADO", nombre: f.nombre, ms: Date.now() - t0, detalle: `Tiene RUC 10 · estado ${f.estado ?? "—"} · condición ${f.condicion ?? "—"}` }
        : { fuente: "Padrón de SUNAT (Supabase)", resultado: "NO_ENCONTRADO", nombre: null, ms: Date.now() - t0, detalle: "No está: nunca sacó RUC. El flujo lo busca en las fuentes externas." },
    )
    .catch((e): PruebaFuente => ({ fuente: "Padrón de SUNAT (Supabase)", resultado: "ERROR", nombre: null, ms: Date.now() - t0, detalle: mensaje(e) }));
  const [p, externas, sunat] = await Promise.all([padron, probarFuentesExternas(dni, conApi), pruebaDescargaSunat()]);
  return { documento: dni, tipo: "DNI", pruebas: [p, ...externas, sunat] };
}

async function pruebaDescargaSunat(): Promise<PruebaFuente> {
  const r = await revisarSunat();
  return {
    fuente: "Descarga del padrón de SUNAT (para actualizarlo)",
    resultado: r.ok ? "ENCONTRADO" : "ERROR",
    nombre: null,
    ms: r.ms,
    detalle: r.ok
      ? `Responde. Publicado el ${r.fecha ? new Date(r.fecha).toLocaleString("es-PE", { timeZone: "America/Lima" }) : "—"} · ${r.bytes ? (r.bytes / 1e6).toFixed(0) + " MB" : "tamaño desconocido"}`
      : `No responde: ${r.error}`,
  };
}
