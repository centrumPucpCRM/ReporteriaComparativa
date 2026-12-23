/**
 * NOTIFICAR_CORREO (Eloqua → Oracle), parte pura: el correo al asesor que atiende el lead.
 *
 * Al final del flujo, por cada programa con su lead creado o actualizado, se le avisa al asesor: el que eligió la
 * regla de ventas (lead nuevo) o el dueño del lead en Oracle (lead que ya existía). Lleva, en este orden:
 *   1. el puntaje de contactabilidad (src/lib/contactabilidad.ts) con su nivel;
 *   2. un resumen en palabras simples: si el celular y el correo son válidos, si se validó el DNI y si se le envió la
 *      plantilla de WhatsApp por Infobip;
 *   3. los datos del cliente y del lead;
 *   4. cuántos leads y oportunidades tiene en cada etapa (últimos 10 de cada uno) y cómo se calculó el puntaje.
 * Nunca detiene el flujo: el lead ya existe.
 */
import { ETAPA_LEAD, type Contactabilidad, type LeadContactabilidad, type Nivel } from "./contactabilidad";
import { CAMPOS_CONTACTO_EXTRA, LLAVES_NO_ESCRITAS } from "./eloqua-oracle-formularios";
import { detalleLegible, fuenteLegible } from "./eloqua-oracle-humano";
import { campoPayload } from "./eloqua-oracle";

export interface AvisoAsesor {
  asesor: { nombre: string; correo: string };
  accion: "CREADO" | "ACTUALIZADO";
  /** Cómo se le asignó (solo lead nuevo): HISTORIAL, LINK o RULETA. */
  via?: string | null;
  programa: { codigo: string; nombre: string };
  leadNumber: string;
  cliente: { nombre: string; dni: string; correo: string; celular: string; empresa: string; ruc: string; tipoDocumento?: string };
  origen: { fuente: string; detalle: string };
  formulario: string;
  /** Lo que se sabe del contacto en esta solicitud (para el resumen). */
  contacto?: {
    telefonoValido: boolean | null;
    correoValido: boolean | null;
    identidadValidada: boolean;
    conversacionInfobip: string | null;
    /** Por qué no hay conversación cuando InfobipExt falló (en palabras para el asesor, `motivoSinChat`). */
    sinConversacion?: string | null;
    /** El lead estaba dado de baja y se actualizó. */
    dadoDeBaja?: boolean;
    /** El lead ya era oportunidad (CONVERTED) y se actualizó: Oracle no deja crear otro del programa. */
    convertido?: boolean;
  };
  contactabilidad?: Contactabilidad | null;
  /** Últimos leads del contacto (el más reciente primero), para la tabla «Últimos 5 leads». */
  historialLeads?: LeadContactabilidad[];
  /** Lo que envió el cliente (payload de Eloqua), para la ficha completa al final del correo. */
  payload?: Record<string, unknown>;
  /** Botones: abrir la conversación en Infobip y el lead en Oracle. Sin enlace, no hay botón. */
  enlaces?: { infobip?: string | null; crm?: string | null };
}

/**
 * Por qué no se abrió el chat de WhatsApp, en palabras para el asesor, según el paso de InfobipExt que falló
 * (`pasoError` / `errorTipo` de `ventaActiva`). El flujo sigue igual y el correo sale con este motivo.
 */
export function motivoSinChat(paso: string | null | undefined, tipo: string | null | undefined): string {
  if (paso === "INFOBIP_PERSONA") return tipo === "PERMANENTE" ? "su celular no sirve para WhatsApp" : "Infobip no encontró ni pudo crear su ficha de cliente";
  if (paso === "INFOBIP_CONVERSACION") return "Infobip no pudo abrir el chat a tu nombre (revisa que tu usuario de Infobip pueda recibir conversaciones)";
  if (tipo === "VALIDACION") return "faltaban datos para abrir el chat";
  return "Infobip no respondió";
}

/** Motivos de baja que se le recuerdan al asesor (se marcan en el CRM). */
export const MOTIVOS_BAJA = ["Precio", "Horario", "No es el momento", "No interesado", "No contesta"];

