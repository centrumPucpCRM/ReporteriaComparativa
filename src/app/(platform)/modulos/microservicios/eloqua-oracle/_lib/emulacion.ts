/**
 * Emulación del worker para el lienzo del Resumen: solicitudes de prueba que recorren el flujo en
 * tiempo real y se atoran en distintos pasos. No escribe nada, salvo un caso propio con `ejecutarReal`.
 *
 * Dos tipos de caso:
 * - Emulados: el camino y el final están escritos acá (DNIs ficticios).
 * - Reales (`lead`): Validar y la identidad (DNI y RUC, y opcionalmente correo/teléfono) corren de
 *   verdad, sin guardar, en el momento en que la ficha llega a ellos (etapasPorCorrer). La ruta avisa
 *   cada paso cuando empieza y cuando termina, y la ficha lo sigue en vivo (recibirMensaje): se queda
 *   en un paso mientras no responda. Lo que sigue después (contacto, lead, Infobip…) se emula.
 * - Reales con `ejecutarReal`: además contacto, lead e InfobipExt corren de verdad y escriben, solo con
 *   el contacto de prueba (_lib/flujo-real). Reiniciar o cancelar la emulación no detiene lo que ya empezó.
 *
 * Cuánto tarda cada paso emulado:
 * - Construidos (PASOS_CONSTRUIDOS): su tiempo de respuesta real, la mediana de duracion_ms de sus
 *   eventos (obtenerTiemposReales). Correo / teléfono inválidos usan su propia mediana.
 * - Decisiones instantáneas (0 ms en la realidad): MIN_VISIBLE_MS, para que se vea pasar la ficha.
 * - No construidos todavía (o construidos sin mediciones): NO_CONSTRUIDO_MS.
 *
 * Reglas que imita (IntegracionEloquaOracleSalesCloud/sql/001_eloqua_oracle.sql, reclamar_solicitud):
 * - Hay WORKERS trabajando a la vez; toman la PENDIENTE más antigua.
 * - Nunca dos solicitudes del mismo DNI EN_PROCESO: la que llega después espera su turno en la cola.
 * - Un error NO bloquea las siguientes del mismo DNI (solo bloquea mientras está EN_PROCESO).
 */

import {
  CODIGO_CRM_PRUEBA,
  PASOS_CONSTRUIDOS,
  PASOS_INSTANTANEOS,
  armarCola,
  etiquetaPaso,
  normalizarDni,
  type Cola,
  type EstadoSolicitud,
  type FilaCola,
  type PasoId,
  type TiemposReales,
} from "@/lib/eloqua-oracle";
import type { EventoPaso, ResultadoIdentidad } from "@/lib/identidad/pasos";

/** Cada cuánto avanza el reloj de la emulación. */
export const RELOJ_MS = 250;
export const NO_CONSTRUIDO_MS = 1_500;
const MIN_VISIBLE_MS = 300;
const WORKERS = 4;
/** Separación entre llegadas: `llega` está en estas unidades. */
const LLEGADA_MS = 1_500;

type Fin = "OK" | "ERROR" | "EN_ESPERA" | "SIN_CONTACTO";

/** Lead de un caso real: lo mínimo para correr la rama de identidad. */
export interface LeadReal {
  dni: string;
  nombre: string;
  /** CTRSalesPrograma_c (código CRM, varios con "::"). Si viene, el paso Validar también corre de verdad. */
  programa?: string;
  ruc?: string;
  empresa?: string;
  correo?: string;
  celular?: string;
  /** Validar correo y teléfono de verdad (envía el correo y el WhatsApp de confirmación). */
  probarContacto?: boolean;
  /** Tras la identidad, contacto, lead e InfobipExt de verdad: escribe en Oracle y envía el WhatsApp. */
  ejecutarReal?: boolean;
}

export interface Caso {
  id: number;
  dni: string;
  /** Cuándo la envía Eloqua, en unidades de LLEGADA_MS. */
  llega: number;
  descripcion: string;
  /** Emulado: todo el camino. Real: lo que va antes de la rama real (se completa con los eventos). */
  camino: PasoId[];
  fin: Fin;
  motivo?: string;
  /** Pasos de prueba (correo / teléfono) que salen inválidos: usan el tiempo real de un inválido. */
  invalidos?: PasoId[];
  /** Corrección del cliente: al terminar OK, la original vuelve a la cola con el DNI corregido y este camino. */
  desatora?: { id: number; dni: string; camino: PasoId[] };
  lead?: LeadReal;
  /** Real: lo que sigue si la identidad pasa (por defecto, contacto + lead nuevo + cierre). */
  trasPasar?: PasoId[];
}

