/**
 * Disposición horizontal de las cinco etapas del lienzo (la vista «Todo» sigue vertical). Es la misma lógica del
 * lienzo general con coordenadas propias: cada arista conserva sus condiciones (`si`) para encenderse igual.
 *
 * Reglas visuales, iguales en todas las etapas (`disposicionH.test.ts` falla si algo se pisa o se cruza):
 * - Mismo ancho lógico (ANCHO_ETAPA): al cambiar de pestaña los nodos no cambian de tamaño.
 * - Cuadrícula regular: los nodos de una fila van a distancias iguales.
 * - El camino principal va en fila, con el nombre arriba del nodo; lo que se desvía baja de su decisión y la salida
 *   sin continuación (espera, error, fin) queda debajo de su nodo, con el nombre al costado.
 * - Las líneas que se juntan entran a la otra con una curva y comparten la punta de flecha: nunca terminan a mitad de
 *   otra línea.
 * - Las etapas largas (Lead, Infobip) van en serpentina: la fila 1 de izquierda a derecha, baja, y la fila 2 de
 *   derecha a izquierda. Así no hay líneas largas de retorno.
 * - Cajitas «viene de» / «va a» en los bordes: de qué nodo del flujo general entra la etapa y a cuál sale.
 */
import type { EtapaId, PasoId } from "@/lib/eloqua-oracle";

export const R = 24; // radio de los nodos
export const D = 28; // media diagonal de los rombos
export const ALTO_CHIP = 66; // cajitas «viene de» / «va a»
export const ANCHO_ETAPA = 1600;

type Punto = [number, number];

export type TonoH = "base" | "naranja" | "verde" | "ambar" | "rojo";
export type CondicionH = { nodos: PasoId[]; usada: boolean };
export type PosH = { x: number; y: number; decision?: boolean; etiqueta: "abajo" | "arriba" | "der" };
export type EtiquetaH = { texto: string; x: number; y: number; ancla?: "start" | "middle" | "end" };
export type AristaH = {
  id: string;
  de: PasoId;
  /** null = va a un terminal. */
  a: PasoId | null;
  tono: TonoH;
  puntos: Punto[];
  etiqueta?: EtiquetaH;
  si?: CondicionH[];
  siOk?: PasoId;
};
export type TerminalH = { de: PasoId; y: number; x: number; tipo: "espera" | "fin" | "salida" | "error"; texto: string };
/** Cajita que dice de qué nodo del flujo general viene la etapa o a cuál va. */
export type ChipH = { id: string; x: number; y: number; ancho: number; titulo: string; sub: string[] };
/** Flecha entre un nodo de la etapa y una cajita; se enciende cuando ese camino se recorrió. */
export type EnlaceH = {
  id: string;
  nodo: PasoId;
  lado: "viene" | "va";
  /** Solo «va»: el paso de la otra etapa al que sale. El enlace se enciende como cualquier arista: si ese paso se alcanzó. */
  sigue?: PasoId;
  puntos: Punto[];
  etiqueta?: EtiquetaH;
  si?: CondicionH[];
  tono?: TonoH;
};
/** Recuadro que agrupa varios pasos (regla de ventas, InfobipExt). Un polígono: en serpentina tiene forma de L. */
export type CajaH = { puntos: Punto[]; titulo: string; tituloEn: Punto; fondo: string; borde: string; color: string };

export type DisposicionH = {
  ancho: number;
  alto: number;
  pos: Partial<Record<PasoId, PosH>>;
  aristas: AristaH[];
  terminales: TerminalH[];
  chips: ChipH[];
  enlaces: EnlaceH[];
  /** Nodo «Eloqua · cola» (solo la etapa Entrada): borde izquierdo, y, y x donde termina su flecha. */
  entrada?: { x: number; y: number; hasta: number };
  cajas?: CajaH[];
  /** Si se indica, las notas se parten en dos líneas cuando pasan de ese largo. */
  notasMax?: number;
  /** Desde qué largo el nombre se parte en dos líneas (16 si no se indica). */
  nombresMax?: number;
};

/* ── Textos de los nodos ─────────────────────────────────────────────────── */

/** Nota fija bajo el nombre del nodo: qué pasa si falla (InfobipExt) o una regla clave del paso. */
export const NOTA: Partial<Record<PasoId, { texto: string | string[]; correo?: boolean }>> = {
  ACTUALIZAR_CONTACTO: { texto: ["🔒 DNI/nombre validados no se editan", "falta un campo → de Oracle (sin «no deseo»)"] },
  CREAR_CONTACTO: { texto: "🔒 marca DNI/nombre como validados" },
  UNIFICAR_CONTACTOS: { texto: ["2+ con el DNI → al del lead más reciente", "el que queda vacío se elimina"] },
  CONFIRMAR_DNI_ORACLE: { texto: ["y DNI parecido", "al escrito"] },
  REGLA_VENDEDORES: { texto: "programa sin territorio: se detiene" },
  REGLA_HISTORIAL: { texto: "último año · si Oracle falla, no va a ruleta" },
  REGLA_ES_CRUZADA: { texto: "¿su Cartera + JP está en CarteraPlusJP?" },
  REGLA_CASTIGADOS: { texto: "ordena por la tabla de prioridad" },
  REGLA_DUENO: { texto: "primer lead con dueño en el territorio" },
  REGLA_ES_LINK: { texto: "comercial: el link apunta a un asesor" },
  REGLA_HAY_RULETA: { texto: "disponibles con ruleta activa" },
  REGLA_RULETA: { texto: "mayor esfuerzo · empate al azar" },
  INFOBIP_LLAMADA: { texto: ["sin respuesta, 401, 422 o 500", "500/timeout: ¿conversación ya creada?"] },
  INFOBIP_NUMERO: { texto: ["sin cartera: número genérico, sin avisar", "RDV sin agente: queda sin asignar"] },
  INFOBIP_PERSONA: { texto: ["✉ 3 de 4 casos: correo al RDV (cc CRM)", "solo si el RDV tiene correo en rdv_ext"], correo: true },
  INFOBIP_CONVERSACION: { texto: "Infobip no la crea o no la encuentra" },
  INFOBIP_PLANTILLA: { texto: "si falla: sigue sin avisar" },
  INFOBIP_VINCULAR: { texto: "si falla: sigue sin avisar" },
  INFOBIP_REPORTERIA: { texto: "si falla: sigue; lo completa el sincronizador" },
  INFOBIP_ETIQUETAS: { texto: "si falla: sigue sin avisar" },
};

