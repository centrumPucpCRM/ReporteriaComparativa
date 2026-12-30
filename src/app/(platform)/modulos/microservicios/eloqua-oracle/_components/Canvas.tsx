"use client";

/**
 * Lienzo del flujo al estilo del canvas de campañas de Eloqua: nodo de entrada, un nodo redondo con
 * ícono por paso, rombos para las decisiones y conectores en ángulo.
 *
 * - Eje central (x = 300): el camino normal.
 * - Validar teléfono y correo (corren a la par; primero se dibuja el teléfono, que termina antes): marcan
 *   telefono_valido / correo_valido. Si ninguno es válido →
 *   "Ningún campo válido" y sale de la cola; si al menos uno lo es, sigue.
 * - Identidad DNI: si el DNI no existe o el nombre no coincide ≥80% → mini-camino a la derecha:
 *   ¿documento extranjero? (no es DNI peruano por dígitos: se salta la regla) → buscar por nombre → ¿alguno ≥80% en Oracle?
 *   (sí: vuelve al eje) → notificar al cliente con id de seguimiento → "en espera de corrección".
 * - ¿Tiene RUC? sí → validar RUC (mismo mini-camino, sin el paso de extranjero); no → desvío izquierdo.
 * - Notificar al cliente: correo con enlace de corrección; la solicitud espera. Al corregir, la misma solicitud se
 *   desatora y vuelve a Validar DNI. ¿Es corrección? sí → desatorar solicitud → sigue · no → sigue.
 * - Contacto: no existe → crearlo · ya existe → unificar duplicados (si hay 2+) y actualizarlo.
 * - "¿Existe lead?" abre la rama naranja (sí → actualizar) y la verde (no → crear); se juntan en
 *   "Notificar por correo" (al cliente, plantilla según formulario) y Finalizar.
 * - Infobip: una sola llamada a InfobipExt, desglosada en sus pasos internos dentro de un recuadro,
 *   con una nota de qué pasa si cada uno falla (dónde manda correo de error y dónde no avisa).
 *
 * Columnas (1, 2 o 3) para aprovechar el ancho: las posiciones se definen en una sola columna lógica y
 * `geometria` las traslada al dibujar, cortando en puntos donde cruzan pocas flechas (CORTES). Las que
 * cruzan bajan, van por el pasillo entre columnas y entran por arriba de la siguiente.
 *
 * Todo es un único SVG con viewBox: escala al ancho disponible sin desbordar. Es solo presentación:
 * quien lo usa decide estados, insignias y qué pasa al hacer clic (FlujoSolicitud = una solicitud;
 * CanvasCola = toda la cola).
 */

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ETAPAS, etiquetaPaso, type EtapaId, type PasoId } from "@/lib/eloqua-oracle";
import { ALTO_CHIP, D, DISPOSICION_H, NOTA, R, anchoLineaH, anchoTerminalH, lineasNodoH } from "./disposicionH";

export type EstadoNodo = "OK" | "ERROR" | "OMITIDO" | "ACTUAL" | "PENDIENTE" | "NEUTRO";
export type Seleccion = PasoId | "ENTRADA";

export interface VistaNodo {
  estado: EstadoNodo;
  /** Texto bajo el nombre (p. ej. "1.2 s" o "3 con error"). */
  sub?: string;
  /** Rama no tomada: se dibuja tenue. */
  tenue?: boolean;
  insignias?: { texto: string; tono: "rojo" | "azul" | "gris" | "ambar" }[];
  /** Reemplaza el nombre del paso (p. ej. el umbral configurado en "¿Alguno ≥80% en Oracle?"). */
  etiqueta?: string;
}

/** Una solicitud dibujada sobre el lienzo (emulación): se desliza de un nodo al siguiente. */
export interface Ficha {
  id: number;
  texto: string;
  en: Seleccion;
  tono: "rojo" | "azul" | "gris" | "ambar" | "verde";
  /** Terminó OK: se desvanece en su último paso. */
  oculta?: boolean;
  /** Tarjeta al pasar el mouse: quién es, sin abrirla. */
  info?: { titulo: string; lineas: string[] };
}

const ANCHO = 760;
const ALTO = 4110;
const EJE = 300; // x del eje central
const LADO = 480; // x de los mini-caminos y de la rama "crear"
const DESVIO = 150; // x del desvío "sin RUC" (por la izquierda)

export type Columnas = 1 | 2 | 3;

/**
 * Dónde empieza cada columna (y lógica). 2: desde "Buscar contacto por DNI" (cruza ¿Es corrección? → no).
 * 3: desde "¿Tiene RUC?" (cruza Validar DNI → coincide) y desde la bifurcación de "¿Existe lead?"
 * (cruzan las dos ramas, naranja y verde).
 */
const CORTES: Record<Columnas, number[]> = { 1: [], 2: [1480], 3: [980, 1915] };
const GAP_COL = 64; // pasillo entre columnas (por ahí van los conectores)
const MARGEN_COL = 50; // y donde empieza cada columna después de la primera
const ARRIBA_COL = 22; // y por donde entran los conectores a la columna siguiente
const ANCHO_SUB = 170; // reserva para el texto dinámico bajo el nombre ("1 con error · 2 esperando…")
const ANCHO_FICHAS = 50; // fichas de la emulación, del lado opuesto al nombre

type Geometria = {
  aPantalla: (x: number, y: number) => [number, number];
  ruta: (p: [number, number][]) => [number, number][];
  cortes: number[];
  /** Esquina superior izquierda del dibujo (0 en el lienzo completo; con recorte, donde empieza la etapa). */
  x0: number;
  tope: number;
  ancho: number;
  alto: number;
};
const GEOMETRIAS = new Map<string, Geometria>();

/** Una sola etapa: sus pasos y, si es larga, dónde se parte en columnas para que quepa en una vista. */
export type Recorte = { pasos: PasoId[]; conEntrada?: boolean; cortes?: number[]; /** Etapa que se dibuja de izquierda a derecha, con su propia disposición (ver disposicionH). */ horizontal?: EtapaId };

/** Dónde se parte cada etapa larga: Identidad (DNI | RUC y corrección), Lead (dos tramos de la regla, y crear lead), Infobip (mitad). */
const CORTES_ETAPA: Partial<Record<EtapaId, number[]>> = { IDENTIDAD: [960], LEAD: [2265, 2730], INFOBIP_CIERRE: [3655] };

/** El recorte del lienzo para el detalle de una etapa. */
export function recorteDeEtapa(id: EtapaId): Recorte {
  return { pasos: ETAPAS.find((e) => e.id === id)!.pasos, conEntrada: id === "ENTRADA", cortes: CORTES_ETAPA[id], horizontal: DISPOSICION_H[id] ? id : undefined };
}

/**
 * Cuánto ocupa en x cada columna: nodos con su nombre, notas y fichas, terminales, flechas y sus
 * etiquetas, y el recuadro de InfobipExt. Con eso cada columna se pega a la anterior sin huecos.
 */
function extremos(col: (y: number) => number, n: number, rango?: [number, number]): { min: number; max: number }[] {
  const ex = Array.from({ length: n }, () => ({ min: Infinity, max: -Infinity }));
  const sumar = (x0: number, x1: number, y: number) => {
    if (rango && (y < rango[0] || y > rango[1])) return;
    const e = ex[col(y)];
    e.min = Math.min(e.min, x0);
    e.max = Math.max(e.max, x1);
  };
  for (const paso of Object.keys(POS) as PasoId[]) {
    const p = POS[paso];
    const r = p.decision ? D : R;
    const notas = [NOTA[paso]?.texto ?? []].flat();
    const texto = Math.max(anchoTexto(etiquetaPaso(paso), 13.5), ANCHO_SUB, ...notas.map((t) => anchoTexto(t, 11)));
    if (p.etiqueta === "izq") sumar(p.x - r - 16 - texto, p.x + r + 8 + ANCHO_FICHAS, p.y);
    else sumar(p.x - r - 8 - ANCHO_FICHAS, p.x + r + 16 + texto, p.y);
  }
  for (const t of TERMINALES) {
    const cx = t.x ?? LADO;
    const w = anchoTerminal(t);
    sumar(cx - w / 2, cx + w / 2, t.y);
  }
  for (const a of ARISTAS) {
    for (const [x, y] of a.puntos) sumar(x, x, y);
    if (a.etiqueta) {
      const w = anchoTexto(a.etiqueta.texto, 11.5);
      const { x, y, ancla = "middle" } = a.etiqueta;
      sumar(ancla === "start" ? x : ancla === "end" ? x - w : x - w / 2, ancla === "start" ? x + w : ancla === "end" ? x : x + w / 2, y);
    }
  }
  sumar(CAJA_INFOBIP.x, CAJA_INFOBIP.x + CAJA_INFOBIP.ancho, CAJA_INFOBIP.y);
  sumar(CAJA_REGLA.x, CAJA_REGLA.x + CAJA_REGLA.ancho, CAJA_REGLA.y);
  sumar(EJE - 100, ANCHO - 10, 37); // entrada y la fila de fichas en cola
  return ex;
}

/** Qué recuadros se dibujan comprimidos (un solo bloque con «Ver más») en vez de desglosados. */
type Colapso = { regla: boolean; infobip: boolean };
const SIN_COLAPSO: Colapso = { regla: false, infobip: false };
const HUECO = 84; // alto que queda de un recuadro comprimido

