/**
 * Tipos y constantes compartidos (UI + server) del módulo Eloqua → Oracle.
 *
 * El procesamiento real ocurre en el servicio del EC2 (IntegracionEloquaOracleSalesCloud);
 * esta app solo lee y escribe el estado en Supabase (schemas `Eloqua_oracle` / `Eloqua_oracle_test`)
 * y hace de puente HTTPS para el webhook de Eloqua. Estos tipos reflejan
 * `IntegracionEloquaOracleSalesCloud/sql/001_eloqua_oracle.sql`.
 */
import { CAMPOS_CONTACTO_EXTRA } from "@/lib/eloqua-oracle-formularios";

export type Ambiente = "prod" | "test" | "demo";

export const AMBIENTES: { id: Ambiente; label: string }[] = [
  { id: "prod", label: "Prod" },
  { id: "test", label: "Test" },
  { id: "demo", label: "Demo" },
];

export const SCHEMA_POR_AMBIENTE: Record<Exclude<Ambiente, "demo">, string> = {
  prod: "Eloqua_oracle",
  test: "Eloqua_oracle_test",
};

/** Canal de Supabase Realtime (broadcast) con el avance en vivo de la cola de un ambiente. */
export const canalAvance = (ambiente: Ambiente) => `eloqua-oracle-${ambiente}`;

/**
 * Aviso en vivo del procesador: la ficha `id` llegó a `paso` o cambió de `estado`. Sin paso ni estado =
 * solo "algo cambió, vuelve a leer". `programa` = empieza otro programa (vuelve a pasar por los mismos
 * pasos) · `reinicio` = se tomó de la cola (nuevo intento).
 */
export interface AvisoAvance {
  id: number;
  paso?: string;
  estado?: string;
  resultado?: string;
  programa?: boolean;
  reinicio?: boolean;
}

export const COOKIE_AMBIENTE = "eloqua_oracle_ambiente";

/**
 * EN_ESPERA = identidad no coincide: se notificó al cliente y se espera su corrección (no bloquea la cola).
 * SIN_CONTACTO = ni el correo ni el teléfono son válidos: se guarda en "Ningún campo válido" y sale de la cola.
 * CODIGO_INACTIVO = sus códigos CRM no son de un programa Activo en Oracle: queda atorada hasta que lo sean.
 */
export type EstadoSolicitud =
  | "PENDIENTE"
  | "EN_PROCESO"
  | "OK"
  | "PARCIAL"
  | "ERROR"
  | "EN_ESPERA"
  | "SIN_CONTACTO"
  | "CODIGO_INACTIVO"
  | "DESCARTADO";
export type EstadoPrograma = "PENDIENTE" | "EN_PROCESO" | "OK" | "ERROR";
export type ResultadoEvento = "OK" | "ERROR" | "OMITIDO";
export type TipoError = "VALIDACION" | "TEMPORAL" | "PERMANENTE" | "AUTENTICACION";

/**
 * Pasos del flujo, en orden. `nivel` = si corre una vez por solicitud o una vez por programa.
 * Alcance: el servicio solo crea o actualiza el lead y lo que pasa "cuando entra un lead"
 * (RDV, actividad, prioridad, conversación Infobip). Los pasos opcionales quedan OMITIDO
 * cuando Eloqua no manda los datos (p. ej. datos de admisión) o la respuesta no los pide.
 */
export const PASOS = [
  { id: "VALIDAR", label: "Validar", nivel: "solicitud" },
  { id: "CODIGO_CRM_INACTIVO", label: "Código CRM inactivo", nivel: "solicitud" },
  { id: "VALIDAR_CORREO", label: "Validar correo", nivel: "solicitud" },
  { id: "VALIDAR_TELEFONO", label: "Validar teléfono", nivel: "solicitud" },
  { id: "CONTACTO_VALIDO", label: "¿Correo o teléfono válido?", nivel: "solicitud" },
  { id: "SIN_CONTACTO_VALIDO", label: "Ningún campo válido", nivel: "solicitud" },
  { id: "VALIDAR_DNI", label: "Validar DNI", nivel: "solicitud" },
  { id: "DNI_EXTRANJERO_ORACLE", label: "¿Documento extranjero?", nivel: "solicitud" },
  { id: "BUSCAR_DNI_POR_NOMBRE", label: "Buscar DNI por nombre", nivel: "solicitud" },
  { id: "CONFIRMAR_DNI_ORACLE", label: "¿Alguno ≥80% en Oracle?", nivel: "solicitud" },
  { id: "REVISAR_CON_IA", label: "Evaluación IA", nivel: "solicitud" },
  { id: "DECIDIR_CON_IA", label: "Decisión IA", nivel: "solicitud" },
  { id: "NOTIFICAR_DNI", label: "Notificar al cliente", nivel: "solicitud" },
  { id: "TIENE_RUC", label: "¿Tiene RUC?", nivel: "solicitud" },
  { id: "VALIDAR_RUC", label: "Validar RUC", nivel: "solicitud" },
  { id: "NOTIFICAR_RUC", label: "Notificar al cliente", nivel: "solicitud" },
  { id: "ES_CORRECCION", label: "¿Es corrección?", nivel: "solicitud" },
  { id: "DESATORAR_ORIGINAL", label: "Desatorar solicitud", nivel: "solicitud" },
  { id: "BUSCAR_CONTACTO", label: "Buscar contacto por DNI", nivel: "solicitud" },
  { id: "CREAR_CONTACTO", label: "Crear contacto", nivel: "solicitud" },
  { id: "UNIFICAR_CONTACTOS", label: "Unificar duplicados", nivel: "solicitud" },
  { id: "ACTUALIZAR_CONTACTO", label: "Actualizar contacto", nivel: "solicitud" },
  { id: "EXISTE_LEAD", label: "¿Existe lead?", nivel: "programa" },
  { id: "OBTENER_RDV", label: "Obtener RDV", nivel: "programa" },
  { id: "REGLA_VENDEDORES", label: "Vendedores disponibles", nivel: "programa" },
  { id: "REGLA_HISTORIAL", label: "Historial del contacto", nivel: "programa" },
  { id: "REGLA_ES_CRUZADA", label: "¿Venta cruzada?", nivel: "programa" },
  { id: "REGLA_MISMA_CARTERA", label: "Solo misma cartera", nivel: "programa" },
  { id: "REGLA_ES_CVC", label: "¿Territorio CVC?", nivel: "programa" },
  { id: "REGLA_CASTIGADOS", label: "Sin castigados, por prioridad", nivel: "programa" },
  { id: "REGLA_GR1", label: "¿GR1 sin control de evento?", nivel: "programa" },
  { id: "REGLA_REORDENA", label: "Sube su cartera", nivel: "programa" },
  { id: "REGLA_DUENO", label: "¿Dueño disponible?", nivel: "programa" },
  { id: "REGLA_POR_HISTORIAL", label: "Por historial", nivel: "programa" },
  { id: "REGLA_ES_LINK", label: "¿Llegó por link de un asesor?", nivel: "programa" },
  { id: "REGLA_POR_LINK", label: "Por su link", nivel: "programa" },
  { id: "REGLA_HAY_RULETA", label: "¿Hay vendedores en ruleta?", nivel: "programa" },
  { id: "REGLA_RULETA", label: "Ruleta", nivel: "programa" },
  { id: "CREAR_LEAD", label: "Crear lead", nivel: "programa" },
  { id: "CREAR_ACTIVIDAD", label: "Actividad del lead", nivel: "programa" },
  { id: "PRIORIDAD", label: "Tabla de prioridad", nivel: "programa" },
  { id: "INFOBIP_LLAMADA", label: "Infobip · llamada", nivel: "programa" },
  { id: "INFOBIP_NUMERO", label: "Infobip · número y vendedor", nivel: "programa" },
  { id: "INFOBIP_PERSONA", label: "Infobip · persona", nivel: "programa" },
  { id: "INFOBIP_CONVERSACION", label: "Infobip · conversación", nivel: "programa" },
  { id: "INFOBIP_PLANTILLA", label: "Infobip · plantilla WhatsApp", nivel: "programa" },
  { id: "INFOBIP_VINCULAR", label: "Infobip · vincular lead", nivel: "programa" },
  { id: "INFOBIP_REPORTERIA", label: "Infobip · reportería", nivel: "programa" },
  { id: "INFOBIP_ETIQUETAS", label: "Infobip · notas y etiquetas", nivel: "programa" },
  { id: "ACTUALIZAR_LEAD", label: "Actualizar lead", nivel: "programa" },
  { id: "NOTIFICAR_CORREO", label: "Notificar por correo", nivel: "solicitud" },
  { id: "FINALIZAR", label: "Finalizar", nivel: "solicitud" },
] as const;