/** Parte un texto largo en dos líneas por el espacio más cercano al medio. */
export function partirNombre(t: string, max = 16): string[] {
  if (t.length <= max) return [t];
  let mejor = -1;
  for (let i = 0; i < t.length; i++) if (t[i] === " " && (mejor < 0 || Math.abs(i - t.length / 2) < Math.abs(mejor - t.length / 2))) mejor = i;
  return mejor < 0 ? [t] : [t.slice(0, mejor).replace(/s*·$/, ""), t.slice(mejor + 1)];
}

/** n = nombre · s = subtítulo dinámico · o = nota fija */
export type LineaH = { t: string; k: "n" | "s" | "o"; x: number; y: number; ancla: "start" | "middle" };
const ALTURA_LINEA = { n: 15, s: 14, o: 13 } as const;
const PX_POR_LETRA = { n: 13.5 * 0.56, s: 11.5 * 0.55, o: 11 * 0.5 } as const;

/** Ancho aproximado de una línea de texto del nodo. */
export const anchoLineaH = (l: Pick<LineaH, "t" | "k">) => l.t.length * PX_POR_LETRA[l.k];

/** Ancho de una pastilla de fin de camino (espera, error, fin). */
export const anchoTerminalH = (texto: string) => Math.max(120, texto.length * 6.1 + 26);

/** Las líneas de texto de un nodo con su posición: arriba y abajo van centradas; al costado, alineadas a la izquierda. */
export function lineasNodoH(
  paso: PasoId,
  pos: Pick<PosH, "x" | "y" | "decision"> & { etiqueta: string },
  d: Pick<DisposicionH, "notasMax" | "nombresMax">,
  nombre: string,
  sub?: string,
): LineaH[] {
  const r = pos.decision ? D : R;
  const crudas = [
    ...partirNombre(nombre, d.nombresMax ?? 16).map((t) => ({ t, k: "n" as const })),
    ...(sub ? [{ t: sub, k: "s" as const }] : []),
    ...[NOTA[paso]?.texto ?? []].flat().flatMap((t) => (d.notasMax ? partirNombre(t, d.notasMax) : [t])).map((t) => ({ t, k: "o" as const })),
  ];
  const resto = crudas.reduce((s, l, i) => (i === 0 ? 0 : s + ALTURA_LINEA[l.k]), 0);
  const alLado = pos.etiqueta === "der";
  const x = alLado ? pos.x + r + 14 : pos.x;
  let y = alLado ? Math.max(pos.y + 4 - resto / 2, pos.y + 1) : pos.etiqueta === "arriba" ? pos.y - r - 12 - resto : pos.y + r + 18;
  return crudas.map((l, i) => {
    if (i > 0) y += ALTURA_LINEA[l.k];
    return { ...l, x, y, ancla: alLado ? "start" : "middle" };
  });
}

/* ── Piezas comunes ──────────────────────────────────────────────────────── */

const abajo = (p: PosH) => p.y + (p.decision ? D : R);
const arriba = (p: PosH) => p.y - (p.decision ? D : R);
const izq = (p: PosH) => p.x - (p.decision ? D : R);
const der = (p: PosH) => p.x + (p.decision ? D : R);

const usada = (...nodos: PasoId[]): CondicionH[] => [{ nodos, usada: true }];
const noUsada = (...nodos: PasoId[]): CondicionH[] => [{ nodos, usada: false }];

const X_VIENE = 10; // cajita «viene de», a la izquierda
const X_VA = 1430; // cajita «va a», a la derecha
const ANCHO_CHIP = 160;
const CAIDA_TERMINAL = 40; // largo de la flecha entre un nodo y su pastilla de abajo

const chipY = (y: number) => y - ALTO_CHIP / 2;
/** Centro de la pastilla que queda debajo de un nodo que está en la fila `y`. */
const yTerminal = (y: number) => y + R + CAIDA_TERMINAL + 13;
const X_FIN_VIENE = X_VIENE + ANCHO_CHIP;

const viene = (y: number, titulo: string, sub: string[]): ChipH => ({ id: "viene", x: X_VIENE, y: chipY(y), ancho: ANCHO_CHIP, titulo: `← viene de · ${titulo}`, sub });
const va = (y: number, titulo: string, sub: string[], x = X_VA): ChipH => ({ id: "va", x, y: chipY(y), ancho: ANCHO_CHIP, titulo: `va a → ${titulo}`, sub });