/** Nombre en español de cada llave del payload de Eloqua (las de contacto salen de CAMPOS_CONTACTO_EXTRA). */
const ETIQUETAS_PAYLOAD: Record<string, string> = {
  FirstName: "Nombres",
  LastName: "Apellidos",
  PersonDEO_CTRApellidoMaterno_c: "Apellido materno",
  dni: "Nro. de documento",
  EmailAddress: "Correo",
  MobileNumber: "Celular",
  empresa: "Empresa",
  ruc: "RUC",
  CTRRUC_c: "RUC",
  ...Object.fromEntries(CAMPOS_CONTACTO_EXTRA.map((c) => [c.llave, c.etiqueta])),
  ...Object.fromEntries(Object.entries(LLAVES_NO_ESCRITAS).map(([k, v]) => [k, v.etiqueta])),
  CTRSalesPrograma_c: "Programa",
  CTRTipoDeAccion_c: "Tipo de acción",
  CTREloquaRDV_c: "Asesor del link",
  CTREloquaTipoDeFormulario_c: "Formulario",
  CTREloquaFechaDeCharla_c: "Fecha de charla",
  EloquaFuente_c: "Fuente",
  EloquaDetalle_c: "Detalle de la fuente",
  EloquaUTMCampaignSource_c: "UTM source",
  EloquaUTMCampaignMedium_c: "UTM medium",
  EloquaUTMCampaignName_c: "UTM campaign",
  CTRObservacion_c: "Comentarios",
  EloquaAsistenciaACharla_c: "¿Asistió a la charla?",
  EloquaImpactadoPorCallCenter_c: "¿Lo contactó el call center?",
  CTRTipoDeVentaLead_c: "Tipo de venta",
  EloquaEspecializacionDelPrograma_c: "Especialización del programa",
  EloquaPaisLead_c: "País del lead",
};

/**
 * La ficha completa de lo que envió el cliente: cada campo con valor, con su nombre en español y en el orden de
 * ETIQUETAS_PAYLOAD (los que no tienen nombre van al final con su llave). Sin las llaves internas («_…»).
 * El programa va con su nombre y el código CRM entre paréntesis si se conoce («Edex … (300000112518130)»; varios separados por «::»
 * van uno por línea). El id de la conversación de Infobip no va aquí: ya lo lleva el botón «Continuar su chat».
 */
/** Tipo de acción de Eloqua en palabras: marketing o comercial (link del asesor). Otro valor se muestra tal cual. */
const TIPOS_ACCION: Record<string, string> = { TR_MARKETING: "Esfuerzo Marketing", TR_VENTAS: "Esfuerzo Comercial", TR_COMERCIAL: "Esfuerzo Comercial" };
export const tipoAccionLegible = (v: string) => TIPOS_ACCION[v.trim().toUpperCase()] ?? v;

export function fichaCliente(payload: Record<string, unknown> | undefined, extra: { programas?: Record<string, string> } = {}): [string, string][] {
  if (!payload) return [];
  const valor = (v: unknown) => (typeof v === "boolean" ? (v ? "Sí" : "No") : v == null || typeof v === "object" ? "" : String(v).trim());
  const llaves = Object.keys(payload).filter((k) => !k.startsWith("_") && valor(payload[k]));
  const orden = Object.keys(ETIQUETAS_PAYLOAD);
  llaves.sort((x, y) => (orden.indexOf(x) + 1 || 999) - (orden.indexOf(y) + 1 || 999));
  const conNombre = (codigos: string) =>
    codigos
      .split("::")
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => (extra.programas?.[c] ? `${extra.programas[c]} (${c})` : c))
      .join("\n");
  const legible = (k: string) => (k === "CTRSalesPrograma_c" ? conNombre(valor(payload[k])) : k === "CTRTipoDeAccion_c" ? tipoAccionLegible(valor(payload[k])) : valor(payload[k]));
  return llaves.map((k): [string, string] => [ETIQUETAS_PAYLOAD[k] ?? k, legible(k)]);
}

/**
 * Enlace al CRM para el botón «Entrar al CRM» y los motivos de baja: por defecto la página de inicio del CRM
 * (`{host}/crmUI/faces/FuseOverview`, pedido del usuario el 03/12/2026), no el lead. Se puede cambiar con
 * `ORACLE_CRM_LEAD_URL`, que acepta {leadId} y {leadNumber} para volver a un enlace directo al lead.
 */
export function enlaceLeadCrm(o: { host: string; leadId: string; leadNumber: string; plantilla?: string }): string | null {
  const host = o.host.replace(/\/+$/, "");
  const plantilla = o.plantilla || `${host}/crmUI/faces/FuseOverview`;
  if ((!o.leadId && plantilla.includes("{leadId}")) || (!o.leadNumber && plantilla.includes("{leadNumber}"))) return null;
  return plantilla.replaceAll("{leadId}", encodeURIComponent(o.leadId)).replaceAll("{leadNumber}", encodeURIComponent(o.leadNumber));
}

/**
 * Enlace a la conversación en el portal de Infobip. Se puede cambiar con `INFOBIP_CONVERSACION_URL` usando {id}.
 * Formato confirmado por el usuario el 03/12/2026 (portal-ny2, el id al final abre la conversación).
 */
export function enlaceConversacionInfobip(id: string | null | undefined, plantilla?: string): string | null {
  if (!id) return null;
  return (plantilla || "https://portal-ny2.infobip.com/conversations/my-work/{id}").replaceAll("{id}", encodeURIComponent(id));
}

/**
 * Nombre corto del programa: sin el tipo («Programa de Especialización en», «Curso de … para», «Edex … - Abril -»),
 * sin la edición en números romanos ni el sufijo «2026 - LID». Máximo 60 caracteres.
 */
