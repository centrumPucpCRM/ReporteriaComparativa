/**
 * Pasos de contacto del flujo Eloqua → Oracle (server-only), después de BUSCAR_CONTACTO:
 *
 *   NO_EXISTE → CREAR_CONTACTO · EXISTE → ACTUALIZAR_CONTACTO · DUPLICADOS → UNIFICAR_CONTACTOS (eloqua-oracle-unificar.ts) → ACTUALIZAR_CONTACTO
 *
 * Reglas (acordadas con el usuario el 08/11/2026):
 * - Todo campo del formulario que venga con valor se intenta escribir; «lo más reciente» gana (uno que no vino no
 *   borra nada). Correo y celular: solo los que pasaron la prueba; nunca se pisa un dato con uno inválido.
 * - Nombre: con identidad validada, todo el nombre oficial va en Nombres y en Apellido paterno un espacio (Oracle lo
 *   pide en su formulario). DNI y nombre solo si esta solicitud los validó y el contacto no está bloqueado.
 * - Fecha de nacimiento: la del formulario; al crear sin ella, 2000-01-01.
 * - Cuenta: con RUC validado, la cuenta con ese RUC (DUNSNumber; la más antigua si hay varias) o se crea.
 * - Si Oracle rechaza un campo, se aísla (los demás se guardan) y se explica en `detalle.campos` en palabras simples.
 *   Falla lo esencial (persona, documento, nombre, cuenta) → ERROR; solo adicionales → OK con observaciones.
 * - CTREloquaControlDeActualizacion_c solo se manda (false) si está activa, y antes que todo: el trigger Groovy
 *   ELOQUA_AntesDeActualizarContacto se dispara con cualquier cambio y, con la bandera activa, crearía leads.
 *   Con la bandera ya en false, mandarla hace que Oracle responda 500 (probado el 01/11/2026).
 * - Si a Eloqua le falta correo o celular (o vino inválido), se recupera del contacto para el resto del flujo,
 *   salvo que el contacto haya marcado que no desea contacto por ese canal.
 *
 * Las marcas de validación (DNI, nombre y RUC validados, correo y teléfono válidos, fecha) se intentan escribir siempre,
 * cada una por separado, y la respuesta de Oracle queda en el evento (`marcas`), sea OK o error: así se ve en cada
 * solicitud si el campo ya existe en Oracle. Nunca detienen el flujo. Ver `MARCAS_VALIDACION`.
 */
import { campoPayload, normalizarDni } from "@/lib/eloqua-oracle";
import { CAMPOS_CONTACTO_EXTRA, LLAVES_NO_ESCRITAS, fechaIso, type CampoContactoExtra } from "@/lib/eloqua-oracle-formularios";
import type { EventoPaso } from "@/lib/identidad/pasos";
import {
  actualizarContactoOracle,
  actualizarPersonaSoap,
  contactoDetalle,
  nombreSoapDePersona,
  crearCuenta,
  crearPersonaSoap,
  cuentaPorRuc,
  listaDeValores,
  type ContactoDetalle,
  type CuentaOracle,
  type PersonaNueva,
} from "@/lib/oracle-crm";

const CONTROL_TRIGGER = { PersonDEO_CTREloquaControlDeActualizacion_c: false };
/**
 * Campos del contacto en Oracle para las marcas de validación (Application Composer, objeto Persona → prefijo
 * PersonDEO_). Por confirmar con Oracle: si un nombre no existe, el evento lo registra con la respuesta de Oracle.
 */
export const MARCAS_VALIDACION = {
  dni: "PersonDEO_CTRDniValidado_c",
  nombre: "PersonDEO_CTRNombreValidado_c",
  ruc: "PersonDEO_CTRRucValidado_c",
  correo: "PersonDEO_CTRCorreoValido_c",
  telefono: "PersonDEO_CTRTelefonoValido_c",
  fecha: "PersonDEO_CTRFechaValidacion_c",
} as const;

export interface ResultadoMarca {
  campo: string;
  valor: unknown;
  resultado: "escrito" | "falló";
  /** Lo que respondió Oracle (texto original del error, o "OK"). */
  respuesta: string;
  motivo?: string;
}

/**
 * Qué marcas corresponden a esta solicitud. DNI, nombre y RUC solo se marcan en true (validados aquí): si no se
 * validaron no se mandan, para no apagar una marca de una validación anterior. Correo y teléfono, el último resultado.
 */
export function marcasDe(d: DatosContacto, ahora = new Date()): Record<string, unknown> {
  const m: Record<string, unknown> = {};
  if (d.identidadValidada) {
    m[MARCAS_VALIDACION.dni] = true;
    m[MARCAS_VALIDACION.nombre] = true;
  }
  if (d.ruc) m[MARCAS_VALIDACION.ruc] = true;
  if (typeof d.correoValido === "boolean") m[MARCAS_VALIDACION.correo] = d.correoValido;
  if (typeof d.telefonoValido === "boolean") m[MARCAS_VALIDACION.telefono] = d.telefonoValido;
  if (Object.keys(m).length) m[MARCAS_VALIDACION.fecha] = ahora.toISOString();
  return m;
}