/** Las flechas de una etapa, todas con las mismas medidas. */
function trazos(pos: Partial<Record<PasoId, PosH>>) {
  const p = (id: PasoId) => pos[id]!;
  const aristas: AristaH[] = [];
  return {
    p,
    aristas,
    /** Flecha horizontal entre dos nodos de la misma fila (hacia donde esté el destino), con su texto encima. */
    fila(de: PasoId, a: PasoId, tono: TonoH, texto?: string, si?: CondicionH[]) {
      const A = p(de);
      const B = p(a);
      const desde = B.x > A.x ? der(A) : izq(A);
      const hasta = B.x > A.x ? izq(B) : der(B);
      aristas.push({ id: `${de}-${a}`, de, a, tono, si, puntos: [[desde, A.y], [hasta, B.y]], etiqueta: texto ? { texto, x: (desde + hasta) / 2, y: A.y - 8 } : undefined });
    },
    /** Flecha vertical de un nodo al que tiene debajo, con su texto al lado. */
    baja(de: PasoId, a: PasoId, tono: TonoH, texto: string, si?: CondicionH[], yTexto?: number) {
      const A = p(de);
      const B = p(a);
      aristas.push({ id: `${de}-${a}`, de, a, tono, si, puntos: [[A.x, abajo(A)], [B.x, arriba(B)]], etiqueta: { texto, x: A.x + 8, y: yTexto ?? (abajo(A) + arriba(B)) / 2 + 4, ancla: "start" } });
    },
    /** Cualquier otro recorrido. */
    camino(id: string, de: PasoId, a: PasoId, tono: TonoH, puntos: Punto[], si?: CondicionH[], etiqueta?: EtiquetaH, siOk?: PasoId) {
      aristas.push({ id, de, a, tono, puntos, si, etiqueta, siOk });
    },
    /** De un nodo a la pastilla que tiene debajo. */
    termina(de: PasoId, tono: TonoH, yT: number, texto?: string) {
      const n = p(de);
      aristas.push({ id: `${de}-terminal`, de, a: null, tono, puntos: [[n.x, abajo(n)], [n.x, yT - 13]], etiqueta: texto ? { texto, x: n.x + 8, y: (abajo(n) + yT - 13) / 2 + 4, ancla: "start" } : undefined });
    },
  };
}

/* ── 1. Entrada ──────────────────────────────────────────────────────────── */

function entrada(): DisposicionH {
  const Y1 = 100; // camino principal
  const Y2 = 250; // los que se desvían
  const YT = yTerminal(Y2);
  const pos: Partial<Record<PasoId, PosH>> = {
    VALIDAR: { x: 330, y: Y1, etiqueta: "arriba" },
    VALIDAR_CORREO: { x: 620, y: Y1, etiqueta: "arriba" },
    VALIDAR_TELEFONO: { x: 910, y: Y1, etiqueta: "arriba" },
    CONTACTO_VALIDO: { x: 1200, y: Y1, decision: true, etiqueta: "arriba" },
    CODIGO_CRM_INACTIVO: { x: 330, y: Y2, etiqueta: "der" },
    SIN_CONTACTO_VALIDO: { x: 1200, y: Y2, etiqueta: "der" },
  };
  const f = trazos(pos);
  f.baja("VALIDAR", "CODIGO_CRM_INACTIVO", "rojo", "inactivo", usada("CODIGO_CRM_INACTIVO"));
  f.termina("CODIGO_CRM_INACTIVO", "ambar", YT);
  // Correo y teléfono corren a la par; se dibujan en ese orden.
  f.fila("VALIDAR", "VALIDAR_CORREO", "base");
  f.fila("VALIDAR_CORREO", "VALIDAR_TELEFONO", "base", "correo_valido = true / false");
  f.fila("VALIDAR_TELEFONO", "CONTACTO_VALIDO", "base", "telefono_valido = true / false");
  f.baja("CONTACTO_VALIDO", "SIN_CONTACTO_VALIDO", "rojo", "no · ninguno", usada("SIN_CONTACTO_VALIDO"));
  f.termina("SIN_CONTACTO_VALIDO", "rojo", YT);
  const cv = f.p("CONTACTO_VALIDO");
  return {
    ancho: ANCHO_ETAPA,
    alto: 360,
    pos,
    aristas: f.aristas,
    nombresMax: 28,
    terminales: [
      { de: "CODIGO_CRM_INACTIVO", x: pos.CODIGO_CRM_INACTIVO!.x, y: YT, tipo: "espera", texto: "⏸ atorada hasta que esté Activo" },
      { de: "SIN_CONTACTO_VALIDO", x: pos.SIN_CONTACTO_VALIDO!.x, y: YT, tipo: "salida", texto: "✗ sale de la cola" },
    ],
    chips: [va(Y1, "2 Identidad", ["Validar DNI"])],
    enlaces: [
      {
        id: "CONTACTO_VALIDO-va", nodo: "CONTACTO_VALIDO", lado: "va", sigue: "VALIDAR_DNI", si: noUsada("SIN_CONTACTO_VALIDO"),
        puntos: [[der(cv), Y1], [X_VA - 2, Y1]],
        etiqueta: { texto: "sí · al menos uno", x: (der(cv) + X_VA) / 2, y: Y1 - 8 },
      },
    ],
    entrada: { x: X_VIENE, y: Y1, hasta: izq(f.p("VALIDAR")) },
  };
}

/* ── 2. Identidad ────────────────────────────────────────────────────────── */