export function nombreCorto(programa: string): string {
  let n = programa.trim();
  n = n.replace(/^Edex\b.*?-\s*(enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre)\s*-\s*/iu, "");
  n = n.replace(/^(programa|curso|diplomatura|diploma|certificaci[oó]n)\s+(de\s+\p{L}+\s+)?(en|para|de)\s+/iu, "");
  n = n.replace(/\s+\d{4}(\s*-\s*[A-Z]{2,6})?$/u, "");
  n = n.replace(/\s+[IVXLC]+$/u, "").trim();
  if (!n) n = programa.trim();
  return n.length > 60 ? `${n.slice(0, 59).trimEnd()}…` : n;
}

/** Fuente y detalle del origen (p. ej. PAUTA / TikTok). Llaves por confirmar con Eloqua. */
export const origenDe = (p: Record<string, unknown>) => ({
  fuente: campoPayload(p, "EloquaFuente_c", "CTREloquaFuente_c", "utm_source"),
  detalle: campoPayload(p, "EloquaDetalle_c", "CTREloquaDetalle_c", "utm_medium"),
});

export const NIVEL_TEXTO: Record<Nivel, { etiqueta: string; titulo: string; color: string; fondo: string; consejo: string }> = {
  ALTA: { etiqueta: "Alta", titulo: "Muy buena oportunidad", color: "#047857", fondo: "#ecfdf5", consejo: "Es un buen momento para contactarlo: responde y tiene historial a favor." },
  MEDIA: { etiqueta: "Media", titulo: "Buena oportunidad", color: "#b45309", fondo: "#fff8eb", consejo: "Se puede contactar; revisa el resumen antes de llamar." },
  BAJA: { etiqueta: "Baja", titulo: "Oportunidad difícil", color: "#b91c1c", fondo: "#fef2f2", consejo: "Cuesta contactarlo: confirma sus datos antes de invertir tiempo." },
};

/** Cómo llegó el lead nuevo, en pocas palabras (para «En 3 líneas»). */
const VIA_CORTA: Record<string, string> = { HISTORIAL: "ya lo atendías antes", LINK: "llegó por tu link", RULETA: "por ruleta" };

const escapar = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const nombrePropio = (n: string) => n.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());
const conSigno = (n: number) => (n > 0 ? `+${n}` : String(n));

/** El resumen en palabras simples: una frase por cosa que el asesor necesita saber antes de llamar. */
export function frasesResumen(a: AvisoAsesor): string[] {
  const c = a.contacto;
  if (!c) return [];
  const f: string[] = [];
  const cel = a.cliente.celular;
  if (c.telefonoValido === true) f.push(`Su celular ${cel} es válido: WhatsApp confirmó la entrega del mensaje de prueba.`);
  else if (c.telefonoValido === false) f.push(`Su celular ${cel} no se pudo validar: WhatsApp no confirmó la entrega. Conviene llamarlo o escribirle por correo.`);
  else f.push("Su celular no se validó en esta solicitud.");
  if (a.cliente.correo) {
    if (c.correoValido === true) f.push(`Su correo ${a.cliente.correo} es válido.`);
    else if (c.correoValido === false) f.push(`Su correo ${a.cliente.correo} no es válido: confírmalo cuando hables con él.`);
    else f.push(`Su correo ${a.cliente.correo} no se validó.`);
  } else f.push("No dejó correo.");
  f.push(c.identidadValidada ? "Su DNI y su nombre se validaron (coinciden con el registro de identidad)." : "Su DNI no se validó (documento extranjero o sin validar): confirma su identidad.");
  if (a.accion === "CREADO") {
    f.push(
      c.conversacionInfobip
        ? `Se le envió el saludo automático por WhatsApp desde Infobip (conversación ${c.conversacionInfobip}). Infobip no confirma si le llegó.`
        : `No se le pudo enviar el saludo automático por WhatsApp: ${c.sinConversacion ?? "no quedó una conversación registrada en Infobip"}.`,
    );
  } else {
    f.push(
      `No se le envió la plantilla de WhatsApp porque ya tenía este lead registrado${c.conversacionInfobip ? `; su conversación en Infobip es ${c.conversacionInfobip}` : ""}.`,
    );
  }
  if (c.dadoDeBaja) f.push("Su lead de este programa estaba dado de baja y se volvió a activar con esta nueva solicitud.");
  if (c.convertido) f.push("Su lead de este programa ya es una oportunidad: se actualizó con esta nueva solicitud, sin crear otro.");
  return f;
}

/**
 * Asunto del aviso (pedido del usuario el 23/12/2026): «Solicitud de Información» (más info) o «Solicitud de Inscripción»
 * (admisión) + «{dni} - {nombre} ({fuente} - {detalle})», legibles («Facebook - Pauta digital»). Sin detalle va solo la fuente; sin ninguno, sin paréntesis. Un
 * Detalle que solo repite el tipo de formulario («MÁS INFORMACIÓN», «ADMISIÓN»: los links personalizados) cuenta como vacío.
 */
