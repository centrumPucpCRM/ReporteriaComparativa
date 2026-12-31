/**
 * Pasos de identidad del flujo Eloqua → Oracle (server-only): la rama DNI y la rama RUC del lienzo.
 *
 *   VALIDAR_DNI ── sí ─────────────────────────────────────────────┐
 *     └ no → DNI_EXTRANJERO_ORACLE ── sí (se salta la regla) ──────┤
 *              └ no → BUSCAR_DNI_POR_NOMBRE → CONFIRMAR_DNI_ORACLE ── sí ──┤
 *                         └ no → REVISAR_CON_IA → DECIDIR_CON_IA ── sí ──┤
 *                                                └ no → NOTIFICAR_DNI → EN ESPERA
 *   TIENE_RUC ── no ───────────────────────────────────────────────┐
 *     └ sí → VALIDAR_RUC ── existe (o no empieza con 20) ──────────┤
 *              └ no existe → NOTIFICAR_RUC → EN ESPERA
 *
 * Cada paso devuelve un evento con el mismo formato que escribe el worker en `evento` (y que
 * dibuja el lienzo): las decisiones son resultado OK con la respuesta en `detalle`; ERROR es solo un
 * fallo técnico (Storage, Oracle o la fuente externa no respondieron) y se puede reintentar.
 *
 * Fuentes: padrón de SUNAT en Storage (`padron.ts`), respaldo externo para DNIs sin RUC
 * (`externa.ts`) y Oracle CRM (solo lectura) para "¿ya está en Oracle?". "¿Extranjero?" se decide
 * por la cantidad de dígitos del documento, sin consultar nada.
 * NOTIFICAR_* todavía no envía nada (correo + WhatsApp con id de seguimiento es del worker): queda
 * OMITIDO con el motivo y la solicitud pasa a EN ESPERA.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { campoPayload, normalizarDni, variantesDni, type PasoId, type ResultadoEvento } from "@/lib/eloqua-oracle";
import { contactosPorCorreo, contactosPorDocumento, programasPorCodigo, type ContactoOracle } from "@/lib/oracle-crm";
import { probarCorreo, probarTelefono, remitenteConfirmacion } from "./contacto";
import { remitenteDePrograma } from "./remitente-whatsapp";
import { decidirConIa, revisarConIa, revisionIaConfigurada, type EntradaRevision, type Evaluacion, type PersonaRevisada, type RespuestaIa } from "./revision-ia";
import { apiReniecConfigurada, buscarDniExterno, type FichaExterna } from "./externa";
import { buscarDni, buscarPersonasPorNombre, buscarRuc, type Candidato } from "./padron";
import {
  LARGO_PALABRA_EXIGIDA,
  UMBRAL_IDENTIDAD,
  UMBRAL_PALABRA,
  compararNombre,
  dividirNombre,
  dniValido,
  partidoParaGuardar,
  pasaNombre,
  reglaNombre,
  rucValido,
  veredictoNombre,
  type NombrePartido,
} from "./texto";

export interface LeadIdentidad {
  /** Documento tal como vino (DNI, carné de extranjería, pasaporte…). */
  dni: string;
  /** Nombres + apellidos tal como los registró el lead. */
  nombre: string;
  ruc: string;
  empresa: string;
  /** Solo para la rama de contacto (VALIDAR_CORREO / VALIDAR_TELEFONO). */
  correo?: string;
  celular?: string;
  /** `CTRSalesPrograma_c`: su cartera elige el número de WhatsApp de Validar teléfono (el mismo del asesor). */
  programa?: string;
}

export interface EventoPaso {
  paso: PasoId;
  resultado: ResultadoEvento;
  duracion_ms: number;
  detalle: Record<string, unknown>;
}

export type SalidaDni =
  | {
      estado: "VALIDADO" | "CORREGIDO";
      dni: string;
      nombreOficial: string;
      partido: NombrePartido;
      coincidencia: number;
      fuente: string;
      /** Umbral con el que se aceptó la coincidencia por nombre (solo CORREGIDO). */
      umbral?: number;
    }
  | { estado: "EXTRANJERO"; documento: string; digitos: number }
  | { estado: "NO_PASA"; motivo: string }
  | { estado: "ERROR"; paso: PasoId; motivo: string };

export type SalidaRuc =
  | { estado: "SIN_RUC" }
  | { estado: "VALIDADO"; ruc: string; razonSocial: string; estadoSunat: string | null }
  /** No empieza con 20: el flujo sigue, pero el RUC no se validó (no se usa para la cuenta). */
  | { estado: "OMITIDO"; ruc: string }
  | { estado: "NO_PASA"; motivo: string }
  | { estado: "ERROR"; paso: PasoId; motivo: string };

const pct = (n: number) => `${Math.round(n * 100)}%`;
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Quien quiera ver los pasos mientras corren (emulación del lienzo): cuándo empieza y termina cada uno. */
export interface ObservadorPasos {
  inicio: (paso: PasoId) => void;
  fin: (evento: EventoPaso) => void;
}
const observador = new AsyncLocalStorage<ObservadorPasos>();

/** Corre `fn` avisando cada paso al observador. Sin observador, los pasos corren igual. */
export function conObservador<T>(obs: ObservadorPasos, fn: () => Promise<T>): Promise<T> {
  return observador.run(obs, fn);
}

function anotar(eventos: EventoPaso[], evento: EventoPaso) {
  eventos.push(evento);
  observador.getStore()?.fin(evento);
}

/** Corre un paso midiendo su duración. Si lanza, el evento queda en ERROR con el motivo. */
async function correr<T>(
  eventos: EventoPaso[],
  paso: PasoId,
  fn: () => Promise<{ detalle: Record<string, unknown>; resultado?: ResultadoEvento; valor: T }>,
): Promise<{ ok: true; valor: T } | { ok: false; motivo: string }> {
  const t0 = Date.now();
  observador.getStore()?.inicio(paso);
  try {
    const r = await fn();
    anotar(eventos, { paso, resultado: r.resultado ?? "OK", duracion_ms: Date.now() - t0, detalle: r.detalle });
    return { ok: true, valor: r.valor };
  } catch (e) {
    anotar(eventos, { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { error: mensaje(e) } });
    return { ok: false, motivo: mensaje(e) };
  }
}

/** Candidatos de persona con las dos reglas a la vista: total, peor palabra y si pasa. */
const tablaPersonas = (cs: Candidato[], umbral: number) =>
  cs.map((c) => ({
    documento: c.documento,
    nombre: c.nombre,
    coincidencia: pct(c.similitud),
    peor_palabra: pct(c.peorPalabra ?? 1),
    pasa: veredictoNombre({ puntaje: c.similitud, peorPalabra: c.peorPalabra ?? 1 }, umbral),
  }));