/**
 * Contrato del payload de Eloqua (propuesta). Las llaves son los mismos atributos del
 * contacto que Eloqua escribe hoy en Oracle y lee el trigger `ELOQUA_AntesDeActualizarContacto`,
 * así el mapeo en Eloqua casi no cambia. `lead` = atributo del Lead donde termina el valor.
 */
export const CAMPOS_ELOQUA = {
  identidad: [
    { llave: "dni", obligatorio: true, nota: "PersonDEO_CTRNrodedocumento_c del contacto" },
    { llave: "FirstName", obligatorio: false, nota: "Con identidad validada se reemplaza por el nombre oficial completo (todo en Nombres)" },
    { llave: "LastName", obligatorio: false, nota: "Con identidad validada va un espacio (Oracle pide apellido paterno); sin ella, lo que escribió la persona" },
    { llave: "EmailAddress", obligatorio: false, nota: "Se prueba; solo se escribe en el contacto (crear o actualizar) si es válido" },
    { llave: "MobileNumber", obligatorio: false, nota: "Se prueba con un mensaje; solo se escribe en el contacto (crear o actualizar) si es válido" },
    { llave: "CTRRUC_c", obligatorio: false, nota: "RUC de la empresa (antes «ruc», que se sigue aceptando). Solo si el formulario pide RUC: se valida contra la base de RUC y, validado, define la cuenta del contacto (la cuenta con ese RUC en Oracle, o se crea)" },
    { llave: "empresa", obligatorio: false, nota: "Razón social; se usa para buscar el RUC si viene inválido (nombre de llave por confirmar)" },
  ],
  programa: [
    { llave: "CTRSalesPrograma_c", obligatorio: true, nota: "Código(s) CRM del programa, separados por ::" },
    { llave: "CTREloquaRDV_c", obligatorio: false, nota: "RDV sugerido; igual se llama a la regla de venta" },
    { llave: "CTRTipoDeAccion_c", obligatorio: false, nota: "Default TR_MARKETING" },
  ],
  lead: [
    { llave: "CTREloquaFechaDeCharla_c", lead: "CTRFechaCharla_c" },
    { llave: "CTREloquaTipoDeFormulario_c", lead: "CTREloquaOPFormulario_c", nota: "Si viene vacío, sale del Detalle (ADMISIÓN → ADMISION); si no, MASINFO" },
    { llave: "EloquaUTMCampaignSource_c", lead: "CTRUTMCampaignSource_c" },
    { llave: "EloquaUTMCampaignMedium_c", lead: "CTRUTMCampaignMedium_c" },
    { llave: "EloquaUTMCampaignName_c", lead: "CTRUTMCampaignName_c" },
    { llave: "EloquaFuente_c", lead: "CTRFuente_c", nota: "Origen, nivel 1: PAUTA, PÁGINA WEB, ORGÁNICO… También va en el asunto del correo al cliente (llave por confirmar)" },
    { llave: "EloquaDetalle_c", lead: "CTRDetalleDeFuente_c", nota: "Origen, nivel 2: el detalle de la fuente (p. ej. si es PAUTA: TikTok, Instagram…). También va en el asunto (llave por confirmar)" },
    { llave: "CTRObservacion_c", lead: "CTRObservacionesActiv_c" },
    { llave: "EloquaAsistenciaACharla_c", lead: "CTRAsistoACharla_c", nota: "Y/N, default N" },
    { llave: "EloquaImpactadoPorCallCenter_c", lead: "CTRContactadoPorCallCenter_c", nota: "Y/N, default N" },
    { llave: "CTRTipoDeVentaLead_c", lead: "CTRTipoDeVenta_c", nota: "Default VENTA_NACIONAL" },
    { llave: "EloquaEspecializacionDelPrograma_c", lead: "CTREspecializacionDelPrograma_c" },
    { llave: "EloquaPaisLead_c", lead: "CTRPaisLead_c" },
  ],
  /**
   * Campos de los formularios (Más info y Admisión) que se escriben en el contacto, con la llave = atributo de Oracle.
   * Ver src/lib/eloqua-oracle-formularios.ts (de qué campo de cada formulario sale cada uno).
   */
  contacto: CAMPOS_CONTACTO_EXTRA.map((c) => ({
    llave: c.llave,
    nota: `${c.etiqueta}${c.tipo === "fecha" ? " (YYYY-MM-DD; si no viene al crear: 2000-01-01)" : c.tipo === "booleano" ? " (true/false)" : c.tipo === "entero" ? " (número)" : ""}${c.lista ? " · se valida contra la lista de Oracle" : ""}`,
  })),
} as const;

/**
 * Lo que calcula el servicio y se envía a Oracle (no viene de Eloqua). Nombres de campo por confirmar
 * con César. Correo/teléfono: marca en el contacto y en el lead. Identidad: marca en el contacto y,
 * una vez en Y, Oracle bloquea la edición de DNI y nombre (y RUC / razón social) — eso se configura en
 * Oracle (Application Composer), el servicio solo escribe la marca y respeta el bloqueo.
 */
export const CAMPOS_CALCULADOS = [
  { llave: "correo_valido", lead: "CTRCorreoValido_c (por confirmar)", nota: "true si el correo pasó la prueba (sintaxis, dominio con MX y buzón que acepta); si no, false" },
  { llave: "telefono_valido", lead: "CTRTelefonoValido_c (por confirmar)", nota: "true si el mensaje de prueba se entregó; si no se entregó o no hay celular, false" },
  { llave: "dni_validado", lead: "CTRDniValidado_c (contacto, por confirmar)", nota: "Y si el DNI pasó la validación (directo o encontrado por nombre ≥80%). Bloquea el DNI en Oracle. No se marca si se saltó la regla (extranjero)" },
  { llave: "nombre_validado", lead: "CTRNombreValidado_c (contacto, por confirmar)", nota: "Y si nombres y apellidos son los oficiales del servicio de identidad. Bloquea nombres y apellidos en Oracle" },
  { llave: "ruc_validado", lead: "CTRRucValidado_c (por confirmar)", nota: "Y si el RUC y la razón social pasaron la validación. Los bloquea en Oracle" },
  { llave: "fecha_validacion", lead: "CTRFechaValidacion_c (contacto, por confirmar)", nota: "Cuándo se validó y con qué fuente, para auditoría" },
] as const;

export type PasoId = (typeof PASOS)[number]["id"];

/** Código CRM que traen por defecto las pruebas: programa Activo en Oracle (Edex Estrategia 2026-1). */
export const CODIGO_CRM_PRUEBA = "300000112518130";