export function asuntoAviso(formulario: string, dni: string, nombre: string, origen: { fuente: string; detalle: string }): string {
  const tipo = formulario === "ADMISION" ? "Inscripción" : "Información";
  const detalle = /^(M[AÁ]S\s*INFORMACI[OÓ]N|ADMISI[OÓ]N)$/i.test(origen.detalle.trim()) ? "" : origen.detalle.trim();
  // Legible (eloqua-oracle-humano.ts): «FACEBOOK» + «FB LEAD ADS» → «Facebook - Pauta digital».
  const deDonde = [fuenteLegible(origen.fuente), detalleLegible(detalle)].filter(Boolean).join(" - ");
  return `Solicitud de ${tipo}: ${[dni, nombre].filter(Boolean).join(" - ")}${deDonde ? ` (${deDonde})` : ""}`;
}

/** +51 925934629 (como el correo formal). */
const telefonoLegible = (t: string) => {
  const d = t.replace(/\D/g, "");
  return d.length === 11 && d.startsWith("51") ? `+51 ${d.slice(2)}` : t;
};

/**
 * Marcas ✓/✗ (el texto no cambia: ✓ = lo tiene, ✗ = no lo tiene) y etiquetas informativas (sin marca).
 */
export function etiquetasCanales(a: AvisoAsesor): { ok: boolean; texto: string }[] {
  const c = a.contacto;
  if (!c) return [];
  return [
    { ok: c.telefonoValido === true, texto: "Celular" },
    { ok: c.correoValido === true, texto: "Correo" },
    { ok: c.identidadValidada, texto: "DNI" },
  ];
}

/** Etiquetas informativas (azules, sin ✓/✗). */
export function etiquetasInfo(a: AvisoAsesor): string[] {
  const c = a.contacto;
  const x: string[] = [];
  if (c?.conversacionInfobip) x.push(a.accion === "CREADO" ? "Saludo enviado por WhatsApp" : "Ya tiene chat de WhatsApp");
  x.push(a.accion === "CREADO" ? "Lead nuevo" : "Volvió a escribir");
  if (c?.dadoDeBaja) x.push("Lead reactivado");
  if (c?.convertido) x.push("Ya es oportunidad");
  return x;
}

/** Mes de la convocatoria cuando el nombre lo trae («Edex … - Abril - …» → «abril»). */
export const mesDelPrograma = (p: string) => p.match(/-\s*(enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre)\s*-/iu)?.[1].toLowerCase() ?? "";

/**
 * Nombre del cliente para hablarle al asesor: «Andre Zambrano». Con identidad validada el nombre es el oficial
 * (paterno materno nombres) y se toma el primer nombre y el paterno; si no, las dos primeras palabras que escribió.
 */
export function nombreCliente(nombre: string, identidadValidada: boolean): string {
  const p = nombrePropio(nombre.trim()).split(/\s+/).filter(Boolean);
  if (!p.length) return "El cliente";
  return identidadValidada && p.length >= 3 ? `${p[2]} ${p[0]}` : p.slice(0, 2).join(" ");
}

/** Cuenta de una etapa de leads en la tabla del puntaje. */
const enEtapa = (k: Contactabilidad | null | undefined, etapa: string) => k?.tabla.leads.find((t) => t.etapa === etapa)?.cantidad ?? 0;

/**
 * «En 3 líneas»: quién es para el asesor, cómo viene su interés y qué hacer. `**…**` marca lo que va en negrita.
 */
export function tresLineas(a: AvisoAsesor): string[] {
  const k = a.contactabilidad;
  const c = a.contacto;
  const programa = nombreCorto(a.programa.nombre) || "el programa";
  const mes = mesDelPrograma(a.programa.nombre);
  const bajas = enEtapa(k, ETAPA_LEAD.RETIRED);
  const convertidos = enEtapa(k, ETAPA_LEAD.CONVERTED);
  const total = k?.tabla.totalLeads ?? 0;
  const veces = (n: number) => `${n} ${n === 1 ? "vez" : "veces"}`;
  const quien =
    a.accion === "CREADO"
      ? `Es nuevo para ti${a.via && VIA_CORTA[a.via] ? ` (${VIA_CORTA[a.via]})` : ""}: pidió información de **${programa}**${mes ? ` (${mes})` : ""}.`
      : `Ya lo atiendes; vuelve por **${programa}**${mes ? ` (${mes})` : ""}.`;
  const interes = !k
    ? "No se pudo leer su historial en Oracle."
    : bajas >= 2 && bajas >= convertidos
      ? `Le interesa este programa, pero **se ha enfriado en otras carteras ${veces(bajas)}**.`
      : convertidos > 0
        ? `Ya pasó a oportunidad **${veces(convertidos)}**: tiene interés real.`
        : total <= 1
          ? "Es su **primera solicitud**: no tiene historial."
          : `Tiene **${total} solicitudes** sin avanzar.`;
  const consejo =
    c && c.telefonoValido !== true
      ? c.correoValido === true
        ? "Su celular no se validó: **escríbele por correo** antes de llamar."
        : "No se pudo validar su celular ni su correo: **confirma sus datos** apenas lo contactes."
      : bajas >= 2 && bajas >= convertidos
        ? "Pregúntale **qué lo frenó antes**, no le vuelvas a presentar el programa."
        : convertidos > 0
          ? "Retoma desde **su última oportunidad**: ya conoce la oferta."
          : "**Llámalo hoy**: los primeros minutos cuentan.";
  return [quien, interes, consejo];
}