const NOTIFICACION_PENDIENTE =
  "Desde la cola se envía al cliente un correo con el enlace de corrección; en una prueba no se envía nada. La solicitud queda EN ESPERA.";

/* ── Entrada ─────────────────────────────────────────────────────────────── */

export type ProgramaInactivo = { codigo: string; nombre: string | null; estado: string | null; motivo: string };

/**
 * ok = sigue con `programas` (solo los activos); si `inactivos` no está vacío, el worker clona la
 * solicitud con esos códigos y el clon queda CODIGO_INACTIVO.
 * INACTIVO = ningún código activo o no trae código (la solicitud queda CODIGO_INACTIVO, esperando el código
 * correcto) · ERROR = el catálogo de Oracle no respondió (se reintenta). FALTAN ya no se usa (03/12/2026).
 */
export type SalidaEntrada =
  | { ok: true; dni: string; programas: string[]; inactivos: ProgramaInactivo[] }
  | { ok: false; tipo: "FALTAN"; motivo: string; faltan: string[] }
  | { ok: false; tipo: "INACTIVO"; motivo: string; dni: string; inactivos: ProgramaInactivo[] }
  | { ok: false; tipo: "ERROR"; motivo: string };

/** Único CTREstado_c del catálogo que deja pasar un código CRM. */
export const ESTADO_PROGRAMA_ACTIVO = "Activo";

/**
 * VALIDAR: el payload de Eloqua trae `dni` y `CTRSalesPrograma_c`. Normaliza el DNI (sin espacios,
 * puntos ni guiones; un numérico de menos de 8 dígitos se completa con ceros: 3040421 → 03040421),
 * separa los programas por "::" (sin vacíos ni repetidos) y consulta cada código en el catálogo de
 * Oracle: solo pasa con CTREstado_c = Activo. Si faltan datos queda en ERROR de tipo VALIDACION:
 * reintentar no sirve, hace falta que Eloqua lo vuelva a mandar completo.
 */
export async function validarEntrada(payload: Record<string, unknown>): Promise<{ eventos: EventoPaso[]; salida: SalidaEntrada }> {
  const t0 = Date.now();
  const crudo = campoPayload(payload, "dni");
  const dni = crudo ? normalizarDni(crudo).toUpperCase() : "";
  const programas = [...new Set(campoPayload(payload, "CTRSalesPrograma_c").split("::").map((p) => p.trim()).filter(Boolean))];
  // Sin DNI no se descarta (sería perder el lead): sigue y Validar DNI lo busca por el nombre; si no lo encuentra, se le
  // pide al cliente con el correo de corrección (03/12/2026). Lo único obligatorio es el programa.
  const faltan = programas.length ? [] : ["CTRSalesPrograma_c"];
  const base: Record<string, unknown> = {
    dni_recibido: crudo || null,
    dni_normalizado: dni || null,
    programas,
    n_programas: programas.length,
    ...(dni ? {} : { sin_dni: "No trae DNI: se buscará por su nombre en Validar DNI" }),
  };
  if (faltan.length) {
    // Sin código CRM no es un error: va al mismo desatorador que un código inactivo (pedido del usuario, 03/12/2026),
    // donde se le pone el código correcto desde el dashboard y retoma desde Validar.
    const inactivos: ProgramaInactivo[] = [{ codigo: "", nombre: null, estado: null, motivo: "No trae código CRM" }];
    const motivo = "Código CRM inactivo: no trae código CRM (CTRSalesPrograma_c vacío)";
    return {
      eventos: [
        { paso: "VALIDAR", resultado: "OK", duracion_ms: Date.now() - t0, detalle: { ...base, faltan, codigo_activo: false, programas_inactivos: inactivos } },
        { paso: "CODIGO_CRM_INACTIVO", resultado: "OK", duracion_ms: 0, detalle: { inactivos, motivo } },
      ],
      salida: { ok: false, tipo: "INACTIVO", motivo, dni, inactivos },
    };
  }

  let catalogo: Awaited<ReturnType<typeof programasPorCodigo>>;
  try {
    catalogo = await programasPorCodigo(programas);
  } catch (e) {
    const motivo = `No se pudo consultar el catálogo de programas en Oracle: ${mensaje(e)}`;
    return {
      eventos: [{ paso: "VALIDAR", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { ...base, error: motivo, error_tipo: "TEMPORAL" } }],
      salida: { ok: false, tipo: "ERROR", motivo },
    };
  }
  const activos: { codigo: string; nombre: string }[] = [];
  const inactivos: ProgramaInactivo[] = [];
  for (const codigo of programas) {
    const p = catalogo.get(codigo) ?? null;
    if (p?.estado === ESTADO_PROGRAMA_ACTIVO) activos.push({ codigo, nombre: p.nombre });
    else
      inactivos.push({
        codigo,
        nombre: p?.nombre || null,
        estado: p?.estado ?? null,
        motivo: !p ? "No existe en el catálogo de Oracle" : p.estado ? `Programa ${p.estado}` : "El programa no tiene estado",
      });
  }
  const duracion = Date.now() - t0;
  const detalle = { ...base, programas_activos: activos, programas_inactivos: inactivos };

  if (!activos.length) {
    const motivo = `Código CRM inactivo: ${inactivos.map((x) => `${x.codigo} (${x.motivo})`).join(", ")}`;
    return {
      eventos: [
        { paso: "VALIDAR", resultado: "OK", duracion_ms: duracion, detalle: { ...detalle, codigo_activo: false } },
        { paso: "CODIGO_CRM_INACTIVO", resultado: "OK", duracion_ms: 0, detalle: { inactivos, motivo } },
      ],
      salida: { ok: false, tipo: "INACTIVO", motivo, dni, inactivos },
    };
  }
  return {
    eventos: [
      {
        paso: "VALIDAR",
        resultado: "OK",
        duracion_ms: duracion,
        detalle: {
          ...detalle,
          codigo_activo: true,
          ...(inactivos.length ? { se_clona: "Los códigos inactivos pasan a una solicitud clon que queda en Código CRM inactivo; esta sigue solo con los activos" } : {}),
        },
      },
    ],
    salida: { ok: true, dni, programas: activos.map((a) => a.codigo), inactivos },
  };
}

/* ── Rama DNI ────────────────────────────────────────────────────────────── */

/** Umbral de "¿Alguno ≥X% en Oracle?" (0–1): el configurado o, si no hay (null / vacío), el 80%. */
export function umbralDni(configurado?: number | null): { valor: number; porDefecto: boolean } {
  return configurado != null && configurado > 0 && configurado <= 1
    ? { valor: configurado, porDefecto: false }
    : { valor: UMBRAL_IDENTIDAD, porDefecto: true };
}

interface OficialDni {
  /** PATERNO MATERNO NOMBRES (para comparar con lo que escribió la persona). */
  nombre: string;
  partido: NombrePartido;
  /** true = la fuente trae nombres y apellidos separados (API de RENIEC, eldni.com): se guardan separados. */
  separado: boolean;
  fuente: string;
  estado_sunat?: string | null;
}