function geometria(columnas: Columnas, recorte?: Recorte, colapso: Colapso = SIN_COLAPSO): Geometria {
  const clave = `${recorte ? `${recorte.pasos[0]}:${recorte.cortes ?? ""}` : String(columnas)}|${colapso.regla ? "R" : ""}${colapso.infobip ? "I" : ""}`;
  const hecha = GEOMETRIAS.get(clave);
  if (hecha) return hecha;
  // y lógica → y comprimida: lo que hay dentro de un recuadro comprimido se aplasta a HUECO y lo de abajo sube.
  const huecos = [colapso.regla ? CAJA_REGLA : null, colapso.infobip ? CAJA_INFOBIP : null].filter((c) => c !== null).map((c) => ({ y0: c.y, y1: c.y + c.alto }));
  const cy = (y: number) => huecos.reduce((r, h) => (y >= h.y1 ? r - (h.y1 - h.y0 - HUECO) : y > h.y0 ? r - (y - h.y0) * (1 - HUECO / (h.y1 - h.y0)) : r), y);
  const cortes = recorte ? (recorte.cortes ?? []) : CORTES[columnas];
  const ys = recorte ? recorte.pasos.map((p) => POS[p].y) : [];
  // Con recorte el dibujo empieza un poco arriba del primer paso y termina un poco abajo del último
  // (las salidas como «en espera de corrección» quedan debajo de su paso).
  const tope = recorte ? Math.max(0, (recorte.conEntrada ? 0 : Math.min(...ys)) - 70) : 0;
  const col = (y: number) => cortes.filter((c) => y >= c).length;
  const dy = (i: number) => (i === 0 ? 0 : cy(cortes[i - 1]) - MARGEN_COL - tope);
  const ex = recorte ? extremos(col, cortes.length + 1, [tope, Math.max(...ys) + 110]) : columnas === 1 ? [{ min: 0, max: ANCHO }] : extremos(col, columnas);
  // La primera columna queda donde está (la entrada y sus fichas usan coordenadas fijas); cada siguiente,
  // pegada a la anterior con el pasillo de por medio.
  const dx: number[] = [];
  ex.forEach((e, i) => (dx[i] = i === 0 ? 0 : dx[i - 1] + ex[i - 1].max + GAP_COL - e.min));
  const aPantalla = (x: number, y: number): [number, number] => {
    const i = col(y);
    return [x + dx[i], cy(y) - dy(i)];
  };
  /**
   * Puntos de una arista en pantalla. Al cruzar de columna: baja, va por el pasillo y entra por arriba.
   * Si cruzan varias en el mismo corte, la de destino más a la derecha va por dentro (pasillo más a la
   * izquierda, más arriba) para que no se crucen entre ellas.
   */
  const ruta = (puntos: [number, number][]): [number, number][] => {
    const out: [number, number][] = [aPantalla(...puntos[0])];
    for (let k = 1; k < puntos.length; k++) {
      const [px, py] = puntos[k - 1];
      const [qx, qy] = puntos[k];
      // Una línea larga puede cruzar más de una columna: baja, va por el pasillo y entra, en cada una.
      for (let i = col(py); i < col(qy); i++) {
        const off = Math.round((qx / ANCHO) * 24);
        const pasillo = dx[i] + ex[i].max + 16 + (24 - off);
        const sx = i === col(py) ? aPantalla(px, py)[0] : qx + dx[i];
        const yBaja = cy(cortes[i]) - 6 - off - dy(i);
        const yEntra = tope + ARRIBA_COL + (24 - off) * 0.6;
        out.push([sx, yBaja], [pasillo, yBaja], [pasillo, yEntra], [qx + dx[i + 1], yEntra]);
      }
      out.push(aPantalla(qx, qy));
    }
    return out;
  };
  const last = ex.length - 1;
  const x0 = recorte ? Math.max(0, ex[0].min - 10) : 0;
  const altoRecorte = () => Math.max(...recorte!.pasos.map((p) => aPantalla(POS[p].x, POS[p].y)[1]), ...cortes.map((c, i) => cy(c) - dy(i))) + 110 - tope;
  const g: Geometria = {
    aPantalla,
    ruta,
    cortes,
    x0,
    tope,
    ancho: (!recorte && columnas === 1 ? ANCHO : dx[last] + ex[last].max + 10) - x0,
    alto: recorte ? altoRecorte() : Math.max(...[0, ...cortes].map((_, i) => cy(cortes[i] ?? ALTO) - dy(i))) + 20,
  };
  GEOMETRIAS.set(clave, g);
  return g;
}

/** `etiqueta`: de qué lado va el nombre. «abajo» y «arriba» solo en las etapas horizontales. */
type Pos = { x: number; y: number; decision?: boolean; etiqueta: "izq" | "der" | "abajo" | "arriba" };

// 03/12/2026: todo lo que va desde «Buscar contacto por DNI» subió 220 px (hueco de BUSCAR_RUC_POR_NOMBRE y CONFIRMAR_RUC_ORACLE, que ya no existen).
const POS: Record<PasoId, Pos> = {
  VALIDAR: { x: EJE, y: 110, etiqueta: "izq" },
  CODIGO_CRM_INACTIVO: { x: LADO, y: 110, etiqueta: "der" },
  VALIDAR_CORREO: { x: EJE, y: 195, etiqueta: "izq" },
  VALIDAR_TELEFONO: { x: EJE, y: 280, etiqueta: "izq" },
  CONTACTO_VALIDO: { x: EJE, y: 375, decision: true, etiqueta: "izq" },
  SIN_CONTACTO_VALIDO: { x: LADO, y: 375, etiqueta: "der" },
  VALIDAR_DNI: { x: EJE, y: 520, decision: true, etiqueta: "izq" },
  DNI_EXTRANJERO_ORACLE: { x: LADO, y: 560, decision: true, etiqueta: "der" },
  BUSCAR_DNI_POR_NOMBRE: { x: LADO, y: 628, etiqueta: "der" },
  CONFIRMAR_DNI_ORACLE: { x: LADO, y: 694, decision: true, etiqueta: "der" },
  REVISAR_CON_IA: { x: LADO, y: 760, etiqueta: "der" },
  DECIDIR_CON_IA: { x: LADO, y: 828, decision: true, etiqueta: "der" },
  NOTIFICAR_DNI: { x: LADO, y: 900, etiqueta: "der" },
  TIENE_RUC: { x: EJE, y: 1020, decision: true, etiqueta: "der" },
  VALIDAR_RUC: { x: EJE, y: 1110, decision: true, etiqueta: "izq" },
  NOTIFICAR_RUC: { x: LADO, y: 1200, etiqueta: "der" },
  ES_CORRECCION: { x: EJE, y: 1340, decision: true, etiqueta: "izq" },
  DESATORAR_ORIGINAL: { x: LADO, y: 1410, etiqueta: "der" },
  BUSCAR_CONTACTO: { x: EJE, y: 1530, decision: true, etiqueta: "izq" },
  CREAR_CONTACTO: { x: LADO, y: 1630, etiqueta: "der" },
  UNIFICAR_CONTACTOS: { x: 120, y: 1630, etiqueta: "der" },
  ACTUALIZAR_CONTACTO: { x: 120, y: 1720, etiqueta: "der" },
  EXISTE_LEAD: { x: EJE, y: 1830, decision: true, etiqueta: "izq" },
  ACTUALIZAR_LEAD: { x: 120, y: 1950, etiqueta: "der" },
  OBTENER_RDV: { x: LADO, y: 1950, etiqueta: "der" },
  REGLA_VENDEDORES: { x: LADO, y: 2045, etiqueta: "der" },
  REGLA_HISTORIAL: { x: LADO, y: 2130, etiqueta: "der" },
  REGLA_ES_CRUZADA: { x: LADO, y: 2220, decision: true, etiqueta: "der" },
  REGLA_MISMA_CARTERA: { x: EJE, y: 2220, etiqueta: "izq" },
  REGLA_ES_CVC: { x: LADO, y: 2310, decision: true, etiqueta: "der" },
  REGLA_CASTIGADOS: { x: LADO, y: 2400, etiqueta: "der" },
  REGLA_GR1: { x: LADO, y: 2495, decision: true, etiqueta: "der" },
  REGLA_REORDENA: { x: EJE, y: 2495, etiqueta: "izq" },
  REGLA_DUENO: { x: LADO, y: 2590, decision: true, etiqueta: "der" },
  REGLA_POR_HISTORIAL: { x: EJE, y: 2590, etiqueta: "izq" },
  REGLA_ES_LINK: { x: LADO, y: 2685, decision: true, etiqueta: "der" },
  REGLA_POR_LINK: { x: EJE, y: 2685, etiqueta: "izq" },
  REGLA_HAY_RULETA: { x: LADO, y: 2780, decision: true, etiqueta: "der" },
  REGLA_RULETA: { x: LADO, y: 2870, etiqueta: "der" },
  CREAR_LEAD: { x: LADO, y: 2975, etiqueta: "der" },
  CREAR_ACTIVIDAD: { x: LADO, y: 3060, etiqueta: "der" },
  PRIORIDAD: { x: LADO, y: 3145, etiqueta: "der" },
  INFOBIP_LLAMADA: { x: LADO, y: 3250, etiqueta: "der" },
  INFOBIP_NUMERO: { x: LADO, y: 3340, etiqueta: "der" },
  INFOBIP_PERSONA: { x: LADO, y: 3430, etiqueta: "der" },
  INFOBIP_CONVERSACION: { x: LADO, y: 3520, etiqueta: "der" },
  INFOBIP_PLANTILLA: { x: LADO, y: 3610, etiqueta: "der" },
  INFOBIP_VINCULAR: { x: LADO, y: 3700, etiqueta: "der" },
  INFOBIP_REPORTERIA: { x: LADO, y: 3790, etiqueta: "der" },
  INFOBIP_ETIQUETAS: { x: LADO, y: 3880, etiqueta: "der" },
  NOTIFICAR_CORREO: { x: EJE, y: 3980, etiqueta: "izq" },
  FINALIZAR: { x: EJE, y: 4070, etiqueta: "izq" },
};

/** Los INFOBIP_* son una sola llamada a InfobipExt: se agrupan en un recuadro. */
const INFOBIP: PasoId[] = [
  "INFOBIP_LLAMADA",
  "INFOBIP_NUMERO",
  "INFOBIP_PERSONA",
  "INFOBIP_CONVERSACION",
  "INFOBIP_PLANTILLA",
  "INFOBIP_VINCULAR",
  "INFOBIP_REPORTERIA",
  "INFOBIP_ETIQUETAS",
];
const CAJA_INFOBIP = { x: LADO - 50, y: POS.INFOBIP_LLAMADA.y - 44, ancho: ANCHO - 10 - (LADO - 50), alto: POS.INFOBIP_ETIQUETAS.y - POS.INFOBIP_LLAMADA.y + 92 };

/** Desglose de Obtener RDV. Empieza debajo de Actualizar lead (x = 120) y deja afuera su línea naranja. */
const CAJA_REGLA = { x: 140, y: POS.OBTENER_RDV.y + 42, ancho: ANCHO - 10 - 140, alto: POS.REGLA_RULETA.y - POS.OBTENER_RDV.y + 6 };

/**
 * Fin de un camino que no es Finalizar: espera del cliente o corrección aplicada. Los de tipo "error"
 * salen por la izquierda de un paso de InfobipExt que detiene el flujo (el lead ya quedó creado) y solo
 * se encienden si ese paso quedó en error; `x` = centro del terminal (por defecto, bajo el nodo).
 */
type Terminal = { de: PasoId; y: number; tipo: "espera" | "fin" | "salida" | "error"; texto: string; x?: number };
const X_ERROR_INFOBIP = 315;
const errorInfobip = (de: PasoId, texto: string): Terminal => ({ de, y: POS[de].y + 36, tipo: "error", texto, x: X_ERROR_INFOBIP });
const TERMINALES: Terminal[] = [
  { de: "CODIGO_CRM_INACTIVO", y: 172, tipo: "espera", texto: "⏸ atorada hasta que esté Activo" },
  { de: "SIN_CONTACTO_VALIDO", y: 451, tipo: "salida", texto: "✗ sale de la cola" },
  { de: "NOTIFICAR_DNI", y: 964, tipo: "espera", texto: "⏸ en espera de corrección" },
  { de: "NOTIFICAR_RUC", y: 1276, tipo: "espera", texto: "⏸ en espera de corrección" },
  errorInfobip("REGLA_VENDEDORES", "✗ se detiene · sin territorio"),
  errorInfobip("REGLA_HAY_RULETA", "✗ se detiene · sin vendedores"),
  errorInfobip("INFOBIP_LLAMADA", "✗ se detiene · sin aviso"),
  errorInfobip("INFOBIP_PERSONA", "✗ se detiene · ✉ al RDV"),
  errorInfobip("INFOBIP_CONVERSACION", "✗ se detiene · sin aviso"),
];

