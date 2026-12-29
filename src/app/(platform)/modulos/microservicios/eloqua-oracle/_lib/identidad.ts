/**
 * Pasos de identidad (Validar DNI / Validar RUC) ejecutados desde la plataforma sobre una solicitud
 * de la cola (server-only). La lógica de cada paso vive en `src/lib/identidad/pasos.ts`; acá solo se
 * toma la solicitud, se registran los eventos y se deja en el estado que corresponde:
 *
 *   pasa      → PENDIENTE en ES_CORRECCION: el worker la retoma desde ahí con `payload._identidad`.
 *   no pasa   → EN_ESPERA en NOTIFICAR_DNI / NOTIFICAR_RUC (la notificación al cliente es del worker).
 *   error     → ERROR en el paso que falló (Storage, Oracle o la fuente externa no respondieron).
 */
import { campoPayload, contactoPrevio, normalizarDni, type Ambiente, type Solicitud } from "@/lib/eloqua-oracle";
import { TELEFONO_PRUEBA } from "@/lib/identidad/contacto";
import { conObservador, ejecutarIdentidad, validarEntrada, type LeadIdentidad, type QuePrueba, type ResultadoIdentidad } from "@/lib/identidad/pasos";
import { demoDetalles } from "./demo";
import { avisarCorreccion, cerrarCorreccion } from "./correccion";
import * as repo from "./repo";

export type PasoInicio = "VALIDAR_CORREO" | "VALIDAR_TELEFONO" | "VALIDAR_DNI" | "VALIDAR_RUC";

/**
 * Desde dónde se ejecuta → qué corre. Desde Validar teléfono o Validar correo, todo lo que sigue
 * (contacto + DNI + RUC); desde Validar correo se reutiliza el telefono_valido que ya tenía.
 */
const QUE_DESDE: Record<PasoInicio, QuePrueba> = { VALIDAR_CORREO: "TODO", VALIDAR_TELEFONO: "TODO", VALIDAR_DNI: "AMBOS", VALIDAR_RUC: "RUC" };

/** Paso que sigue a una prueba unitaria de correo o teléfono. */
const SIGUIENTE_MARCA: Partial<Record<string, string>> = { VALIDAR_CORREO: "VALIDAR_TELEFONO", VALIDAR_TELEFONO: "CONTACTO_VALIDO" };

/** En Test y Demo el WhatsApp de prueba va siempre al número de prueba, nunca al del lead. */
export const telefonoPruebaDe = (ambiente: Ambiente) => (ambiente === "prod" ? undefined : TELEFONO_PRUEBA);

/** Datos de identidad del payload de Eloqua. Las llaves de RUC y empresa siguen "por confirmar" en el contrato. */
export function leadDePayload(payload: Record<string, unknown>, dni: string): LeadIdentidad {
  return {
    dni: campoPayload(payload, "dni") || dni,
    nombre: [campoPayload(payload, "FirstName"), campoPayload(payload, "LastName")].filter(Boolean).join(" "),
    ruc: campoPayload(payload, "CTRRUC_c", "ruc", "RUC"),
    empresa: campoPayload(payload, "empresa", "razon_social", "CTRCompania_c"),
    correo: campoPayload(payload, "EmailAddress"),
    celular: campoPayload(payload, "MobileNumber"),
    programa: campoPayload(payload, "CTRSalesPrograma_c"),
  };
}

/** Lo que el worker necesita para seguir: datos oficiales y las marcas que van a Oracle (CAMPOS_CALCULADOS). */
function identidadValidada(r: ResultadoIdentidad, previa: unknown) {
  const base = (previa && typeof previa === "object" ? previa : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...base, fecha_validacion: new Date().toISOString() };
  if (r.dni && (r.dni.estado === "VALIDADO" || r.dni.estado === "CORREGIDO")) {
    Object.assign(out, {
      dni: r.dni.dni,
      dni_corregido: r.dni.estado === "CORREGIDO",
      apellido_paterno: r.dni.partido.apellidoPaterno,
      apellido_materno: r.dni.partido.apellidoMaterno,
      nombres: r.dni.partido.nombres,
      nombre_oficial: r.dni.nombreOficial,
      fuente_dni: r.dni.fuente,
      ...(r.dni.umbral != null ? { umbral_aceptacion: r.dni.umbral } : {}),
      dni_validado: true,
      nombre_validado: true,
    });
  } else if (r.dni?.estado === "EXTRANJERO") {
    Object.assign(out, { extranjero: true, dni_validado: false, nombre_validado: false });
  }
  if (r.ruc?.estado === "VALIDADO") {
    Object.assign(out, { ruc: r.ruc.ruc, razon_social: r.ruc.razonSocial, ruc_validado: true });
  } else if (r.ruc?.estado === "SIN_RUC" || r.ruc?.estado === "OMITIDO") {
    // Sin RUC o uno que no empieza con 20: sigue, pero no se usa para la cuenta.
    out.ruc_validado = false;
  }
  return out;
}