/** «Por qué tiene N»: el canal junto, lo que suma del historial junto y cada resta por separado. */
export function porQuePuntaje(k: Contactabilidad): { puntos: number; texto: string }[] {
  const CANAL = new Set(["Teléfono válido", "Correo válido"]);
  const canal = k.desglose.filter((d) => CANAL.has(d.concepto));
  const suma = k.desglose.filter((d) => !CANAL.has(d.concepto) && d.puntos > 0);
  const resta = k.desglose.filter((d) => !CANAL.has(d.concepto) && d.puntos < 0);
  const x: { puntos: number; texto: string }[] = [];
  if (canal.length) {
    const t = canal.length === 2 ? "celular y correo válidos" : canal[0].concepto === "Teléfono válido" ? "celular válido" : "correo válido";
    x.push({ puntos: canal.reduce((s, d) => s + d.puntos, 0), texto: t });
  }
  if (suma.length) x.push({ puntos: suma.reduce((s, d) => s + d.puntos, 0), texto: "interés previo en programas" });
  const RESTA: Record<string, (n: number) => string> = {
    "Dado de baja por otro motivo": (n) => `${n} ${n === 1 ? "baja" : "bajas"} por otro motivo`,
    "Calificado y MEDIUM (WARM)": (n) => `${n} ${n === 1 ? "calificado tibio" : "calificados tibios"} (WARM)`,
    "Oportunidad de grado ganada": () => "ya ganó una oportunidad de grado",
    "Oportunidad de grado (otra)": () => "oportunidad de grado sin cerrar",
  };
  for (const d of resta) x.push({ puntos: d.puntos, texto: RESTA[d.concepto]?.(d.veces) ?? d.concepto.toLowerCase() });
  return x;
}

/**
 * Asunto, texto y HTML del aviso al asesor. Diseño del 22/11/2026 (imagen de referencia del usuario): franja de
 * color del nivel arriba, cabecera con el puntaje grande, el título («Buena oportunidad»), una frase y la barra
 * Baja/Media/Alta, y a la derecha los botones (Llamar, Continuar su chat en Infobip, Entrar al CRM); debajo las marcas
 * ✓/✗ y etiquetas; «Hola, {asesor}» + «En 3 líneas» a todo el ancho; a dos columnas datos | contadores, oportunidades, últimos 5
 * leads (nombre corto) y «Por qué tiene N»; al pie, en gris, el lead y la conversación de Infobip (en amarillo).
 * Fondo gris, sin barra azul ni pie rojo.
 */