const oficialDeFicha = (f: FichaExterna): OficialDni => ({
  nombre: f.nombre,
  partido: { apellidoPaterno: f.apellidoPaterno, apellidoMaterno: f.apellidoMaterno, nombres: f.nombres },
  separado: !!f.nombres.trim() && !!f.apellidoPaterno.trim(),
  fuente: f.fuente,
});

/** El titular de un DNI, según la fuente que responda. `oficial` null = nadie lo tiene (o la API falló: `errorExterno`). */
async function buscarOficial(dni: string): Promise<{ oficial: OficialDni | null; externa: Record<string, unknown> | undefined; errorExterno: string }> {
  // Fuente principal: la API de RENIEC (Decolecta), que trae nombres y apellidos separados (pedido del usuario,
  // 10/12/2026). El padrón de SUNAT queda de respaldo (la API no respondió o no tiene el DNI); sin la API
  // configurada, el orden de antes: padrón y luego eldni.com.
  let oficial = null as OficialDni | null; // con "as": se asigna dentro de consultarExterna
  let externa: Record<string, unknown> | undefined;
  let errorExterno = "";
  const consultarExterna = async () => {
    const r = await buscarDniExterno(dni);
    if ("error" in r) {
      errorExterno = r.error;
      externa = { error: r.error };
      return;
    }
    externa = { fuente: r.encontrado ? r.ficha.fuente : r.fuente, desde_cache: r.desdeCache };
    if (r.encontrado) oficial = oficialDeFicha(r.ficha);
  };
  const usarApi = apiReniecConfigurada();
  if (usarApi) await consultarExterna();
  if (!oficial) {
    const ficha = await buscarDni(dni);
    if (ficha) {
      oficial = {
        nombre: ficha.nombre,
        partido: dividirNombre(ficha.nombre),
        separado: false,
        fuente: errorExterno ? "Padrón SUNAT (la API de RENIEC no respondió)" : "Padrón SUNAT",
        estado_sunat: ficha.estado,
      };
    } else if (!usarApi) {
      await consultarExterna();
    }
  }
  return { oficial, externa, errorExterno };
}

/** VALIDAR_DNI: padrón de SUNAT y, si no está, la fuente externa; el nombre tiene que coincidir ≥80%. */
export function pasoValidarDni(eventos: EventoPaso[], documento: string, nombreLead: string) {
  return correr(eventos, "VALIDAR_DNI", async () => {
    if (!documento.replace(/\D/g, "")) {
      return { detalle: { documento: "", valido: false, falta_dni: true, motivo: "No registró su DNI: se busca por su nombre" }, valor: null };
    }
    const dni = dniValido(documento);
    if (!dni) {
      return { detalle: { documento, valido: false, motivo: "No es un DNI peruano (8 dígitos)" }, valor: null };
    }
    const { oficial, externa, errorExterno } = await buscarOficial(dni);
    // Sin fuente no se puede concluir que el DNI no exista: es un fallo técnico, se reintenta.
    if (!oficial && errorExterno) throw new Error(`El DNI ${dni} no se pudo consultar (${errorExterno}) y no está en el padrón de SUNAT`);
    if (!oficial) {
      return {
        detalle: { dni, valido: false, dni_existe: false, motivo: `El DNI ${dni} no existe en el servicio de identidad`, consulta_externa: externa },
        valor: null,
      };
    }
    const c = compararNombre(nombreLead, oficial.nombre);
    const s = c.puntaje;
    const valido = pasaNombre(c);
    const motivo =
      s < UMBRAL_IDENTIDAD
        ? `El nombre no coincide con el DNI (${pct(s)} < ${pct(UMBRAL_IDENTIDAD)})`
        : `Una palabra de ${LARGO_PALABRA_EXIGIDA}+ letras no coincide con el DNI (${pct(c.peorPalabra)} < ${pct(UMBRAL_PALABRA)})`;
    return {
      detalle: {
        dni,
        valido,
        dni_existe: true,
        coincidencia_nombre: pct(s),
        peor_palabra: pct(c.peorPalabra),
        nombre_registrado: nombreLead,
        nombre_oficial: oficial.nombre,
        ...(valido ? { limpieza: oficial.partido } : { motivo }),
        fuente: oficial.fuente,
        estado_sunat: oficial.estado_sunat ?? undefined,
        consulta_externa: externa,
      },
      valor: valido ? { dni, ...oficial, coincidencia: s } : null,
    };
  });
}

/** DNI_EXTRANJERO_ORACLE: solo un DNI peruano (por cantidad de dígitos) sigue a la búsqueda por nombre. */
export function pasoDocumentoExtranjero(eventos: EventoPaso[], crudo: string) {
  const documento = crudo.trim().toUpperCase();
  const digitos = documento.replace(/\D/g, "").length;
  // Sin documento no es extranjero: se busca a la persona por su nombre, como a un DNI que no existe.
  const sinDocumento = digitos === 0;
  const peruano = sinDocumento || !!dniValido(documento);
  anotar(eventos, {
    paso: "DNI_EXTRANJERO_ORACLE",
    resultado: "OK",
    duracion_ms: 0,
    detalle: {
      documento,
      digitos,
      dni_peruano: peruano,
      extranjero: !peruano,
      ...(sinDocumento ? { sin_documento: true, motivo: "No registró documento: se busca por su nombre" } : {}),
      ...(peruano ? {} : { motivo: "No es un DNI peruano (8 dígitos)", se_salta_la_regla: true }),
    },
  });
  return { documento, digitos, peruano };
}

/** BUSCAR_DNI_POR_NOMBRE: las 10 mejores del padrón. */
export function pasoBuscarDni(eventos: EventoPaso[], nombreLead: string) {
  return correr(eventos, "BUSCAR_DNI_POR_NOMBRE", async () => {
    const cands = await buscarPersonasPorNombre(nombreLead, 10);
    // El veredicto se muestra con el 80% por defecto; el umbral configurado se aplica en ¿Alguno ≥X% en Oracle?.
    const pasan = cands.filter((c) => pasaNombre({ puntaje: c.similitud, peorPalabra: c.peorPalabra ?? 1 })).length;
    return {
      detalle: {
        busqueda: nombreLead,
        regla: reglaNombre(UMBRAL_IDENTIDAD),
        coincidencias: cands.length,
        pasan_la_regla: pasan,
        mejor: cands[0] ? pct(cands[0].similitud) : null,
        top: tablaPersonas(cands, UMBRAL_IDENTIDAD),
      },
      valor: cands,
    };
  });
}

/** Dígitos que puede variar el DNI de un candidato respecto del escrito para tomarlo como error de tipeo. */
export const MAX_DIGITOS_DISTINTOS = 2;