const INICIO: PasoId[] = ["VALIDAR", "VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO", "VALIDAR_DNI"];
/** Antes de la rama real cuando correo y teléfono se emulan (válidos). */
const ANTES_DE_IDENTIDAD: PasoId[] = ["VALIDAR", "VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO"];
const HASTA_CONTACTO: PasoId[] = ["TIENE_RUC", "ES_CORRECCION", "BUSCAR_CONTACTO"];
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
/** Camino emulado: sin venta cruzada ni historial, va a ruleta. */
const REGLA_EMULADA: PasoId[] = ["REGLA_VENDEDORES", "REGLA_HISTORIAL", "REGLA_ES_CRUZADA", "REGLA_MISMA_CARTERA", "REGLA_GR1", "REGLA_DUENO", "REGLA_ES_LINK", "REGLA_HAY_RULETA", "REGLA_RULETA"];
const LEAD_NUEVO: PasoId[] = ["EXISTE_LEAD", "OBTENER_RDV", ...REGLA_EMULADA, "CREAR_LEAD", "CREAR_ACTIVIDAD", "PRIORIDAD", ...INFOBIP];
const LEAD_EXISTE: PasoId[] = ["EXISTE_LEAD", "ACTUALIZAR_LEAD", ...INFOBIP];
const CIERRE: PasoId[] = ["NOTIFICAR_CORREO", "FINALIZAR"];
/** Después de una identidad que pasó (la rama real termina en ¿Tiene RUC? o en la rama RUC). */
const CONTACTO_NUEVO: PasoId[] = ["ES_CORRECCION", "BUSCAR_CONTACTO", "CREAR_CONTACTO", ...LEAD_NUEVO, ...CIERRE];
const CONTACTO_EXISTE: PasoId[] = ["ES_CORRECCION", "BUSCAR_CONTACTO", "ACTUALIZAR_CONTACTO", ...LEAD_NUEVO, ...CIERRE];

/** Códigos CRM reales del catálogo de Oracle (catalogProductGroups, 01/11/2026). */
const PROGRAMA_ACTIVO = CODIGO_CRM_PRUEBA;
const PROGRAMA_FINALIZADO = "100000000372634"; // EDEX VIRTUAL O NOEST NOGR · Finalizado