/** Desglose de Obtener RDV: etapas de un solo cálculo, se agrupan en un recuadro del lienzo. */
export const PASOS_REGLA: PasoId[] = ["REGLA_VENDEDORES", "REGLA_HISTORIAL", "REGLA_ES_CRUZADA", "REGLA_MISMA_CARTERA", "REGLA_ES_CVC", "REGLA_CASTIGADOS", "REGLA_GR1", "REGLA_REORDENA", "REGLA_DUENO", "REGLA_POR_HISTORIAL", "REGLA_ES_LINK", "REGLA_POR_LINK", "REGLA_HAY_RULETA", "REGLA_RULETA"];

export type EtapaId = "ENTRADA" | "IDENTIDAD" | "CONTACTO" | "LEAD" | "INFOBIP_CIERRE";

/**
 * Las 5 etapas de la vista principal del lienzo: cada una agrupa sus pasos y, al hacer clic, se abre su detalle
 * (el lienzo de siempre, recortado a esos pasos). Entre todas cubren los 52 pasos, sin repetir.
 */
export const ETAPAS: { id: EtapaId; titulo: string; descripcion: string; pasos: PasoId[] }[] = [
  {
    id: "ENTRADA",
    titulo: "Entrada",
    descripcion: "Validar, código CRM, teléfono y correo",
    pasos: ["VALIDAR", "CODIGO_CRM_INACTIVO", "VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO", "SIN_CONTACTO_VALIDO"],
  },
  {
    id: "IDENTIDAD",
    titulo: "Identidad",
    descripcion: "DNI, RUC, aviso al cliente y corrección",
    pasos: [
      "VALIDAR_DNI",
      "DNI_EXTRANJERO_ORACLE",
      "BUSCAR_DNI_POR_NOMBRE",
      "CONFIRMAR_DNI_ORACLE",
      "REVISAR_CON_IA",
      "DECIDIR_CON_IA",
      "NOTIFICAR_DNI",
      "TIENE_RUC",
      "VALIDAR_RUC",
      "NOTIFICAR_RUC",
      "ES_CORRECCION",
      "DESATORAR_ORIGINAL",
    ],
  },
  { id: "CONTACTO", titulo: "Contacto", descripcion: "Buscar, unificar, crear o actualizar", pasos: ["BUSCAR_CONTACTO", "UNIFICAR_CONTACTOS", "CREAR_CONTACTO", "ACTUALIZAR_CONTACTO"] },
  {
    id: "LEAD",
    titulo: "Lead y regla de ventas",
    descripcion: "¿Existe lead?, RDV, crear o actualizar, actividad y prioridad",
    pasos: ["EXISTE_LEAD", "ACTUALIZAR_LEAD", "OBTENER_RDV", ...PASOS_REGLA, "CREAR_LEAD", "CREAR_ACTIVIDAD", "PRIORIDAD"],
  },
  {
    id: "INFOBIP_CIERRE",
    titulo: "Infobip y cierre",
    descripcion: "Conversación de WhatsApp, correo al cliente y finalizar",
    pasos: ["INFOBIP_LLAMADA", "INFOBIP_NUMERO", "INFOBIP_PERSONA", "INFOBIP_CONVERSACION", "INFOBIP_PLANTILLA", "INFOBIP_VINCULAR", "INFOBIP_REPORTERIA", "INFOBIP_ETIQUETAS", "NOTIFICAR_CORREO", "FINALIZAR"],
  },
];

/** La etapa de un paso. */
export function etapaDe(paso: PasoId): EtapaId {
  return ETAPAS.find((e) => e.pasos.includes(paso))!.id;
}

/**
 * Pasos que ya corren de verdad (src/lib/identidad/pasos.ts) y registran su duracion_ms en `evento`.
 * El resto los hará el worker del EC2. PASOS_INSTANTANEOS tardan 0 ms (no llaman a nada); ¿Documento
 * extranjero? no es instantáneo: consulta Oracle.
 */
export const PASOS_CONSTRUIDOS: PasoId[] = [
  "VALIDAR",
  "CODIGO_CRM_INACTIVO",
  "VALIDAR_CORREO",
  "VALIDAR_TELEFONO",
  "CONTACTO_VALIDO",
  "SIN_CONTACTO_VALIDO",
  "VALIDAR_DNI",
  "DNI_EXTRANJERO_ORACLE",
  "BUSCAR_DNI_POR_NOMBRE",
  "CONFIRMAR_DNI_ORACLE",
  "REVISAR_CON_IA",
  "DECIDIR_CON_IA",
  "TIENE_RUC",
  "VALIDAR_RUC",
  "NOTIFICAR_DNI",
  "NOTIFICAR_RUC",
  "ES_CORRECCION",
  "DESATORAR_ORIGINAL",
  "BUSCAR_CONTACTO",
  "UNIFICAR_CONTACTOS",
  "CREAR_CONTACTO",
  "ACTUALIZAR_CONTACTO",
  "EXISTE_LEAD",
  "CREAR_LEAD",
  "ACTUALIZAR_LEAD",
  "OBTENER_RDV",
  ...PASOS_REGLA,
  "CREAR_ACTIVIDAD",
  "PRIORIDAD",
  "INFOBIP_LLAMADA",
  "INFOBIP_NUMERO",
  "INFOBIP_PERSONA",
  "INFOBIP_CONVERSACION",
  "INFOBIP_PLANTILLA",
  "INFOBIP_VINCULAR",
  "INFOBIP_REPORTERIA",
  "INFOBIP_ETIQUETAS",
  "NOTIFICAR_CORREO",
  "FINALIZAR",
];
export const PASOS_INSTANTANEOS: PasoId[] = ["CODIGO_CRM_INACTIVO", "CONTACTO_VALIDO", "SIN_CONTACTO_VALIDO", "TIENE_RUC", ...PASOS_REGLA, "FINALIZAR"];

/** Mediana de duracion_ms medida por paso. Llave: el paso, o "PASO:invalido" (correo / teléfono que no pasó la prueba). */
export type TiemposReales = Partial<Record<string, { ms: number; n: number }>>;