const TONO_TERMINAL = { espera: "ambar", fin: "verde", salida: "rojo", error: "rojo" } as const;
const anchoTerminal = (t: Terminal) => Math.max(150, anchoTexto(t.texto, 11.5) + 28);

type Tono = "base" | "naranja" | "verde" | "ambar" | "rojo";
type Etiqueta = { texto: string; x: number; y: number; ancla?: "start" | "middle" | "end" };
/** La arista solo se recorrió si en cada grupo algún nodo se usó (usada: true) o ninguno (false). */
type Condicion = { nodos: PasoId[]; usada: boolean };
type Arista = {
  id: string;
  de: PasoId;
  /** Destino; null = va a un terminal (espera / fin). */
  a: PasoId | null;
  tono: Tono;
  puntos: [number, number][];
  etiqueta?: Etiqueta;
  si?: Condicion[];
  /** Además, este nodo tiene que haber quedado OK (salidas "sí" de una decisión). */
  siOk?: PasoId;
};

const arriba = (p: PasoId) => POS[p].y - (POS[p].decision ? D : R);
const abajo = (p: PasoId) => POS[p].y + (POS[p].decision ? D : R);

function construirAristas(): Arista[] {
  const out: Arista[] = [];
  const recta = (de: PasoId, a: PasoId, tono: Tono = "base", extra: Partial<Arista> = {}) =>
    out.push({ id: `${de}-${a}`, de, a, tono, puntos: [[POS[de].x, abajo(de)], [POS[a].x, arriba(a)]], ...extra });
  /** Salida "sí" de una decisión lateral: vuelve al eje por la izquierda. */
  const vuelta = (de: PasoId, a: PasoId, texto: string, si: Condicion[]) => {
    const p = POS[de];
    out.push({
      id: `${de}-vuelta`, de, a, tono: "base", si, siOk: de,
      puntos: [[p.x - D, p.y], [EJE + 2, p.y]],
      etiqueta: { texto, x: (p.x - D + EJE) / 2, y: p.y - 8 },
    });
  };
  const terminal = (de: PasoId) => {
    const t = TERMINALES.find((x) => x.de === de)!;
    if (t.tipo === "error") {
      // Sale por la izquierda del nodo y baja al terminal, fuera del recuadro de InfobipExt.
      const p = POS[de];
      const cx = t.x ?? LADO;
      out.push({
        id: `${de}-terminal`, de, a: null, tono: "rojo",
        puntos: [[p.x - R, p.y], [cx, p.y], [cx, t.y - 13]],
        etiqueta: { texto: "falla", x: (p.x - R + cx) / 2 + 20, y: p.y - 8 },
      });
      return;
    }
    out.push({ id: `${de}-terminal`, de, a: null, tono: TONO_TERMINAL[t.tipo], puntos: [[POS[de].x, abajo(de)], [POS[de].x, t.y - 13]] });
  };

  /**
   * Bloque de identidad (DNI o RUC). `desde` = la validación en el eje; `hacia` = el siguiente nodo del
   * eje. `extranjero` (solo DNI) = decisión previa que salta la regla.
   */
  const identidad = (o: {
    desde: PasoId; hacia: PasoId; extranjero?: PasoId; buscar: PasoId; confirmar: PasoId; evaluar: PasoId; decidir: PasoId; notificar: PasoId;
    noPasa: string; pasa: string; base?: Condicion[];
  }) => {
    const base = o.base ?? [];
    const mini = [o.extranjero, o.buscar, o.confirmar, o.evaluar, o.decidir, o.notificar].filter(Boolean) as PasoId[];
    const trasExtranjero: PasoId[] = [o.buscar, o.confirmar, o.evaluar, o.decidir, o.notificar];
    const d = POS[o.desde];
    const primero = mini[0];
    out.push({
      id: `${o.desde}-${primero}`, de: o.desde, a: primero, tono: "base", si: [...base, { nodos: mini, usada: true }],
      puntos: [[d.x + D, d.y], [LADO, d.y], [LADO, arriba(primero)]],
      etiqueta: { texto: o.noPasa, x: (d.x + LADO) / 2 + 14, y: d.y - 8 },
    });
    if (o.extranjero) {
      vuelta(o.extranjero, o.hacia, "sí · se salta la regla", [...base, { nodos: [o.extranjero], usada: true }, { nodos: trasExtranjero, usada: false }]);
      recta(o.extranjero, o.buscar, "base", {
        si: [...base, { nodos: trasExtranjero, usada: true }],
        etiqueta: { texto: "no", x: LADO + 10, y: (abajo(o.extranjero) + arriba(o.buscar)) / 2 + 4, ancla: "start" },
      });
    }
    // La IA solo entra si la regla del 80% dijo que no. Las avisadas antes de la IA no tienen esos eventos: el tramo se enciende con el aviso.
    const conIa: Condicion[] = [...base, { nodos: [o.evaluar, o.decidir, o.notificar], usada: true }];
    recta(o.buscar, o.confirmar, "base", { si: [...base, { nodos: [o.buscar], usada: true }] });
    vuelta(o.confirmar, o.hacia, "sí · usa ese documento", [...base, { nodos: [o.confirmar], usada: true }, { nodos: [o.evaluar, o.decidir, o.notificar], usada: false }]);
    recta(o.confirmar, o.evaluar, "base", {
      si: conIa,
      etiqueta: { texto: "no", x: LADO - 10, y: (abajo(o.confirmar) + arriba(o.evaluar)) / 2 + 4, ancla: "end" },
    });
    recta(o.evaluar, o.decidir, "base", { si: conIa });
    vuelta(o.decidir, o.hacia, "sí · la IA lo identificó", [...base, { nodos: [o.decidir], usada: true }, { nodos: [o.notificar], usada: false }]);
    recta(o.decidir, o.notificar, "base", {
      si: [...base, { nodos: [o.notificar], usada: true }],
      etiqueta: { texto: "no · se avisa al cliente", x: LADO + 10, y: (abajo(o.decidir) + arriba(o.notificar)) / 2 + 4, ancla: "start" },
    });
    terminal(o.notificar);
    recta(o.desde, o.hacia, "base", {
      id: `${o.desde}-${o.hacia}-directo`,
      si: [...base, { nodos: mini, usada: false }],
      // a la izquierda del eje: a la derecha llegan las vueltas del mini-camino
      etiqueta: { texto: o.pasa, x: EJE - 10, y: (abajo(o.desde) + arriba(o.hacia)) / 2, ancla: "end" },
    });
  };

  // Correo y teléfono: siempre siguen; solo dejan la marca true/false que va a Oracle.
  // Código CRM que no es de un programa Activo: queda atorado (si vino con activos, en un clon).
  const va = POS.VALIDAR;
  out.push({
    id: "VALIDAR-CODIGO_CRM_INACTIVO", de: "VALIDAR", a: "CODIGO_CRM_INACTIVO", tono: "rojo",
    si: [{ nodos: ["CODIGO_CRM_INACTIVO"], usada: true }],
    puntos: [[va.x + R, va.y], [LADO - R, va.y]],
    etiqueta: { texto: "inactivo", x: (va.x + R + LADO - R) / 2, y: va.y - 8 },
  });
  terminal("CODIGO_CRM_INACTIVO");
  recta("VALIDAR", "VALIDAR_CORREO");
  const marca = (de: PasoId, a: PasoId, texto: string) =>
    recta(de, a, "base", { etiqueta: { texto, x: EJE + 10, y: (abajo(de) + arriba(a)) / 2 + 4, ancla: "start" } });
  // Corren a la par; se dibuja primero el correo y después el teléfono (la ficha espera el resto en el teléfono).
  marca("VALIDAR_CORREO", "VALIDAR_TELEFONO", "correo_valido = true / false");
  marca("VALIDAR_TELEFONO", "CONTACTO_VALIDO", "telefono_valido = true / false");

  // Ninguno de los dos válido: no hay cómo contactarlo → "Ningún campo válido" y sale de la cola.
  const cv = POS.CONTACTO_VALIDO;
  const sinContacto: Condicion[] = [{ nodos: ["SIN_CONTACTO_VALIDO"], usada: true }];
  out.push({
    id: "CONTACTO_VALIDO-SIN_CONTACTO_VALIDO", de: "CONTACTO_VALIDO", a: "SIN_CONTACTO_VALIDO", tono: "rojo", si: sinContacto,
    puntos: [[cv.x + D, cv.y], [LADO - R, cv.y]],
    etiqueta: { texto: "no · ninguno", x: (cv.x + D + LADO - R) / 2, y: cv.y - 8 },
  });
  terminal("SIN_CONTACTO_VALIDO");
  recta("CONTACTO_VALIDO", "VALIDAR_DNI", "base", {
    si: [{ nodos: ["SIN_CONTACTO_VALIDO"], usada: false }],
    // a la izquierda: a la derecha está el terminal de salida
    etiqueta: { texto: "sí · al menos uno", x: EJE - 10, y: (abajo("CONTACTO_VALIDO") + arriba("VALIDAR_DNI")) / 2 + 4, ancla: "end" },
  });
  identidad({
    desde: "VALIDAR_DNI", hacia: "TIENE_RUC", extranjero: "DNI_EXTRANJERO_ORACLE",
    buscar: "BUSCAR_DNI_POR_NOMBRE", confirmar: "CONFIRMAR_DNI_ORACLE", evaluar: "REVISAR_CON_IA", decidir: "DECIDIR_CON_IA", notificar: "NOTIFICAR_DNI",
    noPasa: "no existe o nombre <80%", pasa: "coincide ≥80%",
  });

  // ¿Tiene RUC? sí → validar por el eje · no → desvío por la izquierda hasta "¿Es corrección?".
  const conRuc: Condicion[] = [{ nodos: ["VALIDAR_RUC"], usada: true }];
  recta("TIENE_RUC", "VALIDAR_RUC", "base", {
    si: conRuc,
    etiqueta: { texto: "sí", x: EJE + 10, y: (abajo("TIENE_RUC") + arriba("VALIDAR_RUC")) / 2 + 4, ancla: "start" },
  });
  const t = POS.TIENE_RUC;
  const yUnion = arriba("ES_CORRECCION") - 20;
  out.push({
    id: "TIENE_RUC-sin-ruc", de: "TIENE_RUC", a: "ES_CORRECCION", tono: "base",
    si: [{ nodos: ["VALIDAR_RUC"], usada: false }],
    puntos: [[t.x - D, t.y], [DESVIO, t.y], [DESVIO, yUnion], [EJE, yUnion], [EJE, arriba("ES_CORRECCION")]],
    etiqueta: { texto: "no", x: (t.x - D + DESVIO) / 2, y: t.y - 8 },
  });
  // Validar RUC solo mira si existe: no existe → avisa al cliente · existe (o no empieza con 20) → sigue.
  const vr = POS.VALIDAR_RUC;
  const rucNoExiste: Condicion[] = [...conRuc, { nodos: ["NOTIFICAR_RUC"], usada: true }];
  out.push({
    id: "VALIDAR_RUC-NOTIFICAR_RUC", de: "VALIDAR_RUC", a: "NOTIFICAR_RUC", tono: "base", si: rucNoExiste,
    puntos: [[vr.x + D, vr.y], [LADO, vr.y], [LADO, arriba("NOTIFICAR_RUC")]],
    etiqueta: { texto: "no existe en SUNAT", x: (vr.x + LADO) / 2 + 20, y: vr.y - 8 },
  });
  terminal("NOTIFICAR_RUC");
  recta("VALIDAR_RUC", "ES_CORRECCION", "base", {
    id: "VALIDAR_RUC-ES_CORRECCION-directo",
    si: [...conRuc, { nodos: ["NOTIFICAR_RUC"], usada: false }],
    etiqueta: { texto: "existe · o no empieza con 20", x: EJE - 10, y: (abajo("VALIDAR_RUC") + arriba("ES_CORRECCION")) / 2, ancla: "end" },
  });

  // ¿Es corrección? sí (el cliente corrigió por el enlace) → desatorar solicitud → sigue · no → sigue.
  const ec = POS.ES_CORRECCION;
  out.push({
    id: "ES_CORRECCION-DESATORAR_ORIGINAL", de: "ES_CORRECCION", a: "DESATORAR_ORIGINAL", tono: "verde",
    si: [{ nodos: ["DESATORAR_ORIGINAL"], usada: true }],
    puntos: [[ec.x + D, ec.y], [LADO, ec.y], [LADO, arriba("DESATORAR_ORIGINAL")]],
    etiqueta: { texto: "sí · corrigió por el enlace", x: (ec.x + LADO) / 2 + 20, y: ec.y - 8 },
  });
  const yJunta = arriba("BUSCAR_CONTACTO") - 40;
  out.push({
    id: "DESATORAR_ORIGINAL-BUSCAR_CONTACTO", de: "DESATORAR_ORIGINAL", a: "BUSCAR_CONTACTO", tono: "verde",
    si: [{ nodos: ["DESATORAR_ORIGINAL"], usada: true }],
    puntos: [[LADO, abajo("DESATORAR_ORIGINAL")], [LADO, yJunta], [EJE, yJunta], [EJE, arriba("BUSCAR_CONTACTO")]],
  });
  recta("ES_CORRECCION", "BUSCAR_CONTACTO", "base", {
    si: [{ nodos: ["DESATORAR_ORIGINAL"], usada: false }],
    etiqueta: { texto: "no", x: EJE + 10, y: (abajo("ES_CORRECCION") + arriba("BUSCAR_CONTACTO")) / 2 - 20, ancla: "start" },
  });

  // Contacto: no existe → crearlo (derecha) · ya existe → actualizarlo (izquierda). En los dos casos
  // solo con el correo y el celular que pasaron la prueba. Vuelven al eje en "¿Existe lead?".
  const bc = POS.BUSCAR_CONTACTO;
  const ac = POS.ACTUALIZAR_CONTACTO;
  const crear: Condicion[] = [{ nodos: ["CREAR_CONTACTO"], usada: true }];
  const actualizar: Condicion[] = [{ nodos: ["CREAR_CONTACTO"], usada: false }];
  const yContacto = arriba("EXISTE_LEAD") - 16;
  const yYaExiste = abajo("BUSCAR_CONTACTO") + 22;
  out.push({
    id: "BUSCAR_CONTACTO-CREAR_CONTACTO", de: "BUSCAR_CONTACTO", a: "CREAR_CONTACTO", tono: "base", si: crear,
    puntos: [[bc.x + D, bc.y], [LADO, bc.y], [LADO, arriba("CREAR_CONTACTO")]],
    etiqueta: { texto: "no existe", x: (bc.x + LADO) / 2 + 14, y: bc.y - 8 },
  });
  out.push({
    id: "BUSCAR_CONTACTO-UNIFICAR_CONTACTOS", de: "BUSCAR_CONTACTO", a: "UNIFICAR_CONTACTOS", tono: "base", si: actualizar,
    // sale por abajo: a la izquierda del rombo está su nombre
    puntos: [[bc.x, abajo("BUSCAR_CONTACTO")], [bc.x, yYaExiste], [ac.x, yYaExiste], [ac.x, arriba("UNIFICAR_CONTACTOS")]],
    etiqueta: { texto: "ya existe", x: (bc.x + ac.x) / 2, y: yYaExiste - 8 },
  });
  recta("UNIFICAR_CONTACTOS", "ACTUALIZAR_CONTACTO", "base", { si: actualizar });
  out.push({
    id: "CREAR_CONTACTO-EXISTE_LEAD", de: "CREAR_CONTACTO", a: "EXISTE_LEAD", tono: "base", si: crear,
    puntos: [[LADO, abajo("CREAR_CONTACTO")], [LADO, yContacto], [EJE, yContacto], [EJE, arriba("EXISTE_LEAD")]],
  });
  out.push({
    id: "ACTUALIZAR_CONTACTO-EXISTE_LEAD", de: "ACTUALIZAR_CONTACTO", a: "EXISTE_LEAD", tono: "base", si: actualizar,
    puntos: [[ac.x, abajo("ACTUALIZAR_CONTACTO")], [ac.x, yContacto], [EJE, yContacto], [EJE, arriba("EXISTE_LEAD")]],
  });

  const ex = POS.EXISTE_LEAD;
  const yRama = abajo("EXISTE_LEAD") + 26;
  out.push({
    id: "EXISTE_LEAD-ACTUALIZAR_LEAD", de: "EXISTE_LEAD", a: "ACTUALIZAR_LEAD", tono: "naranja",
    puntos: [[EJE, abajo("EXISTE_LEAD")], [EJE, yRama], [POS.ACTUALIZAR_LEAD.x, yRama], [POS.ACTUALIZAR_LEAD.x, arriba("ACTUALIZAR_LEAD")]],
    etiqueta: { texto: "sí existe → actualizar", x: (ex.x + POS.ACTUALIZAR_LEAD.x) / 2, y: yRama - 8 },
  });
  out.push({
    id: "EXISTE_LEAD-OBTENER_RDV", de: "EXISTE_LEAD", a: "OBTENER_RDV", tono: "verde",
    puntos: [[EJE, abajo("EXISTE_LEAD")], [EJE, yRama], [LADO, yRama], [LADO, arriba("OBTENER_RDV")]],
    etiqueta: { texto: "no existe → crear", x: (ex.x + LADO) / 2, y: yRama - 8 },
  });
  // Regla de ventas: cada decisión saca su camino alterno por la izquierda y vuelve al eje de la rama.
  const usada = (n: PasoId): Condicion => ({ nodos: [n], usada: true });
  const noUsada = (n: PasoId): Condicion => ({ nodos: [n], usada: false });
  const etiquetaAbajo = (de: PasoId, a: PasoId, texto: string): Etiqueta => ({ texto, x: LADO + 10, y: (abajo(de) + arriba(a)) / 2 + 4, ancla: "start" });
  const aLaIzquierda = (de: PasoId, a: PasoId, texto: string) =>
    out.push({
      id: `${de}-${a}`, de, a, tono: "verde", si: [usada(a)],
      puntos: [[POS[de].x - D, POS[de].y], [POS[a].x + R, POS[a].y]],
      etiqueta: { texto, x: (POS[de].x - D + POS[a].x + R) / 2, y: POS[de].y - 8 },
    });
  const vuelveAlEje = (de: PasoId, a: PasoId) => {
    const y = arriba(a) - 14;
    out.push({ id: `${de}-${a}`, de, a, tono: "verde", si: [usada(de)], puntos: [[POS[de].x, abajo(de)], [POS[de].x, y], [LADO, y], [LADO, arriba(a)]] });
  };
  recta("OBTENER_RDV", "REGLA_VENDEDORES", "verde");
  recta("REGLA_VENDEDORES", "REGLA_HISTORIAL", "verde");
  recta("REGLA_HISTORIAL", "REGLA_ES_CRUZADA", "verde");
  aLaIzquierda("REGLA_ES_CRUZADA", "REGLA_MISMA_CARTERA", "no");
  vuelveAlEje("REGLA_MISMA_CARTERA", "REGLA_GR1");
  recta("REGLA_ES_CRUZADA", "REGLA_ES_CVC", "verde", { si: [usada("REGLA_ES_CVC")], etiqueta: etiquetaAbajo("REGLA_ES_CRUZADA", "REGLA_ES_CVC", "sí") });
  recta("REGLA_ES_CVC", "REGLA_CASTIGADOS", "verde", { si: [usada("REGLA_CASTIGADOS")], etiqueta: etiquetaAbajo("REGLA_ES_CVC", "REGLA_CASTIGADOS", "sí") });
  recta("REGLA_CASTIGADOS", "REGLA_GR1", "verde", { si: [usada("REGLA_CASTIGADOS")] });
  const cvc = POS.REGLA_ES_CVC;
  const yGr1 = arriba("REGLA_GR1") - 14;
  out.push({
    id: "REGLA_ES_CVC-sin-filtro", de: "REGLA_ES_CVC", a: "REGLA_GR1", tono: "verde", si: [usada("REGLA_ES_CVC"), noUsada("REGLA_CASTIGADOS")],
    puntos: [[cvc.x - D, cvc.y], [EJE, cvc.y], [EJE, yGr1], [LADO, yGr1], [LADO, arriba("REGLA_GR1")]],
    etiqueta: { texto: "no · todo el historial", x: (cvc.x - D + EJE) / 2, y: cvc.y - 8 },
  });
  aLaIzquierda("REGLA_GR1", "REGLA_REORDENA", "sí");
  vuelveAlEje("REGLA_REORDENA", "REGLA_DUENO");
  recta("REGLA_GR1", "REGLA_DUENO", "verde", { si: [noUsada("REGLA_REORDENA")], etiqueta: etiquetaAbajo("REGLA_GR1", "REGLA_DUENO", "no") });
  aLaIzquierda("REGLA_DUENO", "REGLA_POR_HISTORIAL", "sí");
  recta("REGLA_DUENO", "REGLA_ES_LINK", "verde", { si: [usada("REGLA_ES_LINK")], etiqueta: etiquetaAbajo("REGLA_DUENO", "REGLA_ES_LINK", "no") });
  aLaIzquierda("REGLA_ES_LINK", "REGLA_POR_LINK", "sí");
  recta("REGLA_ES_LINK", "REGLA_HAY_RULETA", "verde", { si: [usada("REGLA_HAY_RULETA")], etiqueta: etiquetaAbajo("REGLA_ES_LINK", "REGLA_HAY_RULETA", "no") });
  recta("REGLA_HAY_RULETA", "REGLA_RULETA", "verde", { si: [usada("REGLA_RULETA")], etiqueta: etiquetaAbajo("REGLA_HAY_RULETA", "REGLA_RULETA", "sí") });
  recta("REGLA_RULETA", "CREAR_LEAD", "verde", { si: [usada("REGLA_RULETA")] });
  // Baja por fuera (x = 170) para no cruzar el terminal de "sin vendedores".
  const ph = POS.REGLA_POR_HISTORIAL;
  const yCrear = arriba("CREAR_LEAD") - 14;
  const yBaja = abajo("REGLA_POR_HISTORIAL") + 12;
  out.push({
    id: "REGLA_POR_HISTORIAL-CREAR_LEAD", de: "REGLA_POR_HISTORIAL", a: "CREAR_LEAD", tono: "verde", si: [usada("REGLA_POR_HISTORIAL")],
    puntos: [[ph.x, abajo("REGLA_POR_HISTORIAL")], [ph.x, yBaja], [170, yBaja], [170, yCrear], [LADO, yCrear], [LADO, arriba("CREAR_LEAD")]],
  });
  const pl = POS.REGLA_POR_LINK;
  const yBajaLink = abajo("REGLA_POR_LINK") + 12;
  out.push({
    id: "REGLA_POR_LINK-CREAR_LEAD", de: "REGLA_POR_LINK", a: "CREAR_LEAD", tono: "verde", si: [usada("REGLA_POR_LINK")],
    puntos: [[pl.x, abajo("REGLA_POR_LINK")], [pl.x, yBajaLink], [170, yBajaLink], [170, yCrear], [LADO, yCrear], [LADO, arriba("CREAR_LEAD")]],
  });
  const cadena: PasoId[] = ["CREAR_LEAD", "CREAR_ACTIVIDAD", "PRIORIDAD", ...INFOBIP];
  for (let i = 1; i < cadena.length; i++) recta(cadena[i - 1], cadena[i], "verde");
  // Con lead existente también hay venta activa: su LeadNumber y su dueño van a InfobipExt.
  const yInfobip = arriba("INFOBIP_LLAMADA") - 16;
  out.push({
    id: "ACTUALIZAR_LEAD-INFOBIP_LLAMADA", de: "ACTUALIZAR_LEAD", a: "INFOBIP_LLAMADA", tono: "naranja",
    puntos: [[POS.ACTUALIZAR_LEAD.x, abajo("ACTUALIZAR_LEAD")], [POS.ACTUALIZAR_LEAD.x, yInfobip], [LADO, yInfobip], [LADO, arriba("INFOBIP_LLAMADA")]],
  });
  // Pasos de InfobipExt que detienen el flujo; el resto falla sin detenerlo (ver NOTA).
  for (const t of TERMINALES) if (t.tipo === "error") terminal(t.de);

  // Termina Infobip y sigue la notificación de admisión (solo formulario ADMISION) y luego Finalizar.
  const yFin = arriba("NOTIFICAR_CORREO") - 16;
  out.push({
    id: "INFOBIP_ETIQUETAS-NOTIFICAR_CORREO", de: "INFOBIP_ETIQUETAS", a: "NOTIFICAR_CORREO", tono: "verde",
    puntos: [[LADO, abajo("INFOBIP_ETIQUETAS")], [LADO, yFin], [EJE, yFin], [EJE, arriba("NOTIFICAR_CORREO")]],
  });
  recta("NOTIFICAR_CORREO", "FINALIZAR");
  return out;
}