/** Datos reales (padrón SUNAT y Oracle) probados el 01/11/2026; los resultados se vuelven a calcular en cada emulación. */
const CASOS: Caso[] = [
  {
    id: 9001,
    dni: "73040421",
    llega: 0,
    descripcion: "DNI válido: 73040421 · Andre Zambrano Cueva",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "73040421", nombre: "Andre Zambrano Cueva", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9002,
    dni: "73040421",
    llega: 0,
    descripcion: "Mismo DNI que #9001: espera en la cola hasta que #9001 termine; luego actualiza",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "73040421", nombre: "Andre Zambrano Cueva", programa: PROGRAMA_ACTIVO },
    trasPasar: ["ES_CORRECCION", "BUSCAR_CONTACTO", "ACTUALIZAR_CONTACTO", ...LEAD_EXISTE, ...CIERRE],
  },
  {
    id: 9003,
    dni: "70123456",
    llega: 0,
    descripcion: "Correo y teléfono inválidos: sale de la cola (emulado)",
    camino: ["VALIDAR", "VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO", "SIN_CONTACTO_VALIDO"],
    fin: "SIN_CONTACTO",
    motivo: "Correo con dominio inexistente (gmial.con) y el WhatsApp no confirmó la entrega en 25 s",
    invalidos: ["VALIDAR_TELEFONO", "VALIDAR_CORREO"],
  },
  {
    id: 9004,
    dni: "45512460",
    llega: 0,
    descripcion: "DNI inválido: 45512460 es de otra persona y ningún «Carlos Perez Gomez» está en Oracle",
    camino: ANTES_DE_IDENTIDAD,
    fin: "EN_ESPERA",
    lead: { dni: "45512460", nombre: "Carlos Perez Gomez", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9005,
    dni: "41234567",
    llega: 3,
    descripcion: "Crea contacto y lead, pero falla Infobip (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO, "CREAR_CONTACTO", ...LEAD_NUEVO.slice(0, LEAD_NUEVO.indexOf("INFOBIP_PERSONA") + 1)],
    fin: "ERROR",
    motivo: "InfobipExt: sin persona por PartyId y la Lambda marca el teléfono como inválido (correo enviado al RDV)",
  },
  {
    id: 9006,
    dni: "41234567",
    llega: 3,
    descripcion: "Mismo DNI que #9005: espera mientras #9005 corre; el error de #9005 no la bloquea (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO, "ACTUALIZAR_CONTACTO", ...LEAD_EXISTE, ...CIERRE],
    fin: "OK",
  },
  {
    id: 9007,
    dni: "001234567",
    llega: 6,
    descripcion: "Documento extranjero: 001234567 (9 dígitos) · Maria Lopez",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "001234567", nombre: "Maria Lopez", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9008,
    dni: "10456789",
    llega: 6,
    descripcion: "RUC que no existe: se notifica al cliente y queda en espera (emulado)",
    camino: [...INICIO, "TIENE_RUC", "VALIDAR_RUC", "NOTIFICAR_RUC"],
    fin: "EN_ESPERA",
    motivo: "El RUC 20999999999 no está en el padrón de SUNAT",
  },
  {
    id: 9015,
    dni: "73040422",
    llega: 8,
    descripcion: "Búsqueda ≥80% en Oracle (1): 73040422 es de otra persona; «Andre Zambrano Cueva» tiene 3 coincidencias en Oracle",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "73040422", nombre: "Andre Zambrano Cueva", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9016,
    dni: "46966359",
    llega: 9,
    descripcion: "Búsqueda ≥80% en Oracle (2): 46966359 es de otra persona; «Andrea Cuba Zambrano» tiene 4 coincidencias en Oracle",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "46966359", nombre: "Andrea Cuba Zambrano", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9017,
    dni: "73040422",
    llega: 10,
    descripcion: "⚠ Caso límite: «Vicky Yanet Zambrano Cueva» (100%) no está en Oracle y se corrige al de otra persona ≥80%",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "73040422", nombre: "Vicky Yanet Zambrano Cueva", programa: PROGRAMA_ACTIVO },
  },
  {
    id: 9009,
    dni: "47000111",
    llega: 12,
    descripcion: "Oracle no responde al buscar el contacto (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO],
    fin: "ERROR",
    motivo: "Oracle respondió 503 (timeout) al buscar el contacto: error temporal, se puede reintentar",
  },
  {
    id: 9010,
    dni: "03040421",
    llega: 12,
    descripcion: "Llegó como 3040421: hay 2 contactos (con y sin ceros) y se unifican (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO, "UNIFICAR_CONTACTOS", "ACTUALIZAR_CONTACTO", ...LEAD_EXISTE, ...CIERRE],
    fin: "OK",
  },
  {
    id: 9011,
    dni: "46000333",
    llega: 15,
    descripcion: "Payload incompleto (emulado)",
    camino: ["VALIDAR"],
    fin: "ERROR",
    motivo: "El payload no trae CTRSalesPrograma_c",
  },
  {
    id: 9012,
    dni: "03040421",
    llega: 15,
    descripcion: "Mismo DNI que #9010 (que está unificando): espera su turno (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO, "ACTUALIZAR_CONTACTO", ...LEAD_EXISTE, ...CIERRE],
    fin: "OK",
  },
  {
    id: 9018,
    dni: "00166000",
    llega: 20,
    descripcion: "Código CRM inactivo: el programa 100000000372634 está Finalizado en Oracle",
    camino: [],
    fin: "ERROR",
    lead: { dni: "00166000", nombre: "Carlos Perez Gomez", programa: PROGRAMA_FINALIZADO },
  },
  {
    id: 9014,
    dni: "42000555",
    llega: 18,
    descripcion: "Crea el lead, pero InfobipExt no responde (emulado)",
    camino: [...INICIO, ...HASTA_CONTACTO, "ACTUALIZAR_CONTACTO", ...LEAD_NUEVO.slice(0, LEAD_NUEVO.indexOf("INFOBIP_LLAMADA") + 1)],
    fin: "ERROR",
    motivo: "InfobipExt no respondió en 120 s: error temporal; antes de reintentar, revisar si la conversación ya se creó",
  },
  {
    id: 9013,
    dni: "00166000",
    llega: 24,
    descripcion: "Corrección de #9004: el cliente escribió su DNI real (00166000) y desatora la original",
    camino: ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead: { dni: "00166000", nombre: "Carlos Perez Gomez", programa: PROGRAMA_ACTIVO },
    trasPasar: ["ES_CORRECCION", "DESATORAR_ORIGINAL"],
    desatora: { id: 9004, dni: "00166000", camino: CONTACTO_NUEVO },
  },
];

export type FuenteTiempo = "real" | "instantaneo" | "sin_medicion" | "no_construido" | "esperando";

/** Cuánto tarda `paso` en la emulación y de dónde sale ese tiempo. */
export function duracionPaso(paso: PasoId, invalido: boolean, tiempos: TiemposReales): { ms: number; fuente: FuenteTiempo } {
  if (!PASOS_CONSTRUIDOS.includes(paso)) return { ms: NO_CONSTRUIDO_MS, fuente: "no_construido" };
  if (PASOS_INSTANTANEOS.includes(paso)) return { ms: MIN_VISIBLE_MS, fuente: "instantaneo" };
  const t = (invalido ? tiempos[`${paso}:invalido`] : undefined) ?? tiempos[paso];
  if (!t) return { ms: NO_CONSTRUIDO_MS, fuente: "sin_medicion" };
  return { ms: Math.max(t.ms, MIN_VISIBLE_MS), fuente: "real" };
}

/** Lo que le pasó a una solicitud: llegada, cada paso (con su tiempo y, si es real, su detalle) y el final. */
export interface EntradaHistorial {
  ms: number;
  texto: string;
  tono: TonoEvento;
  paso?: PasoId;
  dur?: number;
  fuente?: FuenteTiempo;
  resultado?: string;
  detalle?: Record<string, unknown>;
}