export type OpcionesCierre = {
  /** false = el cliente está en la página de corrección: si vuelve a fallar ve el motivo ahí, sin otro correo. */
  avisarCliente?: boolean;
};

/** Guarda el resultado en la solicitud ya tomada (EN_PROCESO). */
async function cerrar(ambiente: Exclude<Ambiente, "demo">, s: Solicitud, r: ResultadoIdentidad, usuario: string, opciones: OpcionesCierre = {}) {
  // El aviso «pendiente» de NOTIFICAR_* lo reemplaza el envío real (avisarCorreccion).
  const eventos = r.final === "EN_ESPERA" ? r.eventos.filter((e) => !(e.paso.startsWith("NOTIFICAR_") && e.resultado === "OMITIDO")) : r.eventos;
  await repo.registrarEventos(
    ambiente,
    s.id,
    eventos.map((e) => ({ ...e, detalle: { ...e.detalle, ejecutado_desde: "plataforma", por: usuario } })),
  );
  if (r.contacto) {
    // null = ese paso no corrió ahora: no se pisa lo que ya tenía.
    const c = r.contacto;
    await repo.actualizarSolicitud(ambiente, s.id, {
      ...(c.correoValido !== null ? { correo_valido: c.correoValido } : {}),
      ...(c.telefonoValido !== null ? { telefono_valido: c.telefonoValido, ...(c.telefonoPruebaId ? { telefono_prueba_id: c.telefonoPruebaId } : {}) } : {}),
    });
  }
  if (r.final === "MARCA") {
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "PENDIENTE",
      paso_actual: SIGUIENTE_MARCA[r.pasoFinal] ?? r.pasoFinal,
      error_paso: null,
      error_tipo: null,
      error_motivo: null,
      error_detalle: null,
    });
  } else if (r.final === "SIN_CONTACTO") {
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "SIN_CONTACTO",
      paso_actual: r.pasoFinal,
      error_paso: null,
      error_tipo: null,
      error_motivo: r.motivo,
      error_detalle: null,
    });
  } else if (r.final === "PASA") {
    // ¿Es corrección? sí = el cliente corrigió por el enlace: se cierra su seguimiento.
    const cierre = await cerrarCorreccion(ambiente, s);
    await repo.registrarEventos(ambiente, s.id, [cierre.evento]);
    s = { ...s, payload: cierre.payload };
    const _identidad = identidadValidada(r, s.payload?._identidad);
    const dni = typeof _identidad.dni === "string" ? _identidad.dni : s.dni;
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "PENDIENTE",
      paso_actual: r.pasoFinal,
      error_paso: null,
      error_tipo: null,
      error_motivo: null,
      error_detalle: null,
      dni: normalizarDni(dni),
      payload: { ...s.payload, _identidad },
    });
  } else if (r.final === "EN_ESPERA") {
    const correoValido = r.contacto?.correoValido ?? s.correo_valido;
    const aviso = await avisarCorreccion(ambiente, { ...s, correo_valido: correoValido }, r, opciones.avisarCliente ?? true);
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "EN_ESPERA",
      paso_actual: r.pasoFinal,
      error_paso: null,
      error_tipo: null,
      error_motivo: `${r.motivo} · ${aviso.resumen}`,
      error_detalle: null,
      payload: aviso.payload,
      seguimiento: aviso.codigo,
    });
  } else {
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "ERROR",
      paso_actual: r.pasoFinal,
      error_paso: r.pasoFinal,
      error_tipo: "TEMPORAL",
      error_motivo: r.motivo,
      error_detalle: null,
    });
  }
}

export function resumen(r: ResultadoIdentidad): string {
  if (r.final === "PASA") return "La identidad pasó: la solicitud queda PENDIENTE en «¿Es corrección?» para que el worker continúe";
  if (r.final === "SIN_CONTACTO") return "Ni el correo ni el teléfono son válidos: sale de la cola (Ningún campo válido)";
  if (r.final === "MARCA") {
    const c = r.contacto;
    return c?.correoValido !== null && c?.correoValido !== undefined ? `correo_valido = ${c.correoValido}` : `telefono_valido = ${c?.telefonoValido}`;
  }
  if (r.final === "EN_ESPERA") return `No pasó (${r.motivo}): queda EN ESPERA del cliente`;
  return `Falló ${r.pasoFinal}: ${r.motivo}`;
}

