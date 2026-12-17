/**
 * Los 4 formularios de Eloqua (más uno simple de la plataforma) y cómo cada uno se convierte en el payload que
 * recibe el servicio. Sin dependencias de servidor: lo usan «+ Probar un caso», el servicio y las pruebas.
 *
 * Contrato del payload (lo que debe mandar el webhook de Eloqua): las llaves de contacto son los nombres de atributo
 * de Oracle (`CAMPOS_CONTACTO_EXTRA`), más las de siempre (`dni`, `FirstName`, `LastName`, `EmailAddress`,
 * `MobileNumber`, `ruc`, `empresa`, `CTRSalesPrograma_c`, `CTREloquaTipoDeFormulario_c`, `CTRObservacion_c`…).
 * Los nombres de los campos de cada formulario (`firstName`, `nUmerodeDocumento1`…) son los de su HTML.
 */
import {
  ANIOS_EXPERIENCIA,
  ANIOS_EXPERIENCIA_MASINFO,
  ANIOS_FINALIZO,
  CANALES,
  CIUDADES,
  ESPECIALIDADES,
  GRADOS_ADMISION_EE,
  GRADOS_ADMISION_GRADO,
  GRADOS_MASINFO,
  INDUSTRIAS,
  INSTITUCIONES,
  MESES,
  MONEDAS,
  PAISES,
  PREFIJOS,
  TIPOS_CARGO,
  TIPOS_DOCUMENTO,
  type Opcion,
} from "./eloqua-oracle-formularios-listas";

export type { Opcion };

/* ── Campos de contacto que el servicio escribe en Oracle ─────────────────────── */

export type TipoValor = "texto" | "fecha" | "booleano" | "entero";

export interface CampoContactoExtra {
  /** Llave del payload = atributo del contacto en Oracle (REST). */
  llave: string;
  etiqueta: string;
  tipo: TipoValor;
  /** Lista de valores de Oracle contra la que se valida (`/contacts/{n}/lov/{lista}`). */
  lista?: string;
  /** Llave anterior del contrato que se sigue aceptando (p. ej. Address1 → AddressLine1). */
  alias?: string;
}