/** ¿Los separan como mucho 2 dígitos cambiados, de más o de menos? Sin DNI escrito, nunca. */
export function dniParecido(escrito: string, candidato: string): boolean {
  const a = normalizarDni(escrito) || escrito.replace(/\D/g, "");
  const b = normalizarDni(candidato) || candidato.replace(/\D/g, "");
  if (!a || !b) return false;
  let fila = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const nueva = [i];
    for (let j = 1; j <= b.length; j++) nueva[j] = Math.min(fila[j] + 1, nueva[j - 1] + 1, fila[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    fila = nueva;
  }
  return fila[b.length] <= MAX_DIGITOS_DISTINTOS;
}

/**
 * CONFIRMAR_DNI_ORACLE: la mejor ≥ umbral (80% por defecto) cuyo DNI se parezca al escrito (`dniParecido`) y ya esté en
 * Oracle (sin "no contactar"). El nombre solo no basta: hay homónimos (31/12/2026, #1489 y #1536 fueron al contacto de
 * otra persona); esos los ve la IA. El umbral usado queda en el evento.
 */
export function pasoConfirmarDni(
  eventos: EventoPaso[],
  dniEscrito: string,
  candidatos: Candidato[],
  umbral?: number | null,
  contactosDe: (dni: string) => Promise<ContactoOracle[]> = (dni) => contactosPorDocumento(variantesDni(dni)),
) {
  const u = umbralDni(umbral);
  const conUmbral = { umbral_aceptacion: pct(u.valor), umbral_por_defecto: u.porDefecto, regla: reglaNombre(u.valor) };
  return correr(eventos, "CONFIRMAR_DNI_ORACLE", elegir);

  async function elegir(): Promise<{ detalle: Record<string, unknown>; valor: { cand: Candidato; contacto: ContactoOracle } | null }> {
    const porNombre = candidatos.filter((x) => pasaNombre({ puntaje: x.similitud, peorPalabra: x.peorPalabra ?? 1 }, u.valor));
    const aptos = porNombre.filter((x) => dniParecido(dniEscrito, x.documento));
    // Cada candidato con su veredicto; los que pasan, además, con lo que se encontró en Oracle (en orden).
    const revision = tablaPersonas(candidatos, u.valor).map((f) => ({ ...f, oracle: f.pasa === "sí" ? "no revisado: ya se eligió uno mejor" : "—" }));
    const marcar = (dni: string, oracle: string) => {
      const f = revision.find((r) => r.documento === dni);
      if (f) f.oracle = oracle;
    };
    for (const x of porNombre) if (!aptos.includes(x)) marcar(x.documento, "descartado: su DNI no se parece al escrito");
    const base = { ...conUmbral, dni_escrito: dniEscrito, pasan_la_regla: porNombre.length, con_dni_parecido: aptos.length, de: candidatos.length };
    if (!aptos.length) {
      return { detalle: { ...base, ...(porNombre.length ? { ninguno_con_dni_parecido: true } : { ninguna_pasa: true }), candidatos: revision }, valor: null };
    }
    const enOracle = await Promise.all(aptos.map((x) => contactosDe(x.documento)));
    const descartados: Record<string, unknown>[] = [];
    const sinOracle: string[] = [];
    for (let i = 0; i < aptos.length; i++) {
      const cs = enOracle[i];
      const x = aptos[i];
      if (!cs.length) {
        sinOracle.push(x.documento);
        marcar(x.documento, "no está en Oracle");
        continue;
      }
      const contactable = cs.find((k) => !k.noContactar);
      if (!contactable) {
        descartados.push({ dni: x.documento, coincidencia: pct(x.similitud), motivo: "DoNotContactFlag = Y" });
        marcar(x.documento, "descartado: no desea ser contactado");
        continue;
      }
      marcar(x.documento, `ELEGIDO · contacto ${contactable.partyNumber}`);
      return {
        detalle: {
          ...base,
          evaluados: aptos.length,
          descartados_no_contactar: descartados,
          no_estan_en_oracle: sinOracle,
          mejor: { dni: x.documento, coincidencia: pct(x.similitud), peor_palabra: pct(x.peorPalabra ?? 1), en_oracle: true, party_number: contactable.partyNumber },
          nombre_oficial: x.nombre,
          candidatos: revision,
        },
        valor: { cand: x, contacto: contactable },
      };
    }
    return {
      detalle: { ...base, evaluados: aptos.length, ninguno_en_oracle: true, descartados_no_contactar: descartados, no_estan_en_oracle: sinOracle, candidatos: revision },
      valor: null,
    };
  }
}

/** Tiempo máximo para buscar el correo en Oracle antes de preguntarle a la IA sin ese dato. */
const ESPERA_CORREO_ORACLE_MS = 8_000;

/** Los contactos con ese correo, con el titular real de su DNI: en Oracle el nombre puede ser el que alguien escribió en un formulario. */
export async function conNombreOficial(contactos: PersonaRevisada[], titular: PersonaRevisada | null): Promise<EntradaRevision["contactos_oracle"]> {
  return Promise.all(
    contactos.slice(0, 5).map(async (c) => {
      const dni = dniValido(c.dni);
      const oficial = !dni ? null : dni === titular?.dni ? titular.nombre : ((await buscarOficial(dni).catch(() => null))?.oficial?.nombre ?? null);
      return { ...c, nombre_oficial_de_ese_dni: oficial, coincide_en: ["correo"] };
    }),
  );
}

/** Junta lo que se sabe del lead para la IA (ver revision-ia.ts). */
async function reunirEvidencia(lead: LeadIdentidad, nombreLead: string, validacion: Record<string, unknown>, candidatos: Candidato[]): Promise<{ entrada: EntradaRevision; contactosConEseCorreo: number | string }> {
  const dni = normalizarDni(lead.dni) || lead.dni.trim();
  const correo = (lead.correo ?? "").trim();
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const enOracle = correo
    ? await Promise.race([
        contactosPorCorreo(correo).catch(() => null),
        new Promise<null>((r) => {
          reloj = setTimeout(() => r(null), ESPERA_CORREO_ORACLE_MS);
        }),
      ])
    : [];
  clearTimeout(reloj);
  const oficial = typeof validacion.nombre_oficial === "string" ? validacion.nombre_oficial : null;
  const entrada: EntradaRevision = {
    escrito: { nombre: nombreLead, dni, correo },
    titular_del_dni_escrito: oficial ? { dni, nombre: oficial } : null,
    candidatos_por_nombre: candidatos.map((c) => ({ dni: c.documento, nombre: c.nombre })),
    contactos_oracle: await conNombreOficial((enOracle ?? []).map((c) => ({ dni: c.documento.trim(), nombre: c.nombre })), oficial ? { dni, nombre: oficial } : null),
  };
  return { entrada, contactosConEseCorreo: enOracle ? enOracle.length : "Oracle no respondió a tiempo" };
}

/**
 * REVISAR_CON_IA («Evaluación»): de quién cree la IA que es la solicitud. Nunca detiene el flujo: sin clave, sin saldo o
 * sin respuesta queda OMITIDO con el motivo y `valor` null (se notifica al cliente). `validacion` = el detalle de VALIDAR_DNI.
 */
export function pasoRevisarConIa(eventos: EventoPaso[], lead: LeadIdentidad, validacion: Record<string, unknown>, candidatos: Candidato[]) {
  return correr<{ entrada: EntradaRevision; evaluacion: RespuestaIa } | null>(eventos, "REVISAR_CON_IA", async () => {
    if (!revisionIaConfigurada()) return { resultado: "OMITIDO", detalle: { motivo: "Falta configurar la clave de OpenAI (OPENAI_API_KEY)" }, valor: null };
    const { entrada, contactosConEseCorreo } = await reunirEvidencia(lead, lead.nombre.replace(/\s+/g, " ").trim(), validacion, candidatos);
    const ia: Evaluacion = await revisarConIa(entrada);
    const detalle = { ...ia, contactos_con_ese_correo: contactosConEseCorreo };
    if (ia.error !== undefined) return { resultado: "OMITIDO", detalle: { motivo: `La IA no respondió: ${ia.error}`, ...detalle }, valor: null };
    return { detalle, valor: { entrada, evaluacion: ia } };
  });
}

/** El DNI con el que sigue la solicitud tras la decisión. */
export interface Elegido {
  dni: string;
  nombre: string;
  coincidencia: number;
  fuente: string;
}

/** Lo que consulta la decisión fuera de este archivo (las pruebas lo reemplazan). */
export interface FuentesDecision {
  titular: (dni: string) => Promise<string | null>;
  contactos: (dni: string) => Promise<{ noContactar: boolean }[]>;
  decidir: typeof decidirConIa;
}
const FUENTES_DECISION: FuentesDecision = {
  titular: async (dni) => (await buscarOficial(dni).catch(() => null))?.oficial?.nombre ?? null,
  contactos: (dni) => contactosPorDocumento(variantesDni(dni)),
  decidir: decidirConIa,
};

/**
 * DECIDIR_CON_IA («Decisión»): si la solicitud sigue y con qué DNI (null = se notifica al cliente).
 * - Evaluación SEGURO → sigue. Si el DNI solo aparece en Oracle, su nombre oficial tiene que pasar la regla del 80%; si no, se
 *   trata como PROBABLE.
 * - PROBABLE → una segunda IA reevalúa con más razonamiento y decide. Si no responde, no pasa.
 * - NO_SE_SABE → no pasa.
 * - Sin evaluación (la IA no respondió) → no pasa.
 * Siempre: el DNI elegido tiene titular conocido y, si es distinto al escrito, su contacto no pidió «no contactar».
 */
export function pasoDecidirConIa(
  eventos: EventoPaso[],
  revision: { entrada: EntradaRevision; evaluacion: RespuestaIa } | null,
  fuentes: FuentesDecision = FUENTES_DECISION,
) {
  return correr<Elegido | null>(eventos, "DECIDIR_CON_IA", async () => {
    if (!revision) return { resultado: "OMITIDO", detalle: { motivo: "La IA no evaluó: se notifica al cliente", pasa: false }, valor: null };
    const { entrada, evaluacion } = revision;
    const noPasa = (motivo: string, extra: Record<string, unknown> = {}) => ({ detalle: { pasa: false, evaluacion: evaluacion.decision, motivo, ...extra }, valor: null });
    if (evaluacion.decision === "NO_SE_SABE" || !evaluacion.dni) return noPasa(evaluacion.motivo);

    const escrito = entrada.escrito;
    const titularDe = async (dni: string) =>
      (entrada.titular_del_dni_escrito?.dni === dni ? entrada.titular_del_dni_escrito.nombre : null) ??
      entrada.candidatos_por_nombre.find((c) => c.dni === dni)?.nombre ??
      entrada.contactos_oracle.find((c) => c.dni === dni)?.nombre_oficial_de_ese_dni ??
      (await fuentes.titular(dni));

    let dni = evaluacion.dni;
    let nombre = await titularDe(dni);
    let motivo = evaluacion.motivo;
    let segunda: Record<string, unknown> | undefined;
    const loVioLaIa = entrada.titular_del_dni_escrito?.dni === dni || entrada.candidatos_por_nombre.some((c) => c.dni === dni);
    const confirmado = !!nombre && (loVioLaIa || pasaNombre(compararNombre(escrito.nombre, nombre)));
    if (evaluacion.decision !== "SEGURO" || !confirmado) {
      const d = await fuentes.decidir(entrada, evaluacion, nombre ? { dni, nombre } : null);
      segunda = { ...d };
      if (d.error !== undefined) return noPasa(`La segunda revisión no respondió: ${d.error}`, { segunda_revision: segunda });
      if (d.decision !== "PASA" || !d.dni) return noPasa(d.motivo, { segunda_revision: segunda });
      motivo = d.motivo;
      if (d.dni !== dni) {
        dni = d.dni;
        nombre = await titularDe(dni);
      }
    }
    const extra = { dni, ...(segunda ? { segunda_revision: segunda } : {}) };
    if (!nombre) return noPasa(`No se pudo comprobar el nombre oficial del DNI ${dni}`, extra);
    if (dni !== escrito.dni) {
      const cs = await fuentes.contactos(dni);
      if (cs.length && cs.every((c) => c.noContactar)) return noPasa("Esa persona pidió no ser contactada (DoNotContactFlag = Y)", extra);
    }
    const coincidencia = compararNombre(escrito.nombre, nombre).puntaje;
    return {
      detalle: { pasa: true, evaluacion: evaluacion.decision, motivo, ...extra, dni_cambiado: dni !== escrito.dni, nombre_oficial: nombre, coincidencia: pct(coincidencia) },
      valor: { dni, nombre, coincidencia, fuente: segunda ? "Decisión IA (segunda revisión)" : "Decisión IA" },
    };
  });
}

/**
 * Nombre separado del DNI que se eligió buscando por nombre (el padrón solo trae el nombre junto): se pregunta a la
 * API de RENIEC. Si no responde o no lo tiene, null y se guarda junto, como antes.
 */
async function separadoDeApi(dni: string): Promise<NombrePartido | null> {
  if (!apiReniecConfigurada()) return null;
  const r = await buscarDniExterno(dni).catch(() => null);
  if (!r || "error" in r || !r.encontrado) return null;
  const o = oficialDeFicha(r.ficha);
  return o.separado ? o.partido : null;
}

/** `umbral` = el configurado para CONFIRMAR_DNI_ORACLE (null = 80%). */
export async function validarDni(lead: LeadIdentidad, umbral?: number | null): Promise<{ eventos: EventoPaso[]; salida: SalidaDni }> {
  const eventos: EventoPaso[] = [];
  const nombreLead = lead.nombre.replace(/\s+/g, " ").trim();

  const v = await pasoValidarDni(eventos, lead.dni, nombreLead);
  if (!v.ok) return { eventos, salida: { estado: "ERROR", paso: "VALIDAR_DNI", motivo: v.motivo } };
  if (v.valor) {
    const o = v.valor;
    return {
      eventos,
      salida: { estado: "VALIDADO", dni: o.dni, nombreOficial: o.nombre, partido: partidoParaGuardar(o.nombre, nombreLead, o.separado ? o.partido : null), coincidencia: o.coincidencia, fuente: o.fuente },
    };
  }

  const ext = pasoDocumentoExtranjero(eventos, lead.dni);
  if (!ext.peruano) return { eventos, salida: { estado: "EXTRANJERO", documento: ext.documento, digitos: ext.digitos } };

  const b = await pasoBuscarDni(eventos, nombreLead);
  if (!b.ok) return { eventos, salida: { estado: "ERROR", paso: "BUSCAR_DNI_POR_NOMBRE", motivo: b.motivo } };

  const c = await pasoConfirmarDni(eventos, lead.dni, b.valor, umbral);
  if (!c.ok) return { eventos, salida: { estado: "ERROR", paso: "CONFIRMAR_DNI_ORACLE", motivo: c.motivo } };

  if (c.valor) {
    const x = c.valor.cand;
    return {
      eventos,
      salida: {
        estado: "CORREGIDO",
        dni: x.documento,
        nombreOficial: x.nombre,
        partido: partidoParaGuardar(x.nombre, nombreLead, await separadoDeApi(x.documento)),
        coincidencia: x.similitud,
        fuente: "Padrón SUNAT (búsqueda por nombre)",
        umbral: umbralDni(umbral).valor,
      },
    };
  }

  // La IA solo entra si la regla del 80% no lo resolvió, justo antes de avisar al cliente.
  const r = await pasoRevisarConIa(eventos, lead, eventos[0].detalle, b.valor);
  const d = await pasoDecidirConIa(eventos, r.ok ? r.valor : null);
  if (!d.ok) return { eventos, salida: { estado: "ERROR", paso: "DECIDIR_CON_IA", motivo: d.motivo } };
  if (d.valor) {
    const x = d.valor;
    return {
      eventos,
      salida: {
        estado: x.dni === normalizarDni(lead.dni) ? "VALIDADO" : "CORREGIDO",
        dni: x.dni,
        nombreOficial: x.nombre,
        partido: partidoParaGuardar(x.nombre, nombreLead, await separadoDeApi(x.dni)),
        coincidencia: x.coincidencia,
        fuente: x.fuente,
      },
    };
  }

  // NOTIFICAR_DNI: lo envía el worker.
  const motivo = eventos[0].detalle.falta_dni
    ? "No registró su DNI y no se pudo identificar por su nombre"
    : String((eventos[0].detalle.motivo as string | undefined) ?? "El DNI no pasó la validación");
  anotar(eventos, { paso: "NOTIFICAR_DNI", resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: NOTIFICACION_PENDIENTE } });
  return { eventos, salida: { estado: "NO_PASA", motivo } };
}