export interface FilaSimulada {
  id: number;
  dni: string;
  descripcion: string;
  estado: EstadoSolicitud;
  camino: PasoId[];
  /** Real: índice donde empieza la próxima etapa real y cuál es (null = caso emulado o ya resuelto). */
  esperaEn: number | null;
  etapa: EtapaReal | null;
  /** Real: lo que dejaron las etapas anteriores para la de escritura. */
  previo: PrevioEscritura | null;
  /** Real: la etapa está corriendo; el camino lo dictan sus mensajes. */
  vivo: boolean;
  /** Real: el paso actual todavía no responde, así que aún no tiene duración. */
  abierto: boolean;
  /** Real: mensajes que llegaron y la ficha todavía no muestra. */
  entrantes: MensajeReal[];
  /** Cuándo entró al paso actual. */
  desde: number;
  /** Índice del paso actual en `camino`. */
  i: number;
  /** Duración del paso actual y cuánto le falta (ms). */
  dur: number;
  restante: number;
  fuente: FuenteTiempo;
  fin: Fin;
  motivo: string | null;
  /** Real: qué respondió la identidad (para el panel). */
  resultado: string | null;
  reanudada: boolean;
  recibido_at: string;
  historial: EntradaHistorial[];
}

export type TonoEvento = "azul" | "rojo" | "ambar" | "verde" | "gris";

export interface Simulacion {
  /** Cambia en cada reinicio: descarta respuestas reales de una emulación anterior. */
  sesion: number;
  /** Tiempo transcurrido de la emulación. */
  ms: number;
  tiempos: TiemposReales;
  casos: Caso[];
  filas: FilaSimulada[];
  /** Lo que pasó, del más nuevo al más antiguo. */
  log: { ms: number; texto: string; tono: TonoEvento }[];
  terminado: boolean;
}

export function iniciarSimulacion(tiempos: TiemposReales, casos: Caso[] = CASOS): Simulacion {
  return { sesion: Date.now(), ms: 0, tiempos, casos, filas: [], log: [], terminado: false };
}

/** Caso armado con lo que escribió el usuario: corre de verdad la rama de identidad y llega ya. */
export function casoPropio(sim: Simulacion | null, lead: LeadReal): Caso {
  const usados = sim?.casos.map((c) => c.id) ?? [];
  const id = Math.max(9100, ...usados) + 1;
  return {
    id,
    dni: normalizarDni(lead.dni),
    llega: sim ? sim.ms / LLEGADA_MS : 0,
    descripcion: `Caso propio: ${lead.dni} · ${lead.nombre} · programa ${lead.programa}${lead.ruc ? ` · RUC ${lead.ruc}` : ""}${lead.probarContacto ? " · correo/teléfono reales" : ""}${lead.ejecutarReal ? " · escribe de verdad" : ""}`,
    // Con programa corre de verdad desde Validar; sin él, lo previo se emula.
    camino: lead.programa ? [] : lead.probarContacto ? ["VALIDAR"] : ANTES_DE_IDENTIDAD,
    fin: "OK",
    lead,
  };
}

/** Un campo del payload de Eloqua tal como lo usa la emulación. */
export interface DatoSolicitud {
  llave: string;
  valor: string;
  /** real = se valida de verdad · emulado = no se usa de verdad (el paso se emula). */
  uso: "real" | "emulado";
}

/** El payload de la solicitud (llaves de CAMPOS_ELOQUA) y si cada campo se valida de verdad o se emula. */
export function datosSolicitud(c: Caso): DatoSolicitud[] {
  const l = c.lead;
  if (!l) {
    return [
      { llave: "dni", valor: c.dni, uso: "emulado" },
      { llave: "CTRSalesPrograma_c", valor: "— (caso emulado)", uso: "emulado" },
    ];
  }
  const contacto = l.probarContacto ? "real" : "emulado";
  return [
    { llave: "dni", valor: l.dni, uso: "real" },
    { llave: "FirstName + LastName", valor: l.nombre, uso: "real" },
    { llave: "CTRSalesPrograma_c", valor: l.programa || "— (Validar se emula)", uso: l.programa ? "real" : "emulado" },
    { llave: "ruc", valor: l.ruc || "—", uso: "real" },
    { llave: "empresa", valor: l.empresa || "—", uso: "real" },
    { llave: "EmailAddress", valor: l.correo || (l.probarContacto ? "—" : "— (se emula válido)"), uso: contacto },
    { llave: "MobileNumber", valor: l.celular || (l.probarContacto ? "—" : "— (se emula válido)"), uso: contacto },
  ];
}

/** Suma un caso a la emulación en curso (llega en este momento). */
export function agregarCaso(sim: Simulacion, c: Caso): Simulacion {
  return { ...sim, casos: [...sim.casos, c], terminado: false };
}