/** Escribe cada marca por separado (una que no existe no tumba a las demás) y registra lo que respondió Oracle. */
async function escribirMarcas(partyNumber: string, d: DatosContacto): Promise<ResultadoMarca[]> {
  const out: ResultadoMarca[] = [];
  for (const [campo, valor] of Object.entries(marcasDe(d))) {
    try {
      await actualizarContactoOracle(partyNumber, { [campo]: valor });
      out.push({ campo, valor, resultado: "escrito", respuesta: "OK" });
    } catch (e) {
      const err = traducirErrorOracle(mensaje(e), campo);
      out.push({ campo, valor, resultado: "falló", respuesta: (err.original ?? mensaje(e)).slice(0, 400), motivo: err.motivo });
    }
  }
  return out;
}
/** Fecha de nacimiento cuando el formulario no la trae (acuerdo: no hay otra). */
export const FECHA_NACIMIENTO_POR_DEFECTO = "2000-01-01";
/** Datos que en Oracle viven en la dirección principal del contacto: sin dirección no se pueden escribir sueltos. */
const CAMPOS_DE_DIRECCION = ["Country", "Province", "City", "AddressLine1"];
/** Tipo de todo contacto que crea el servicio (pedido del usuario, 10/12/2026): «Cliente potencial». Al actualizar no se toca. */
export const TIPO_CONTACTO_NUEVO = "ZCA_PROSPECT";

export interface DatosContacto {
  dni: string;
  nombres: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  /** Esta solicitud validó DNI y nombre con el servicio de identidad. */
  identidadValidada: boolean;
  correo: string;
  correoValido: boolean | null;
  celular: string;
  telefonoValido: boolean | null;
  /** PersonDEO_CTRTipodedocumento_c del formulario (DNI, PASS, CE, CI). */
  tipoDocumento?: string;
  /** YYYY-MM-DD del formulario; vacío = no vino. */
  fechaNacimiento?: string;
  /** Campos de formulario (atributo de Oracle → valor ya normalizado), solo los que vinieron con valor. */
  extras?: Record<string, unknown>;
  /** Llaves que llegaron pero no se escriben en el contacto (moneda, canal: Oracle no tiene campo). */
  noEscritas?: string[];
  /** RUC validado por la identidad (para la cuenta) y su razón social oficial. */
  ruc?: string;
  razonSocial?: string;
  /** Lo que escribió la persona como empresa (respaldo de la razón social al crear la cuenta). */
  empresa?: string;
}

const t = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Un valor del payload, normalizado al tipo del campo de Oracle. undefined = no vino o no es válido. */
export function valorDeCampo(campo: CampoContactoExtra, crudo: unknown): unknown {
  if (crudo == null || crudo === "") return undefined;
  // Un campo que Eloqua no reemplazó («@{C_X1}@», también a medias: «2019 /@{C_Mes1}@») o un armado sin datos
  // («@{C_Anio1}@ /@{C_Mes1}@» con los dos vacíos llega como « /») no se escribe: pisaría el valor real (23/12/2026).
  if (typeof crudo === "string" && (crudo.includes("@{") || !/[\p{L}\p{N}]/u.test(crudo))) return undefined;
  if (campo.tipo === "booleano") {
    if (typeof crudo === "boolean") return crudo;
    const s = t(crudo).toLowerCase();
    return ["true", "y", "yes", "si", "sí", "1", "on"].includes(s) ? true : ["false", "n", "no", "0", "off"].includes(s) ? false : undefined;
  }
  if (campo.tipo === "entero") {
    const n = typeof crudo === "number" ? crudo : Number(t(crudo).replace(/[^\d-]/g, ""));
    return Number.isFinite(n) && t(crudo) !== "" ? Math.trunc(n) : undefined;
  }
  if (campo.tipo === "fecha") return fechaIso(t(crudo)) || undefined;
  return t(crudo) || undefined;
}

/**
 * El RUC que se guarda en el contacto (PersonDEO_CTRRUC_c), además de definir la cuenta: el validado por la identidad
 * o, si no se validó (no empieza con 20), el que escribió la persona. Llega en `CTRRUC_c` o `ruc` (Eloqua manda los dos).
 * Solo 11 dígitos: un campo de Eloqua sin reemplazar ("@{…}@") o un valor a medias no se escribe.
 */
export function rucDelContacto(payload: Record<string, unknown>): string {
  const i = (payload._identidad && typeof payload._identidad === "object" ? payload._identidad : {}) as Record<string, unknown>;
  const crudo = i.ruc_validado === true && t(i.ruc) ? t(i.ruc) : campoPayload(payload, "CTRRUC_c", "ruc", "RUC", "PersonDEO_CTRRUC_c");
  const ruc = crudo.replace(/[\s.-]/g, "");
  return /^\d{11}$/.test(ruc) ? ruc : "";
}

/** Largo máximo de «Compañía» (`PersonDEO_CTRCompania_c`) en Oracle. */
export const LARGO_COMPANIA = 80;

/**
 * «Compañía» del contacto (`PersonDEO_CTRCompania_c`, texto libre), como pidió Isidoro el 17/12/2026: «Empresa - RUC».
 * El campo Empresa del CRM es la cuenta (la oficial); este es el texto. Con RUC validado, la razón social de SUNAT;
 * si no, la empresa que escribió la persona, sin el RUC que Eloqua a veces le pega («BCP - 2010…», «X/2056…»).
 * Sin RUC en sus campos se usa el de 11 dígitos que venga pegado al nombre. Sin nombre no se escribe (vacío = no
 * borra). Si pasa de 80 caracteres se recorta el nombre, nunca el RUC.
 */