const ARISTAS = construirAristas();

const COLOR_ARISTA: Record<Tono, string> = { base: "#94a3b8", naranja: "#f59e0b", verde: "#10b981", ambar: "#d97706", rojo: "#e11d48" };

type Pinta = { relleno: string; borde: string; icono: string; halo?: string; punteado?: boolean };

const PINTA: Record<EstadoNodo, Pinta> = {
  OK: { relleno: "#10b981", borde: "#059669", icono: "#ffffff" },
  ERROR: { relleno: "#ef4444", borde: "#dc2626", icono: "#ffffff", halo: "#fecaca" },
  ACTUAL: { relleno: "#0ea5e9", borde: "#0284c7", icono: "#ffffff", halo: "#bae6fd" },
  OMITIDO: { relleno: "#ffffff", borde: "#d1d5db", icono: "#d1d5db", punteado: true },
  PENDIENTE: { relleno: "#ffffff", borde: "#c4b5fd", icono: "#8b5cf6" },
  NEUTRO: { relleno: "#8b5cf6", borde: "#7c3aed", icono: "#ffffff" },
};
const PINTA_DECISION_NEUTRO: Pinta = { relleno: "#fb7185", borde: "#f43f5e", icono: "#ffffff" };

const COLOR_INSIGNIA = { rojo: "#dc2626", azul: "#0284c7", gris: "#374151", ambar: "#d97706" };
const COLOR_FICHA = { ...COLOR_INSIGNIA, verde: "#059669" };
const ALTO_FICHA = 18;