/** Camino principal arriba; los dos desvíos (DNI que no pasa y RUC) cuelgan de él y vuelven a subir. */
function identidad(): DisposicionH {
  const Y1 = 90; // camino principal
  const Y2 = 270; // desvíos
  const YT = yTerminal(Y2);
  const YM = (Y1 + Y2) / 2 + 4; // altura de los textos de las líneas verticales
  const pos: Partial<Record<PasoId, PosH>> = {
    VALIDAR_DNI: { x: 235, y: Y1, decision: true, etiqueta: "arriba" },
    TIENE_RUC: { x: 958, y: Y1, decision: true, etiqueta: "arriba" },
    ES_CORRECCION: { x: 1360, y: Y1, decision: true, etiqueta: "arriba" },
    DNI_EXTRANJERO_ORACLE: { x: 336, y: Y2, decision: true, etiqueta: "abajo" },
    BUSCAR_DNI_POR_NOMBRE: { x: 432, y: Y2, etiqueta: "abajo" },
    CONFIRMAR_DNI_ORACLE: { x: 528, y: Y2, decision: true, etiqueta: "abajo" },
    REVISAR_CON_IA: { x: 624, y: Y2, etiqueta: "abajo" },
    DECIDIR_CON_IA: { x: 720, y: Y2, decision: true, etiqueta: "abajo" },
    NOTIFICAR_DNI: { x: 816, y: Y2, etiqueta: "der" },
    VALIDAR_RUC: { x: 1025, y: Y2, decision: true, etiqueta: "abajo" },
    NOTIFICAR_RUC: { x: 1140, y: Y2, etiqueta: "der" },
    DESATORAR_ORIGINAL: { x: 1360, y: Y2, etiqueta: "abajo" },
  };
  const f = trazos(pos);
  const dni = f.p("VALIDAR_DNI");
  const ruc = f.p("TIENE_RUC");
  const ec = f.p("ES_CORRECCION");
  const ext = f.p("DNI_EXTRANJERO_ORACLE");
  const con = f.p("CONFIRMAR_DNI_ORACLE");
  const dec = f.p("DECIDIR_CON_IA");
  const vr = f.p("VALIDAR_RUC");
  const des = f.p("DESATORAR_ORIGINAL");
  const miniDni: PasoId[] = ["DNI_EXTRANJERO_ORACLE", "BUSCAR_DNI_POR_NOMBRE", "CONFIRMAR_DNI_ORACLE", "REVISAR_CON_IA", "DECIDIR_CON_IA", "NOTIFICAR_DNI"];
  const trasExtranjero: PasoId[] = ["BUSCAR_DNI_POR_NOMBRE", "CONFIRMAR_DNI_ORACLE", "REVISAR_CON_IA", "DECIDIR_CON_IA", "NOTIFICAR_DNI"];
  const conRuc = usada("VALIDAR_RUC");
  const X_DESVIO = 290;

  // DNI: coincide → sigue derecho · no pasa → baja al desvío, del que vuelve a subir con un «sí»
  f.camino("VALIDAR_DNI-TIENE_RUC-directo", "VALIDAR_DNI", "TIENE_RUC", "base", [[der(dni), Y1], [izq(ruc), Y1]], noUsada(...miniDni), { texto: "coincide ≥80%", x: der(dni) + 14, y: Y1 - 8, ancla: "start" });
  f.camino("VALIDAR_DNI-DNI_EXTRANJERO_ORACLE", "VALIDAR_DNI", "DNI_EXTRANJERO_ORACLE", "base", [[der(dni), Y1], [X_DESVIO, Y1], [X_DESVIO, Y2], [izq(ext), Y2]], usada(...miniDni), { texto: "no existe o nombre <80%", x: X_DESVIO - 8, y: YM, ancla: "end" });
  f.fila("DNI_EXTRANJERO_ORACLE", "BUSCAR_DNI_POR_NOMBRE", "base", "no", usada(...trasExtranjero));
  f.camino(
    "DNI_EXTRANJERO_ORACLE-vuelta", "DNI_EXTRANJERO_ORACLE", "TIENE_RUC", "base", [[ext.x, arriba(ext)], [ext.x, Y1], [izq(ruc), Y1]],
    [...usada("DNI_EXTRANJERO_ORACLE"), ...noUsada(...trasExtranjero)], { texto: "sí · salta la regla", x: ext.x + 8, y: YM, ancla: "start" }, "DNI_EXTRANJERO_ORACLE",
  );
  // La IA solo entra si la regla del 80% dijo que no. Las que se avisaron antes del 30/12/2026 no tienen eventos de la IA:
  // el tramo se enciende igual con el aviso.
  const conIa: CondicionH[] = [{ nodos: ["REVISAR_CON_IA", "DECIDIR_CON_IA", "NOTIFICAR_DNI"], usada: true }];
  f.fila("BUSCAR_DNI_POR_NOMBRE", "CONFIRMAR_DNI_ORACLE", "base", undefined, usada("BUSCAR_DNI_POR_NOMBRE"));
  f.camino(
    "CONFIRMAR_DNI_ORACLE-vuelta", "CONFIRMAR_DNI_ORACLE", "TIENE_RUC", "base", [[con.x, arriba(con)], [con.x, Y1], [izq(ruc), Y1]],
    [...usada("CONFIRMAR_DNI_ORACLE"), ...noUsada("REVISAR_CON_IA", "DECIDIR_CON_IA", "NOTIFICAR_DNI")], { texto: "sí · usa ese documento", x: con.x + 8, y: YM, ancla: "start" }, "CONFIRMAR_DNI_ORACLE",
  );
  f.fila("CONFIRMAR_DNI_ORACLE", "REVISAR_CON_IA", "base", "no", conIa);
  f.fila("REVISAR_CON_IA", "DECIDIR_CON_IA", "base", undefined, conIa);
  f.camino(
    "DECIDIR_CON_IA-vuelta", "DECIDIR_CON_IA", "TIENE_RUC", "base", [[dec.x, arriba(dec)], [dec.x, Y1], [izq(ruc), Y1]],
    [...usada("DECIDIR_CON_IA"), ...noUsada("NOTIFICAR_DNI")], { texto: "sí · la IA lo identificó", x: dec.x + 8, y: YM, ancla: "start" }, "DECIDIR_CON_IA",
  );
  f.fila("DECIDIR_CON_IA", "NOTIFICAR_DNI", "base", "no", usada("NOTIFICAR_DNI"));
  f.termina("NOTIFICAR_DNI", "ambar", YT);

  // RUC: sin RUC → sigue derecho · con RUC → baja a validarlo; si existe vuelve a subir
  f.camino("TIENE_RUC-sin-ruc", "TIENE_RUC", "ES_CORRECCION", "base", [[der(ruc), Y1], [izq(ec), Y1]], noUsada("VALIDAR_RUC"), { texto: "no", x: (der(ruc) + vr.x) / 2, y: Y1 - 8 });
  f.camino("TIENE_RUC-VALIDAR_RUC", "TIENE_RUC", "VALIDAR_RUC", "base", [[ruc.x, abajo(ruc)], [ruc.x, Y2], [izq(vr), Y2]], conRuc, { texto: "sí", x: ruc.x - 8, y: YM, ancla: "end" });
  f.camino(
    "VALIDAR_RUC-ES_CORRECCION-directo", "VALIDAR_RUC", "ES_CORRECCION", "base", [[vr.x, arriba(vr)], [vr.x, Y1], [izq(ec), Y1]],
    [...conRuc, ...noUsada("NOTIFICAR_RUC")], { texto: "existe · o no empieza con 20", x: vr.x + 8, y: YM, ancla: "start" },
  );
  f.fila("VALIDAR_RUC", "NOTIFICAR_RUC", "base", "no existe", [...conRuc, ...usada("NOTIFICAR_RUC")]);
  f.termina("NOTIFICAR_RUC", "ambar", YT);

  // ¿Es corrección?: sí → desatorar solicitud (el cliente corrigió por el enlace) y sigue · no → sigue a Contacto
  f.camino("ES_CORRECCION-DESATORAR_ORIGINAL", "ES_CORRECCION", "DESATORAR_ORIGINAL", "verde", [[ec.x, abajo(ec)], [ec.x, arriba(des)]], usada("DESATORAR_ORIGINAL"), { texto: "sí · corrigió", x: ec.x - 8, y: YM, ancla: "end" });

  return {
    ancho: ANCHO_ETAPA,
    alto: 385,
    pos,
    aristas: f.aristas,
    terminales: [
      { de: "NOTIFICAR_DNI", x: pos.NOTIFICAR_DNI!.x, y: YT, tipo: "espera", texto: "⏸ en espera" },
      { de: "NOTIFICAR_RUC", x: pos.NOTIFICAR_RUC!.x, y: YT, tipo: "espera", texto: "⏸ en espera" },
    ],
    chips: [viene(Y1, "1 Entrada", ["¿Correo o teléfono", "válido? · sí"]), va(Y1, "3 Contacto", ["Buscar contacto por DNI"])],
    enlaces: [
      { id: "viene-VALIDAR_DNI", nodo: "VALIDAR_DNI", lado: "viene", puntos: [[X_FIN_VIENE, Y1], [izq(dni), Y1]] },
      // Corregida por el cliente: la misma solicitud sigue a Contacto.
      { id: "DESATORAR_ORIGINAL-va", nodo: "DESATORAR_ORIGINAL", lado: "va", sigue: "BUSCAR_CONTACTO", tono: "verde", si: usada("DESATORAR_ORIGINAL"), puntos: [[der(des), Y2], [X_VA + ANCHO_CHIP / 2, Y2], [X_VA + ANCHO_CHIP / 2, chipY(Y1) + ALTO_CHIP + 2]] },
      { id: "ES_CORRECCION-va", nodo: "ES_CORRECCION", lado: "va", sigue: "BUSCAR_CONTACTO", si: noUsada("DESATORAR_ORIGINAL"), puntos: [[der(ec), Y1], [X_VA - 2, Y1]], etiqueta: { texto: "no", x: (der(ec) + X_VA) / 2, y: Y1 - 8 } },
    ],
  };
}