/* ── Rama RUC ────────────────────────────────────────────────────────────── */

/** TIENE_RUC: si el lead no trae RUC se salta la rama. */
export function pasoTieneRuc(eventos: EventoPaso[], crudo: string): boolean {
  anotar(eventos, { paso: "TIENE_RUC", resultado: "OK", duracion_ms: 0, detalle: { tiene_ruc: !!crudo, ...(crudo ? { ruc: crudo } : {}) } });
  return !!crudo;
}

/** Solo los RUC que empiezan con 20 (empresas peruanas) se validan; cualquier otro sigue sin tocarse. */
export const PREFIJO_RUC_VALIDADO = "20";

/**
 * VALIDAR_RUC: solo si el RUC existe. Empieza con 20 → tiene que ser un RUC válido (dígito verificador) y estar en el
 * padrón de SUNAT; no se compara el nombre de la empresa. Cualquier otro (10, extranjero…) sigue igual, sin validar.
 */
export type ValorRuc = { tipo: "OMITIDO"; ruc: string } | { tipo: "VALIDADO"; ruc: string; razonSocial: string; estadoSunat: string | null };

export function pasoValidarRuc(eventos: EventoPaso[], crudo: string) {
  return correr<ValorRuc | null>(eventos, "VALIDAR_RUC", async () => {
    const digitos = crudo.replace(/\D/g, "");
    if (!digitos.startsWith(PREFIJO_RUC_VALIDADO)) {
      return {
        detalle: { ruc: crudo, valido: true, validado: false, motivo: `No empieza con ${PREFIJO_RUC_VALIDADO} (no es una empresa peruana): sigue sin validar` },
        valor: { tipo: "OMITIDO" as const, ruc: crudo },
      };
    }
    const ruc = rucValido(digitos);
    if (!ruc) return { detalle: { ruc: crudo, valido: false, ruc_existe: false, motivo: "RUC con formato o dígito verificador inválido" }, valor: null };
    const ficha = await buscarRuc(ruc);
    if (!ficha) return { detalle: { ruc, valido: false, ruc_existe: false, motivo: `El RUC ${ruc} no está en el padrón de SUNAT` }, valor: null };
    return {
      detalle: {
        ruc,
        valido: true,
        validado: true,
        ruc_existe: true,
        razon_social: ficha.razonSocial,
        estado_sunat: ficha.estado,
        condicion_sunat: ficha.condicion,
      },
      valor: { tipo: "VALIDADO" as const, ruc, razonSocial: ficha.razonSocial, estadoSunat: ficha.estado },
    };
  });
}