/** Lo que llega del formulario y se escribe en el contacto (además de nombre, documento, correo y celular). */
export const CAMPOS_CONTACTO_EXTRA: CampoContactoExtra[] = [
  { llave: "SalutoryIntroduction", etiqueta: "Prefijo (Sr./Sra.)", tipo: "texto", lista: "PersonPreNameAdjunctLookupVO" },
  { llave: "PersonDEO_CTRTipodedocumento_c", etiqueta: "Tipo de documento", tipo: "texto", lista: "PersonDEO_LOVVA_For_CTRTipodedocumento_c" },
  { llave: "DateOfBirth", etiqueta: "Fecha de nacimiento", tipo: "fecha" },
  { llave: "Country", etiqueta: "País de residencia", tipo: "texto", lista: "CountriesLOV" },
  { llave: "PersonDEO_CTRNacionalidad_c", etiqueta: "Nacionalidad", tipo: "texto" },
  { llave: "Province", etiqueta: "Ciudad", tipo: "texto" },
  { llave: "City", etiqueta: "Distrito", tipo: "texto" },
  { llave: "AddressLine1", etiqueta: "Dirección", tipo: "texto", alias: "Address1" },
  { llave: "PersonDEO_CTRCorreoEloqua_c", etiqueta: "Correo secundario", tipo: "texto" },
  { llave: "HomePhoneNumber", etiqueta: "Teléfono de domicilio", tipo: "texto" },
  { llave: "PersonDEO_CTRInstitucionAcademica_c", etiqueta: "Institución académica", tipo: "texto", lista: "PersonDEO_LOVVA_For_CTRInstitucionAcademica_c" },
  { llave: "PersonDEO_CTRGradoacademico_c", etiqueta: "Grado académico", tipo: "texto", lista: "PersonDEO_LOVVA_For_CTRGradoacademico_c" },
  { llave: "PersonDEO_CTREspecialidad_c", etiqueta: "Especialidad", tipo: "texto" },
  { llave: "PersonDEO_CTRAnioMesquefinalizoEstuSupe_c", etiqueta: "Año/mes en que finalizó estudios", tipo: "texto" },
  { llave: "PersonDEO_CTRIndustria_c", etiqueta: "Industria", tipo: "texto", lista: "PersonDEO_LOVVA_For_CTRIndustria_c" },
  { llave: "PersonDEO_CTRTipoDeCargo_c", etiqueta: "Tipo de cargo", tipo: "texto", lista: "PersonDEO_LOVVA_For_CTRTipoDeCargo_c" },
  { llave: "JobTitle", etiqueta: "Cargo", tipo: "texto" },
  /** Sale de `CTRRUC_c` / `ruc` del payload (ver `rucDelContacto`), no de una llave propia. Además va a la cuenta. */
  { llave: "PersonDEO_CTRRUC_c", etiqueta: "RUC", tipo: "texto" },
  /** «Empresa - RUC», armado en el servicio (ver `companiaDelContacto`); Eloqua no manda esta llave. */
  { llave: "PersonDEO_CTRCompania_c", etiqueta: "Compañía", tipo: "texto" },
  { llave: "PersonDEO_CTRAniosdeexperiencia_c", etiqueta: "Años de experiencia", tipo: "entero" },
  { llave: "PersonDEO_CTRSalarioMedioAnualWeb_c", etiqueta: "Salario medio anual", tipo: "entero" },
  { llave: "PersonDEO_CTRExalumno_c", etiqueta: "¿Estudió en PUCP o CENTRUM?", tipo: "booleano" },
  { llave: "PersonDEO_CTREresEgresadoPUCP_c", etiqueta: "¿Es egresado PUCP?", tipo: "booleano" },
  { llave: "PersonDEO_CTRAutorizoDatosPersonFinesM_c", etiqueta: "Autoriza uso de datos personales", tipo: "booleano" },
  { llave: "PersonDEO_CTRAutorizoEnvInfProgAca_c", etiqueta: "Autoriza envío de información", tipo: "booleano" },
];

/** Llegan en el payload pero no se escriben en el contacto: por qué. */
export const LLAVES_NO_ESCRITAS: Record<string, { etiqueta: string; motivo: string }> = {
  CTRMonedaSalario: { etiqueta: "Moneda del salario", motivo: "Oracle no tiene un campo para la moneda del salario" },
  CTRCanalDeAtencion: { etiqueta: "Canal por el que fue atendido", motivo: "no hay un campo de Oracle acordado para el canal (por confirmar)" },
};

/* ── Formularios ──────────────────────────────────────────────────────────────── */

export type FormularioId = "SIMPLE" | "MASINFO_EE" | "MASINFO_GRADO" | "ADMISION_EE" | "ADMISION_GRADO";

export interface CampoFormulario {
  /** Nombre del campo en el HTML del formulario (o propio en el Simple). */
  id: string;
  etiqueta: string;
  control: "texto" | "lista" | "fecha" | "casilla" | "area";
  obligatorio?: boolean;
  opciones?: Opcion[];
  ayuda?: string;
  /** Ocupa toda la fila. */
  ancho?: boolean;
}

export interface Formulario {
  id: FormularioId;
  titulo: string;
  /** CTREloquaTipoDeFormulario_c. */
  tipo: "MASINFO" | "ADMISION";
  url?: string;
  campos: CampoFormulario[];
  /** Valores de prueba precargados (tu contacto de prueba). */
  prueba: Record<string, string>;
}

const t = (id: string, etiqueta: string, extra: Partial<CampoFormulario> = {}): CampoFormulario => ({ id, etiqueta, control: "texto", ...extra });
const lista = (id: string, etiqueta: string, opciones: Opcion[], extra: Partial<CampoFormulario> = {}): CampoFormulario => ({ id, etiqueta, control: "lista", opciones, ...extra });
const casilla = (id: string, etiqueta: string, extra: Partial<CampoFormulario> = {}): CampoFormulario => ({ id, etiqueta, control: "casilla", ...extra });