export function companiaDelContacto(payload: Record<string, unknown>): string {
  const i = (payload._identidad && typeof payload._identidad === "object" ? payload._identidad : {}) as Record<string, unknown>;
  const escrita = campoPayload(payload, "empresa", "razon_social", "CTRCompania_c");
  const limpia = /^@\{[^}]*\}@$/.test(escrita) ? "" : escrita;
  const pegado = limpia.match(/(?:^|[\s\-–/|:])(\d{11})\s*$/)?.[1] ?? "";
  const ruc = rucDelContacto(payload) || pegado;
  const oficial = i.ruc_validado === true && t(i.ruc) === ruc ? t(i.razon_social) : "";
  const nombre = (oficial || limpia.replace(/\s*[-–/|:]*\s*\d{11}\s*$/, "").replace(/[\s\-–/|:]+$/, "")).replace(/\s+/g, " ").trim();
  if (!nombre) return "";
  if (!ruc) return nombre.slice(0, LARGO_COMPANIA).trim();
  const sufijo = ` - ${ruc}`;
  return `${nombre.slice(0, LARGO_COMPANIA - sufijo.length).trim()}${sufijo}`;
}

/** Datos del contacto de una solicitud: el payload de Eloqua y, si pasó, lo que dejó la identidad (`_identidad`). */
export function datosContactoDeSolicitud(payload: Record<string, unknown>, dni: string, correoValido: boolean | null, telefonoValido: boolean | null): DatosContacto {
  const i = (payload._identidad && typeof payload._identidad === "object" ? payload._identidad : {}) as Record<string, unknown>;
  const validada = i.dni_validado === true && i.nombre_validado === true;
  const separado = t(i.apellido_paterno) !== "";
  const extras: Record<string, unknown> = {};
  for (const c of CAMPOS_CONTACTO_EXTRA) {
    const v = valorDeCampo(c, payload[c.llave] ?? (c.alias ? payload[c.alias] : undefined));
    if (v !== undefined) extras[c.llave] = v;
  }
  const rucValidado = i.ruc_validado === true && t(i.ruc);
  const rucContacto = rucDelContacto(payload);
  delete extras.PersonDEO_CTRRUC_c;
  if (rucContacto) extras.PersonDEO_CTRRUC_c = rucContacto;
  const compania = companiaDelContacto(payload);
  delete extras.PersonDEO_CTRCompania_c;
  if (compania) extras.PersonDEO_CTRCompania_c = compania;
  return {
    dni: normalizarDni(t(i.dni) || dni),
    nombres: validada ? t(i.nombres) : t(payload.FirstName),
    // Con identidad de la API de RENIEC: nombres y apellidos separados. Con la del padrón (nombre junto): todo en
    // Nombres y un espacio en Apellido paterno (acuerdo). Sin identidad, lo que escribió la persona.
    apellidoPaterno: validada ? (separado ? t(i.apellido_paterno) : " ") : t(payload.LastName),
    apellidoMaterno: validada ? (separado ? t(i.apellido_materno) : "") : t(payload.PersonDEO_CTRApellidoMaterno_c),
    identidadValidada: validada,
    correo: t(payload.EmailAddress),
    correoValido,
    celular: t(payload.MobileNumber),
    telefonoValido,
    tipoDocumento: (extras.PersonDEO_CTRTipodedocumento_c as string | undefined) ?? undefined,
    fechaNacimiento: (extras.DateOfBirth as string | undefined) ?? undefined,
    extras,
    noEscritas: Object.keys(LLAVES_NO_ESCRITAS).filter((k) => t(payload[k]) !== ""),
    ...(rucValidado ? { ruc: t(i.ruc), razonSocial: t(i.razon_social) } : {}),
    ...(t(payload.empresa) ? { empresa: t(payload.empresa) } : {}),
  };
}

/** Celular con el 51 adelante, solo dígitos. */
export function normalizarCelular(v: string): string {
  const d = v.replace(/\D/g, "");
  return d.length === 9 ? `51${d}` : d;
}

/** Campos de Oracle para un celular: peruano separado en código y número; otro país, crudo. */
function camposCelular(celular: string): Record<string, unknown> {
  return /^51\d{9}$/.test(celular) ? { MobileCountryCode: "51", MobileNumber: celular.slice(2) } : { RawMobileNumber: `+${celular}` };
}

const igual = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
/** Igualdad de un campo de Oracle: textos sin espacios alrededor (un " " es lo mismo que vacío), el resto como texto. */
const mismoValor = (a: unknown, b: unknown) => (a == null ? "" : String(a)).trim() === (b == null ? "" : String(b)).trim();

/* ── Errores de Oracle en palabras simples ─────────────────────────────────── */

export interface ErrorTraducido {
  motivo: string;
  original: string;
}