const PINTA_TERMINAL = {
  espera: { relleno: "#fef3c7", borde: "#f59e0b", texto: "#92400e" },
  fin: { relleno: "#d1fae5", borde: "#10b981", texto: "#065f46" },
  salida: { relleno: "#ffe4e6", borde: "#e11d48", texto: "#9f1239" },
  error: { relleno: "#ffe4e6", borde: "#e11d48", texto: "#9f1239" },
};

const IC_ID_CARD =
  "M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2";
const IC_DOC_CHECK = "M9 12l2 2 4-4M7 3h7.586a1 1 0 01.707.293l4.414 4.414A1 1 0 0120 8.414V19a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z";
const IC_BASE_DATOS =
  "M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4";
const IC_BUSCAR_LISTA = "M4 6h16M4 12h7m-7 6h5m6.5-1a3.5 3.5 0 100-7 3.5 3.5 0 000 7zm2.5-1l3 3";
const IC_CAMPANA =
  "M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9";

const ICONO: Record<PasoId, string> = {
  VALIDAR: "M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z",
  CODIGO_CRM_INACTIVO: "M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636",
  VALIDAR_CORREO: "M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z",
  VALIDAR_TELEFONO: "M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z",
  CONTACTO_VALIDO: "M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z",
  SIN_CONTACTO_VALIDO: "M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636",
  VALIDAR_DNI: IC_ID_CARD,
  DNI_EXTRANJERO_ORACLE:
    "M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  BUSCAR_DNI_POR_NOMBRE: IC_BUSCAR_LISTA,
  REVISAR_CON_IA: "M11 4l1.8 5.2L18 11l-5.2 1.8L11 18l-1.8-5.2L4 11l5.2-1.8L11 4zM19 3v4m-2-2h4M18 17v4m-2-2h4",
  DECIDIR_CON_IA: "M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z",
  CONFIRMAR_DNI_ORACLE: IC_BASE_DATOS,
  NOTIFICAR_DNI: IC_CAMPANA,
  TIENE_RUC:
    "M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4",
  VALIDAR_RUC: IC_DOC_CHECK,
  NOTIFICAR_RUC: IC_CAMPANA,
  ES_CORRECCION: "M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z",
  DESATORAR_ORIGINAL: "M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z",
  BUSCAR_CONTACTO: "M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z",
  CREAR_CONTACTO: "M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z",
  UNIFICAR_CONTACTOS: "M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4",
  ACTUALIZAR_CONTACTO: "M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z",
  NOTIFICAR_CORREO: "M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z",
  EXISTE_LEAD: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  OBTENER_RDV: "M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z",
  REGLA_VENDEDORES: "M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z",
  REGLA_HISTORIAL: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z",
  REGLA_ES_CRUZADA: "M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4",
  REGLA_MISMA_CARTERA: "M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z",
  REGLA_ES_CVC: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  REGLA_CASTIGADOS: "M3 4h13M3 8h9m-9 4h6m4 0l4-4m0 0l4 4m-4-4v12",
  REGLA_GR1: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  REGLA_REORDENA: "M5 10l7-7m0 0l7 7m-7-7v18",
  REGLA_DUENO: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  REGLA_POR_HISTORIAL: "M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z",
  REGLA_ES_LINK: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  REGLA_POR_LINK: "M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1",
  REGLA_HAY_RULETA: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01",
  REGLA_RULETA: "M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15",
  CREAR_LEAD: "M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z",
  CREAR_ACTIVIDAD: "M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z",
  PRIORIDAD: "M3 21v-4m0 0V5a2 2 0 012-2h6.5l1 1H21l-3 6 3 6h-8.5l-1-1H5a2 2 0 00-2 2z",
  INFOBIP_LLAMADA: "M5 12h14M12 5l7 7-7 7",
  INFOBIP_NUMERO: "M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z",
  INFOBIP_PERSONA: "M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z",
  INFOBIP_CONVERSACION: "M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z",
  INFOBIP_PLANTILLA: "M12 19l9 2-9-18-9 18 9-2zm0 0v-8",
  INFOBIP_VINCULAR: "M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1",
  INFOBIP_REPORTERIA: "M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z",
  INFOBIP_ETIQUETAS: "M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z",
  ACTUALIZAR_LEAD: "M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15",
  FINALIZAR: "M5 13l4 4L19 7",
};

/** Polilínea con esquinas redondeadas. */
function codo(puntos: [number, number][], radio = 12): string {
  let d = `M ${puntos[0][0]} ${puntos[0][1]}`;
  for (let i = 1; i < puntos.length; i++) {
    const [x, y] = puntos[i];
    const sig = puntos[i + 1];
    if (!sig) {
      d += ` L ${x} ${y}`;
      break;
    }
    const [px, py] = puntos[i - 1];
    const r1 = Math.min(radio, Math.hypot(x - px, y - py) / 2);
    const r2 = Math.min(radio, Math.hypot(sig[0] - x, sig[1] - y) / 2);
    const ax = x - Math.sign(x - px) * r1;
    const ay = y - Math.sign(y - py) * r1;
    const bx = x + Math.sign(sig[0] - x) * r2;
    const by = y + Math.sign(sig[1] - y) * r2;
    d += ` L ${ax} ${ay} Q ${x} ${y} ${bx} ${by}`;
  }
  return d;
}