/** Etapas reales que ya tocan: la ficha llegó a ellas y un worker la tiene (CanvasCola las pide a la ruta). */
export function etapasPorCorrer(sim: Simulacion): { caso: Caso; etapa: EtapaReal; previo: PrevioEscritura | null }[] {
  return sim.filas.flatMap((f) => (f.estado === "EN_PROCESO" && f.vivo && f.etapa ? [{ caso: casoDe(sim, f.id), etapa: f.etapa, previo: f.previo }] : []));
}

const casoDe = (sim: Pick<Simulacion, "casos">, id: number) => sim.casos.find((c) => c.id === id)!;

/** Entra al paso `i` de su camino: fija cuánto va a tardar (o lo deja abierto si ahí empieza una etapa real). */
function entrar(f: FilaSimulada, i: number, sim: Simulacion, ms: number) {
  f.i = i;
  f.desde = ms;
  const paso = f.camino[i];
  if (f.esperaEn === i) {
    f.vivo = true;
    abrir(f, ms);
    return;
  }
  const invalidos = casoDe(sim, f.id).invalidos ?? [];
  let d = duracionPaso(paso, invalidos.includes(paso), sim.tiempos);
  // Correo y teléfono corren a la par: en el teléfono solo se espera lo que le falta después del correo.
  if (paso === "VALIDAR_TELEFONO" && f.camino[i - 1] === "VALIDAR_CORREO" && d.fuente === "real") {
    const correo = duracionPaso("VALIDAR_CORREO", invalidos.includes("VALIDAR_CORREO"), sim.tiempos);
    if (correo.fuente === "real") d = { ...d, ms: Math.max(MIN_VISIBLE_MS, d.ms - correo.ms) };
  }
  f.dur = d.ms;
  f.restante = d.ms;
  f.fuente = d.fuente;
  f.historial = [...f.historial, { ms, texto: etiquetaPaso(paso), tono: "azul", paso, dur: d.ms, fuente: d.fuente }];
}

/** El paso actual queda en curso hasta que llegue su respuesta. */
function abrir(f: FilaSimulada, ms: number) {
  const paso = f.camino[f.i];
  f.abierto = true;
  f.dur = Infinity;
  f.restante = Infinity;
  f.fuente = "esperando";
  f.historial = [...f.historial, { ms, texto: etiquetaPaso(paso), tono: "azul", paso, fuente: "esperando" }];
}

/* ── Respuestas reales ───────────────────────────────────────────────────── */

/**
 * VALIDAR = solo la entrada · AMBOS = DNI y RUC · TODO = correo, teléfono, DNI y RUC. Sin prueba de
 * contacto, correo y teléfono se emulan (válidos) entre Validar y la identidad. ESCRITURA = contacto,
 * lead e InfobipExt (solo con `ejecutarReal`).
 */
export type EtapaReal = "VALIDAR" | "AMBOS" | "TODO" | "ESCRITURA";
const PRIMER_PASO: Record<EtapaReal, PasoId> = { VALIDAR: "VALIDAR", AMBOS: "VALIDAR_DNI", TODO: "VALIDAR_CORREO", ESCRITURA: "BUSCAR_CONTACTO" };

/** Lo que la identidad le deja a la escritura: el correo solo se escribe si pasó la prueba; DNI y nombre, si se validaron. */
export interface PrevioEscritura {
  correoValido: boolean | null;
  identidad: { dni: string; nombres: string; apellidoPaterno: string; apellidoMaterno: string } | null;
}

function previoDe(r: ResultadoIdentidad): PrevioEscritura {
  const d = r.dni;
  return {
    correoValido: r.contacto?.correoValido ?? null,
    identidad:
      d?.estado === "VALIDADO" || d?.estado === "CORREGIDO"
        ? { dni: d.dni, nombres: d.partido.nombres, apellidoPaterno: d.partido.apellidoPaterno, apellidoMaterno: d.partido.apellidoMaterno }
        : null,
  };
}

export type ResultadoReal = { ok: true; r: ResultadoIdentidad } | { ok: false; error: string };

/** Lo que manda la ruta, una línea por mensaje, mientras corre la etapa. */
export type MensajeReal = { tipo: "inicio"; paso: PasoId } | { tipo: "fin"; evento: EventoPaso } | { tipo: "final"; res: ResultadoReal };

/** Lee la respuesta de la ruta línea a línea, a medida que llega. Lanza si se corta antes del mensaje final. */
export async function leerMensajes(resp: Response, alMensaje: (m: MensajeReal) => void) {
  if (!resp.body) throw new Error("La respuesta llegó vacía");
  const lector = resp.body.pipeThrough(new TextDecoderStream()).getReader();
  let resto = "";
  let terminada = false;
  for (;;) {
    const { value, done } = await lector.read();
    if (done) break;
    const lineas = (resto + value).split("\n");
    resto = lineas.pop() ?? "";
    for (const linea of lineas) {
      if (!linea.trim()) continue;
      const m = JSON.parse(linea) as MensajeReal;
      terminada ||= m.tipo === "final";
      alMensaje(m);
    }
  }
  if (!terminada) throw new Error("La respuesta se cortó antes de terminar");
}