const AUTORIZACIONES = [
  casilla("autorizaDatosPersonales1", "Autorizo el uso de mis datos personales", { obligatorio: true }),
  casilla("aceptaEnvioInfo1", "Autorizo el envío de información de programas"),
];
const DOCUMENTO = [
  lista("tipodedocumento1", "Tipo de documento", TIPOS_DOCUMENTO, { obligatorio: true }),
  t("nUmerodeDocumento1", "Número de documento", { obligatorio: true }),
];
const PRUEBA_BASE = {
  tipodedocumento1: "DNI",
  nUmerodeDocumento1: "73040421",
  emailAddress: "andre.zambrano.cueva@gmail.com",
  mobilePhone: "",
  autorizaDatosPersonales1: "true",
  aceptaEnvioInfo1: "true",
};
const ADMISION_COMUN = (grados: Opcion[]): CampoFormulario[] => [
  lista("dropdownMenu", "Sr-Sra-Srta", PREFIJOS, { obligatorio: true }),
  t("firstName", "Nombre", { obligatorio: true }),
  t("lastName", "Apellido paterno", { obligatorio: true }),
  t("apellidomaterno1", "Apellido materno", { obligatorio: true }),
  ...DOCUMENTO,
  { id: "fechadecumpleaNos1", etiqueta: "Fecha de nacimiento", control: "fecha", obligatorio: true, ayuda: "MM/DD/YYYY" },
  lista("pais", "País de residencia", PAISES, { obligatorio: true }),
  lista("nacionalidad", "Nacionalidad", PAISES, { obligatorio: true }),
  lista("ciudad", "Ciudad", CIUDADES),
  t("distrito1", "Distrito", { obligatorio: true }),
  t("address1", "Dirección de domicilio", { ancho: true }),
  t("emailAddress", "Correo electrónico", { obligatorio: true }),
  t("mobilePhone", "Teléfono celular", { obligatorio: true, ayuda: "vacío = el de prueba" }),
  lista("aDInstituciOnAcadEmica1", "Institución académica", INSTITUCIONES, { obligatorio: true }),
  lista("aDGradoAcadEmico1", "Grado académico", grados, { obligatorio: true }),
  lista("aDEspecialidad1", "Especialidad", ESPECIALIDADES, { obligatorio: true }),
  t("company", "Empresa", { obligatorio: true }),
  t("aDRUCNITdelaEmpresa1", "RUC / NIT de la empresa"),
  lista("industria1", "Industria", INDUSTRIAS, { obligatorio: true }),
  lista("tipodecargo1", "Tipo de cargo", TIPOS_CARGO),
  t("title", "Cargo específico", { obligatorio: true }),
  lista("dropdownMenu2", "Años de experiencia", ANIOS_EXPERIENCIA, { obligatorio: true }),
];
const PRUEBA_ADMISION = {
  ...PRUEBA_BASE,
  dropdownMenu: "MR.",
  firstName: "Andre",
  lastName: "Zambrano",
  apellidomaterno1: "Cueva",
  fechadecumpleaNos1: "02/24/2000",
  pais: "PE",
  nacionalidad: "PE",
  ciudad: "Lima",
  distrito1: "San Miguel",
  address1: "Av. Universitaria 1801",
  aDInstituciOnAcadEmica1: "P.U. Católica del Perú",
  aDGradoAcadEmico1: "Bachiller",
  aDEspecialidad1: "ADMINISTRACIÓN DE NEGOCIOS",
  company: "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU",
  aDRUCNITdelaEmpresa1: "20155945860",
  industria1: "Educación",
  tipodecargo1: "ANALISTA",
  title: "Analista de sistemas",
  dropdownMenu2: "3",
  aDEstudiOenPUCPoCENTRUM1: "true",
  aDEgresadoPUCP1: "true",
};