/** El mensaje de Oracle, traducido a algo que se entienda, sin perder el original. */
export function traducirErrorOracle(mensajeOracle: string, etiqueta?: string): ErrorTraducido {
  const m = mensajeOracle;
  const de = etiqueta ? ` «${etiqueta}»` : "";
  let motivo: string;
  if (/ya est[aá] en uso/i.test(m)) motivo = "Ese documento ya lo tiene otro contacto en Oracle (o la validación de Oracle lo da por usado)";
  else if (/formato num[eé]rico/i.test(m)) motivo = "El número de documento solo puede tener números";
  else if (/Provide a valid value for (\w+)/i.test(m)) motivo = `Oracle no aceptó el valor de${de || ` ${m.match(/Provide a valid value for (\w+)/i)![1]}`} (formato o valor inválido)`;
  else if (/(lista de valores|list of values|LOV|not a valid value|valor no es v[aá]lido|is not valid for attribute)/i.test(m)) motivo = `El valor no está en la lista de Oracle para${de || " ese campo"}`;
  else if (/Se necesita el atributo (\w+)|required|obligatori/i.test(m)) motivo = `Oracle exige un dato que no vino${m.match(/Se necesita el atributo (\w+)/i) ? `: ${m.match(/Se necesita el atributo (\w+)/i)![1]}` : ""}`;
  else if (/respondi[oó] 40[13]\b/.test(m)) motivo = "Oracle rechazó el usuario de la integración (credenciales o permisos)";
  else if (/respondi[oó] 404\b/.test(m)) motivo = "Oracle no encontró el registro (puede estar inactivo o haberse eliminado)";
  else if (/respondi[oó] 50[234]\b|timeout|TimeoutError|aborted|ECONNRESET|fetch failed|RestConnectionException/i.test(m))
    motivo = "Oracle no respondió a tiempo o un servicio que usa por dentro falló: al reintentar se vuelve a intentar";
  // Al escribir un campo, Oracle rechaza ciertos valores con un 500 sin texto (p. ej. un país que no existe).
  else if (/respondi[oó] 500\b/.test(m) && etiqueta) motivo = `Oracle rechazó el valor de${de} sin dar el motivo (error 500 sin detalle); suele pasar cuando el valor no es uno que acepte`;
  else if (/respondi[oó] 500\b/.test(m)) motivo = "Oracle tuvo un error interno (500) sin dar el motivo: al reintentar se vuelve a intentar";
  else motivo = `Oracle rechazó el cambio${de}`;
  return { motivo, original: m.slice(0, 600) };
}

/* ── Plan: qué cambia, campo por campo ──────────────────────────────────────── */

export interface Cambio {
  /** Atributo(s) de Oracle que se envían juntos (el celular son dos). */
  campos: Record<string, unknown>;
  etiqueta: string;
  /** Lo que se muestra en la tabla (p. ej. la cuenta con su nombre). */
  mostrar: string;
  /** Si falla, el paso queda en ERROR. */
  esencial?: boolean;
}

export type ResultadoCampo = "escrito" | "sin cambio" | "no enviado" | "falló";

export interface FilaCampo {
  etiqueta: string;
  valor: string;
  resultado: ResultadoCampo;
  motivo?: string;
  original?: string;
  esencial?: boolean;
}

export interface PlanContacto {
  /** Todo lo que se enviaría a Oracle junto; vacío = no hay nada que cambiar y no se escribe. */
  campos: Record<string, unknown>;
  actualizados: string[];
  omitidos: string[];
  /** Valores que usa el resto del flujo (lead, Infobip, correo al cliente). */
  correo: string;
  celular: string;
  recuperados: string[];
  /** Cada cambio por separado (para escribirlos y aislar el que falle). */
  cambios: Cambio[];
  /** Lo que no se envía: sin cambio, fuera de lista, inválido, sin campo en Oracle. */
  filas: FilaCampo[];
}

export interface OpcionesPlan {
  /** Códigos válidos por lista de Oracle; una lista que falta no se valida. */
  listas?: Map<string, Set<string>>;
  /** Cuenta del RUC validado (ya encontrada o creada). */
  cuenta?: CuentaOracle | null;
  /** Al crear: la persona ya tiene nombre, documento y fecha; Country PE si no vino. */
  creando?: boolean;
}

const mostrarValor = (v: unknown) => (typeof v === "boolean" ? (v ? "sí" : "no") : v == null ? "" : String(v));