/** Qué hace cada paso, en una línea (se muestra en el panel del canvas). */
export const DESCRIPCION_PASO: Record<PasoId, string> = {
  VALIDAR:
    "Revisa que el payload traiga dni y CTRSalesPrograma_c. Normaliza el DNI: quita espacios, puntos y guiones y, si es numérico con menos de 8 dígitos, completa con ceros a la izquierda (3040421 → 03040421). Separa los programas por \"::\" (sin vacíos ni repetidos): cada uno sigue su propio camino de lead. Cada código se consulta en el catálogo de Oracle (catalogProductGroups, ProductGroupId): solo pasa si CTREstado_c = Activo; no existe, sin estado, Planificado, Finalizado o Cancelado = inactivo. Todos inactivos → Código CRM inactivo. Algunos → se clona la solicitud: el clon con los inactivos queda atorado y la original sigue con los activos. Si falta el DNI o el programa queda en ERROR de validación: reintentar no sirve, Eloqua tiene que volver a mandarlo completo.",
  CODIGO_CRM_INACTIVO:
    "Los códigos CRM de la solicitud no son de un programa Activo en Oracle (no existen, no tienen estado o están Planificado, Finalizado o Cancelado). Queda atorada aquí, sin crear nada en Oracle. Si llegó junto con códigos activos, esta es el clon que los lleva: la original siguió con los activos. Cuando el programa esté Activo en Oracle, se reintenta y vuelve a Validar.",
  VALIDAR_CORREO:
    "Prueba el correo sin enviarle nada al cliente: sintaxis, dominio mal escrito (gmial.com, hotmail.con…) o desechable, y que el dominio reciba correo (MX). Marca correo_valido = true o false y sigue: no detiene el flujo. El valor se envía a Oracle.",
  VALIDAR_TELEFONO:
    "Normaliza el celular (un celular peruano de 9 dígitos recibe el 51) y le envía un WhatsApp de confirmación con la plantilla aprobada contacto_validacion_numero_v1 de Infobip; consulta el estado cada segundo (hasta 25 s). WhatsApp confirma la entrega → telefono_valido = true. El estado lo empuja Infobip apenas lo tiene (notifyUrl) y, si no, se lee su registro. Si Infobip no lo acepta, WhatsApp lo rechaza o no confirma la entrega en 25 s → false, con el error y su detalle; sin confirmación se vuelve a consultar antes de crear el contacto, y si para entonces se entregó pasa a true. En Test el mensaje va siempre al 51991967975. No detiene el flujo. El valor se envía a Oracle.",
  CONTACTO_VALIDO:
    "¿Al menos uno de los dos (correo o teléfono) salió válido? Sí → sigue con la validación del DNI. No → no hay cómo contactar al cliente: se guarda en \"Ningún campo válido\".",
  SIN_CONTACTO_VALIDO:
    "Ni el correo ni el teléfono son válidos: la solicitud se guarda en \"Ningún campo válido\" y sale de la cola. No se crea nada en Oracle. Si Eloqua la vuelve a mandar con datos corregidos, entra como una solicitud nueva.",
  VALIDAR_DNI:
    "Consulta el DNI en el servicio de identidad (solo DNI peruano) y compara el nombre completo con el registrado. Pasa si el DNI existe y el nombre coincide al menos 80%; entonces reemplaza nombres y apellidos por los oficiales (limpieza) y quedan marcados como validados: en el contacto se escribe la marca y Oracle los bloquea.",
  DNI_EXTRANJERO_ORACLE:
    "La validación es solo para peruanos. Revisa la cantidad de dígitos del documento: si no es un DNI peruano (8 dígitos; acepta los que perdieron ceros a la izquierda, 5 a 7) es extranjero (carné de extranjería, pasaporte…), se salta la regla y sigue. Si es DNI peruano, busca por nombre.",
  BUSCAR_DNI_POR_NOMBRE: "Busca por nombre completo en el servicio de identidad y trae las 10 mejores coincidencias, cada una con su % de coincidencia.",
  REVISAR_CON_IA:
    "Solo si la regla del 80% no lo resolvió. Una IA mira lo que escribió el cliente (nombre, DNI y correo), el titular de ese DNI, las 10 coincidencias por nombre y los contactos de Oracle con el mismo correo, y dice de quién cree que es la solicitud: seguro, probable o no se sabe. El celular no se envía. Si no responde, se notifica al cliente.",
  DECIDIR_CON_IA:
    "Decide si la solicitud sigue. Seguro → sigue con ese DNI y su nombre oficial. Probable → una segunda IA vuelve a evaluar el caso con más razonamiento y decide si pasa. No se sabe → se notifica al cliente. Antes de usar un DNI distinto al escrito se comprueba su nombre oficial y que no haya pedido no ser contactado.",
  CONFIRMAR_DNI_ORACLE:
    "¿Alguna coincidencia tiene el umbral o más (80% por defecto; se configura al hacer clic en este paso y vacío vuelve a 80%), su DNI difiere como mucho en 2 dígitos del que escribió el cliente y ya está en Oracle (Contact, PersonDEO_CTRNrodedocumento_c)? Si solo coincide el nombre no basta, porque hay homónimos: lo evalúa la IA. El evento guarda el umbral con el que se aceptó. Antes se descartan los candidatos cuyo contacto en Oracle marcó que no desea ser contactado por ningún medio (DoNotContactFlag, nombre por confirmar). Sí → sigue con ese DNI y el nombre oficial. No → lo evalúa la IA antes de avisar al cliente.",
  NOTIFICAR_DNI:
    "Envía al cliente un correo (SMTP de la plataforma, CORREO_SMTP_*) con un enlace único /correccion/{código} para corregir su DNI y su nombre, con el motivo en palabras simples (nunca muestra el nombre oficial del DNI). Solo si el correo salió válido. La solicitud queda EN ESPERA (no bloquea la cola) y el envío queda en las tablas seguimiento y notificacion. Si vuelve a fallar en segundo plano se reenvía como recordatorio (mismo enlace); si el cliente está en la página, ve el motivo ahí mismo.",
  TIENE_RUC: "¿El formulario le pidió RUC (viene `ruc` en el payload)? Sí → se valida. No → sigue sin validar RUC.",
  VALIDAR_RUC:
    "Solo revisa si el RUC existe; no compara el nombre de la empresa. Si empieza con 20 (empresa peruana), tiene que ser un RUC válido (dígito verificador) y estar en el padrón de SUNAT: existe → sigue y queda marcado como validado, con la razón social oficial; no existe → se notifica al cliente. Cualquier otro RUC (10, extranjero…) sigue igualmente, sin validar y sin usarse para la cuenta.",
  NOTIFICAR_RUC:
    "El RUC (que empieza con 20) no existe en SUNAT. Igual que con el DNI: correo con un enlace único que pide solo el RUC y dice por qué. Queda EN ESPERA.",
  ES_CORRECCION:
    "¿La identidad pasó gracias a una corrección que hizo el cliente por el enlace del correo? Sí → su seguimiento queda RESUELTO. En los dos casos sigue a Contacto.",
  DESATORAR_ORIGINAL:
    "El cliente envió sus datos desde el enlace: se reemplazan solo los campos corregidos (el antes y el después quedan en payload._correcciones) y la MISMA solicitud sale de EN ESPERA y vuelve a Validar DNI; no se crea otra ni se borra nada. Si la identidad pasa, sigue a Contacto; si no, la página le muestra al cliente el nuevo motivo.",
  BUSCAR_CONTACTO:
    "Busca el contacto en Oracle por PersonDEO_CTRNrodedocumento_c con coincidencia exacta contra el DNI con y sin ceros a la izquierda (3040421 y 03040421), nunca por \"contiene\". También encuentra los guardados con espacios (\"73040421 \"): Oracle los trae con LIKE y aquí solo se deja el que, sin espacios, es exactamente el DNI. No existe → se crea. Existe → si hay dos o más, se unifican; luego se actualiza.",
  UNIFICAR_CONTACTOS:
    "Solo si el DNI trae dos o más contactos. Los dos o más pueden diferir solo en los ceros (3040421 y 03040421): son la misma persona. Se queda el que tiene el lead más reciente (empate o sin leads: el de más leads y luego el más antiguo) y su DNI se corrige en Actualizar contacto; a ese se le pasan por API todos los leads de los otros, de cualquier programa y estado, también los convertidos (CustomerId), sus oportunidades (TargetPartyId; Oracle mueve solo sus líneas de ingreso) y todas las actividades de los otros contactos (AccountId; siguen ligadas a su lead). En cada lead movido se deja una tarea completada «Contactos unificados por DNI …» que explica de qué contacto vino, a cuál pasó y por qué, y si el otro se eliminó. Cada contacto que queda vacío se elimina. Si alguno no se puede eliminar porque aún tiene datos (p. ej. oportunidades), no se borra: queda en Duplicados para revisión y el flujo sigue. Si falla un movimiento, queda en ERROR y al reintentar retoma lo que faltó (no duplica). Todo queda registrado en Duplicados.",
  CREAR_CONTACTO:
    "Solo si el DNI no existe. 1) Crea la persona por SOAP (PersonService.createPerson): nombre oficial completo en Nombres y un espacio en Apellido paterno (sin identidad validada, el de Eloqua), documento y su tipo, y fecha de nacimiento (la del formulario o 2000-01-01; Oracle la exige). Por REST no se puede: la validación de Oracle rechaza todo contacto nuevo con documento. 2) Por REST escribe el resto: correo y celular solo si pasaron la prueba, país (PE si no vino), los campos del formulario y la cuenta del RUC validado (la cuenta con ese RUC, la más antigua, o se crea). Si Oracle rechaza un campo, los demás se guardan y la tabla del evento explica cuál y por qué. Antes apaga CTREloquaControlDeActualizacion_c si quedó activa. Actualizar contacto queda omitido y sigue con ¿Existe lead?",
  ACTUALIZAR_CONTACTO:
    "El contacto ya existe. DNI y nombre: si en Oracle ya están bloqueados no se tocan; si no, y esta solicitud los validó, se escribe el nombre oficial completo en Nombres y un espacio en Apellido paterno. Correo y celular: solo los que pasaron la prueba y si son distintos; nunca pisa un dato con uno inválido. Campos del formulario (fecha de nacimiento, país, formación, cargo, casillas…): gana lo más reciente; uno que no vino no borra nada; los de lista se validan contra la lista de Oracle. Con RUC validado, la cuenta pasa a la del RUC (la más antigua con ese RUC, o se crea). Solo se envía lo que cambió; si Oracle rechaza un campo, los demás se guardan y la tabla del evento explica cuál y por qué (falla de DNI, nombre o cuenta = ERROR; de los demás = OK con observaciones). Si a Eloqua le falta un campo (o vino inválido), lo recupera del contacto en Oracle y el resto del flujo usa ese valor, salvo que el contacto haya marcado «No deseo más información» por ese canal: correo (DoNotEmailFlag) o teléfono (DoNotCallFlag); si marcó no contactar (DoNotContactFlag), no se recupera ninguno. Si no hay nada distinto no escribe. El bloqueo que respeta es CTRBloquearDatosPersonales_c; las marcas de validación aún no existen en Oracle. Manda CTREloquaControlDeActualizacion_c = false para que el trigger viejo no cree leads.",
  EXISTE_LEAD: "¿Ya hay un lead abierto del contacto para este programa (CustomerId + CTRProductoAsociado_Id_c)? Sí → se actualiza. No → se crea. Un lead dado de baja (RETIRED) sí cuenta: se actualiza y sigue con su mismo dueño (Oracle no deja crear otro del mismo programa). Uno CONVERTED (ya es oportunidad) también cuenta si es el único: Oracle tampoco deja crear otro, así que se actualiza con su mismo dueño.",
  OBTENER_RDV: "Regla de ventas: con el programa y el contacto decide el vendedor por historial o ruleta, con territorios y carteras de los Excel de S3, y esfuerzo y prioridades de Supabase. Solo calcula, no escribe nada. Si no puede leer el historial del contacto, falla en vez de mandarlo a ruleta. El OwnerId se busca en Oracle con su partyNumber.",
  REGLA_VENDEDORES: "Toma los vendedores del territorio del programa y separa a los que están de vacaciones (de ahí sale el texto de la actividad). Si el programa no tiene territorio, se detiene.",
  REGLA_HISTORIAL: "Trae los leads del contacto del último año, del más nuevo al más antiguo. Si Oracle no responde, falla en vez de mandarlo a ruleta.",
  REGLA_ES_CRUZADA: "¿La Cartera + JP del programa está en CarteraPlusJP? Sí: el historial de otras carteras con venta cruzada también cuenta. No: solo cuentan los leads de esa misma Cartera + JP.",
  REGLA_MISMA_CARTERA: "Sin venta cruzada: descarta los leads de cualquier otra Cartera + JP.",
  REGLA_ES_CVC: "¿El territorio del programa es CVC? Sí: filtra castigados y aplica prioridades. No: usa todo el historial tal cual.",
  REGLA_CASTIGADOS: "Quita los leads cuyo dueño está castigado en esta cartera y los de carteras sin venta cruzada, ordena lo que queda por la tabla de prioridad y deja solo a los vendedores sin castigo.",
  REGLA_GR1: "¿El programa es GR1 y el contacto no tiene control de evento (o no se pudo leer)? Sí: se priorizan los leads de su misma cartera.",
  REGLA_REORDENA: "Sube al inicio los leads de la misma cartera del programa, sin cambiar el orden entre ellos.",
  REGLA_DUENO: "Recorre el historial ya ordenado: ¿el dueño de algún lead sigue disponible en el territorio? Se detiene en el primero que encuentra.",
  REGLA_POR_HISTORIAL: "El lead va a la dueña del lead anterior encontrado. No hay ruleta.",
  REGLA_ES_LINK: "Nadie del historial sirve. ¿El lead trae el asesor de un link personalizado (CTREloquaRDV_c) y está disponible en el programa? TR Ventas (comercial): el link apunta a un asesor. TR Marketing: link genérico, sin asesor.",
  REGLA_POR_LINK: "El lead va al asesor de su link personalizado. Si es TR Ventas no se le descuenta esfuerzo.",
  REGLA_HAY_RULETA: "Nadie del historial sirve. ¿Queda algún vendedor disponible con ruleta activa? Si no, se detiene y no se crea el lead.",
  REGLA_RULETA: "Entre los vendedores con ruleta activa gana el de mayor esfuerzo; si empatan, al azar.",
  CREAR_LEAD: "Crea el lead en Oracle con los campos de Eloqua y el RDV como dueño, con origen ELOQUA. Los datos del cliente en el lead los completa Oracle. Las marcas de correo y teléfono válidos aún no tienen campo en Oracle. Creado el lead, registra la asignación: esfuerzo, distribución y flag del contacto (ver «asignacion» en el detalle).",
  CREAR_ACTIVIDAD: "Solo si la regla de venta devuelve actividad_vacaciones: crea en Oracle una tarea completada en el lead con ese texto y, debajo, un resumen para el asesor de cómo se asignó. Si falla, el lead ya existe y el flujo sigue; tras un timeout no se reintenta a ciegas, porque Oracle no deja consultar si ya se creó.",
  PRIORIDAD: "Solo si la regla de venta marca prioridad: agrega el lead, el vendedor y su Cartera + JP a la tabla de prioridad (Supabase). Si falla, el lead ya existe y el flujo sigue.",
  // Los INFOBIP_* son una sola llamada a InfobipExt POST /api/v1/sales/active (sales_orchestrator.py,
  // flujo_venta_activa + crear_conversacion). Ojo: InfobipExt responde HTTP 200 aun cuando falla; el
  // resultado real está en `success` / `error` / `content` del cuerpo. Si no responde (timeout, 401, 422,
  // 5xx), falla INFOBIP_LLAMADA y los pasos internos quedan sin saber.
  INFOBIP_LLAMADA:
    "POST /api/v1/sales/active con Bearer token. Campos: osc_people_dni (obligatorio), osc_people_party_id y osc_people_party_number del contacto, osc_people_telefono, osc_rdv_party_id y osc_rdv_party_number, osc_conversation_codigo_crm y osc_conversation_lead_id (= LeadNumber, no LeadId). Falla aquí si no hay respuesta: 401 token (no se reintenta), 422 payload mal formado (no se reintenta), 500 o timeout (temporal). También responde 500 si el cliente es nuevo y falta el party_id o el party_number del contacto. Ojo: un 500 o un timeout pueden llegar con la conversación ya creada y la plantilla ya enviada; si la BD de InfobipExt no la registró, el reintento abre otra y vuelve a escribir al cliente.",
  INFOBIP_NUMERO:
    "Cartera del programa en Oracle (catalogProductGroups.CTRCartera_c) → número de Infobip que escribe (sender) y su cola GEN. RDV → agente de Infobip (rdv_ext.infobip_external_id). Nunca detiene: si la cartera no está o no está mapeada, la conversación sale del número genérico 51992948046 a la cola Comercial; si el RDV no está en rdv_ext, la conversación queda sin asignar y no hay a quién mandar el correo de error. No avisa a nadie. Si no se envía osc_rdv_party_number, InfobipExt lo busca en Oracle y, si el RDV no existe, responde 500.",
  INFOBIP_PERSONA:
    "Busca a la persona en Infobip por PartyId y por teléfono (valida el teléfono con la Lambda) y decide cuál usar; si no existe, la crea; si su teléfono cambió, lo actualiza. Se detiene en 4 casos: (1) no hay coincidencia y el teléfono es inválido (responde 200 con content \"No se pudo crear conversación\", sin success); (2) no se puede obtener su id de Infobip; (3) falla la actualización del teléfono; (4) no se pudo armar la persona local (\"No hay People para crear conversación\"). En 1–3 InfobipExt manda un correo de error al RDV (con copia a gestordecuentascrmcentrum), solo si el RDV tiene correo en rdv_ext; en 4 no avisa. Si la Lambda se cae, el teléfono cuenta como inválido.",
  INFOBIP_CONVERSACION:
    "Reutiliza la conversación activa (OPEN, WAITING o SOLVED) del mismo cliente con el mismo número de Infobip, y la reasigna al RDV; o crea una nueva en la cola GEN, asignada al RDV. La registra en conversation_ext (la llave para no duplicar al reintentar). Se detiene si Infobip no la crea o no encuentra la conversación indicada: no se envía correo, solo queda en el log. Si falla la reasignación, sigue sin avisar.",
  INFOBIP_PLANTILLA:
    "Envía la plantilla robot_saludo_automatico ({{1}} vendedor, {{2}} programa); si Infobip no la acepta, reintenta con crm_plantilla_utility. Se omite si el lead ya estaba registrado en esa conversación. OK aquí = Infobip aceptó el mensaje, no que WhatsApp lo entregó. Si las dos fallan no se detiene ni avisa a nadie.",
  INFOBIP_VINCULAR:
    "Escribe el id de la conversación en el lead de Oracle (CTRIdConversacionInfobip_c). Si falla no se detiene ni avisa: el lead queda sin conversación vinculada. /sales/active falla siempre aquí: hace PATCH leads/{LeadNumber} y Oracle solo resuelve leads/{LeadId} (404). En la prueba desde aquí se completa con /sales/vincular-lead (recibe el LeadId) y se confirma releyendo el lead.",
  INFOBIP_REPORTERIA:
    "Registra en esta plataforma la relación lead–conversación (/api/infobip-ext/conversation-lead-relation) y el último RDV del par teléfono + número de Infobip (/api/infobip-ext/sender-last-rdv). Si salió del número genérico, lo corrige con la cartera del lead. Si falla no se detiene ni avisa; el sincronizador general lo completa después.",
  INFOBIP_ETIQUETAS:
    "Notas en la conversación (comentario del cruce, DNI y programa, vendedor; se omiten si el lead ya estaba registrado), etiquetas (CRM, Nuevo Lead, cartera, JP, subdirección, tipo y programa; las crea si no existen) y agente_id en la persona de Infobip. Todo es best-effort: si algo falla no se detiene ni avisa. Si Oracle no responde, faltan las etiquetas de cartera, JP y tipo, y la subdirección sale \"Otro\".",
  ACTUALIZAR_LEAD: "Actualiza el lead abierto con lo que trajo Eloqua (UTMs, fecha de charla, asistencia…) y suma 1 al contador (CTREloquaConteoDeActualizacion_c). No cambia dueño, programa ni estado. Sigue a InfobipExt con el LeadNumber y el dueño de ese lead. Las marcas de correo y teléfono válidos aún no tienen campo en Oracle.",
  NOTIFICAR_CORREO:
    "Al final, por cada programa con su lead creado o actualizado: envía un correo al asesor que lo atiende (SMTP de la plataforma). Lead nuevo → el asesor que eligió la regla de ventas (su correo sale de la regla); lead que ya existía → su dueño en Oracle (resourceUsers, ResourceEmail). Lleva cliente (nombre, DNI, correo, celular, empresa/RUC), programa, LeadNumber, cómo se asignó y el origen (fuente / detalle). Sin correo del asesor queda «no aplica»; si el envío falla queda en ERROR, pero el flujo nunca se detiene. No escribe en Oracle.",
  FINALIZAR: "Cierra la solicitud: OK, o PARCIAL si algún programa falló.",
};