export const FORMULARIOS: Record<FormularioId, Formulario> = {
  SIMPLE: {
    id: "SIMPLE",
    titulo: "Simple",
    tipo: "MASINFO",
    campos: [
      t("dni", "DNI o documento", { obligatorio: true }),
      t("nombre", "Nombres y apellidos", { obligatorio: true, ancho: true }),
      t("ruc", "RUC", { ayuda: "opcional" }),
      t("empresa", "Razón social", { ayuda: "opcional" }),
      t("correo", "Correo", { ayuda: "opcional" }),
      t("celular", "Celular", { ayuda: "vacío = el de prueba" }),
    ],
    prueba: { dni: "73040421", nombre: "Andre Zambrano Cueva", correo: "andre.zambrano.cueva@gmail.com", celular: "", ruc: "", empresa: "" },
  },
  MASINFO_EE: {
    id: "MASINFO_EE",
    titulo: "Más info EE",
    tipo: "MASINFO",
    url: "https://info.centrum.pucp.edu.pe/MasInfo-EEGeneral",
    campos: [
      lista("dropdownMenu", "¿Por qué medio te contactamos?", CANALES, { obligatorio: true }),
      t("firstName", "Nombres", { obligatorio: true }),
      t("lastName", "Apellidos", { obligatorio: true }),
      ...DOCUMENTO,
      t("emailAddress", "Correo electrónico", { obligatorio: true }),
      t("mobilePhone", "Teléfono móvil", { ayuda: "vacío = el de prueba" }),
      lista("paisderesidencia1", "País de residencia", PAISES, { obligatorio: true }),
      { id: "paragraphText", etiqueta: "Comentarios adicionales", control: "area", ancho: true },
      ...AUTORIZACIONES,
    ],
    prueba: { ...PRUEBA_BASE, dropdownMenu: "WHATSAPP", firstName: "Andre", lastName: "Zambrano Cueva", paisderesidencia1: "PE", paragraphText: "Prueba Más info EE" },
  },
  MASINFO_GRADO: {
    id: "MASINFO_GRADO",
    titulo: "Más info Grado",
    tipo: "MASINFO",
    url: "https://info.centrum.pucp.edu.pe/MasInfo-GradoGeneral",
    campos: [
      lista("dropdownMenu", "¿Por qué medio te contactamos?", CANALES, { obligatorio: true }),
      t("firstName", "Nombres", { obligatorio: true }),
      t("lastName", "Apellidos", { obligatorio: true }),
      ...DOCUMENTO,
      t("emailAddress", "Correo electrónico", { obligatorio: true }),
      t("mobilePhone", "Teléfono móvil", { ayuda: "vacío = el de prueba" }),
      lista("gradoAcadEmico1", "Grado académico", GRADOS_MASINFO, { obligatorio: true }),
      lista("aNosdeexperiencia1", "Años de experiencia", ANIOS_EXPERIENCIA_MASINFO, { obligatorio: true }),
      { id: "paragraphText", etiqueta: "Comentarios adicionales", control: "area", ancho: true },
      ...AUTORIZACIONES,
    ],
    prueba: { ...PRUEBA_BASE, dropdownMenu: "WHATSAPP", firstName: "Andre", lastName: "Zambrano Cueva", gradoAcadEmico1: "Bachiller", aNosdeexperiencia1: "3", paragraphText: "Prueba Más info Grado" },
  },
  ADMISION_EE: {
    id: "ADMISION_EE",
    titulo: "Admisión EE",
    tipo: "ADMISION",
    url: "https://info.centrum.pucp.edu.pe/AD-EEGeneral",
    campos: [...ADMISION_COMUN(GRADOS_ADMISION_EE), casilla("aDEstudiOenPUCPoCENTRUM1", "¿Has llevado antes algún programa con nosotros?"), casilla("aDEgresadoPUCP1", "¿Eres egresado PUCP?"), ...AUTORIZACIONES],
    prueba: PRUEBA_ADMISION,
  },
  ADMISION_GRADO: {
    id: "ADMISION_GRADO",
    titulo: "Admisión Grado",
    tipo: "ADMISION",
    url: "https://info.centrum.pucp.edu.pe/AD-GradoGeneral",
    campos: [
      ...ADMISION_COMUN(GRADOS_ADMISION_GRADO),
      t("correoelectrOnicosecundario1", "Correo electrónico secundario", { obligatorio: true }),
      t("telEfonodedomicilio1", "Teléfono de domicilio"),
      lista("anioFinalizo", "Año que finalizó", ANIOS_FINALIZO, { obligatorio: true }),
      lista("mesFinalizo", "Mes que finalizó", MESES, { obligatorio: true }),
      lista("aDMoneda1", "Moneda de salario", MONEDAS),
      t("aDSalarioMedioAnual1", "Salario medio anual"),
      casilla("aDEstudiOenPUCPoCENTRUM1", "¿Has llevado antes algún programa con nosotros?"),
      casilla("aDEgresadoPUCP1", "¿Eres egresado PUCP?"),
      ...AUTORIZACIONES,
    ],
    prueba: { ...PRUEBA_ADMISION, correoelectrOnicosecundario1: "andre.zambrano@pucp.edu.pe", telEfonodedomicilio1: "014526000", anioFinalizo: "2022", mesFinalizo: "03", aDMoneda1: "PEN", aDSalarioMedioAnual1: "45000" },
  },
};