/** Decide qué cambia sin escribir nada. */
export function planActualizarContacto(c: ContactoDetalle, d: DatosContacto, o: OpcionesPlan = {}): PlanContacto {
  const cambios: Cambio[] = [];
  const filas: FilaCampo[] = [];
  const omitidos: string[] = [];
  const recuperados: string[] = [];
  const actual = (campo: string) => c.actuales?.[campo];
  const sinCambio = (etiqueta: string, valor: string) => filas.push({ etiqueta, valor, resultado: "sin cambio", motivo: "ya tenía ese valor" });
  const noEnviado = (etiqueta: string, valor: string, motivo: string) => {
    filas.push({ etiqueta, valor, resultado: "no enviado", motivo });
    omitidos.push(`${etiqueta}: ${motivo}`);
  };

  // Identidad (al crear ya va en la persona).
  if (!o.creando) {
    if (d.identidadValidada && c.bloqueado) {
      noEnviado("DNI y nombre", `${d.dni} · ${d.nombres}`, "el contacto tiene los datos personales bloqueados");
    } else if (d.identidadValidada) {
      const identidad: [string, string, string, string][] = [
        ["DNI", "PersonDEO_CTRNrodedocumento_c", d.dni, c.documento],
        ["Nombres", "FirstName", d.nombres, c.nombres],
        ["Apellido paterno", "LastName", d.apellidoPaterno, c.apellidoPaterno],
        ["Apellido materno", "PersonDEO_CTRApellidoMaterno_c", d.apellidoMaterno, c.apellidoMaterno],
      ];
      for (const [etiqueta, campo, nuevo, actualValor] of identidad) {
        // Exacto para corregir mayúsculas y tildes; " " (espacio acordado) cuenta igual que vacío.
        const distinto = nuevo.trim() || actualValor.trim() ? nuevo.trim() !== actualValor.trim() : false;
        if (distinto) cambios.push({ campos: { [campo]: nuevo === " " ? " " : nuevo || null }, etiqueta, mostrar: nuevo === " " ? "(un espacio)" : nuevo || "(vacío)", esencial: etiqueta === "DNI" || etiqueta === "Nombres" });
        else sinCambio(etiqueta, nuevo === " " ? "(un espacio)" : nuevo);
      }
    }
  }

  // Correo y celular: solo los validados.
  const correoNuevo = d.correoValido === true ? d.correo.trim() : "";
  if (correoNuevo && !igual(correoNuevo, c.correo)) cambios.push({ campos: { EmailAddress: correoNuevo }, etiqueta: "Correo", mostrar: correoNuevo });
  else if (correoNuevo) sinCambio("Correo", correoNuevo);
  else if (d.correo.trim() && d.correoValido === false) noEnviado("Correo", d.correo.trim(), "no pasó la validación: se conserva el de Oracle");

  const celularNuevo = d.telefonoValido === true ? normalizarCelular(d.celular) : "";
  if (celularNuevo && celularNuevo !== c.celular) cambios.push({ campos: camposCelular(celularNuevo), etiqueta: "Celular", mostrar: celularNuevo });
  else if (celularNuevo) sinCambio("Celular", celularNuevo);
  else if (d.celular.trim() && d.telefonoValido === false) noEnviado("Celular", d.celular.trim(), "no pasó la validación: se conserva el de Oracle");

  // Campos de formulario: lo más reciente gana.
  const extras = { ...(d.extras ?? {}) };
  // País, ciudad, distrito y dirección viven en la dirección principal: sin dirección, Oracle responde 500 (probado el 08/11/2026).
  const sinDireccion = actual("Country") == null || actual("Country") === "";
  for (const campo of CAMPOS_CONTACTO_EXTRA) {
    const valor = extras[campo.llave];
    if (valor === undefined) continue;
    // Al crear, tipo de documento y fecha de nacimiento ya van en la persona.
    if (o.creando && (campo.llave === "PersonDEO_CTRTipodedocumento_c" || campo.llave === "DateOfBirth")) continue;
    if (sinDireccion && CAMPOS_DE_DIRECCION.includes(campo.llave)) {
      noEnviado(campo.etiqueta, mostrarValor(valor), "el contacto no tiene dirección y en Oracle este dato va en la dirección principal (pendiente)");
      continue;
    }
    const valida = campo.lista ? o.listas?.get(campo.lista) : undefined;
    if (valida && valida.size && !valida.has(String(valor))) {
      noEnviado(campo.etiqueta, mostrarValor(valor), `«${mostrarValor(valor)}» no está en la lista de Oracle para ${campo.etiqueta}`);
      continue;
    }
    if (mismoValor(valor, actual(campo.llave))) sinCambio(campo.etiqueta, mostrarValor(valor));
    else cambios.push({ campos: { [campo.llave]: valor }, etiqueta: campo.etiqueta, mostrar: mostrarValor(valor) });
  }

  // Tipo: al crear, siempre Cliente potencial (Oracle ya lo pone por defecto; se deja fijo por si cambia).
  if (o.creando) {
    if (actual("Type") === TIPO_CONTACTO_NUEVO) sinCambio("Tipo", "Cliente potencial");
    else cambios.push({ campos: { Type: TIPO_CONTACTO_NUEVO }, etiqueta: "Tipo", mostrar: "Cliente potencial" });
  }

  // Cuenta del RUC.
  if (o.cuenta) {
    const mostrar = `${o.cuenta.partyNumber} · ${o.cuenta.nombre} (RUC ${o.cuenta.ruc})`;
    if (o.cuenta.partyNumber === c.cuentaPartyNumber) sinCambio("Cuenta (empresa del RUC)", mostrar);
    else cambios.push({ campos: { AccountPartyNumber: o.cuenta.partyNumber }, etiqueta: "Cuenta (empresa del RUC)", mostrar, esencial: true });
  }

  for (const k of d.noEscritas ?? []) noEnviado(LLAVES_NO_ESCRITAS[k].etiqueta, "", LLAVES_NO_ESCRITAS[k].motivo);

  // Lo que falta o vino inválido se recupera de Oracle, salvo «no deseo» por ese canal.
  let correo = correoNuevo;
  if (!correo && c.correo) {
    if (c.noContactar || c.noEmail) omitidos.push("correo: no se recupera, el contacto no desea correos");
    else {
      correo = c.correo;
      recuperados.push("correo");
    }
  }
  let celular = celularNuevo;
  if (!celular && c.celular) {
    if (c.noContactar || c.noLlamar) omitidos.push("celular: no se recupera, el contacto no desea llamadas");
    else {
      celular = c.celular;
      recuperados.push("celular");
    }
  }

  return {
    campos: Object.assign({}, ...cambios.map((x) => x.campos)),
    actualizados: cambios.map((x) => x.etiqueta),
    omitidos,
    correo,
    celular,
    recuperados,
    cambios,
    filas,
  };
}

/* ── Escribir aislando lo que Oracle rechace ───────────────────────────────── */

/**
 * Escribe los cambios: primero todos juntos (una llamada); si Oracle rechaza, parte en mitades hasta aislar los que
 * fallan. Los que Oracle acepta quedan escritos. `escribir` recibe los atributos a enviar (inyectable en las pruebas).
 */