/** Polígono cerrado con esquinas redondeadas (recuadros en L de las etapas horizontales). */
function poligono(puntos: [number, number][], radio = 14): string {
  const n = puntos.length;
  const partes = puntos.map(([x, y], i) => {
    const [px, py] = puntos[(i + n - 1) % n];
    const [sx, sy] = puntos[(i + 1) % n];
    const r1 = Math.min(radio, Math.hypot(x - px, y - py) / 2);
    const r2 = Math.min(radio, Math.hypot(sx - x, sy - y) / 2);
    const ax = x - Math.sign(x - px) * r1;
    const ay = y - Math.sign(y - py) * r1;
    const bx = x + Math.sign(sx - x) * r2;
    const by = y + Math.sign(sy - y) * r2;
    return `${i === 0 ? "M" : "L"} ${ax} ${ay} Q ${x} ${y} ${bx} ${by}`;
  });
  return `${partes.join(" ")} Z`;
}

/** Acorta el último tramo para que la punta de flecha no quede bajo el halo del nodo. */
function acortar(puntos: [number, number][], px = 7): [number, number][] {
  const r = puntos.map((p) => [...p] as [number, number]);
  const [x1, y1] = r[r.length - 2];
  const fin = r[r.length - 1];
  const largo = Math.hypot(fin[0] - x1, fin[1] - y1) || 1;
  fin[0] -= ((fin[0] - x1) / largo) * px;
  fin[1] -= ((fin[1] - y1) / largo) * px;
  return r;
}

function anchoTexto(t: string, px: number): number {
  return t.length * px * 0.6;
}

const USADO: EstadoNodo[] = ["OK", "ERROR", "ACTUAL"];

/** Conectores que entran o salen de un recuadro comprimido y se siguen dibujando (terminan en su borde). */
const PUENTES = new Set(["OBTENER_RDV-REGLA_VENDEDORES", "REGLA_RULETA-CREAR_LEAD", "PRIORIDAD-INFOBIP_LLAMADA", "ACTUALIZAR_LEAD-INFOBIP_LLAMADA", "INFOBIP_ETIQUETAS-NOTIFICAR_CORREO"]);