export const ORDEN_FORMULARIOS: FormularioId[] = ["SIMPLE", "MASINFO_EE", "MASINFO_GRADO", "ADMISION_EE", "ADMISION_GRADO"];

/* ── Del formulario al payload ────────────────────────────────────────────────── */

/** "02/24/2000" (MM/DD/YYYY, como el formulario) o "2000-02-24" → "2000-02-24". "" si no es una fecha válida. */
export function fechaIso(v: string): string {
  const s = v.trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) ?? null;
  const [y, mo, d] = m ? [Number(m[3]), Number(m[1]), Number(m[2])] : (s.match(/^(\d{4})-(\d{2})-(\d{2})$/)?.slice(1).map(Number) ?? [0, 0, 0]);
  const f = new Date(Date.UTC(y, mo - 1, d));
  if (!y || f.getUTCFullYear() !== y || f.getUTCMonth() !== mo - 1 || f.getUTCDate() !== d) return "";
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const si = (v: string | undefined) => v === "true" || v === "on" || v === "1";

/** Separa un nombre completo en nombres y apellidos (las dos últimas palabras son apellidos). */
export function partirNombreCompleto(nombre: string): { nombres: string; apellidos: string } {
  const p = nombre.trim().split(/\s+/).filter(Boolean);
  const corte = Math.max(1, p.length - 2);
  return { nombres: p.slice(0, corte).join(" "), apellidos: p.slice(corte).join(" ") };
}

export interface ExtrasPayload {
  programa: string;
  tipoAccion?: string;
  rdvLink?: string;
  /** Celular cuando el formulario lo trae vacío (el de prueba, por el candado). */
  celularPorDefecto: string;
}

/**
 * Convierte lo llenado en un formulario en el payload del contrato (lo que mandaría el webhook de Eloqua). Solo
 * pone las llaves que traen valor. `_formulario` dice de qué pestaña vino.
 */