export async function escribirCambios(cambios: Cambio[], escribir: (campos: Record<string, unknown>) => Promise<void | string>): Promise<FilaCampo[]> {
  const filas = new Map<Cambio, FilaCampo>();
  const lote = async (grupo: Cambio[]): Promise<void> => {
    if (!grupo.length) return;
    try {
      // `escribir` puede devolver una nota (p. ej. «guardado por SOAP») que queda como motivo de esos campos.
      const nota = await escribir(Object.assign({}, ...grupo.map((x) => x.campos)));
      for (const x of grupo) filas.set(x, { etiqueta: x.etiqueta, valor: x.mostrar, resultado: "escrito", ...(nota ? { motivo: nota } : {}), ...(x.esencial ? { esencial: true } : {}) });
    } catch (e) {
      if (grupo.length === 1) {
        const x = grupo[0];
        const err = traducirErrorOracle(e instanceof Error ? e.message : String(e), x.etiqueta);
        filas.set(x, { etiqueta: x.etiqueta, valor: x.mostrar, resultado: "falló", motivo: err.motivo, original: err.original, ...(x.esencial ? { esencial: true } : {}) });
        return;
      }
      const mitad = Math.ceil(grupo.length / 2);
      await lote(grupo.slice(0, mitad));
      await lote(grupo.slice(mitad));
    }
  };
  await lote(cambios);
  return cambios.map((x) => filas.get(x)!);
}

/** Resumen para el evento: qué no se guardó y por qué, en una línea. */
export function resumenCampos(filas: FilaCampo[]): string | null {
  const malas = filas.filter((f) => f.resultado === "falló" || (f.resultado === "no enviado" && f.motivo && !/dirección principal|moneda|canal/.test(f.motivo)));
  if (!malas.length) return null;
  const enviados = filas.filter((f) => f.resultado !== "sin cambio").length;
  return `${malas.length} de ${enviados} campo(s) no se guardaron: ${malas.map((f) => `${f.etiqueta} (${f.motivo})`).join(" · ")}`;
}

/* ── Escribir el contacto (crear o actualizar) ──────────────────────────────── */

export type SalidaContacto =
  | { ok: true; partyId: string; partyNumber: string; correo: string; celular: string }
  | { ok: false; motivo: string };

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Cuenta del RUC validado: la que existe (la más antigua) o una nueva con la razón social oficial. */
async function resolverCuenta(d: DatosContacto): Promise<{ cuenta: CuentaOracle; creada: boolean }> {
  const existente = await cuentaPorRuc(d.ruc!);
  if (existente) return { cuenta: existente, creada: false };
  const cuenta = await crearCuenta({ razonSocial: d.razonSocial || d.empresa || d.ruc!, ruc: d.ruc! });
  return { cuenta, creada: true };
}

/** Las listas de Oracle de los campos que vinieron (si una no se puede leer, ese campo no se valida). */
async function listasPara(partyNumber: string, d: DatosContacto): Promise<Map<string, Set<string>>> {
  const nombres = CAMPOS_CONTACTO_EXTRA.filter((c) => c.lista && d.extras?.[c.llave] !== undefined).map((c) => c.lista!);
  const out = new Map<string, Set<string>>();
  await Promise.all(
    [...new Set(nombres)].map(async (n) => {
      try {
        out.set(n, await listaDeValores(partyNumber, n));
      } catch {
        // sin lista no se filtra: Oracle dirá si el valor no es válido
      }
    }),
  );
  return out;
}

/** Nota que queda en la tabla cuando un campo se guardó por el respaldo SOAP. */
export const NOTA_SOAP = "guardado por SOAP: por REST Oracle responde 500 en este campo";

/**
 * PATCH por REST; si falla y todos los atributos son de la persona (PersonDEO_… o fecha de nacimiento), se reintenta
 * por SOAP updatePerson (los propios con lista de valores dan 500 sin texto por REST). Si el SOAP también falla, lanza
 * con su mensaje, que explica mejor el motivo. Inyectables para las pruebas.
 */
export async function escribirConRespaldo(
  partyNumber: string,
  partyId: string,
  campos: Record<string, unknown>,
  rest: (partyNumber: string, campos: Record<string, unknown>) => Promise<void> = actualizarContactoOracle,
  soap: (partyId: string, campos: Record<string, unknown>) => Promise<void> = actualizarPersonaSoap,
): Promise<void | string> {
  try {
    await rest(partyNumber, campos);
  } catch (e) {
    const llaves = Object.keys(campos);
    if (!partyId || !llaves.length || !llaves.every((k) => nombreSoapDePersona(k))) throw e;
    await soap(partyId, campos);
    return NOTA_SOAP;
  }
}

interface Escritura {
  contacto: ContactoDetalle;
  plan: PlanContacto;
  filas: FilaCampo[];
  /** Motivo amigable si falló algo esencial. */
  errorEsencial: string | null;
  observaciones: string | null;
  cuentaCreada: boolean;
  /** Marcas de validación: qué se intentó escribir y qué respondió Oracle. */
  marcas: ResultadoMarca[];
}