/* ── 3. Contacto ─────────────────────────────────────────────────────────── */

/** Dos carriles simétricos que salen de Buscar contacto y se juntan antes de salir a Lead. */
function contacto(): DisposicionH {
  const Y = 190; // Buscar contacto y las dos cajitas
  const YC = 100; // no existe → crear
  const YA = 280; // ya existe → unificar y actualizar
  const pos: Partial<Record<PasoId, PosH>> = {
    BUSCAR_CONTACTO: { x: 260, y: Y, decision: true, etiqueta: "arriba" },
    CREAR_CONTACTO: { x: 800, y: YC, etiqueta: "arriba" },
    UNIFICAR_CONTACTOS: { x: 620, y: YA, etiqueta: "arriba" },
    ACTUALIZAR_CONTACTO: { x: 980, y: YA, etiqueta: "arriba" },
  };
  const f = trazos(pos);
  const bc = f.p("BUSCAR_CONTACTO");
  const cr = f.p("CREAR_CONTACTO");
  const un = f.p("UNIFICAR_CONTACTOS");
  const ac = f.p("ACTUALIZAR_CONTACTO");
  const crear = usada("CREAR_CONTACTO");
  const actualizar = noUsada("CREAR_CONTACTO");
  const X_DESVIO = 380;
  const X_UNION = 1320;

  f.camino("BUSCAR_CONTACTO-CREAR_CONTACTO", "BUSCAR_CONTACTO", "CREAR_CONTACTO", "base", [[der(bc), Y], [X_DESVIO, Y], [X_DESVIO, YC], [izq(cr), YC]], crear, { texto: "no existe", x: X_DESVIO + 12, y: YC - 8, ancla: "start" });
  f.camino("BUSCAR_CONTACTO-UNIFICAR_CONTACTOS", "BUSCAR_CONTACTO", "UNIFICAR_CONTACTOS", "base", [[der(bc), Y], [X_DESVIO, Y], [X_DESVIO, YA], [izq(un), YA]], actualizar, { texto: "ya existe", x: X_DESVIO + 12, y: YA - 8, ancla: "start" });
  f.fila("UNIFICAR_CONTACTOS", "ACTUALIZAR_CONTACTO", "base", undefined, actualizar);

  return {
    ancho: ANCHO_ETAPA,
    alto: 330,
    pos,
    aristas: f.aristas,
    nombresMax: 24,
    terminales: [],
    chips: [viene(Y, "2 Identidad", ["¿Es corrección? · no"]), va(Y, "4 Lead", ["¿Existe lead?"])],
    enlaces: [
      { id: "viene-BUSCAR_CONTACTO", nodo: "BUSCAR_CONTACTO", lado: "viene", puntos: [[X_FIN_VIENE, Y], [izq(bc), Y]] },
      { id: "CREAR_CONTACTO-va", nodo: "CREAR_CONTACTO", lado: "va", sigue: "EXISTE_LEAD", si: crear, puntos: [[der(cr), YC], [X_UNION, YC], [X_UNION, Y], [X_VA - 2, Y]] },
      { id: "ACTUALIZAR_CONTACTO-va", nodo: "ACTUALIZAR_CONTACTO", lado: "va", sigue: "EXISTE_LEAD", si: actualizar, puntos: [[der(ac), YA], [X_UNION, YA], [X_UNION, Y], [X_VA - 2, Y]] },
    ],
  };
}

