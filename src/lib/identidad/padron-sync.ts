/**
 * Tipos y cálculos de la sincronización del padrón que comparten el servidor y la pantalla (sin imports de Node).
 */

export type EstadoSincronizacion = "EN_CURSO" | "PAUSADO" | "COMPLETADO" | "ERROR" | "CANCELADO";

export interface SincronizacionPadron {
  id: string;
  origen: "manual" | "cron";
  solicitadoPor: string | null;
  estado: EstadoSincronizacion;
  /** Pausa pedida: el tramo en curso termina y no se lanza el siguiente. */
  pausaSolicitada: boolean;
  totalTramos: number;
  tramosHechos: number[];
  /** Lo que está haciendo ahora (para la barra). */
  actual: { tramo: number; fase: "LEYENDO" | "SUBIENDO" | "PUBLICANDO"; hechos: number; total: number } | null;
  /** Last-Modified del zip de SUNAT al empezar. */
  fechaFuente: string | null;
  catalogo: { estados: string[]; condiciones: string[] };
  conteos: { lineas: number; dni: number; ruc: number; nombres: number; empresas: number; malFormadas: number };
  bytes: number;
  archivos: number;
  iniciadoEn: string;
  actualizadoEn: string;
  terminadoEn: string | null;
  error: string | null;
  /** Una línea por tramo terminado: cuánto tardó. */
  bitacora: { tramo: number; segundos: number; archivos: number; en: string }[];
}

/** Sin noticias de un paso en este tiempo: la función se cortó (o la pestaña no importa: corre en el servidor). */
export const MINUTOS_DETENIDA = 15;

export const detenida = (s: SincronizacionPadron, ahora = Date.now()) =>
  s.estado === "EN_CURSO" && ahora - new Date(s.actualizadoEn).getTime() > MINUTOS_DETENIDA * 60_000;

/** 0 a 100. Cada tramo pesa lo mismo; dentro del tramo, leer el zip es el 75 % y subir sus archivos el 25 %. */
export function porcentaje(s: SincronizacionPadron): number {
  if (s.estado === "COMPLETADO") return 100;
  const hechos = s.tramosHechos.length;
  let parcial = 0;
  if (s.actual && !s.tramosHechos.includes(s.actual.tramo)) {
    const f = s.actual.total ? Math.min(1, s.actual.hechos / s.actual.total) : 0;
    parcial = s.actual.fase === "LEYENDO" ? 0.75 * f : s.actual.fase === "SUBIENDO" ? 0.75 + 0.25 * f : 1;
  }
  return Math.min(99, Math.floor(((hechos + parcial) / s.totalTramos) * 100));
}

/** «Tramo 3 de 16 · leyendo el zip (120 de 396 MB)». */
export function detalleAvance(s: SincronizacionPadron): string {
  if (s.estado === "COMPLETADO") return "Padrón actualizado";
  if (!s.actual) return `${s.tramosHechos.length} de ${s.totalTramos} tramos listos`;
  const n = s.tramosHechos.length + 1;
  const mb = (b: number) => (b / 1e6).toFixed(0);
  const que =
    s.actual.fase === "LEYENDO"
      ? `leyendo el zip de SUNAT (${mb(s.actual.hechos)} de ${mb(s.actual.total)} MB)`
      : s.actual.fase === "SUBIENDO"
        ? `subiendo archivos (${s.actual.hechos} de ${s.actual.total})`
        : "publicando la nueva versión";
  return `Tramo ${Math.min(n, s.totalTramos)} de ${s.totalTramos} · ${que}`;
}