/** Mueve una solicitud atorada a Validar correo, Validar DNI o Validar RUC y ejecuta desde ahí. */
export async function ejecutarDesdePaso(ambiente: Ambiente, id: number, paso: PasoInicio, usuario: string, cierre: OpcionesCierre = {}): Promise<ResultadoIdentidad> {
  const que = QUE_DESDE[paso];
  const opciones: { telefonoPrueba?: string; telefonoPrevio?: boolean; correoPrevio?: boolean; umbralDni?: number | null } = {
    telefonoPrueba: telefonoPruebaDe(ambiente),
    umbralDni: await repo.leerUmbralDni(ambiente),
  };
  if (ambiente === "demo") {
    const d = demoDetalles().find((x) => x.solicitud.id === id);
    if (!d) throw new Error("Solicitud no encontrada");
    return ejecutarIdentidad(leadDePayload(d.solicitud.payload, d.solicitud.dni), que, opciones);
  }
  const s = await repo.tomarSolicitud(ambiente, id, paso);
  if (!s) throw new Error("La solicitud no se puede mover: está en proceso, ya terminó OK o no existe.");
  let r: ResultadoIdentidad;
  try {
    const lead = leadDePayload(s.payload, s.dni);
    // Desde Validar RUC el DNI ya pasó antes: se usa el validado si lo hay.
    const previa = s.payload?._identidad as { nombre_oficial?: string } | undefined;
    if (paso === "VALIDAR_RUC" && previa?.nombre_oficial) lead.nombre = previa.nombre_oficial;
    // Desde Validar teléfono (que va después del correo) se reutiliza el resultado del correo.
    if (paso === "VALIDAR_TELEFONO" && typeof s.correo_valido === "boolean") opciones.correoPrevio = s.correo_valido;
    r = await ejecutarIdentidad(lead, que, opciones);
  } catch (e) {
    const motivo = e instanceof Error ? e.message : String(e);
    await repo.actualizarSolicitud(ambiente, s.id, { estado: "ERROR", paso_actual: paso, error_paso: paso, error_tipo: "TEMPORAL", error_motivo: motivo });
    throw e;
  }
  await cerrar(ambiente, s, r, usuario, cierre);
  return r;
}

/**
 * Validar y pasos de identidad de una solicitud ya tomada, dejándola en el estado que corresponde.
 * Si pasa queda PENDIENTE con `payload._identidad` y devuelve true: sigue la etapa de lead.
 */
export async function etapaIdentidad(ambiente: Exclude<Ambiente, "demo">, solicitud: Solicitud): Promise<boolean> {
  let s = solicitud;
  const entrada = await validarEntrada(s.payload);
  await repo.registrarEventos(ambiente, s.id, entrada.eventos);
  const e = entrada.salida;
  if (!e.ok) {
    const inactivo = e.tipo === "INACTIVO";
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: inactivo ? "CODIGO_INACTIVO" : "ERROR",
      paso_actual: inactivo ? "CODIGO_CRM_INACTIVO" : "VALIDAR",
      error_paso: inactivo ? "CODIGO_CRM_INACTIVO" : "VALIDAR",
      error_tipo: e.tipo === "ERROR" ? "TEMPORAL" : "VALIDACION",
      error_motivo: e.motivo,
    });
    return false;
  }
  if (e.inactivos.length) {
    const motivo = `Código CRM inactivo: ${e.inactivos.map((x) => `${x.codigo} (${x.motivo})`).join(", ")}`;
    await repo.clonarCodigosInactivos(ambiente, s, e.programas, e.inactivos.map((x) => x.codigo), motivo, [
      { ...entrada.eventos[0], detalle: { ...entrada.eventos[0].detalle, clon_de: s.id } },
      { paso: "CODIGO_CRM_INACTIVO", resultado: "OK", duracion_ms: 0, detalle: { inactivos: e.inactivos, motivo, clonada_de: s.id } },
    ]);
    // Lo mismo que acaba de escribir clonarCodigosInactivos: `cerrar` guarda este payload.
    s = { ...s, payload: { ...s.payload, CTRSalesPrograma_c: e.programas.join("::"), _programas_recibidos: s.payload?.CTRSalesPrograma_c ?? null } };
  }
  const umbralDni = await repo.leerUmbralDni(ambiente);
  const r = await conObservador(
    { inicio: (paso) => void repo.actualizarSolicitud(ambiente, s.id, { paso_actual: paso }).catch(() => undefined), fin: () => undefined },
    () => ejecutarIdentidad(leadDePayload(s.payload, s.dni), "TODO", { telefonoPrueba: telefonoPruebaDe(ambiente), umbralDni, ...contactoPrevio(s) }),
  );
  await cerrar(ambiente, s, r, "cola");
  return r.final === "PASA";
}