/** Lee el contacto, arma el plan (con cuenta y listas) y escribe aislando fallas. */
async function escribirContacto(partyNumber: string, d: DatosContacto, creando: boolean): Promise<Escritura> {
  const contacto = await contactoDetalle(partyNumber);
  const filasPrevias: FilaCampo[] = [];
  let cuenta: CuentaOracle | null = null;
  let cuentaCreada = false;
  if (d.ruc) {
    try {
      const r = await resolverCuenta(d);
      cuenta = r.cuenta;
      cuentaCreada = r.creada;
    } catch (e) {
      const err = traducirErrorOracle(mensaje(e), "Cuenta (empresa del RUC)");
      filasPrevias.push({ etiqueta: "Cuenta (empresa del RUC)", valor: `RUC ${d.ruc}`, resultado: "falló", motivo: `no se pudo encontrar ni crear la cuenta: ${err.motivo}`, original: err.original, esencial: true });
    }
  }
  const listas = await listasPara(partyNumber, d);
  const plan = planActualizarContacto(contacto, d, { listas, cuenta, creando });

  // La bandera del trigger viejo se apaga sola y primero: si fuera en un lote que falla, el trigger crearía leads.
  // También antes de las marcas de validación: cualquier escritura en el contacto dispara ese trigger.
  const hayMarcas = Object.keys(marcasDe(d)).length > 0;
  if ((plan.cambios.length || hayMarcas) && contacto.controlEloqua) {
    try {
      await actualizarContactoOracle(partyNumber, CONTROL_TRIGGER);
      filasPrevias.push({ etiqueta: "Bandera del trigger viejo de Eloqua", valor: "false", resultado: "escrito", motivo: "estaba activa: se apagó antes de cambiar nada" });
    } catch (e) {
      const err = traducirErrorOracle(mensaje(e));
      filasPrevias.push({ etiqueta: "Bandera del trigger viejo de Eloqua", valor: "false", resultado: "falló", motivo: `no se pudo apagar, así que no se escribió nada (Oracle crearía leads): ${err.motivo}`, original: err.original, esencial: true });
      const filas = [...filasPrevias, ...plan.cambios.map((x): FilaCampo => ({ etiqueta: x.etiqueta, valor: x.mostrar, resultado: "no enviado", motivo: "no se escribió: la bandera del trigger viejo no se pudo apagar" })), ...plan.filas];
      return { contacto, plan, filas, errorEsencial: `No se pudo apagar la bandera del trigger viejo de Eloqua: ${err.motivo}`, observaciones: null, cuentaCreada, marcas: [] };
    }
  }

  const escritas = await escribirCambios(plan.cambios, (campos) => escribirConRespaldo(partyNumber, contacto.partyId, campos));
  const filas = [...filasPrevias, ...escritas, ...plan.filas];
  if (cuentaCreada && cuenta) {
    const f = filas.find((x) => x.etiqueta === "Cuenta (empresa del RUC)");
    if (f) f.motivo = `no existía una cuenta con ese RUC: se creó la ${cuenta.partyNumber}${f.motivo ? ` · ${f.motivo}` : ""}`;
  }
  const esencial = filas.find((f) => f.esencial && f.resultado === "falló");
  // Marcas de validación: se intentan siempre (salvo que falte algo esencial del contacto) y se registra la respuesta.
  const marcas = esencial ? [] : await escribirMarcas(partyNumber, d);
  return {
    contacto,
    plan,
    filas,
    errorEsencial: esencial ? `No se pudo guardar «${esencial.etiqueta}»: ${esencial.motivo}` : null,
    observaciones: resumenCampos(filas),
    cuentaCreada,
    marcas,
  };
}

const detalleEscritura = (e: Escritura) => ({
  campos: e.filas,
  ...(e.observaciones ? { observaciones: e.observaciones } : {}),
  actualizados: e.plan.actualizados,
  omitidos: e.plan.omitidos,
  recuperados_de_oracle: e.plan.recuperados,
  correo_para_el_flujo: e.plan.correo || null,
  celular_para_el_flujo: e.plan.celular || null,
  enviado: e.plan.campos,
  marcas: e.marcas.length ? e.marcas : "Nada que marcar en esta solicitud (sin validaciones nuevas)",
});

export async function actualizarContacto(partyNumber: string, d: DatosContacto): Promise<{ evento: EventoPaso; salida: SalidaContacto }> {
  const t0 = Date.now();
  const paso = "ACTUALIZAR_CONTACTO";
  try {
    const e = await escribirContacto(partyNumber, d, false);
    const detalle = { PartyNumber: partyNumber, ...detalleEscritura(e) };
    if (e.errorEsencial) {
      return { evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { ...detalle, error: e.errorEsencial, error_tipo: "VALIDACION" } }, salida: { ok: false, motivo: e.errorEsencial } };
    }
    return {
      evento: { paso, resultado: "OK", duracion_ms: Date.now() - t0, detalle },
      salida: { ok: true, partyId: e.contacto.partyId, partyNumber: e.contacto.partyNumber, correo: e.plan.correo, celular: e.plan.celular },
    };
  } catch (err) {
    const tr = traducirErrorOracle(mensaje(err));
    return {
      evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { PartyNumber: partyNumber, error: tr.motivo, error_original: tr.original, error_tipo: /40[13]|400/.test(tr.original) ? "VALIDACION" : "TEMPORAL" } },
      salida: { ok: false, motivo: tr.motivo },
    };
  }
}

/* ── Crear contacto ──────────────────────────────────────────────────────── */

/** Qué campo de la persona rechazó Oracle, según su mensaje ("" = no se sabe). */
export function culpable(mensajeOracle: string): string {
  if (/Nrodedocumento|n[uú]mero de documento/i.test(mensajeOracle)) return "N° de documento";
  if (/Tipodedocumento/i.test(mensajeOracle)) return "Tipo de documento";
  if (/DateOfBirth|nacimiento/i.test(mensajeOracle)) return "Fecha de nacimiento";
  if (/ApellidoMaterno/i.test(mensajeOracle)) return "Apellido materno";
  if (/LastName/i.test(mensajeOracle)) return "Apellido paterno";
  if (/FirstName/i.test(mensajeOracle)) return "Nombres";
  return "";
}