export function etiquetaPaso(paso: string | null | undefined): string {
  return PASOS.find((p) => p.id === paso)?.label ?? paso ?? "—";
}

export interface Solicitud {
  id: number;
  lote_id: number | null;
  dni: string;
  payload: Record<string, unknown>;
  estado: EstadoSolicitud;
  paso_actual: string | null;
  intentos: number;
  error_paso: string | null;
  error_tipo: TipoError | null;
  error_motivo: string | null;
  error_detalle: unknown;
  contacto_party_id: string | null;
  contacto_party_number: string | null;
  /** Resultado de VALIDAR_CORREO / VALIDAR_TELEFONO (null = aún no se probó). Se envía a Oracle. */
  correo_valido?: boolean | null;
  telefono_valido?: boolean | null;
  /** message_id del WhatsApp de prueba de VALIDAR_TELEFONO (para volver a consultar su entrega). */
  telefono_prueba_id?: string | null;
  recibido_at: string;
  iniciado_at: string | null;
  procesado_at: string | null;
  updated_at: string;
  /** Clon creado por VALIDAR con los códigos CRM inactivos: id de la solicitud original. */
  clonada_de?: number | null;
  /** Solo en la vista de auditoría: primera solicitud posterior del mismo DNI que quedó OK. */
  resuelta_por_id?: number | null;
}