export function correoAsesor(a: AvisoAsesor) {
  const cliente = nombrePropio(a.cliente.nombre.trim()) || "Cliente sin nombre";
  const corto = nombreCliente(a.cliente.nombre, a.contacto?.identidadValidada ?? false);
  const origen = [a.origen.fuente, a.origen.detalle].filter(Boolean).join(" / ");
  const k = a.contactabilidad;
  const nivel = k ? NIVEL_TEXTO[k.nivel] : null;
  const conversacion = a.contacto?.conversacionInfobip ?? "";
  const asunto = asuntoAviso(a.formulario, a.cliente.dni, cliente, a.origen);
  const primero = a.asesor.nombre.trim().split(/\s+/)[0] ?? "";
  const saludo = primero ? `Hola, ${nombrePropio(primero)}:` : "Hola:";
  const c = a.contacto;
  const bajas = enEtapa(k, ETAPA_LEAD.RETIRED);
  const convertidos = enEtapa(k, ETAPA_LEAD.CONVERTED);
  const contactable =
    c?.telefonoValido === true && c.correoValido === true
      ? "Fácil de contactar"
      : c?.telefonoValido === true
        ? "Se le puede llamar o escribir por WhatsApp"
        : c?.correoValido === true
          ? "Solo su correo es válido"
          : "Sus datos no se pudieron validar";
  const interes = k && bajas >= 2 && bajas >= convertidos ? ", pero su interés se enfría" : convertidos > 0 ? " y ya mostró interés antes" : "";
  const frase = `${corto} ${a.accion === "CREADO" ? "solicitó información" : "volvió a pedir información"}. ${contactable}${interes}.`;
  const lineas = tresLineas(a);
  const filas = (
    [
      ["Correo", a.cliente.correo],
      ["Celular", telefonoLegible(a.cliente.celular)],
      ["DNI", a.cliente.dni],
      ["Programa", a.programa.nombre],
      ["Empresa", [a.cliente.empresa, a.cliente.ruc && `RUC ${a.cliente.ruc}`].filter(Boolean).join(" · ")],
      ["Origen", origen],
    ] as [string, string][]
  ).filter(([, v]) => v);
  const marcas = etiquetasCanales(a);
  const info = etiquetasInfo(a);
  const ops = k?.tabla.oportunidades ?? [];
  const totalOps = k?.tabla.totalOportunidades ?? 0;
  const etapaLegible = (e: string) => e.replace(/^\d+\s*-\s*/, "").toLowerCase();
  const oportunidades = !k
    ? ""
    : totalOps === 0
      ? "No tiene oportunidades."
      : ops.length === 1
        ? `${totalOps === 1 ? "Su oportunidad está" : `Sus ${totalOps} oportunidades siguen`} en etapa de ${etapaLegible(ops[0].etapa)}.`
        : `Sus ${totalOps} oportunidades: ${ops.map((o) => `${o.cantidad} en ${etapaLegible(o.etapa)}`).join(", ")}.`;
  const porQue = k ? porQuePuntaje(k) : [];
  // Botones: el chat de WhatsApp (Infobip) en azul, el CRM en gris. Sin botón de llamar (pedido del usuario).
  // Sin conversación (no se pudo crear), «Continuar su chat» sigue visible pero apagado, sin enlace y con el motivo.
  type Boton = { texto: string; url: string | null; fondo: string; tinta: string; nota?: string };
  const botones = ([
    a.enlaces?.infobip
      ? { texto: "Continuar su chat", url: a.enlaces.infobip, fondo: "#0f2a5c", tinta: "#ffffff" }
      : { texto: "Continuar su chat", url: null, fondo: "#f3f4f6", tinta: "#9ca3af", nota: "No se pudo crear la conversación en Infobip" },
    // El motivo de por qué no hay chat va en el aviso ámbar bajo las marcas (`avisoSinChat`).
    a.enlaces?.crm ? { texto: "Entrar al CRM", url: a.enlaces.crm, fondo: "#e5e7eb", tinta: "#1f2937" } : null,
  ] as (Boton | null)[]).filter((b): b is Boton => !!b);
  const pie = [`Lead ${a.leadNumber} · ${c?.dadoDeBaja ? "reactivado" : a.accion === "CREADO" ? "nuevo" : "actualizado"}`, conversacion ? `Infobip ${conversacion}` : ""].filter(Boolean);
  const sinNegrita = (t: string) => t.replace(/\*\*/g, "");
  // Sin conversación porque InfobipExt falló: un aviso con el motivo, bajo las marcas.
  const otroCanal =
    c?.telefonoValido === true ? (c.correoValido === true ? "Llámalo o escríbele por correo." : "Llámalo.") : c?.correoValido === true ? "Escríbele por correo." : "Confirma sus datos apenas lo contactes.";
  const avisoSinChat = !conversacion && c?.sinConversacion ? `No se le pudo escribir por WhatsApp: ${c.sinConversacion}. ${otroCanal}` : "";
  const ficha = fichaCliente(a.payload, { programas: { [a.programa.codigo]: a.programa.nombre } });

  // ── Texto plano ──
  const texto = [
    ...(k && nivel ? [`${k.puntaje} · ${nivel.titulo} (contactabilidad ${nivel.etiqueta.toLowerCase()})`] : []),
    frase,
    [...marcas.map((e) => `${e.ok ? "✓" : "✗"} ${e.texto}`), ...info].join(" · "),
    ...botones.map((b) => `${b.texto}: ${b.url ?? `no disponible (${b.nota})`}`),
    ...(avisoSinChat ? ["", `⚠ ${avisoSinChat}`] : []),
    "",
    saludo,
    "",
    "EN 3 LÍNEAS",
    ...lineas.map((l, i) => `${i + 1}. ${sinNegrita(l)}`),
    "",
    ...filas.map(([e, v]) => `${e}: ${v}`),
    ...(k
      ? [
          "",
          `${k.tabla.totalLeads} solicitudes · ${convertidos} convertidas · ${bajas} bajas`,
          oportunidades,
          "",
          `POR QUÉ TIENE ${k.puntaje}`,
          ...porQue.map((p) => `  ${conSigno(p.puntos)} ${p.texto}`),
        ]
      : []),
    "",
    `Si esta vez no avanza, marca en el CRM su motivo de baja: ${MOTIVOS_BAJA.join(" · ")}.`,
    ...(ficha.length ? ["", "FICHA COMPLETA (LO QUE ENVIÓ EL CLIENTE)", ...ficha.map(([e, v]) => `  ${e}: ${v.replaceAll("\n", " / ")}`)] : []),
    "",
    `Aviso automático · Eloqua → Oracle · ${pie.join(" · ")}`,
  ].join("\n");

  // ── HTML ──
  const TINTA = "#0f172a";
  const VERDE = "#047857";
  const ROJO = "#b91c1c";
  const AZUL_INFO = "#1e40af";
  const F = "font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;line-height:1.5";
  const color = nivel?.color ?? "#6b7280";
  const amarillo = (t: string) => `<span style="background:#fde047;color:#1f2937;font-weight:bold;padding:1px 4px;border-radius:3px">${escapar(t)}</span>`;
  const negritas = (t: string) => escapar(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const barra = (["BAJA", "MEDIA", "ALTA"] as const)
    .map((n) => {
      const activo = k?.nivel === n;
      const col = NIVEL_TEXTO[n].color;
      return `<td width="33%" style="padding:0 3px 0 0"><div style="height:5px;line-height:5px;font-size:0;border-radius:3px;background:${col};opacity:${activo ? "1" : ".25"}">&nbsp;</div><div style="font-size:11px;padding-top:3px;text-align:${n === "BAJA" ? "left" : n === "MEDIA" ? "center" : "right"};color:${activo ? col : "#6b7280"};font-weight:${activo ? "bold" : "normal"}">${NIVEL_TEXTO[n].etiqueta}</div></td>`;
    })
    .join("");
  const htmlBotones = botones
    .map((b) => {
      const estilo = `display:block;margin:0 0 10px;padding:12px 16px;border-radius:7px;text-align:center;font-weight:bold;font-size:14px;text-decoration:none;background:${b.fondo};color:${b.tinta};border:2px solid ${b.url ? b.fondo : "#e5e7eb"}`;
      return b.url
        ? `<a href="${escapar(b.url)}" target="_blank" style="${estilo}">${escapar(b.texto)}</a>`
        : `<div style="${estilo}">${escapar(b.texto)}<div style="font-weight:normal;font-size:11px;padding-top:2px">${escapar(b.nota ?? "")}</div></div>`;
    })
    .join("");
  const cabecera = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${nivel?.fondo ?? "#f9fafb"};border-top:6px solid ${color}"><tr>
<td valign="middle" style="padding:24px 0 24px 28px;width:1%;white-space:nowrap;font-size:58px;font-weight:bold;line-height:1;color:${color}">${k ? k.puntaje : "—"}</td>
<td valign="middle" style="padding:24px 20px">
<div style="font-size:20px;font-weight:bold;color:${color}">${escapar(nivel?.titulo ?? "Sin puntaje")}</div>
<div style="margin:6px 0 10px;color:#1f2937">${escapar(frase)}</div>
${k ? `<table role="presentation" cellpadding="0" cellspacing="0" width="240" style="${F}"><tr>${barra}</tr></table>` : `<div style="font-size:12px;color:#6b7280">No se pudo leer su historial en Oracle.</div>`}
</td>
${htmlBotones ? `<td valign="middle" width="230" style="padding:24px 28px 14px 0">${htmlBotones}</td>` : ""}
</tr></table>`;
  const chip = (t: string, fondo: string, tinta: string) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 11px;border-radius:14px;background:${fondo};color:${tinta};font-weight:bold;font-size:12px">${t}</span>`;
  const fichas = [
    ...marcas.map((e) => chip(`${e.ok ? "✓" : "✗"} ${escapar(e.texto)}`, e.ok ? "#e7f6ec" : "#fdecec", e.ok ? VERDE : ROJO)),
    ...info.map((t) => chip(escapar(t), "#e8effc", AZUL_INFO)),
  ].join("");
  const subtitulo = (t: string) => `<p style="margin:0 0 10px;font-weight:bold;color:${TINTA};font-size:13px;letter-spacing:.6px">${t}</p>`;
  // Orden pedido por el usuario: el saludo con «En 3 líneas» va arriba, a todo el ancho, justo bajo las marcas
  // (11/12/2026); debajo, a la izquierda los datos del cliente y a la derecha contadores, oportunidades y «Por qué tiene N».
  const tresLineasHtml = `<div style="padding:20px 28px 16px;border-bottom:1px solid #e5e7eb"><p style="margin:0 0 12px;color:#475569;font-size:15px">${escapar(saludo)}</p>
${subtitulo("EN 3 LÍNEAS")}
<ol style="margin:0;padding-left:22px;font-size:15px;color:${TINTA}">${lineas.map((l) => `<li style="margin:0 0 8px">${negritas(l)}</li>`).join("")}</ol></div>`;
  const izquierda = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${F};font-size:13px">${filas
    .map(
      ([e, v]) =>
        `<tr><td valign="top" style="padding:5px 16px 5px 0;font-weight:bold;white-space:nowrap;width:1%">${escapar(e)}</td><td style="padding:5px 0">${e === "Correo" ? `<a href="mailto:${escapar(v)}" style="color:#1d4ed8">${escapar(v)}</a>` : escapar(v)}</td></tr>`,
    )
    .join("")}</table>`;
  const tile = (n: number, t: string, fondo: string, tinta: string) =>
    `<td width="33%" valign="top" style="padding:0 4px"><div style="background:${fondo};border-radius:8px;padding:12px 14px"><div style="font-size:26px;font-weight:bold;line-height:1.1;color:${tinta}">${n}</div><div style="font-size:12px;color:#334155">${t}</div></div></td>`;
  const resumenK = k
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${F}"><tr>${tile(k.tabla.totalLeads, k.tabla.totalLeads === 1 ? "solicitud" : "solicitudes", "#f1f5f9", TINTA)}${tile(convertidos, convertidos === 1 ? "convertida" : "convertidas", "#f1f5f9", "#1d4ed8")}${tile(bajas, bajas === 1 ? "baja" : "bajas", bajas ? "#fdf0d5" : "#f1f5f9", bajas ? "#92400e" : TINTA)}</tr></table>
<p style="margin:12px 0 16px;font-size:13px;color:#334155">${escapar(oportunidades)}</p>
<div style="border:1px solid #e2e8f0;border-radius:8px;padding:16px 18px">${subtitulo(`POR QUÉ TIENE ${k.puntaje}`)}${porQue
        .map((p) => `<div style="padding:3px 0;font-size:13px"><b style="color:${p.puntos >= 0 ? VERDE : ROJO}">${conSigno(p.puntos).replace("-", "−")}</b> ${escapar(p.texto)}</div>`)
        .join("")}</div>`
    : `<p style="margin:0;font-size:13px;color:#64748b">No se pudo leer su historial en Oracle.</p>`;
  const derecha = resumenK;
  const motivo = (t: string) =>
    a.enlaces?.crm
      ? `<a href="${escapar(a.enlaces.crm)}" target="_blank" style="display:inline-block;margin:0 8px 8px 0;padding:6px 14px;border-radius:16px;background:#ffffff;border:1px solid #cbd5e1;color:${TINTA};font-size:13px;text-decoration:none">${escapar(t)}</a>`
      : `<span style="display:inline-block;margin:0 8px 8px 0;padding:6px 14px;border-radius:16px;background:#ffffff;border:1px solid #cbd5e1;color:${TINTA};font-size:13px">${escapar(t)}</span>`;
  const motivos = `<div style="padding:0 28px 20px"><div style="background:#f1f5f9;border-radius:10px;padding:18px 20px 10px"><p style="margin:0 0 12px;font-size:14px;color:${TINTA}">Si esta vez no avanza, marca en el CRM su motivo de baja.</p>${MOTIVOS_BAJA.map(motivo).join("")}</div></div>`;
  const mitad = Math.ceil(ficha.length / 2);
  const columnaFicha = (xs: [string, string][]) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${F};font-size:12px">${xs
      .map(
        ([e, v]) =>
          `<tr><td valign="top" style="padding:5px 12px 5px 0;color:#64748b;width:42%">${escapar(e)}</td><td valign="top" style="padding:5px 0;color:${TINTA}">${v.split("\n").map(escapar).join("<br>")}</td></tr>`,
      )
      .join("")}</table>`;
  const fichaHtml = ficha.length
    ? `<div style="padding:4px 28px 22px;border-top:1px solid #e5e7eb"><div style="height:18px;line-height:18px;font-size:0">&nbsp;</div>${subtitulo("FICHA COMPLETA · LO QUE ENVIÓ EL CLIENTE")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td valign="top" width="50%" style="padding:0 16px 0 0">${columnaFicha(ficha.slice(0, mitad))}</td><td valign="top" width="50%" style="padding:0 0 0 16px">${columnaFicha(ficha.slice(mitad))}</td></tr></table></div>`
    : "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:0;background:#eef0f3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f3"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="860" cellpadding="0" cellspacing="0" style="max-width:860px;background:#ffffff;${F}"><tr><td>
${cabecera}
<div style="padding:14px 28px 8px;border-bottom:1px solid #e5e7eb">${fichas}${avisoSinChat ? `<div style="margin:4px 0 8px;padding:10px 14px;border-radius:8px;background:#fef3c7;border:1px solid #fcd34d;color:#78350f;font-size:13px">⚠ ${escapar(avisoSinChat)}</div>` : ""}</div>
${tresLineasHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td valign="top" width="44%" style="padding:24px 16px 24px 28px">${izquierda}</td>
<td valign="top" width="56%" style="padding:24px 28px 24px 16px">${derecha}</td>
</tr></table>
${motivos}
${fichaHtml}
<div style="padding:14px 28px 18px;border-top:1px solid #f1f5f9;font-size:11px;color:#64748b">Aviso automático · Eloqua → Oracle &nbsp;&nbsp; Lead ${escapar(a.leadNumber)} · ${c?.dadoDeBaja ? "reactivado" : a.accion === "CREADO" ? "nuevo" : "actualizado"}${conversacion ? ` &nbsp;&nbsp; Infobip ${amarillo(conversacion)}` : ""}</div>
</td></tr></table></td></tr></table></body></html>`;
  return { asunto, texto, html };
}