/* ── 4. Lead y regla de ventas ───────────────────────────────────────────── */

const REGLA = { titulo: "Regla de ventas · interna", fondo: "#f5f3ff", borde: "#c4b5fd", color: "#6d28d9" };

/**
 * En serpentina: la fila 1 va de izquierda a derecha hasta «¿GR1 sin control?», que baja a «¿Dueño disponible?», y la
 * fila 2 sigue de derecha a izquierda hasta Tabla de prioridad. La rama «ya tiene lead» baja por la izquierda hasta la
 * misma cajita de salida. «Por historial» y «Por su link» comparten una sola línea a Crear lead.
 */
function lead(): DisposicionH {
  const Y1 = 130; // fila 1 (izquierda → derecha)
  const S1 = 285; // lo que cuelga de la fila 1, y la línea por la que vuelve a ella
  const Y2 = 470; // fila 2 (derecha → izquierda)
  const Y3 = 600; // lo que cuelga de la fila 2
  const Y4 = 660; // línea hacia Crear lead
  const COL_GR1 = 1345;
  const PASO_F2 = 145;
  const pos: Partial<Record<PasoId, PosH>> = {
    EXISTE_LEAD: { x: 245, y: Y1, decision: true, etiqueta: "arriba" },
    OBTENER_RDV: { x: 375, y: Y1, etiqueta: "arriba" },
    REGLA_VENDEDORES: { x: 545, y: Y1, etiqueta: "arriba" },
    REGLA_HISTORIAL: { x: 705, y: Y1, etiqueta: "arriba" },
    REGLA_ES_CRUZADA: { x: 865, y: Y1, decision: true, etiqueta: "arriba" },
    REGLA_ES_CVC: { x: 1025, y: Y1, decision: true, etiqueta: "arriba" },
    REGLA_CASTIGADOS: { x: 1185, y: Y1, etiqueta: "arriba" },
    REGLA_GR1: { x: COL_GR1, y: Y1, decision: true, etiqueta: "arriba" },
    REGLA_REORDENA: { x: 1505, y: Y1, etiqueta: "arriba" },
    ACTUALIZAR_LEAD: { x: 245, y: S1, etiqueta: "der" },
    REGLA_MISMA_CARTERA: { x: 865, y: S1, etiqueta: "abajo" },
    REGLA_DUENO: { x: COL_GR1, y: Y2, decision: true, etiqueta: "abajo" },
    REGLA_POR_HISTORIAL: { x: 1505, y: Y2, etiqueta: "arriba" },
    REGLA_ES_LINK: { x: COL_GR1 - PASO_F2, y: Y2, decision: true, etiqueta: "arriba" },
    REGLA_HAY_RULETA: { x: COL_GR1 - PASO_F2 * 2, y: Y2, decision: true, etiqueta: "arriba" },
    REGLA_RULETA: { x: COL_GR1 - PASO_F2 * 3, y: Y2, etiqueta: "arriba" },
    CREAR_LEAD: { x: COL_GR1 - PASO_F2 * 4, y: Y2, etiqueta: "arriba" },
    CREAR_ACTIVIDAD: { x: COL_GR1 - PASO_F2 * 5, y: Y2, etiqueta: "arriba" },
    PRIORIDAD: { x: COL_GR1 - PASO_F2 * 6, y: Y2, etiqueta: "arriba" },
    REGLA_POR_LINK: { x: COL_GR1 - PASO_F2, y: Y3, etiqueta: "der" },
  };
  const f = trazos(pos);
  const ex = f.p("EXISTE_LEAD");
  const act = f.p("ACTUALIZAR_LEAD");
  const mis = f.p("REGLA_MISMA_CARTERA");
  const cvc = f.p("REGLA_ES_CVC");
  const gr1 = f.p("REGLA_GR1");
  const reo = f.p("REGLA_REORDENA");
  const due = f.p("REGLA_DUENO");
  const cl = f.p("CREAR_LEAD");
  const ph = f.p("REGLA_POR_HISTORIAL");
  const pl = f.p("REGLA_POR_LINK");
  const pr = f.p("PRIORIDAD");
  const ANCHO_VA = ANCHO_CHIP;
  const X_VA_LEAD = ex.x - ANCHO_VA / 2; // la cajita de salida queda justo debajo de Actualizar lead
  const X_ENTRA = 1263; // por donde vuelven a la fila los que se saltaron «Sin castigados»

  // ¿Existe lead?
  f.baja("EXISTE_LEAD", "ACTUALIZAR_LEAD", "naranja", "sí");
  f.fila("EXISTE_LEAD", "OBTENER_RDV", "verde", "no");

  // Fila 1
  f.fila("OBTENER_RDV", "REGLA_VENDEDORES", "verde");
  f.termina("REGLA_VENDEDORES", "rojo", S1, "falla");
  f.fila("REGLA_VENDEDORES", "REGLA_HISTORIAL", "verde");
  f.fila("REGLA_HISTORIAL", "REGLA_ES_CRUZADA", "verde");
  f.baja("REGLA_ES_CRUZADA", "REGLA_MISMA_CARTERA", "verde", "no", usada("REGLA_MISMA_CARTERA"));
  f.fila("REGLA_ES_CRUZADA", "REGLA_ES_CVC", "verde", "sí", usada("REGLA_ES_CVC"));
  f.fila("REGLA_ES_CVC", "REGLA_CASTIGADOS", "verde", "sí", usada("REGLA_CASTIGADOS"));
  f.fila("REGLA_CASTIGADOS", "REGLA_GR1", "verde", undefined, usada("REGLA_CASTIGADOS"));
  f.camino("REGLA_MISMA_CARTERA-REGLA_GR1", "REGLA_MISMA_CARTERA", "REGLA_GR1", "verde", [[der(mis), S1], [X_ENTRA, S1], [X_ENTRA, Y1], [izq(gr1), Y1]], usada("REGLA_MISMA_CARTERA"));
  f.camino(
    "REGLA_ES_CVC-sin-filtro", "REGLA_ES_CVC", "REGLA_GR1", "verde", [[cvc.x, abajo(cvc)], [cvc.x, S1], [X_ENTRA, S1], [X_ENTRA, Y1], [izq(gr1), Y1]],
    [...usada("REGLA_ES_CVC"), ...noUsada("REGLA_CASTIGADOS")], { texto: "no · todo el historial", x: cvc.x + 8, y: (abajo(cvc) + S1) / 2 + 4, ancla: "start" },
  );
  f.fila("REGLA_GR1", "REGLA_REORDENA", "verde", "sí", usada("REGLA_REORDENA"));

  // Vuelta de la serpentina: «¿GR1 sin control?» baja a «¿Dueño disponible?» y «Sube su cartera» se le une en el camino
  f.baja("REGLA_GR1", "REGLA_DUENO", "verde", "no", noUsada("REGLA_REORDENA"), (abajo(gr1) + S1) / 2 + 4);
  f.camino("REGLA_REORDENA-REGLA_DUENO", "REGLA_REORDENA", "REGLA_DUENO", "verde", [[reo.x, abajo(reo)], [reo.x, S1], [due.x, S1], [due.x, arriba(due)]], usada("REGLA_REORDENA"));

  // Fila 2
  f.fila("REGLA_DUENO", "REGLA_POR_HISTORIAL", "verde", "sí", usada("REGLA_POR_HISTORIAL"));
  f.fila("REGLA_DUENO", "REGLA_ES_LINK", "verde", "no", usada("REGLA_ES_LINK"));
  f.baja("REGLA_ES_LINK", "REGLA_POR_LINK", "verde", "sí", usada("REGLA_POR_LINK"));
  f.fila("REGLA_ES_LINK", "REGLA_HAY_RULETA", "verde", "no", usada("REGLA_HAY_RULETA"));
  f.termina("REGLA_HAY_RULETA", "rojo", Y3, "falla");
  f.fila("REGLA_HAY_RULETA", "REGLA_RULETA", "verde", "sí", usada("REGLA_RULETA"));
  f.fila("REGLA_RULETA", "CREAR_LEAD", "verde", undefined, usada("REGLA_RULETA"));
  f.fila("CREAR_LEAD", "CREAR_ACTIVIDAD", "verde");
  f.fila("CREAR_ACTIVIDAD", "PRIORIDAD", "verde");
  // «Por historial» y «Por su link» comparten una sola línea hasta Crear lead
  f.camino("REGLA_POR_HISTORIAL-CREAR_LEAD", "REGLA_POR_HISTORIAL", "CREAR_LEAD", "verde", [[ph.x, abajo(ph)], [ph.x, Y4], [cl.x, Y4], [cl.x, abajo(cl)]], usada("REGLA_POR_HISTORIAL"));
  f.camino("REGLA_POR_LINK-CREAR_LEAD", "REGLA_POR_LINK", "CREAR_LEAD", "verde", [[pl.x, abajo(pl)], [pl.x, Y4], [cl.x, Y4], [cl.x, abajo(cl)]], usada("REGLA_POR_LINK"));

  return {
    ancho: ANCHO_ETAPA,
    alto: 690,
    pos,
    aristas: f.aristas,
    notasMax: 24,
    terminales: [
      { de: "REGLA_VENDEDORES", x: pos.REGLA_VENDEDORES!.x, y: S1, tipo: "error", texto: "✗ se detiene · sin territorio" },
      { de: "REGLA_HAY_RULETA", x: pos.REGLA_HAY_RULETA!.x, y: Y3, tipo: "error", texto: "✗ se detiene · sin vendedores" },
    ],
    cajas: [{ ...REGLA, puntos: [[432, 18], [1575, 18], [1575, 640], [835, 640], [835, 375], [432, 375]], tituloEn: [1563, 36] }],
    chips: [viene(Y1, "3 Contacto", ["Crear o actualizar", "contacto"]), va(Y2, "5 Infobip", ["Infobip · llamada"], X_VA_LEAD)],
    enlaces: [
      { id: "viene-EXISTE_LEAD", nodo: "EXISTE_LEAD", lado: "viene", puntos: [[X_FIN_VIENE, Y1], [izq(ex), Y1]] },
      { id: "ACTUALIZAR_LEAD-va", nodo: "ACTUALIZAR_LEAD", lado: "va", sigue: "INFOBIP_LLAMADA", tono: "naranja", puntos: [[act.x, abajo(act)], [act.x, chipY(Y2) - 2]] },
      { id: "PRIORIDAD-va", nodo: "PRIORIDAD", lado: "va", sigue: "INFOBIP_LLAMADA", tono: "verde", puntos: [[izq(pr), Y2], [X_VA_LEAD + ANCHO_VA + 2, Y2]] },
    ],
  };
}