export interface SolicitudPrograma {
  id: number;
  solicitud_id: number;
  codigo_crm: string;
  orden: number;
  estado: EstadoPrograma;
  paso_actual: string | null;
  accion: "CREADO" | "ACTUALIZADO" | null;
  lead_id: string | null;
  lead_number: string | null;
  rdv_party_number: string | null;
  actividad_id: string | null;
  conversacion_infobip_id: string | null;
  error_paso: string | null;
  error_motivo: string | null;
}

export interface Evento {
  id: number;
  solicitud_id: number;
  programa_id: number | null;
  paso: string;
  resultado: ResultadoEvento;
  duracion_ms: number | null;
  detalle: unknown;
  created_at: string;
}

export interface CandidatoDuplicado {
  party_id: string;
  party_number?: string | null;
  /** DNI tal como está en ese contacto (puede venir sin ceros a la izquierda). */
  dni?: string | null;
  nombre?: string | null;
  n_leads: number;
  ultimo_lead_at?: string | null;
  /** Unificación (solo los que no se quedan): qué se movió al elegido y si se eliminó. */
  leads_movidos?: number;
  oportunidades_movidas?: number;
  actividades_movidas?: number;
  eliminado?: boolean;
  no_eliminado_motivo?: string | null;
}

export interface DuplicadoDni {
  id: number;
  dni: string;
  solicitud_id: number | null;
  candidatos: CandidatoDuplicado[];
  /** Contacto que se queda (el del lead más reciente). */
  elegido_party_id: string | null;
  /** UNIFICADO = todo movido y los vacíos eliminados · PARCIAL = alguno no se pudo eliminar o tiene leads que Oracle no deja mover · ERROR = falló un movimiento. */
  estado?: "UNIFICADO" | "PARCIAL" | "ERROR" | null;
  revisado: boolean;
  revisado_por: string | null;
  detectado_at: string;
}