export async function validarRuc(lead: LeadIdentidad): Promise<{ eventos: EventoPaso[]; salida: SalidaRuc }> {
  const eventos: EventoPaso[] = [];
  const crudo = lead.ruc.trim();

  if (!pasoTieneRuc(eventos, crudo)) return { eventos, salida: { estado: "SIN_RUC" } };

  const v = await pasoValidarRuc(eventos, crudo);
  if (!v.ok) return { eventos, salida: { estado: "ERROR", paso: "VALIDAR_RUC", motivo: v.motivo } };
  if (v.valor?.tipo === "VALIDADO") return { eventos, salida: { estado: "VALIDADO", ruc: v.valor.ruc, razonSocial: v.valor.razonSocial, estadoSunat: v.valor.estadoSunat } };
  if (v.valor) return { eventos, salida: { estado: "OMITIDO", ruc: v.valor.ruc } };

  // NOTIFICAR_RUC: lo envía el worker.
  const motivo = String((eventos[1]?.detalle.motivo as string | undefined) ?? "El RUC no existe");
  anotar(eventos, { paso: "NOTIFICAR_RUC", resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: NOTIFICACION_PENDIENTE } });
  return { eventos, salida: { estado: "NO_PASA", motivo } };
}

/* ── Rama contacto (correo y teléfono) ───────────────────────────────────── */