export function payloadDeFormulario(id: FormularioId, valores: Record<string, string>, extra: ExtrasPayload): Record<string, unknown> {
  const v = (k: string) => (valores[k] ?? "").trim();
  const p: Record<string, unknown> = {};
  const poner = (llave: string, valor: unknown) => {
    if (valor !== "" && valor != null) p[llave] = valor;
  };

  if (id === "SIMPLE") {
    const { nombres, apellidos } = partirNombreCompleto(v("nombre"));
    poner("dni", v("dni"));
    poner("FirstName", nombres);
    poner("LastName", apellidos);
    poner("EmailAddress", v("correo"));
    poner("CTRRUC_c", v("ruc"));
    poner("empresa", v("empresa"));
    poner("MobileNumber", v("celular") || extra.celularPorDefecto);
  } else {
    poner("dni", v("nUmerodeDocumento1"));
    poner("PersonDEO_CTRTipodedocumento_c", v("tipodedocumento1"));
    poner("FirstName", v("firstName"));
    poner("LastName", v("lastName"));
    poner("EmailAddress", v("emailAddress"));
    poner("MobileNumber", v("mobilePhone") || extra.celularPorDefecto);
    // Las casillas siempre van (marcada = true, sin marcar = false), como las manda el formulario.
    if (FORMULARIOS[id].campos.some((c) => c.id === "autorizaDatosPersonales1")) {
      p.PersonDEO_CTRAutorizoDatosPersonFinesM_c = si(valores.autorizaDatosPersonales1);
      p.PersonDEO_CTRAutorizoEnvInfProgAca_c = si(valores.aceptaEnvioInfo1);
    }
  }

  if (id === "MASINFO_EE" || id === "MASINFO_GRADO") {
    poner("CTRCanalDeAtencion", v("dropdownMenu"));
    poner("CTRObservacion_c", v("paragraphText"));
  }
  if (id === "MASINFO_EE") poner("Country", v("paisderesidencia1"));
  if (id === "MASINFO_GRADO") {
    poner("PersonDEO_CTRGradoacademico_c", v("gradoAcadEmico1"));
    poner("PersonDEO_CTRAniosdeexperiencia_c", v("aNosdeexperiencia1") ? Number(v("aNosdeexperiencia1")) : "");
  }

  if (id === "ADMISION_EE" || id === "ADMISION_GRADO") {
    poner("SalutoryIntroduction", v("dropdownMenu"));
    poner("PersonDEO_CTRApellidoMaterno_c", v("apellidomaterno1"));
    poner("DateOfBirth", fechaIso(v("fechadecumpleaNos1")));
    poner("Country", v("pais"));
    poner("PersonDEO_CTRNacionalidad_c", v("nacionalidad"));
    poner("Province", v("ciudad"));
    poner("City", v("distrito1"));
    poner("AddressLine1", v("address1"));
    poner("PersonDEO_CTRInstitucionAcademica_c", v("aDInstituciOnAcadEmica1"));
    poner("PersonDEO_CTRGradoacademico_c", v("aDGradoAcadEmico1"));
    poner("PersonDEO_CTREspecialidad_c", v("aDEspecialidad1"));
    poner("empresa", v("company"));
    poner("CTRRUC_c", v("aDRUCNITdelaEmpresa1"));
    poner("PersonDEO_CTRIndustria_c", v("industria1"));
    poner("PersonDEO_CTRTipoDeCargo_c", v("tipodecargo1"));
    poner("JobTitle", v("title"));
    poner("PersonDEO_CTRAniosdeexperiencia_c", v("dropdownMenu2") ? Number(v("dropdownMenu2")) : "");
    p.PersonDEO_CTRExalumno_c = si(valores.aDEstudiOenPUCPoCENTRUM1);
    p.PersonDEO_CTREresEgresadoPUCP_c = si(valores.aDEgresadoPUCP1);
  }
  if (id === "ADMISION_GRADO") {
    poner("PersonDEO_CTRCorreoEloqua_c", v("correoelectrOnicosecundario1"));
    poner("HomePhoneNumber", v("telEfonodedomicilio1"));
    poner("PersonDEO_CTRAnioMesquefinalizoEstuSupe_c", v("anioFinalizo") && v("mesFinalizo") ? `${v("anioFinalizo")}/${v("mesFinalizo")}` : "");
    poner("CTRMonedaSalario", v("aDMoneda1"));
    poner("PersonDEO_CTRSalarioMedioAnualWeb_c", v("aDSalarioMedioAnual1") ? Number(v("aDSalarioMedioAnual1").replace(/[^\d]/g, "")) : "");
  }

  return {
    ...p,
    CTRSalesPrograma_c: extra.programa,
    CTREloquaTipoDeFormulario_c: FORMULARIOS[id].tipo,
    ...(p.CTRObservacion_c ? {} : { CTRObservacion_c: `Prueba desde la plataforma (${FORMULARIOS[id].titulo})` }),
    ...(extra.tipoAccion ? { CTRTipoDeAccion_c: extra.tipoAccion } : {}),
    ...(extra.rdvLink ? { CTREloquaRDV_c: extra.rdvLink } : {}),
    _formulario: id,
  };
}

/** Qué falta de lo obligatorio del formulario (para avisar antes de enviar). */
export function faltantes(id: FormularioId, valores: Record<string, string>): string[] {
  return FORMULARIOS[id].campos.filter((c) => c.obligatorio && c.control !== "casilla" && c.id !== "mobilePhone" && !(valores[c.id] ?? "").trim()).map((c) => c.etiqueta);
}