export interface Control {
  pausado: boolean;
  motivo: string | null;
  pausado_at: string | null;
}

export interface Resumen {
  hoy: Record<EstadoSolicitud, number>;
  erroresPorPaso: { paso: string; total: number }[];
  duplicadosPendientes: number;
  control: Control;
  recientes: Solicitud[];
}

/** Estado de toda la cola por paso (canvas del Resumen). */
/** Lo que muestra el lienzo al pasar el mouse por una ficha: quién es sin abrirla. */
export interface InfoFicha {
  nombre: string;
  correo: string;
  programa: string;
  recibido: string;
  /** Nota del formulario (en las pruebas dice qué caso es). */
  observacion: string;
  /** «Más info · WHATSAPP / MÁS INFORMACIÓN»: de dónde viene (formulario, Fuente y Detalle). */
  origen: string;
}

export interface Cola {
  pendientes: number;
  /** Las primeras en espera (las más antiguas primero). */
  enCola: { id: number; dni: string; recibido_at: string; info: InfoFicha }[];
  porPaso: Record<
    string,
    {
      enCurso: number;
      errores: number;
      enEspera: number;
      /** Salieron de la cola hoy en este paso (Ningún campo válido). */
      fuera: number;
      muestras: { id: number; dni: string; motivo: string | null; estado: EstadoSolicitud; info: InfoFicha }[];
    }
  >;
  /** Archivadas a mano (`payload._archivada`): no se dibujan en el lienzo, solo en la sección «Archivadas» de su paso. */
  archivadas?: { id: number; dni: string; estado: EstadoSolicitud; paso: string; motivo: string | null; por: string | null; en: string | null; info: InfoFicha }[];
}

export type FilaCola = Pick<Solicitud, "id" | "dni" | "estado" | "paso_actual" | "error_paso" | "error_motivo" | "recibido_at"> & {
  /** Campos del payload traídos sueltos en la consulta de la cola (o el payload entero, en Demo y la emulación). */
  nombre?: string | null;
  apellido?: string | null;
  programa?: string | null;
  observacion?: string | null;
  correo?: string | null;
  fuente?: string | null;
  detalle?: string | null;
  formulario?: string | null;
  /** Solo en la consulta de archivadas: quién y cuándo (`payload._archivada`). */
  archivada_por?: string | null;
  archivada_en?: string | null;
  payload?: Record<string, unknown>;
};

/** Un evento en una línea para la tarjeta de la ficha: «Validar teléfono · OK · 17,2 s · válido». */
export function resumenEvento(e: Pick<Evento, "paso" | "resultado" | "duracion_ms" | "detalle">): string {
  const d = (e.detalle && typeof e.detalle === "object" ? e.detalle : {}) as Record<string, unknown>;
  const texto = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : typeof v === "object" ? "" : String(v));
  const que =
    texto(d.motivo) ||
    texto(d.error) ||
    (d.valido === true ? "válido" : d.valido === false ? "inválido" : "") ||
    (d.existe === true ? "existe" : d.existe === false ? "no existe" : "") ||
    texto(d.estado) ||
    texto(d.accion);
  const s = e.duracion_ms != null ? `${(e.duracion_ms / 1000).toLocaleString("es-PE", { maximumFractionDigits: 1 })} s` : "";
  const linea = [etiquetaPaso(e.paso), e.resultado, s, que.replace(/\s+/g, " ").trim()].filter(Boolean).join(" · ");
  return linea.length > 90 ? `${linea.slice(0, 89)}…` : linea;
}

/** Datos básicos de una fila para el tooltip de su ficha. */
export function infoFicha(f: FilaCola): InfoFicha {
  const de = (k: string) => (typeof f.payload?.[k] === "string" ? (f.payload[k] as string) : "");
  const nombre = [f.nombre ?? de("FirstName"), f.apellido ?? de("LastName")].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  return {
    nombre: nombre || "Sin nombre",
    correo: (f.correo ?? de("EmailAddress")).trim(),
    programa: (f.programa ?? de("CTRSalesPrograma_c")).split("::").map((c) => c.trim()).filter(Boolean).join(", "),
    recibido: f.recibido_at,
    observacion: (f.observacion ?? de("CTRObservacion_c")).trim(),
    origen: (() => {
      const o = origenSolicitud({
        EloquaFuente_c: f.fuente ?? de("EloquaFuente_c"),
        EloquaDetalle_c: f.detalle ?? de("EloquaDetalle_c"),
        CTREloquaTipoDeFormulario_c: f.formulario ?? de("CTREloquaTipoDeFormulario_c"),
      });
      return `${nombreFormulario(o.formulario)} · ${textoOrigen(o)}`;
    })(),
  };
}

/** Agrupa las solicitudes (de la más nueva a la más antigua) por paso para el canvas del Resumen. */
export function armarCola(filas: FilaCola[]): Cola {
  const porPaso: Cola["porPaso"] = {};
  const de = (paso: string) => (porPaso[paso] ??= { enCurso: 0, errores: 0, enEspera: 0, fuera: 0, muestras: [] });
  let pendientes = 0;
  const enCola: Cola["enCola"] = [];
  for (const f of [...filas].reverse()) {
    if (f.estado === "PENDIENTE") {
      pendientes++;
      if (enCola.length < 10) enCola.push({ id: f.id, dni: f.dni, recibido_at: f.recibido_at, info: infoFicha(f) });
    }
    else if (f.estado === "EN_PROCESO" && f.paso_actual) {
      const p = de(f.paso_actual);
      p.enCurso++;
      if (p.muestras.length < 10) p.muestras.push({ id: f.id, dni: f.dni, motivo: null, estado: f.estado, info: infoFicha(f) });
    }
    else if (f.estado === "SIN_CONTACTO" && f.paso_actual) {
      const p = de(f.paso_actual);
      p.fuera++;
      if (p.muestras.length < 10) p.muestras.push({ id: f.id, dni: f.dni, motivo: f.error_motivo, estado: f.estado, info: infoFicha(f) });
    } else if ((f.estado === "EN_ESPERA" || f.estado === "CODIGO_INACTIVO") && f.paso_actual) {
      // Notificada al cliente (espera su corrección) o código CRM inactivo (espera que el programa esté Activo).
      const p = de(f.paso_actual);
      p.enEspera++;
      if (p.muestras.length < 10) p.muestras.push({ id: f.id, dni: f.dni, motivo: f.error_motivo, estado: f.estado, info: infoFicha(f) });
    } else if ((f.estado === "ERROR" || f.estado === "PARCIAL") && f.error_paso) {
      const p = de(f.error_paso);
      p.errores++;
      if (p.muestras.length < 10) p.muestras.push({ id: f.id, dni: f.dni, motivo: f.error_motivo, estado: f.estado, info: infoFicha(f) });
    }
  }
  return { pendientes, enCola, porPaso };
}

export interface DetalleSolicitud {
  solicitud: Solicitud;
  programas: SolicitudPrograma[];
  eventos: Evento[];
  duplicado: DuplicadoDni | null;
}