export interface SalidaContacto {
  /** null = no se probó en esta ejecución (prueba unitaria del otro paso). */
  correoValido: boolean | null;
  telefonoValido: boolean | null;
  /** id del mensaje de confirmación (para volver a consultar su entrega). */
  telefonoPruebaId: string | null;
}

/** VALIDAR_CORREO, unitario: nunca falla, el resultado es la marca true/false. */
export async function validarCorreo(lead: LeadIdentidad): Promise<{ evento: EventoPaso; valido: boolean }> {
  const t0 = Date.now();
  const r = await probarCorreo(lead.correo ?? "", lead.nombre);
  return { evento: { paso: "VALIDAR_CORREO", resultado: "OK", duracion_ms: Date.now() - t0, detalle: r.detalle }, valido: r.valido };
}

/** VALIDAR_TELEFONO, unitario: WhatsApp de confirmación. `telefonoPrueba` lo manda a ese número (Test). */
export async function validarTelefono(lead: LeadIdentidad, telefonoPrueba?: string): Promise<{ evento: EventoPaso; valido: boolean; messageId: string | null }> {
  const t0 = Date.now();
  // Test: los mensajes solo van a tu celular. Un número distinto (ficticio) no se puede comprobar: queda inválido sin
  // escribirle a nadie, como pasaría con un celular ajeno o inexistente en Prod.
  if (telefonoPrueba && (lead.celular ?? "").replace(/\D/g, "") && !(lead.celular ?? "").replace(/\D/g, "").endsWith(telefonoPrueba.slice(-9))) {
    return {
      evento: { paso: "VALIDAR_TELEFONO", resultado: "OK", duracion_ms: 0, detalle: { telefono: lead.celular, valido: false, ficticio: true, motivo: "Test: celular ficticio, se toma como inválido sin enviarle nada" } },
      valido: false,
      messageId: null,
    };
  }
  // Sale del mismo número de WhatsApp que usará el asesor: el de la cartera del programa (23/12/2026).
  const remitente = await remitenteDePrograma(lead.programa, remitenteConfirmacion());
  const r = await probarTelefono(lead.celular ?? "", lead.nombre, telefonoPrueba, remitente.numero);
  const detalle = { ...r.detalle, remitente: remitente.numero, remitente_cartera: remitente.cartera, ...(remitente.motivo ? { remitente_motivo: remitente.motivo } : {}) };
  return { evento: { paso: "VALIDAR_TELEFONO", resultado: "OK", duracion_ms: Date.now() - t0, detalle }, valido: r.valido, messageId: r.messageId };
}

/** CONTACTO_VALIDO (→ SIN_CONTACTO_VALIDO si ninguno sirve): decide con las dos marcas, sin enviar nada. */
export function pasoDecisionContacto(eventos: EventoPaso[], correoValido: boolean, telefonoValido: boolean, extra: Record<string, unknown> = {}) {
  const alguno = correoValido || telefonoValido;
  anotar(eventos, {
    paso: "CONTACTO_VALIDO",
    resultado: "OK",
    duracion_ms: 0,
    detalle: { correo_valido: correoValido, ...extra, telefono_valido: telefonoValido, alguno_valido: alguno },
  });
  if (!alguno) {
    anotar(eventos, {
      paso: "SIN_CONTACTO_VALIDO",
      resultado: "OK",
      duracion_ms: 0,
      detalle: { motivo: "Ni el correo ni el teléfono son válidos: sale de la cola y no se crea nada en Oracle" },
    });
  }
}

/**
 * VALIDAR_TELEFONO → VALIDAR_CORREO → CONTACTO_VALIDO (→ SIN_CONTACTO_VALIDO si ninguno sirve).
 * Las dos pruebas corren a la par. El WhatsApp suele confirmar antes (~17 s) que el correo (espera del rebote, ~45 s):
 * al observador se le avisa primero el teléfono y, cuando termina, el correo. Así la ficha del lienzo espera en
 * Validar teléfono lo que tarda el WhatsApp y el resto en Validar correo, en vez de quedarse todo el tiempo en uno.
 * `telefonoPrevio` / `correoPrevio` (un booleano) salta esa prueba y usa ese resultado: es lo que pasa al mover una
 * solicitud a Validar correo (se reutiliza el teléfono).
 */
export async function validarContacto(
  lead: LeadIdentidad,
  opciones: { telefonoPrueba?: string; correoPrevio?: boolean; telefonoPrevio?: boolean } = {},
): Promise<{ eventos: EventoPaso[]; salida: SalidaContacto }> {
  const eventos: EventoPaso[] = [];
  const obs = observador.getStore();
  const probarTelefono = opciones.telefonoPrevio === undefined;
  const probarCorreoAhora = opciones.correoPrevio === undefined;
  // Corren a la par, pero se avisan en orden: primero el correo, después el teléfono (pedido del usuario, 03/12/2026).
  obs?.inicio(probarCorreoAhora ? "VALIDAR_CORREO" : "VALIDAR_TELEFONO");
  const [c, t] = await Promise.all([
    probarCorreoAhora
      ? validarCorreo(lead).then((r) => {
          obs?.fin(r.evento);
          if (probarTelefono) obs?.inicio("VALIDAR_TELEFONO");
          return r;
        })
      : null,
    probarTelefono ? validarTelefono(lead, opciones.telefonoPrueba) : null,
  ]);
  // El teléfono se avisa al final aunque haya terminado antes que el correo.
  if (t) obs?.fin(t.evento);
  if (c) eventos.push(c.evento);
  if (t) eventos.push(t.evento);
  const telefonoValido = t ? t.valido : opciones.telefonoPrevio!;
  const correoValido = c ? c.valido : opciones.correoPrevio!;
  const previo = { ...(c ? {} : { correo: "resultado anterior de la solicitud" }), ...(t ? {} : { telefono: "resultado anterior de la solicitud" }) };
  pasoDecisionContacto(eventos, correoValido, telefonoValido, previo);
  return { eventos, salida: { correoValido, telefonoValido, telefonoPruebaId: t ? t.messageId : null } };
}

/* ── Contacto en Oracle ──────────────────────────────────────────────────── */

/**
 * NO_EXISTE = nadie en Oracle tiene ese DNI → CREAR_CONTACTO · EXISTE = uno → ACTUALIZAR_CONTACTO ·
 * DUPLICADOS = dos o más (p. ej. "3040421" y "03040421") → UNIFICAR_CONTACTOS · ERROR = Oracle no
 * respondió (se reintenta: sin respuesta no se puede asegurar que no exista y crear duplicaría).
 */