/** Entrega un mensaje a su ficha; lo muestra el reloj en su próximo avance (si está en pausa, se guarda). */
export function recibirMensaje(sim: Simulacion, sesion: number, id: number, m: MensajeReal): Simulacion {
  if (sim.sesion !== sesion) return sim;
  return { ...sim, filas: sim.filas.map((f) => (f.id === id ? { ...f, entrantes: [...f.entrantes, m] } : f)) };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Lo que respondió la identidad, en una línea. */
function describir(r: ResultadoIdentidad): string {
  const partes: string[] = [];
  const c = r.contacto;
  if (c && (c.correoValido !== null || c.telefonoValido !== null)) partes.push(`correo ${c.correoValido ? "✓" : "✗"} · teléfono ${c.telefonoValido ? "✓" : "✗"}`);
  const entrada = r.eventos.find((e) => e.paso === "VALIDAR")?.detalle as { programas?: string[] } | undefined;
  if (entrada?.programas?.length) {
    // Cada programa sigue su propio camino de lead; la emulación dibuja uno solo.
    partes.push(entrada.programas.length === 1 ? `programa ${entrada.programas[0]}` : `${entrada.programas.length} programas (${entrada.programas.join(", ")})`);
  }
  const d = r.dni;
  if (d?.estado === "VALIDADO") partes.push(`DNI ${d.dni} válido · ${d.nombreOficial} (${pct(d.coincidencia)})`);
  if (d?.estado === "CORREGIDO") {
    const conf = r.eventos.find((e) => e.paso === "CONFIRMAR_DNI_ORACLE")?.detalle as { mejor?: { party_number?: string } } | undefined;
    partes.push(`corregido a ${d.dni} · ${d.nombreOficial} (${pct(d.coincidencia)}${d.umbral != null ? `, en Oracle${conf?.mejor?.party_number ? ` ${conf.mejor.party_number}` : ""}` : ", decisión IA"})`);
  }
  if (d?.estado === "EXTRANJERO") partes.push(`documento extranjero (${d.digitos} dígitos): se salta la regla`);
  const rc = r.ruc;
  if (rc?.estado === "VALIDADO") partes.push(`RUC ${rc.ruc} existe · ${rc.razonSocial}`);
  if (rc?.estado === "OMITIDO") partes.push(`RUC ${rc.ruc} no empieza con 20: sigue sin validar`);
  if (r.motivo) partes.push(r.motivo);
  return partes.join(" · ") || "sin cambios";
}

/** Empezó un paso: la ficha pasa a él y se queda hasta que responda. El primero ya está abierto: es donde espera. */
function empezarPaso(f: FilaSimulada, paso: PasoId, ms: number) {
  if (f.abierto && f.camino[f.i] === paso) return;
  const i = f.abierto ? f.i : f.i + 1;
  if (f.abierto) f.historial = f.historial.slice(0, -1);
  f.camino = [...f.camino.slice(0, i), paso];
  f.i = i;
  f.desde = ms;
  abrir(f, ms);
}

/**
 * Terminó un paso. Se queda en él lo que le falte para cumplir su tiempo real (por si la ficha iba
 * atrasada o estaba en pausa) o el mínimo para que se vea. Los pasos que no llaman a nada (decisiones,
 * omitidos) no avisan su inicio: acá mismo entra y sale.
 */
function terminarPaso(f: FilaSimulada, e: EventoPaso, ms: number) {
  empezarPaso(f, e.paso, ms);
  const construido = PASOS_CONSTRUIDOS.includes(e.paso);
  const dur = construido ? Math.max(e.duracion_ms, MIN_VISIBLE_MS) : NO_CONSTRUIDO_MS;
  const fuente: FuenteTiempo = !construido ? "no_construido" : e.duracion_ms === 0 ? "instantaneo" : "real";
  f.abierto = false;
  f.dur = dur;
  f.restante = Math.max(0, dur - (ms - f.desde));
  f.fuente = fuente;
  f.historial = [
    ...f.historial.slice(0, -1),
    { ms: f.desde, texto: etiquetaPaso(e.paso), tono: e.resultado === "ERROR" ? "rojo" : "azul", paso: e.paso, dur, fuente, resultado: e.resultado, detalle: e.detalle },
  ];
}

/** Terminó la etapa: sigue con la próxima etapa real, con lo emulado o se detiene acá. */
function terminarEtapa(f: FilaSimulada, c: Caso, res: ResultadoReal, ms: number) {
  const etapa = f.etapa;
  f.vivo = false;
  f.etapa = null;
  f.esperaEn = null;
  if (f.abierto) {
    // Se cortó sin responder: el paso no tiene medición.
    f.abierto = false;
    f.dur = MIN_VISIBLE_MS;
    f.restante = MIN_VISIBLE_MS;
  }
  f.restante = Math.max(0, f.restante);
  if (!res.ok) {
    // La ruta sigue corriendo aunque se corte la respuesta: repetir a ciegas podría duplicar el WhatsApp.
    const error = etapa === "ESCRITURA" ? `${res.error}. Pudo seguir escribiendo en Oracle e InfobipExt: revisa tu lead antes de repetir` : res.error;
    f.fin = "ERROR";
    f.motivo = error;
    f.resultado = `no respondió: ${error}`;
    f.historial = [...f.historial, { ms, texto: `Respuesta real: ${f.resultado}`, tono: "rojo" }];
    return;
  }
  const r = res.r;
  const texto = describir(r);
  f.resultado = f.resultado ? (texto === "sin cambios" ? f.resultado : `${f.resultado} · ${texto}`) : texto;
  f.motivo = r.motivo;
  f.historial = [...f.historial, { ms, texto: `Respuesta real: ${texto}`, tono: "verde" }];
  if (r.final !== "PASA") {
    f.fin = r.final === "EN_ESPERA" ? "EN_ESPERA" : r.final === "SIN_CONTACTO" ? "SIN_CONTACTO" : "ERROR";
    return;
  }
  if (etapa === "VALIDAR") {
    const sigue: EtapaReal = c.lead?.probarContacto ? "TODO" : "AMBOS";
    f.camino = [...f.camino, ...(sigue === "AMBOS" ? ANTES_DE_IDENTIDAD.slice(1) : []), PRIMER_PASO[sigue]];
    f.esperaEn = f.camino.length - 1;
    f.etapa = sigue;
    return;
  }
  if (etapa === "ESCRITURA") {
    f.fin = "OK";
    f.camino = [...f.camino, ...CIERRE];
    return;
  }
  if (c.lead?.ejecutarReal) {
    f.previo = previoDe(r);
    f.camino = [...f.camino, "ES_CORRECCION", PRIMER_PASO.ESCRITURA];
    f.esperaEn = f.camino.length - 1;
    f.etapa = "ESCRITURA";
    return;
  }
  f.fin = "OK";
  f.camino = [...f.camino, ...(c.trasPasar ?? (r.dni?.estado === "CORREGIDO" ? CONTACTO_EXISTE : CONTACTO_NUEVO))];
}

/* ── Reloj ───────────────────────────────────────────────────────────────── */

function nuevaFila(c: Caso, n: number): FilaSimulada {
  // Real: la primera etapa empieza en Validar (si trae programa) o después de lo que se emula antes.
  const etapa: EtapaReal | null = c.lead ? (c.lead.programa ? "VALIDAR" : c.lead.probarContacto ? "TODO" : "AMBOS") : null;
  const previo = c.lead?.programa ? [] : c.camino;
  return {
    id: c.id,
    dni: c.dni,
    descripcion: c.descripcion,
    estado: "PENDIENTE",
    camino: etapa ? [...previo, PRIMER_PASO[etapa]] : previo,
    esperaEn: etapa ? previo.length : null,
    etapa,
    previo: null,
    vivo: false,
    abierto: false,
    entrantes: [],
    desde: 0,
    i: 0,
    dur: 0,
    restante: 0,
    fuente: "no_construido",
    fin: c.fin,
    motivo: c.motivo ?? null,
    resultado: null,
    reanudada: false,
    // +n ms: las que llegan juntas conservan su orden.
    recibido_at: new Date(Date.now() + n).toISOString(),
    historial: [],
  };
}

/** Avanza el reloj `dt` ms: los pasos que vencen pasan al siguiente, llegan las nuevas y los workers libres reclaman. Pura. */
export function avanzar(sim: Simulacion, dt = RELOJ_MS): Simulacion {
  if (sim.terminado) return sim;
  const ms = sim.ms + dt;
  const filas = sim.filas.map((f) => ({ ...f }));
  const eventos: Simulacion["log"] = [];
  const log = (texto: string, tono: TonoEvento, f?: FilaSimulada) => {
    eventos.push({ ms, texto, tono });
    if (f) f.historial = [...f.historial, { ms, texto, tono }];
  };

  // 1. Las que están en curso consumen su tiempo; al vencer pasan al siguiente paso o terminan.
  for (const f of filas) {
    if (f.estado !== "EN_PROCESO") continue;
    f.restante -= dt;
    const c = casoDe(sim, f.id);
    while (f.estado === "EN_PROCESO") {
      // Real: el paso abierto responde apenas llega su mensaje; el resto, cuando la ficha termina de mostrar el anterior.
      if (f.entrantes.length && (f.abierto || f.restante <= 0)) {
        const m = f.entrantes[0];
        f.entrantes = f.entrantes.slice(1);
        if (m.tipo === "inicio") empezarPaso(f, m.paso, ms);
        else if (m.tipo === "fin") terminarPaso(f, m.evento, ms);
        else terminarEtapa(f, c, m.res, ms);
        continue;
      }
      if (f.vivo || f.restante > 0) break;
      const sobra = -f.restante;
      if (f.i < f.camino.length - 1) {
        entrar(f, f.i + 1, sim, ms);
        f.restante -= sobra;
        continue;
      }
      f.restante = 0;
      // La original desatorada recorre el camino que le dio su corrección, que termina OK.
      const fin: Fin = f.reanudada ? "OK" : f.fin;
      f.estado = fin;
      if (fin === "OK") log(`#${f.id} terminó OK`, "verde", f);
      else if (fin === "ERROR") log(`#${f.id} se detuvo con error en «${etiquetaPaso(f.camino[f.i])}»${f.motivo ? `: ${f.motivo}` : ""}`, "rojo", f);
      else if (fin === "EN_ESPERA") log(`#${f.id} quedó en espera del cliente${f.motivo ? `: ${f.motivo}` : ""}`, "ambar", f);
      else log(`#${f.id} salió de la cola: ningún campo válido`, "gris", f);
      if (!f.reanudada && fin === "OK" && c.desatora) {
        const o = filas.find((x) => x.id === c.desatora!.id);
        if (o && o.estado === "EN_ESPERA") {
          o.estado = "PENDIENTE";
          o.dni = c.desatora.dni;
          o.camino = c.desatora.camino;
          o.i = 0;
          o.reanudada = true;
          log(`#${o.id} desatorada con DNI ${o.dni}: vuelve a la cola`, "azul", o);
        }
      }
    }
  }

  // 2. Lo que envía Eloqua hasta este momento.
  sim.casos
    .filter((c) => c.llega * LLEGADA_MS <= ms && !filas.some((f) => f.id === c.id))
    .forEach((c, n) => {
      const f = nuevaFila(c, n);
      filas.push(f);
      log(`Llega #${c.id} · DNI ${c.dni}`, "gris", f);
    });

  // 3. Los workers libres toman la más antigua cuyo DNI no esté en proceso.
  const ocupados = () => filas.filter((f) => f.estado === "EN_PROCESO");
  for (const f of filas.filter((x) => x.estado === "PENDIENTE").sort((a, b) => a.recibido_at.localeCompare(b.recibido_at))) {
    if (ocupados().length >= WORKERS) break;
    if (ocupados().some((x) => x.dni === f.dni)) continue;
    f.estado = "EN_PROCESO";
    log(`Un worker toma #${f.id}`, "azul", f);
    entrar(f, 0, sim, ms);
  }
  for (const b of bloqueadas({ filas })) {
    if (!sim.log.some((l) => l.texto.startsWith(`#${b.id} espera`))) log(`#${b.id} espera: el DNI ${b.dni} ya está en proceso con #${b.por}`, "ambar", filas.find((x) => x.id === b.id));
  }

  const ultimaLlegada = Math.max(...sim.casos.map((c) => c.llega)) * LLEGADA_MS;
  const terminado = ms >= ultimaLlegada && filas.length === sim.casos.length && filas.every((f) => f.estado !== "PENDIENTE" && f.estado !== "EN_PROCESO");
  if (terminado) log("Emulación terminada", "gris");
  return { ...sim, ms, filas, log: eventos.length ? [...eventos.reverse(), ...sim.log] : sim.log, terminado };
}

/** Pendientes que no pueden entrar porque otra solicitud de su DNI está EN_PROCESO. */
export function bloqueadas(sim: Pick<Simulacion, "filas">): { id: number; dni: string; por: number }[] {
  return sim.filas
    .filter((f) => f.estado === "PENDIENTE")
    .flatMap((f) => {
      const por = sim.filas.find((x) => x.estado === "EN_PROCESO" && x.dni === f.dni);
      return por ? [{ id: f.id, dni: f.dni, por: por.id }] : [];
    });
}

/** La cola tal como la vería el Resumen (mismo cálculo que obtenerCola). */
export function colaSimulada(sim: Simulacion): Cola {
  const filas: FilaCola[] = sim.filas.map((f) => {
    const paso = f.camino[f.i];
    const final = f.estado !== "EN_PROCESO" && f.estado !== "PENDIENTE";
    return {
      id: f.id,
      dni: f.dni,
      estado: f.estado,
      paso_actual: paso,
      error_paso: f.estado === "ERROR" ? paso : null,
      error_motivo: final ? (f.resultado ?? f.motivo) : null,
      recibido_at: f.recibido_at,
    };
  });
  return armarCola(filas.sort((a, b) => b.recibido_at.localeCompare(a.recibido_at)));
}

export function conteo(sim: Simulacion): Partial<Record<EstadoSolicitud, number>> {
  const out: Partial<Record<EstadoSolicitud, number>> = {};
  for (const f of sim.filas) out[f.estado] = (out[f.estado] ?? 0) + 1;
  return out;
}

/** "1.2 s" / "25 s". */
export function segundos(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}