/* ── 5. Infobip y cierre ─────────────────────────────────────────────────── */

const INFOBIP_EXT = { titulo: "InfobipExt · POST /sales/active", fondo: "#f0fdf4", borde: "#86efac", color: "#15803d" };

/** En serpentina, sobre una misma cuadrícula: la fila 2 (derecha a izquierda) cae justo debajo de la fila 1. */
function infobip(): DisposicionH {
  const Y1 = 125; // fila 1 (izquierda → derecha)
  const YT = Y1 + R + 60 + 13; // pastillas «se detiene»
  const Y2 = 335; // fila 2 (derecha → izquierda)
  const xs = [330, 595, 860, 1125, 1390];
  const fila1: PasoId[] = ["INFOBIP_LLAMADA", "INFOBIP_NUMERO", "INFOBIP_PERSONA", "INFOBIP_CONVERSACION", "INFOBIP_PLANTILLA"];
  const fila2: PasoId[] = ["FINALIZAR", "NOTIFICAR_CORREO", "INFOBIP_ETIQUETAS", "INFOBIP_REPORTERIA", "INFOBIP_VINCULAR"];
  const pos: Partial<Record<PasoId, PosH>> = {};
  fila1.forEach((id, i) => (pos[id] = { x: xs[i], y: Y1, etiqueta: "arriba" }));
  fila2.forEach((id, i) => (pos[id] = { x: xs[i], y: Y2, etiqueta: "abajo" }));
  const f = trazos(pos);
  for (let i = 1; i < fila1.length; i++) f.fila(fila1[i - 1], fila1[i], "verde");
  f.camino("INFOBIP_PLANTILLA-INFOBIP_VINCULAR", "INFOBIP_PLANTILLA", "INFOBIP_VINCULAR", "verde", [[xs[4], abajo(f.p("INFOBIP_PLANTILLA"))], [xs[4], arriba(f.p("INFOBIP_VINCULAR"))]]);
  f.fila("INFOBIP_VINCULAR", "INFOBIP_REPORTERIA", "verde");
  f.fila("INFOBIP_REPORTERIA", "INFOBIP_ETIQUETAS", "verde");
  f.fila("INFOBIP_ETIQUETAS", "NOTIFICAR_CORREO", "verde");
  f.fila("NOTIFICAR_CORREO", "FINALIZAR", "base");
  // Pasos que detienen el flujo (el lead ya quedó creado)
  const errores: [PasoId, string][] = [
    ["INFOBIP_LLAMADA", "✗ se detiene · sin aviso"],
    ["INFOBIP_PERSONA", "✗ se detiene · ✉ al RDV"],
    ["INFOBIP_CONVERSACION", "✗ se detiene · sin aviso"],
  ];
  for (const [id] of errores) f.termina(id, "rojo", YT, "falla");
  // Fin del flujo: la pastilla sigue la dirección de la fila 2
  const fin = f.p("FINALIZAR");
  const textoFin = "✓ fin del flujo";
  const xFin = X_VIENE + anchoTerminalH(textoFin) / 2;
  f.aristas.push({ id: "FINALIZAR-terminal", de: "FINALIZAR", a: null, tono: "verde", puntos: [[izq(fin), Y2], [xFin + anchoTerminalH(textoFin) / 2, Y2]] });
  return {
    ancho: ANCHO_ETAPA,
    alto: 445,
    pos,
    aristas: f.aristas,
    nombresMax: 30,
    terminales: [...errores.map(([de, texto]) => ({ de, x: f.p(de).x, y: YT, tipo: "error" as const, texto })), { de: "FINALIZAR" as const, x: xFin, y: Y2, tipo: "fin" as const, texto: textoFin }],
    cajas: [{ ...INFOBIP_EXT, puntos: [[205, 18], [1530, 18], [1530, 427], [745, 427], [745, 265], [205, 265]], tituloEn: [1518, 36] }],
    chips: [viene(Y1, "4 Lead", ["Tabla de prioridad", "(o Actualizar lead)"])],
    enlaces: [{ id: "viene-INFOBIP_LLAMADA", nodo: "INFOBIP_LLAMADA", lado: "viene", puntos: [[X_FIN_VIENE, Y1], [izq(f.p("INFOBIP_LLAMADA")), Y1]] }],
  };
}

/** Las cinco etapas se dibujan con esta disposición en su detalle. */
export const DISPOSICION_H: Partial<Record<EtapaId, DisposicionH>> = {
  ENTRADA: entrada(),
  IDENTIDAD: identidad(),
  CONTACTO: contacto(),
  LEAD: lead(),
  INFOBIP_CIERRE: infobip(),
};