export type SalidaBuscarContacto =
  | { estado: "NO_EXISTE"; siguiente: "CREAR_CONTACTO" }
  | { estado: "EXISTE"; siguiente: "ACTUALIZAR_CONTACTO"; contacto: ContactoOracle }
  | { estado: "DUPLICADOS"; siguiente: "UNIFICAR_CONTACTOS"; contactos: ContactoOracle[] }
  | { estado: "ERROR"; motivo: string };

/**
 * BUSCAR_CONTACTO: verifica que no exista nadie en Oracle (Contact, PersonDEO_CTRNrodedocumento_c)
 * con ese DNI. Igualdad exacta contra el DNI con y sin ceros a la izquierda (3040421 y 03040421),
 * nunca "contiene". `dni` = el que dejó la identidad (el corregido, si se corrigió).
 */
export async function buscarContacto(dni: string): Promise<{ evento: EventoPaso; salida: SalidaBuscarContacto }> {
  const t0 = Date.now();
  const documento = normalizarDni(dni).toUpperCase();
  const variantes = /^\d+$/.test(documento) ? variantesDni(documento) : [documento];
  let contactos: ContactoOracle[];
  try {
    if (!documento) throw new Error("Falta el DNI");
    contactos = await contactosPorDocumento(variantes);
  } catch (e) {
    const motivo = `No se pudo buscar el contacto en Oracle: ${mensaje(e)}`;
    return { evento: { paso: "BUSCAR_CONTACTO", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { dni: documento, busqueda_exacta: variantes, error: motivo } }, salida: { estado: "ERROR", motivo } };
  }
  const salida: Exclude<SalidaBuscarContacto, { estado: "ERROR" }> = !contactos.length
    ? { estado: "NO_EXISTE", siguiente: "CREAR_CONTACTO" }
    : contactos.length === 1
      ? { estado: "EXISTE", siguiente: "ACTUALIZAR_CONTACTO", contacto: contactos[0] }
      : { estado: "DUPLICADOS", siguiente: "UNIFICAR_CONTACTOS", contactos };
  return {
    evento: {
      paso: "BUSCAR_CONTACTO",
      resultado: "OK",
      duracion_ms: Date.now() - t0,
      detalle: {
        dni: documento,
        busqueda_exacta: variantes,
        encontrados: contactos.length,
        existe: contactos.length > 0,
        siguiente: salida.siguiente,
        ...(contactos.length
          ? { contactos: contactos.map((c) => ({ party_id: c.partyId, party_number: c.partyNumber, nombre: c.nombre, documento: c.documento, tipo_documento: c.tipoDocumento })) }
          : {}),
      },
    },
    salida,
  };
}

/* ── Las ramas juntas ────────────────────────────────────────────────────── */

/**
 * CORREO / TELEFONO = un solo paso (prueba unitaria) · CONTACTO = los dos y la decisión ·
 * DNI / RUC / AMBOS = identidad · TODO = contacto y luego identidad.
 */
export type QuePrueba = "CORREO" | "TELEFONO" | "CONTACTO" | "DNI" | "RUC" | "AMBOS" | "TODO";

export interface ResultadoIdentidad {
  eventos: EventoPaso[];
  contacto: SalidaContacto | null;
  dni: SalidaDni | null;
  ruc: SalidaRuc | null;
  /**
   * PASA = sigue el flujo · EN_ESPERA = se notifica al cliente · SIN_CONTACTO = ni correo ni teléfono
   * válidos, sale de la cola · ERROR = fallo técnico (reintentable) · MARCA = prueba unitaria de
   * correo o teléfono: solo deja la marca true/false, no decide nada.
   */
  final: "PASA" | "EN_ESPERA" | "SIN_CONTACTO" | "ERROR" | "MARCA";
  /** Paso donde quedó la solicitud si no pasa. */
  pasoFinal: PasoId;
  motivo: string | null;
}

export async function ejecutarIdentidad(
  lead: LeadIdentidad,
  que: QuePrueba,
  opciones: { telefonoPrueba?: string; correoPrevio?: boolean; telefonoPrevio?: boolean; umbralDni?: number | null } = {},
): Promise<ResultadoIdentidad> {
  if (que === "CORREO") {
    const c = await validarCorreo(lead);
    const contacto = { correoValido: c.valido, telefonoValido: null, telefonoPruebaId: null };
    return { eventos: [c.evento], contacto, dni: null, ruc: null, final: "MARCA", pasoFinal: "VALIDAR_CORREO", motivo: null };
  }
  if (que === "TELEFONO") {
    const t = await validarTelefono(lead, opciones.telefonoPrueba);
    const contacto = { correoValido: null, telefonoValido: t.valido, telefonoPruebaId: t.messageId };
    return { eventos: [t.evento], contacto, dni: null, ruc: null, final: "MARCA", pasoFinal: "VALIDAR_TELEFONO", motivo: null };
  }
  const eventos: EventoPaso[] = [];
  let contacto: SalidaContacto | null = null;
  if (que === "CONTACTO" || que === "TODO") {
    const r = await validarContacto(lead, opciones);
    eventos.push(...r.eventos);
    contacto = r.salida;
    if (!contacto.correoValido && !contacto.telefonoValido) {
      return { eventos, contacto, dni: null, ruc: null, final: "SIN_CONTACTO", pasoFinal: "SIN_CONTACTO_VALIDO", motivo: "Ningún campo válido: ni el correo ni el teléfono" };
    }
    if (que === "CONTACTO") return { eventos, contacto, dni: null, ruc: null, final: "PASA", pasoFinal: "VALIDAR_DNI", motivo: null };
  }
  let dni: SalidaDni | null = null;
  if (que !== "RUC") {
    const r = await validarDni(lead, opciones.umbralDni);
    eventos.push(...r.eventos);
    dni = r.salida;
    if (dni.estado === "ERROR") return { eventos, contacto, dni, ruc: null, final: "ERROR", pasoFinal: dni.paso, motivo: dni.motivo };
    if (dni.estado === "NO_PASA") return { eventos, contacto, dni, ruc: null, final: "EN_ESPERA", pasoFinal: "NOTIFICAR_DNI", motivo: dni.motivo };
  }
  let ruc: SalidaRuc | null = null;
  if (que !== "DNI") {
    const r = await validarRuc(lead);
    eventos.push(...r.eventos);
    ruc = r.salida;
    if (ruc.estado === "ERROR") return { eventos, contacto, dni, ruc, final: "ERROR", pasoFinal: ruc.paso, motivo: ruc.motivo };
    if (ruc.estado === "NO_PASA") return { eventos, contacto, dni, ruc, final: "EN_ESPERA", pasoFinal: "NOTIFICAR_RUC", motivo: ruc.motivo };
  }
  return { eventos, contacto, dni, ruc, final: "PASA", pasoFinal: "ES_CORRECCION", motivo: null };
}