export interface LeadPrueba extends LeadIdentidad {
  nombres: string;
  apellidos: string;
  correo: string;
  celular: string;
  programa: string;
}

/**
 * Crea una solicitud de prueba con los datos del formulario y le ejecuta los pasos. Solo en Test:
 * en Prod ensuciaría la cola real. Los pasos previos (validar, correo, teléfono) quedan registrados
 * como no aplicados para que el lienzo muestre desde dónde arrancó.
 */
export async function crearYEjecutar(ambiente: Ambiente, lead: LeadPrueba, que: QuePrueba, usuario: string): Promise<{ id: number; r: ResultadoIdentidad }> {
  if (ambiente !== "test") throw new Error("Las solicitudes de prueba solo se crean en el ambiente Test.");
  const dni = normalizarDni(lead.dni);
  const payload: Record<string, unknown> = {
    dni: lead.dni,
    FirstName: lead.nombres,
    LastName: lead.apellidos,
    ...(lead.correo ? { EmailAddress: lead.correo } : {}),
    MobileNumber: lead.celular || TELEFONO_PRUEBA,
    CTRSalesPrograma_c: lead.programa,
    ...(lead.ruc ? { ruc: lead.ruc } : {}),
    ...(lead.empresa ? { empresa: lead.empresa } : {}),
    _prueba: { creada_por: usuario, desde: "plataforma" },
  };
  const contacto = ["CORREO", "TELEFONO", "CONTACTO", "TODO"].includes(que);
  const inicio: PasoInicio = que === "TELEFONO" ? "VALIDAR_TELEFONO" : contacto ? "VALIDAR_CORREO" : que === "RUC" ? "VALIDAR_RUC" : "VALIDAR_DNI";
  const s = await repo.crearSolicitudPrueba(ambiente, dni, payload, inicio);
  // VALIDAR corre de verdad; los pasos de contacto también si se pidieron, si no quedan como no ejecutados.
  const entrada = await validarEntrada(payload);
  const previos = (contacto ? [] : (["VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO"] as const)).map((paso) => ({
    paso,
    resultado: "OMITIDO" as const,
    duracion_ms: 0,
    detalle: { motivo: "Solicitud de prueba creada desde la plataforma: este paso no se ejecutó" },
  }));
  const e = entrada.salida;
  if (!e.ok) {
    await repo.registrarEventos(ambiente, s.id, entrada.eventos);
    const inactivo = e.tipo === "INACTIVO";
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: inactivo ? "CODIGO_INACTIVO" : "ERROR",
      paso_actual: inactivo ? "CODIGO_CRM_INACTIVO" : "VALIDAR",
      error_paso: inactivo ? "CODIGO_CRM_INACTIVO" : "VALIDAR",
      error_tipo: e.tipo === "ERROR" ? "TEMPORAL" : "VALIDACION",
      error_motivo: e.motivo,
    });
    throw new Error(inactivo ? `${e.motivo}. La solicitud #${s.id} quedó en «Código CRM inactivo».` : e.motivo);
  }
  await repo.registrarEventos(ambiente, s.id, [...entrada.eventos, ...previos]);
  if (e.inactivos.length) {
    const motivo = `Código CRM inactivo: ${e.inactivos.map((x) => `${x.codigo} (${x.motivo})`).join(", ")}`;
    await repo.clonarCodigosInactivos(ambiente, s, e.programas, e.inactivos.map((x) => x.codigo), motivo, [
      { ...entrada.eventos[0], detalle: { ...entrada.eventos[0].detalle, clon_de: s.id } },
      { paso: "CODIGO_CRM_INACTIVO", resultado: "OK", duracion_ms: 0, detalle: { inactivos: e.inactivos, motivo, clonada_de: s.id } },
    ]);
  }
  let r: ResultadoIdentidad;
  try {
    r = await ejecutarIdentidad({ ...lead, celular: lead.celular || TELEFONO_PRUEBA }, que, {
      telefonoPrueba: TELEFONO_PRUEBA,
      umbralDni: await repo.leerUmbralDni(ambiente),
    });
  } catch (e) {
    await repo.actualizarSolicitud(ambiente, s.id, {
      estado: "ERROR",
      error_paso: inicio,
      error_tipo: "TEMPORAL",
      error_motivo: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
  await cerrar(ambiente, s, r, usuario);
  return { id: s.id, r };
}