export default function Canvas({
  nodos,
  seleccion,
  onSeleccion,
  panel,
  entrada,
  todasActivas = false,
  fichas = [],
  transicionMs = 1000,
  fichaSel = null,
  onFicha,
  alSobreFicha,
  detalleFicha,
  columnas = 1,
  panelComo = "lateral",
  recorte,
  comprimible = false,
}: {
  /** Regla de ventas e InfobipExt arrancan comprimidos en un bloque con «Ver más» (solo en el lienzo completo). */
  comprimible?: boolean;
  nodos: Record<PasoId, VistaNodo>;
  seleccion: Seleccion | null;
  onSeleccion: (p: Seleccion | null) => void;
  panel: ReactNode;
  /** Texto del nodo de entrada (p. ej. "Eloqua · 3 en cola"); al hacer clic se selecciona "ENTRADA". */
  entrada: string;
  /** Vista de toda la cola: todos los caminos se usan, se dibujan sólidos. */
  todasActivas?: boolean;
  /** Solicitudes que se mueven por el lienzo (emulación). */
  fichas?: Ficha[];
  /** Duración del deslizamiento de una ficha entre dos nodos. */
  transicionMs?: number;
  /** Ficha elegida (clic): se resalta y su detalle flota a la izquierda, a su altura. */
  fichaSel?: number | null;
  onFicha?: (id: number | null) => void;
  /** Al pasar el mouse por una ficha (para cargar sus últimos pasos en la tarjeta). */
  alSobreFicha?: (id: number) => void;
  detalleFicha?: ReactNode;
  /** En cuántas columnas se reparte el flujo (más columnas = más ancho y menos alto). */
  columnas?: Columnas;
  /** "lateral" = columna fija a la derecha · "popup" = flota junto al paso elegido y solo mientras haya uno. */
  panelComo?: "lateral" | "popup";
  /**
   * Solo una etapa (detalle de la vista por etapas): el mismo lienzo encuadrado en esos pasos, escalado para que
   * quepa entero en la pantalla. Ver `recorteDeEtapa`.
   */
  recorte?: Recorte;
}) {
  const [abiertos, setAbiertos] = useState<Colapso>(SIN_COLAPSO);
  /** Ficha bajo el mouse: muestra su tarjeta (quién es) sin tener que abrirla. */
  const [sobre, setSobre] = useState<number | null>(null);
  const colapso: Colapso = comprimible && !recorte ? { regla: !abiertos.regla, infobip: !abiertos.infobip } : SIN_COLAPSO;
  // Etapa horizontal: disposición propia (coordenadas de pantalla, sin columnas ni cortes).
  const H = recorte?.horizontal ? (DISPOSICION_H[recorte.horizontal] ?? null) : null;
  const { aPantalla, ruta, cortes: cortesVista, x0, tope, ancho: ANCHO_VISTA, alto: ALTO_VISTA } = H
    ? { aPantalla: (x: number, y: number): [number, number] => [x, y], ruta: (p: [number, number][]) => p, cortes: [] as number[], x0: 0, tope: 0, ancho: H.ancho, alto: H.alto }
    : geometria(columnas, recorte, colapso);
  const P: Partial<Record<PasoId, Pos>> = H ? H.pos : POS;
  const ARISTAS_VISTA: Arista[] = H ? H.aristas : ARISTAS;
  const TERMINALES_VISTA: Terminal[] = H ? H.terminales : TERMINALES;
  const franja = { y: tope };
  /** Recuadro comprimido al que pertenece un paso (por su altura), o null si se ve desglosado. */
  const bloqueDe = (p: PasoId): "regla" | "infobip" | null => {
    const y = P[p]?.y;
    if (y === undefined) return null;
    if (colapso.regla && y > CAJA_REGLA.y && y < CAJA_REGLA.y + CAJA_REGLA.alto) return "regla";
    if (colapso.infobip && y > CAJA_INFOBIP.y && y < CAJA_INFOBIP.y + CAJA_INFOBIP.alto) return "infobip";
    return null;
  };
  // Con un recuadro comprimido se ocultan sus pasos y sus conectores internos; solo quedan los que entran o salen.
  const aristaVisible = (a: Arista) => {
    const d = bloqueDe(a.de) !== null;
    const h = a.a !== null && bloqueDe(a.a) !== null;
    if (!d && !h) return true;
    if (d && (a.a === null || h)) return false;
    return PUENTES.has(a.id);
  };
  // Un terminal se alcanzó si su paso quedó OK (en la cola: si hay solicitudes ahí). Uno de error, si
  // su paso quedó en error (en la cola: si hay solicitudes detenidas ahí).
  const terminalActivo = (t: Terminal) =>
    t.tipo === "error" ? nodos[t.de].estado === "ERROR" : todasActivas ? !!nodos[t.de].insignias?.length : nodos[t.de].estado === "OK";

  // Una arista se recorrió si sus nodos no están tenues, el destino ya se alcanzó (un paso opcional
  // omitido cuenta como atravesado) y se cumplen sus condiciones de mini-camino.
  const recorrida = (a: Arista) => {
    if (a.a === null) return terminalActivo(TERMINALES_VISTA.find((t) => t.de === a.de)!);
    if (todasActivas) return true;
    const d = nodos[a.de];
    const b = nodos[a.a];
    if (d.tenue || b.tenue || b.estado === "PENDIENTE") return false;
    if (a.siOk && nodos[a.siOk].estado !== "OK") return false;
    return (a.si ?? []).every((c) => c.nodos.some((n) => USADO.includes(nodos[n].estado)) === c.usada);
  };

  const elegir = (s: Seleccion) => onSeleccion(seleccion === s ? null : s);
  const teclado = (s: Seleccion) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      elegir(s);
    }
  };

  const anchoEntrada = Math.max(180, anchoTexto(entrada, 13) + 48);
  /** Centro del nodo de entrada: arriba en el lienzo vertical; a la izquierda en las etapas horizontales que lo incluyen. */
  const pill: [number, number] = H?.entrada ? [H.entrada.x + anchoEntrada / 2, H.entrada.y] : [EJE, 37];
  const entradaActiva = seleccion === "ENTRADA";

  // Fichas: en la entrada, en fila a la derecha; en un nodo, apiladas del lado opuesto a su etiqueta.
  const ocupacion = new Map<string, number>();
  const cursorH = new Map<string, { x: number; margen: number; fila: number }>();
  const posFichas = fichas.map((f) => {
    const w = Math.max(40, anchoTexto(f.texto, 11) + 14);
    const bloque = f.en === "ENTRADA" ? null : bloqueDe(f.en);
    const clave = bloque ?? f.en;
    const slot = f.oculta ? 0 : (ocupacion.get(clave) ?? 0);
    if (!f.oculta) ocupacion.set(clave, slot + 1);
    if (bloque) {
      // Su paso quedó dentro de un recuadro comprimido: la ficha espera en el bloque.
      const caja = bloque === "regla" ? CAJA_REGLA : CAJA_INFOBIP;
      const [bx, by] = aPantalla(caja.x, caja.y);
      return { f, w, x: bx + 12 + slot * 54, y: by + HUECO - ALTO_FICHA - 6 };
    }
    if (H && f.en === "ENTRADA" && H.entrada) return { f, w, x: H.entrada.x + (slot % 3) * 54, y: H.entrada.y - 17 - ALTO_FICHA - 4 - Math.floor(slot / 3) * (ALTO_FICHA + 3) };
    if (H && (f.en === "ENTRADA" || !H.pos[f.en])) return { f, w, x: -9999, y: -9999 }; // su paso no está en esta etapa
    if (f.en === "ENTRADA") {
      const inicio = EJE + anchoEntrada / 2 + 10;
      const porFila = Math.max(1, Math.floor((ANCHO - 10 - inicio) / 54));
      return { f, w, x: inicio + (slot % porFila) * 54, y: 28 - ALTO_FICHA / 2 + Math.floor(slot / porFila) * (ALTO_FICHA + 3) };
    }
    const pos = P[f.en]!;
    const borde = (pos.decision ? D : R) + 8;
    if (H) {
      // En fila a continuación de las insignias, sobre la flecha de salida; las que no caben siguen debajo de ella.
      const inicio = pos.x + 14 + (nodos[f.en].insignias ?? []).reduce((s, b) => s + Math.max(18, anchoTexto(b.texto, 11) + 12) + 3, 0);
      const c = cursorH.get(f.en) ?? { x: inicio, margen: inicio, fila: 0 };
      if (!f.oculta && c.x > c.margen && c.x + w > pos.x + 175) {
        c.fila += 1;
        c.margen = pos.x + R + 8;
        c.x = c.margen;
      }
      const fila = { f, w, x: c.x, y: c.fila === 0 ? pos.y - R - 8 : pos.y + 6 + (c.fila - 1) * (ALTO_FICHA + 3) };
      if (!f.oculta) c.x += w + 3;
      cursorH.set(f.en, c);
      return fila;
    }
    const [x, y] = aPantalla(pos.etiqueta === "izq" ? pos.x + borde : pos.x - borde - w, pos.y);
    return { f, w, x, y: y - ALTO_FICHA / 2 + slot * (ALTO_FICHA + 3) };
  });

  const sel = posFichas.find((p) => p.f.id === fichaSel);
  const popup = panelComo === "popup";
  // En el detalle de una etapa el panel solo ocupa espacio cuando hay un paso elegido.
  const conPanel = !popup && (!recorte || seleccion !== null);
  /** Un recuadro (regla de ventas, Infobip) en pantalla: un trozo por cada columna que atraviese. */
  const trozos = (c: { x: number; y: number; alto: number }) => {
    const bordes = [c.y, ...cortesVista.filter((k) => k > c.y && k < c.y + c.alto), c.y + c.alto];
    return bordes.slice(0, -1).map((y, i) => {
      const [x, arriba] = aPantalla(c.x, y);
      return { x, y: arriba, alto: aPantalla(c.x, bordes[i + 1] - 0.01)[1] - arriba };
    });
  };
  // Pop-up del paso: a la derecha del nodo, o a su izquierda si el nodo está en el último 40% del ancho.
  const anclaPos = seleccion === null || seleccion === "ENTRADA" ? null : P[seleccion];
  const ancla = seleccion === null ? null : seleccion === "ENTRADA" ? pill : anclaPos ? aPantalla(anclaPos.x, anclaPos.y) : null;
  const anclaDerecha = !!ancla && ancla[0] / ANCHO_VISTA > 0.6;

  return (
    <div className={!conPanel ? "" : `grid gap-3 ${recorte ? "lg:grid-cols-[minmax(0,1fr)_320px]" : "lg:grid-cols-[minmax(0,1fr)_300px]"}`}>
      <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white bg-[radial-gradient(circle,#e5e7eb_1px,transparent_1px)] p-2 [background-size:18px_18px]">
      {/* Mismo ancho que el SVG: los % de los pop-ups coinciden con las coordenadas del dibujo. */}
      <div className="relative mx-auto" style={recorte ? undefined : { maxWidth: ANCHO_VISTA }}>
        {popup && ancla && (
          <div
            className="absolute z-20 w-[340px] max-w-[90%]"
            style={{
              top: `calc(${((ancla[1] - franja.y) / ALTO_VISTA) * 100}% - 24px)`,
              ...(anclaDerecha
                ? { right: `${((ANCHO_VISTA - ancla[0] + 50) / ANCHO_VISTA) * 100}%` }
                : { left: `${((ancla[0] + 50) / ANCHO_VISTA) * 100}%` }),
            }}
          >
            <button
              onClick={() => onSeleccion(null)}
              aria-label="Cerrar"
              className="absolute right-2 top-2 z-10 rounded px-1.5 text-base leading-none text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              ×
            </button>
            <div className="max-h-[70vh] overflow-y-auto rounded-2xl shadow-xl">{panel}</div>
          </div>
        )}
        {sel && detalleFicha && (
          // Flota en el margen izquierdo (libre en pantallas anchas), a la altura de la ficha y siguiéndola.
          <div
            className="absolute left-2 z-10 w-[320px] max-w-[48%] transition-[top] duration-500"
            style={{ top: `calc(${((sel.y + ALTO_FICHA / 2 - franja.y) / ALTO_VISTA) * 100}% - 24px)` }}
          >
            {detalleFicha}
          </div>
        )}
        <svg viewBox={`${x0} ${franja.y} ${ANCHO_VISTA} ${ALTO_VISTA}`} className="block h-auto w-full select-none" style={recorte ? { maxHeight: "calc(100vh - 100px)", maxWidth: ANCHO_VISTA, marginInline: "auto" } : undefined} role="img" aria-label="Lienzo del flujo Eloqua → Oracle">
          <defs>
            {(Object.keys(COLOR_ARISTA) as Tono[]).map((t) => (
              <marker
                key={t}
                id={`eo-flecha-${t}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="9"
                markerHeight="9"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M0 0L10 5L0 10z" fill={COLOR_ARISTA[t]} />
              </marker>
            ))}
          </defs>

          {/* Etapa horizontal: de qué nodo del flujo general viene y a cuál va */}
          {H && H.chips.map((c) => {
            // El texto queda centrado en la cajita, tenga una o dos líneas de detalle.
            const primera = c.y + ALTO_CHIP / 2 - (c.sub.length * 15) / 2 + 4;
            return (
              <g key={c.id}>
                <rect x={c.x} y={c.y} width={c.ancho} height={ALTO_CHIP} rx={12} fill="#faf5ff" stroke="#c4b5fd" strokeWidth={1.5} strokeDasharray="5 3" />
                <text x={c.x + c.ancho / 2} y={primera} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="#6d28d9">
                  {c.titulo}
                </text>
                {c.sub.map((l, i) => (
                  <text key={i} x={c.x + c.ancho / 2} y={primera + (i + 1) * 15} textAnchor="middle" fontSize={11} fill="#6b7280">
                    {l}
                  </text>
                ))}
              </g>
            );
          })}
          {H?.cajas?.map((c, i) => (
            <g key={`caja-${i}`}>
              <path d={poligono(c.puntos)} fill={c.fondo} fillOpacity={0.6} stroke={c.borde} strokeWidth={1.5} strokeDasharray="6 4" />
              <text x={c.tituloEn[0]} y={c.tituloEn[1]} textAnchor="end" fontSize={11.5} fontWeight={700} fill={c.color}>
                {c.titulo}
              </text>
            </g>
          ))}
          {H && H.enlaces.map((e) => {
            // Igual que una arista: se recorrió si no está tenue, el paso de destino se alcanzó y se cumplen sus condiciones.
            const destino = nodos[e.sigue ?? e.nodo];
            const activo = todasActivas || (!nodos[e.nodo].tenue && !destino.tenue && destino.estado !== "PENDIENTE" && (e.si ?? []).every((c) => c.nodos.some((n) => USADO.includes(nodos[n].estado)) === c.usada));
            return (
              <g key={e.id} opacity={activo ? 1 : 0.45}>
                <path
                  d={codo(acortar(e.puntos))}
                  fill="none"
                  stroke={COLOR_ARISTA[e.tono ?? "base"]}
                  strokeWidth={activo ? 2.5 : 1.75}
                  strokeDasharray={activo ? undefined : "6 5"}
                  strokeLinejoin="round"
                  markerEnd={`url(#eo-flecha-${e.tono ?? "base"})`}
                />
                {e.etiqueta && (
                  <text x={e.etiqueta.x} y={e.etiqueta.y} textAnchor={e.etiqueta.ancla ?? "middle"} fontSize={11.5} fontWeight={600} fill="#64748b" stroke="#ffffff" strokeWidth={4} paintOrder="stroke">
                    {e.etiqueta.texto}
                  </text>
                )}
              </g>
            );
          })}

          {/* Entrada (clic: qué llegó) */}
          {(!H || H.entrada) && <>
          <g
            role="button"
            tabIndex={0}
            aria-label={entrada}
            onClick={() => elegir("ENTRADA")}
            onKeyDown={teclado("ENTRADA")}
            className="cursor-pointer outline-none"
          >
            <rect
              x={pill[0] - anchoEntrada / 2}
              y={pill[1] - 17}
              width={anchoEntrada}
              height={34}
              rx={17}
              fill={entradaActiva ? "#ede9fe" : "#ffffff"}
              stroke={entradaActiva ? "#7c3aed" : "#c4b5fd"}
              strokeWidth={entradaActiva ? 2.5 : 1.5}
            />
            <text x={pill[0]} y={pill[1] + 4} textAnchor="middle" fontSize={13} fontWeight={600} fill="#5b21b6">
              {entrada}
            </text>
          </g>
          <path d={codo(acortar(H?.entrada ? [[pill[0] + anchoEntrada / 2, pill[1]], [H.entrada.hasta, pill[1]]] : [[EJE, 54], [EJE, 79]]))} fill="none" stroke={COLOR_ARISTA.base} strokeWidth={2} markerEnd="url(#eo-flecha-base)" />
          </>}

          {/* Recuadros de la regla de ventas y de InfobipExt (un solo cálculo o llamada, desglosados): un trozo por columna */}
          {!H && [
            { clave: "regla" as const, caja: CAJA_REGLA, titulo: "Regla de ventas · interna", fondo: "#f5f3ff", borde: "#c4b5fd", colorTitulo: "#6d28d9" },
            { clave: "infobip" as const, caja: CAJA_INFOBIP, titulo: "InfobipExt · POST /sales/active", fondo: "#f0fdf4", borde: "#86efac", colorTitulo: "#15803d" },
          ].map(({ clave, caja, titulo, fondo, borde, colorTitulo }) => {
            const pasos = (Object.keys(POS) as PasoId[]).filter((p) => POS[p].y > caja.y && POS[p].y < caja.y + caja.alto);
            const comprimido = colapso[clave];
            const alternar = () => setAbiertos((a) => ({ ...a, [clave]: !a[clave] }));
            const botonDe = (x: number, y: number, texto: string) => (
              <g role="button" tabIndex={0} aria-label={texto} onClick={alternar} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); alternar(); } }} className="cursor-pointer outline-none">
                <rect x={x} y={y} width={Math.max(120, anchoTexto(texto, 12) + 24)} height={24} rx={12} fill="#ffffff" stroke={colorTitulo} strokeWidth={1.5} />
                <text x={x + Math.max(120, anchoTexto(texto, 12) + 24) / 2} y={y + 16} textAnchor="middle" fontSize={12} fontWeight={700} fill={colorTitulo}>
                  {texto}
                </text>
              </g>
            );
            return trozos(caja).map((t, i) => (
              <g key={`${titulo}-${i}`}>
                <rect x={t.x} y={t.y} width={caja.ancho} height={t.alto} rx={14} fill={fondo} fillOpacity={0.6} stroke={borde} strokeWidth={1.5} strokeDasharray="6 4" />
                {i === 0 && (
                  <text x={t.x + caja.ancho - 12} y={t.y + 18} textAnchor="end" fontSize={11.5} fontWeight={700} fill={colorTitulo}>
                    {titulo}
                  </text>
                )}
                {i === 0 && comprimible && !recorte && (comprimido ? botonDe(t.x + 12, t.y + 30, `Ver más ▾ · ${pasos.length} pasos`) : botonDe(t.x + 12, t.y + 6, "Ver menos ▴"))}
              </g>
            ));
          })}

          {/* Conectores: primero los no recorridos, encima los recorridos */}
          {ARISTAS_VISTA.filter(aristaVisible)
            .sort((a, b) => Number(recorrida(a)) - Number(recorrida(b)))
            .map((a) => {
              const activa = recorrida(a);
              return (
                <g key={a.id} opacity={activa ? 1 : 0.45}>
                  <path
                    d={codo(a.a === null ? ruta(a.puntos) : acortar(ruta(a.puntos)))}
                    fill="none"
                    stroke={COLOR_ARISTA[a.tono]}
                    strokeWidth={activa ? 2.5 : 1.75}
                    strokeDasharray={activa ? undefined : "6 5"}
                    strokeLinejoin="round"
                    markerEnd={`url(#eo-flecha-${a.tono})`}
                  />
                  {a.etiqueta && (
                    <text
                      x={aPantalla(a.etiqueta.x, a.etiqueta.y)[0]}
                      y={aPantalla(a.etiqueta.x, a.etiqueta.y)[1]}
                      textAnchor={a.etiqueta.ancla ?? "middle"}
                      fontSize={11.5}
                      fontWeight={600}
                      fill={a.tono === "base" ? "#64748b" : COLOR_ARISTA[a.tono]}
                      stroke="#ffffff"
                      strokeWidth={4}
                      paintOrder="stroke"
                    >
                      {a.etiqueta.texto}
                    </text>
                  )}
                </g>
              );
            })}

          {/* Terminales: en espera del cliente / corrección aplicada */}
          {TERMINALES_VISTA.filter((t) => bloqueDe(t.de) === null).map((t) => {
            const activa = terminalActivo(t);
            const c = PINTA_TERMINAL[t.tipo];
            const w = H ? anchoTerminalH(t.texto) : anchoTerminal(t);
            const [cx, cy] = aPantalla(t.x ?? LADO, t.y);
            return (
              <g key={t.de} opacity={activa ? 1 : 0.55}>
                <rect x={cx - w / 2} y={cy - 13} width={w} height={26} rx={13} fill={activa ? c.relleno : "#ffffff"} stroke={c.borde} strokeWidth={1.5} strokeDasharray={activa ? undefined : "4 3"} />
                <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11.5} fontWeight={700} fill={c.texto}>
                  {t.texto}
                </text>
              </g>
            );
          })}

          {/* Nodos */}
          {(Object.keys(P) as PasoId[]).filter((p) => bloqueDe(p) === null).map((paso) => {
            const [px, py] = aPantalla(P[paso]!.x, P[paso]!.y);
            const pos = { ...P[paso]!, x: px, y: py };
            const n = nodos[paso];
            const p = pos.decision && n.estado === "NEUTRO" ? PINTA_DECISION_NEUTRO : PINTA[n.estado];
            const activo = seleccion === paso;
            const izq = pos.etiqueta === "izq";
            const tx = izq ? pos.x - (pos.decision ? D : R) - 16 : pos.x + (pos.decision ? D : R) + 16;
            const forma = (extra: number, props: Record<string, unknown>) =>
              pos.decision ? (
                <rect
                  x={pos.x - 20 - extra}
                  y={pos.y - 20 - extra}
                  width={40 + extra * 2}
                  height={40 + extra * 2}
                  rx={8}
                  transform={`rotate(45 ${pos.x} ${pos.y})`}
                  {...props}
                />
              ) : (
                <circle cx={pos.x} cy={pos.y} r={R + extra} {...props} />
              );
            // Etapa horizontal: líneas de texto del nodo y zona de clic que las incluye.
            const lineasH = H ? lineasNodoH(paso, pos, H, n.etiqueta ?? etiquetaPaso(paso), n.sub) : [];
            const alLado = !!H && pos.etiqueta === "der";
            const anchoLineas = Math.max(0, ...lineasH.map(anchoLineaH));
            const mitadClic = Math.max(R + 6, anchoLineas / 2 + 4);
            const clicIzq = alLado ? pos.x - R - 6 : pos.x - mitadClic;
            const clicDer = alLado ? pos.x + (pos.decision ? D : R) + 14 + anchoLineas + 6 : pos.x + mitadClic;
            const clicArriba = Math.min(pos.y - R - 6, ...lineasH.map((l) => l.y - 14));
            const clicAbajo = Math.max(pos.y + R + 6, ...lineasH.map((l) => l.y + 5));
            // Insignias arriba a la derecha del nodo, una al lado de otra.
            let bx = pos.x + 14;
            return (
              <g
                key={paso}
                role="button"
                tabIndex={0}
                aria-label={n.etiqueta ?? etiquetaPaso(paso)}
                onClick={() => elegir(paso)}
                onKeyDown={teclado(paso)}
                className="cursor-pointer outline-none"
                opacity={n.tenue ? 0.35 : 1}
              >
                {/* zona de clic amplia: nodo + etiqueta */}
                {H ? (
                  <rect x={clicIzq} y={clicArriba} width={clicDer - clicIzq} height={clicAbajo - clicArriba} fill="transparent" />
                ) : (
                  <rect
                    x={izq ? tx - 190 : pos.x - R - 6}
                    y={pos.y - R - 6}
                    width={190 + R * 2 + 18}
                    height={R * 2 + 12}
                    fill="transparent"
                  />
                )}
                {p.halo && forma(5, { fill: p.halo, className: n.estado === "ACTUAL" ? "animate-pulse" : undefined })}
                {activo && forma(9, { fill: "none", stroke: "#7c3aed", strokeWidth: 2.5, strokeDasharray: "4 3" })}
                {forma(0, { fill: p.relleno, stroke: p.borde, strokeWidth: 2, strokeDasharray: p.punteado ? "4 3" : undefined })}
                <g transform={`translate(${pos.x - 11} ${pos.y - 11}) scale(0.92)`}>
                  <path d={ICONO[paso]} fill="none" stroke={p.icono} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                </g>

                {n.insignias?.map((b, i) => {
                  const w = Math.max(18, anchoTexto(b.texto, 11) + 12);
                  const x = bx;
                  bx += w + 3;
                  return (
                    <g key={i}>
                      <rect x={x} y={pos.y - R - 8} width={w} height={18} rx={9} fill={COLOR_INSIGNIA[b.tono]} stroke="#ffffff" strokeWidth={2} />
                      <text x={x + w / 2} y={pos.y - R + 5} textAnchor="middle" fontSize={11} fontWeight={700} fill="#ffffff">
                        {b.texto}
                      </text>
                    </g>
                  );
                })}

                {H ? (
                  // Etapa horizontal: nombre, subtítulo y notas centrados, arriba o abajo del nodo.
                  lineasH.map((l, i) => (
                    <text
                      key={i}
                      x={l.x}
                      y={l.y}
                      textAnchor={l.ancla}
                      fontSize={l.k === "n" ? 13.5 : l.k === "s" ? 11.5 : 11}
                      fontWeight={l.k === "n" ? 600 : undefined}
                      fontStyle={l.k === "o" ? "italic" : undefined}
                      fill={l.k === "n" ? (n.estado === "ERROR" ? "#b91c1c" : "#1f2937") : l.k === "s" ? "#6b7280" : NOTA[paso]?.correo ? "#be123c" : "#94a3b8"}
                    >
                      {l.t}
                    </text>
                  ))
                ) : (
                  <>
                    <text
                      x={tx}
                      y={pos.y - (n.sub ? 2 : -4)}
                      textAnchor={izq ? "end" : "start"}
                      fontSize={13.5}
                      fontWeight={600}
                      fill={n.estado === "ERROR" ? "#b91c1c" : "#1f2937"}
                    >
                      {n.etiqueta ?? etiquetaPaso(paso)}
                    </text>
                    {n.sub && (
                      <text x={tx} y={pos.y + 15} textAnchor={izq ? "end" : "start"} fontSize={11.5} fill="#6b7280">
                        {n.sub}
                      </text>
                    )}
                    {[NOTA[paso]?.texto ?? []].flat().map((linea, i) => (
                      <text
                        key={i}
                        x={tx}
                        y={pos.y + (n.sub ? 31 : 18) + i * 13}
                        textAnchor={izq ? "end" : "start"}
                        fontSize={11}
                        fontStyle="italic"
                        fill={NOTA[paso]?.correo ? "#be123c" : "#94a3b8"}
                      >
                        {linea}
                      </text>
                    ))}
                  </>
                )}
              </g>
            );
          })}

          {/* Fichas de la emulación: se deslizan entre nodos (mismo key → transición CSS) */}
          {posFichas.map(({ f, w, x, y }) => (
            <g
              key={f.id}
              pointerEvents={onFicha && !f.oculta ? "auto" : "none"}
              role={onFicha ? "button" : undefined}
              aria-label={onFicha ? `Ver el detalle de #${f.id}` : undefined}
              onClick={onFicha ? () => onFicha(fichaSel === f.id ? null : f.id) : undefined}
              onMouseEnter={
                f.info
                  ? () => {
                      setSobre(f.id);
                      alSobreFicha?.(f.id);
                    }
                  : undefined
              }
              onMouseLeave={f.info ? () => setSobre((s) => (s === f.id ? null : s)) : undefined}
              className={onFicha ? "cursor-pointer" : undefined}
              style={{
                transform: `translate(${x}px, ${y}px)`,
                opacity: f.oculta ? 0 : 1,
                transition: `transform ${transicionMs}ms linear, opacity 600ms ease-out ${transicionMs}ms`,
              }}
            >
              <rect
                width={w}
                height={ALTO_FICHA}
                rx={ALTO_FICHA / 2}
                fill={COLOR_FICHA[f.tono]}
                stroke={fichaSel === f.id ? "#7c3aed" : "#ffffff"}
                strokeWidth={fichaSel === f.id ? 3 : 2}
              />
              <text x={w / 2} y={13} textAnchor="middle" fontSize={11} fontWeight={700} fill="#ffffff">
                {f.texto}
              </text>
            </g>
          ))}

          {/* Tarjeta de la ficha bajo el mouse (encima de todo, sin atrapar el mouse) */}
          {(() => {
            const p = posFichas.find((x) => x.f.id === sobre && x.f.info && !x.f.oculta);
            if (!p || !p.f.info) return null;
            const { titulo, lineas } = p.f.info;
            const ancho = Math.max(anchoTexto(titulo, 12) + 8, ...lineas.map((l) => anchoTexto(l, 11))) + 24;
            const alto = 30 + lineas.length * 16;
            const x = Math.max(4, Math.min(p.x, ANCHO_VISTA - ancho - 4));
            const abajo = p.y + ALTO_FICHA + 6;
            const y = abajo + alto > ALTO_VISTA ? p.y - alto - 6 : abajo;
            return (
              <g transform={`translate(${x}, ${y})`} pointerEvents="none">
                <rect width={ancho} height={alto} rx={8} fill="#111827" opacity={0.95} />
                <text x={12} y={19} fontSize={12} fontWeight={700} fill="#ffffff">
                  {titulo}
                </text>
                {lineas.map((l, i) => (
                  <text key={i} x={12} y={37 + i * 16} fontSize={11} fill="#d1d5db">
                    {l}
                  </text>
                ))}
              </g>
            );
          })()}
        </svg>
      </div>
      </div>
      {conPanel && <aside className={`lg:sticky lg:top-0 lg:self-start ${recorte ? "lg:max-h-[calc(100vh-100px)] lg:overflow-y-auto" : ""}`}>{panel}</aside>}
    </div>
  );
}
