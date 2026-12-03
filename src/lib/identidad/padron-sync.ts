/**
 * Tipos y cálculos de la sincronización del padrón que comparten el servidor y la pantalla (sin imports de Node).
 */

export type EstadoSincronizacion = "EN_CURSO" | "PAUSADO" | "COMPLETADO" | "ERROR" | "CANCELADO";
export type Etapa = "REPARTIR" | "JUNTAR" | "PUBLICAR";

export interface SincronizacionPadron {
  id: string;
  origen: "manual" | "cron";
  solicitadoPor: string | null;
  estado: EstadoSincronizacion;
  /** Pausa o cancelación pedida: el paso en curso termina y no se lanza el siguiente. */
  pausaSolicitada: boolean;
  totalTramos: number;
  /** Etapa 1: cubetas ya repartidas (sus `dni/` y `ruc/` ya están subidos). */
  repartidos: number[];
  /** Etapa 2: tramos cuyos `nombres/` y `empresas/` ya están subidos. */
  juntados: number[];
  /** Lo que está haciendo ahora (para la barra). LEYENDO = el zip (bytes) o los intermedios (archivos). */
  actual: { etapa: Etapa; tramo: number; fase: "LEYENDO" | "SUBIENDO"; hechos: number; total: number } | null;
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
  /** Si falló el último relevo (un paso lanzando el siguiente): cuándo y por qué. */
  relevo?: { en: string; detalle: string } | null;
  /** Una línea por paso terminado: cuánto tardó. */
  bitacora: { etapa: Etapa; tramo: number; segundos: number; archivos: number; en: string }[];
}

/** Sin noticias de un paso en este tiempo: la función se cortó. Un paso dura menos de 5 min (tope de Vercel Hobby). */
export const MINUTOS_DETENIDA = 10;
/** Entre pasos (ninguno corriendo): el relevo tarda segundos; más que esto, el siguiente no arrancó. */
export const SEGUNDOS_SIN_RELEVO = 60;

const silencio = (s: SincronizacionPadron, ahora: number) => ahora - new Date(s.actualizadoEn).getTime();

/** En curso, sin paso corriendo y sin relevo hace más de SEGUNDOS_SIN_RELEVO: hay que lanzar el siguiente. */
export const sinRelevo = (s: SincronizacionPadron, ahora = Date.now()) => s.estado === "EN_CURSO" && !s.actual && silencio(s, ahora) > SEGUNDOS_SIN_RELEVO * 1000;

/** Se cortó: un paso sin latido 10 min, o 2 min entre pasos sin que arranque el siguiente. */
export const detenida = (s: SincronizacionPadron, ahora = Date.now()) =>
  s.estado === "EN_CURSO" && silencio(s, ahora) > (s.actual ? MINUTOS_DETENIDA * 60_000 : 2 * 60_000);

/** 0 a 100. Los 2 × totalTramos pasos pesan lo mismo; dentro de un paso, leer es el 60 % y subir el 40 %. */
export function porcentaje(s: SincronizacionPadron): number {
  if (s.estado === "COMPLETADO") return 100;
  const pasos = 2 * s.totalTramos;
  const hechos = s.repartidos.length + s.juntados.length;
  let parcial = 0;
  if (s.actual && s.actual.etapa !== "PUBLICAR") {
    const f = s.actual.total ? Math.min(1, s.actual.hechos / s.actual.total) : 0;
    parcial = s.actual.fase === "LEYENDO" ? 0.6 * f : 0.6 + 0.4 * f;
  }
  return Math.min(99, Math.floor(((hechos + parcial) / pasos) * 100));
}

/** «Etapa 1 de 2 · parte 3 de 16 · leyendo el zip de SUNAT (120 de 396 MB)». */
export function detalleAvance(s: SincronizacionPadron): string {
  if (s.estado === "COMPLETADO") return "Padrón actualizado";
  const a = s.actual;
  if (!a) return `Etapa 1: ${s.repartidos.length} de ${s.totalTramos} · etapa 2: ${s.juntados.length} de ${s.totalTramos}`;
  if (a.etapa === "PUBLICAR") return "Publicando la nueva versión";
  const mb = (b: number) => (b / 1e6).toFixed(0);
  if (a.etapa === "REPARTIR") {
    const que = a.fase === "LEYENDO" ? `leyendo el zip de SUNAT (${mb(a.hechos)} de ${mb(a.total)} MB)` : `subiendo archivos de DNI y RUC (${a.hechos} de ${a.total})`;
    return `Etapa 1 de 2 · DNI y RUC, parte ${a.tramo + 1} de ${s.totalTramos} · ${que}`;
  }
  const que = a.fase === "LEYENDO" ? `juntando lo repartido (${a.hechos} de ${a.total})` : `subiendo índices (${a.hechos} de ${a.total})`;
  return `Etapa 2 de 2 · índices de nombres y empresas, parte ${a.tramo + 1} de ${s.totalTramos} · ${que}`;
}