export const ESTADO_ESTILO: Record<EstadoSolicitud, { label: string; clase: string }> = {
  PENDIENTE: { label: "Pendiente", clase: "bg-gray-100 text-gray-700" },
  EN_PROCESO: { label: "En proceso", clase: "bg-sky-100 text-sky-800" },
  OK: { label: "OK", clase: "bg-emerald-100 text-emerald-800" },
  PARCIAL: { label: "Parcial", clase: "bg-amber-100 text-amber-800" },
  ERROR: { label: "Error", clase: "bg-red-100 text-red-700" },
  EN_ESPERA: { label: "En espera del cliente", clase: "bg-amber-100 text-amber-800" },
  SIN_CONTACTO: { label: "Ningún campo válido", clase: "bg-rose-100 text-rose-800" },
  CODIGO_INACTIVO: { label: "Código CRM inactivo", clase: "bg-orange-100 text-orange-800" },
  DESCARTADO: { label: "Descartado", clase: "bg-gray-200 text-gray-500" },
};

/**
 * DNI peruano = 8 dígitos. Si llega numérico y más corto, se completa con ceros a la izquierda
 * ("3040421" → "03040421"). Otros documentos (carné de extranjería, pasaporte) quedan tal cual.
 * El servicio guarda `solicitud.dni` ya normalizado: así el bloqueo por DNI y la auditoría tratan
 * "3040421" y "03040421" como el mismo.
 */
export function normalizarDni(dni: string): string {
  const limpio = dni.trim().replace(/[\s.-]/g, "");
  return /^\d{1,7}$/.test(limpio) ? limpio.padStart(8, "0") : limpio;
}

/**
 * Formas exactas en que ese DNI puede estar guardado (en Oracle o en la cola): con y sin ceros a la
 * izquierda. La búsqueda es por igualdad exacta contra cada una, nunca por "contiene" (así "3040421"
 * no encuentra "13040421"). La forma sin ceros solo si le quedan 5 dígitos o más (como `dniValido`):
 * "00000001" no busca "1", que en Oracle es un documento de relleno de varios contactos.
 */
export function variantesDni(dni: string): string[] {
  const n = normalizarDni(dni);
  if (!/^\d{8}$/.test(n)) return [n];
  const sinCeros = n.replace(/^0+/, "");
  return sinCeros.length >= 5 && sinCeros !== n ? [n, sinCeros] : [n];
}

/** Lee un campo del payload de Eloqua tolerando llaves faltantes. */
export function campoPayload(payload: Record<string, unknown>, ...llaves: string[]): string {
  for (const k of llaves) {
    const v = payload?.[k];
    // Un campo que Eloqua no reemplazó («@{C_Campo1}@»: nombre mal escrito en el webhook) cuenta como vacío: así nunca
    // se escribe ese texto en Oracle (23/12/2026).
    if (v != null && String(v).trim() !== "" && !sinResolver(String(v).trim())) return String(v).trim();
  }
  return "";
}

/** De dónde viene la solicitud: Fuente y Detalle (van a `CTRFuente_c` / `CTRDetalleDeFuente_c` del lead) y el formulario. */
export interface OrigenSolicitud {
  fuente: string;
  detalle: string;
  /** `formularioDePayload`: el tipo si vino; si no, lo que dice el Detalle; si tampoco, MASINFO. */
  formulario: "MASINFO" | "ADMISION" | string;
  campana: string;
}

/** Un valor que Eloqua no reemplazó («@{C_Sales_cloud_fuente1}@») es que no tenía el dato. */
const sinResolver = (v: string) => /^@\{[^}]*\}@$/.test(v);

/**
 * Tipo de formulario de una solicitud: `CTREloquaTipoDeFormulario_c` si vino; si no, el Detalle de la fuente
 * («ADMISIÓN» → ADMISION, «MÁS INFORMACIÓN» → MASINFO); si tampoco, MASINFO. Los webhooks de admisión mandan el tipo
 * vacío y el Detalle «ADMISIÓN» (23/12/2026): sin esto quedaban como más info. Lo usan el seguimiento, el aviso al
 * asesor y el lead (`CTREloquaOPFormulario_c`).
 */
export function formularioDePayload(payload: Record<string, unknown>): "MASINFO" | "ADMISION" | string {
  const v = (llave: string) => {
    const x = campoPayload(payload, llave);
    return sinResolver(x) ? "" : x;
  };
  const deTexto = (t: string) => (/ADMISI/i.test(t) ? "ADMISION" : /^M[AÁ]S\s*INF/i.test(t) ? "MASINFO" : "");
  const tipo = v("CTREloquaTipoDeFormulario_c").toUpperCase();
  return deTexto(tipo) || tipo || deTexto(v("EloquaDetalle_c")) || "MASINFO";
}

/** Fuente, Detalle, formulario y campaña de una solicitud, para mostrarlos en todo el seguimiento (17/12/2026). */
export function origenSolicitud(payload: Record<string, unknown>): OrigenSolicitud {
  const v = (...llaves: string[]) => {
    const x = campoPayload(payload, ...llaves);
    return sinResolver(x) ? "" : x;
  };
  return {
    fuente: v("EloquaFuente_c"),
    detalle: v("EloquaDetalle_c"),
    formulario: formularioDePayload(payload),
    campana: v("EloquaUTMCampaignName_c"),
  };
}

/** «WHATSAPP / MÁS INFORMACIÓN», o «Sin fuente» si Eloqua no mandó ninguna de las dos. */
export function textoOrigen(o: Pick<OrigenSolicitud, "fuente" | "detalle">): string {
  return [o.fuente, o.detalle].filter(Boolean).join(" / ") || "Sin fuente";
}

/** «Más info» / «Admisión» / el valor tal cual. */
export function nombreFormulario(formulario: string): string {
  return formulario === "MASINFO" ? "Más info" : formulario === "ADMISION" ? "Admisión" : formulario;
}

/**
 * Tipo de acción de la solicitud: `CTRTipoDeAccion_c` si viene; si no, `TR_VENTAS` cuando trae el asesor de un link
 * personalizado (`CTREloquaRDV_c`). Así el webhook de Eloqua manda siempre el mismo JSON, con o sin link (03/12/2026).
 */
export function tipoAccionDePayload(payload: Record<string, unknown>): string {
  return campoPayload(payload, "CTRTipoDeAccion_c") || (campoPayload(payload, "CTREloquaRDV_c") ? "TR_VENTAS" : "");
}

export function formatoFecha(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-PE", {
    timeZone: "America/Lima",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * UNIFICAR_CONTACTOS: Oracle rechaza cualquier edición de algunos leads calificados de la carga de 2015-2016 («La actividad
 * seleccionada no corresponde con el Estado Calificada»). Reintentar no lo arregla, así que no detiene el flujo. Solo ese 400.
 */
export const esLeadBloqueadoPorOracle = (error: string) => /respondió 400\b.*actividad seleccionada no corresponde con el estado/i.test(error);

/** Detenidas por un error del sistema: el cron las reintenta solo. EN_ESPERA no está: le toca corregir al cliente. */
export const ESTADOS_REINTENTO_AUTOMATICO: EstadoSolicitud[] = ["ERROR", "PARCIAL", "CODIGO_INACTIVO"];

/**
 * Al reintentar, lo que ya se validó no se vuelve a probar: cada prueba le manda un correo o un WhatsApp al cliente. Lo que
 * dio falso sí se repite (pudo ser una falla nuestra, p. ej. el límite de envíos de correo).
 */
export function contactoPrevio(s: { correo_valido?: boolean | null; telefono_valido?: boolean | null }): { correoPrevio?: true; telefonoPrevio?: true } {
  return { ...(s.correo_valido === true ? { correoPrevio: true as const } : {}), ...(s.telefono_valido === true ? { telefonoPrevio: true as const } : {}) };
}