/** La persona que se crea por SOAP: nombre, documento y fecha de nacimiento (obligatorios en Oracle). */
export function personaNueva(d: DatosContacto): PersonaNueva {
  return {
    nombres: d.nombres,
    apellidoPaterno: d.apellidoPaterno.trim() ? d.apellidoPaterno : " ",
    apellidoMaterno: d.apellidoMaterno || undefined,
    documento: d.dni,
    tipoDocumento: d.tipoDocumento || (/^\d{8}$/.test(d.dni) ? "DNI" : undefined),
    fechaNacimiento: d.fechaNacimiento || FECHA_NACIMIENTO_POR_DEFECTO,
  };
}

/** Lo que se enviaría al crear (para la simulación del nodo): la persona por SOAP y lo que va después por REST. */
export function camposCrearContacto(d: DatosContacto): Record<string, unknown> {
  const celular = d.telefonoValido === true ? normalizarCelular(d.celular) : "";
  return {
    "1_persona_por_SOAP_createPerson": personaNueva(d),
    "2_luego_por_REST_PATCH": {
      Type: TIPO_CONTACTO_NUEVO,
      ...(d.correoValido === true && d.correo.trim() ? { EmailAddress: d.correo.trim() } : {}),
      ...(celular ? camposCelular(celular) : {}),
      ...Object.fromEntries(Object.entries(d.extras ?? {}).filter(([k]) => k !== "DateOfBirth" && k !== "PersonDEO_CTRTipodedocumento_c")),
      ...(d.ruc ? { AccountPartyNumber: `(cuenta con RUC ${d.ruc}: la más antigua o se crea)` } : {}),
    },
  };
}

/**
 * CREAR_CONTACTO: 1) la persona por SOAP con nombre, documento y fecha de nacimiento; 2) el resto (correo, celular,
 * país, campos de formulario y cuenta) por REST, aislando lo que Oracle rechace. Si 2) falla en algo esencial, el
 * contacto ya existe: el paso queda en ERROR y al reintentar Buscar contacto lo encuentra y va a Actualizar.
 */
export async function crearContacto(d: DatosContacto): Promise<{ evento: EventoPaso; salida: SalidaContacto }> {
  const t0 = Date.now();
  const paso = "CREAR_CONTACTO";
  const persona = personaNueva(d);
  const filasPersona: FilaCampo[] = [
    { etiqueta: "Nombres", valor: persona.nombres, resultado: "escrito", esencial: true },
    { etiqueta: "Apellido paterno", valor: persona.apellidoPaterno === " " ? "(un espacio)" : persona.apellidoPaterno, resultado: "escrito" },
    ...(persona.apellidoMaterno ? [{ etiqueta: "Apellido materno", valor: persona.apellidoMaterno, resultado: "escrito" as const }] : []),
    { etiqueta: "N° de documento", valor: persona.documento, resultado: "escrito", esencial: true },
    ...(persona.tipoDocumento ? [{ etiqueta: "Tipo de documento", valor: persona.tipoDocumento, resultado: "escrito" as const }] : []),
    {
      etiqueta: "Fecha de nacimiento",
      valor: persona.fechaNacimiento,
      resultado: "escrito",
      ...(d.fechaNacimiento ? {} : { motivo: "no vino en el formulario: se usó 2000-01-01 (Oracle la exige)" }),
    },
  ];
  let creada: { partyId: string; partyNumber: string };
  try {
    creada = await crearPersonaSoap(persona);
  } catch (err) {
    const tr = traducirErrorOracle(mensaje(err));
    const motivo = `No se pudo crear el contacto: ${tr.motivo}`;
    return {
      evento: {
        paso,
        resultado: "ERROR",
        duracion_ms: Date.now() - t0,
        detalle: {
          error: motivo,
          error_original: tr.original,
          error_tipo: /5\d\d|tiempo/.test(tr.motivo) ? "TEMPORAL" : "VALIDACION",
          campos: filasPersona.map((f) => ({ ...f, resultado: "falló", motivo: f.etiqueta === culpable(tr.original) ? tr.motivo : `no se creó la persona${culpable(tr.original) ? "" : `: ${tr.motivo}`}` })),
          enviado: camposCrearContacto(d),
        },
      },
      salida: { ok: false, motivo },
    };
  }

  let e: Escritura;
  try {
    e = await escribirContacto(creada.partyNumber, d, true);
  } catch (err) {
    const tr = traducirErrorOracle(mensaje(err));
    const motivo = `El contacto ${creada.partyNumber} se creó, pero no se pudo completar: ${tr.motivo}`;
    return {
      evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { PartyNumber: creada.partyNumber, PartyId: creada.partyId, error: motivo, error_original: tr.original, error_tipo: "TEMPORAL", campos: filasPersona } },
      salida: { ok: false, motivo },
    };
  }
  const detalle = {
    PartyNumber: creada.partyNumber,
    PartyId: creada.partyId,
    como: "1) persona por SOAP (createPerson: nombre, documento y fecha de nacimiento) · 2) el resto por REST (PATCH)",
    ...detalleEscritura({ ...e, filas: [...filasPersona, ...e.filas] }),
    ...(e.observaciones ? { observaciones: e.observaciones } : {}),
  };
  if (e.errorEsencial) {
    const motivo = `El contacto ${creada.partyNumber} se creó, pero ${e.errorEsencial.charAt(0).toLowerCase()}${e.errorEsencial.slice(1)}`;
    return { evento: { paso, resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { ...detalle, error: motivo, error_tipo: "VALIDACION" } }, salida: { ok: false, motivo } };
  }
  return {
    evento: { paso, resultado: "OK", duracion_ms: Date.now() - t0, detalle },
    salida: { ok: true, partyId: creada.partyId, partyNumber: creada.partyNumber, correo: e.plan.correo, celular: e.plan.celular },
  };
}
