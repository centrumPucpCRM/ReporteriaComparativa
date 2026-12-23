/**
 * Flujo real después de la identidad (server-only), por programa activo:
 *
 *   BUSCAR_CONTACTO → no existe: CREAR_CONTACTO ─────────────────────────────┐
 *                   → existe: (2+ con el DNI: UNIFICAR_CONTACTOS) → ACTUALIZAR_CONTACTO → EXISTE_LEAD
 *     sí → ACTUALIZAR_LEAD ──────────────────────────────┐ (LeadNumber y RDV salen del lead)
 *     no → OBTENER_RDV → CREAR_LEAD ─────────────────────┤ (RDV de la regla de ventas)
 *                                                        └→ InfobipExt /sales/active → NOTIFICAR_CORREO (aviso al asesor)
 *
 * Escribe de verdad en Oracle y le escribe por WhatsApp al contacto, así que solo corre con un contacto
 * que tenga el celular de prueba y no cambia ese celular. Si el DNI no existe, crea el contacto con ese
 * celular (el candado del procesador ya exige que la solicitud lo traiga). Unifica duplicados solo si
 * todos son de prueba (tienen ese celular o ninguno). Tras CREAR_LEAD van
 * CREAR_ACTIVIDAD y PRIORIDAD: si fallan queda el ERROR en su evento y el flujo sigue.
 */
import { buscarContacto, type EventoPaso } from "@/lib/identidad/pasos";
import { actualizarContacto, crearContacto, datosContactoDeSolicitud, type DatosContacto } from "@/lib/eloqua-oracle-contacto";
import { unificarContactos, type RegistroDuplicado } from "@/lib/eloqua-oracle-unificar";
import { actualizarLead, crearLead, existeLead } from "@/lib/eloqua-oracle-lead";
import { ventaActiva } from "@/lib/infobip-ext-venta-activa";
import { campoPayload, formularioDePayload } from "@/lib/eloqua-oracle";
import { correoAsesor, enlaceConversacionInfobip, enlaceLeadCrm, motivoSinChat, origenDe } from "@/lib/eloqua-oracle-aviso-asesor";
import { calcularContactabilidad } from "@/lib/contactabilidad";
import { enviarCorreoSmtp } from "@/lib/correo-smtp";
import { contactoDetalle, historialContactabilidad, programasPorCodigo, recursoPorPartyNumber } from "@/lib/oracle-crm";
import { completarAsignacion, obtenerRdv, registrarAuditoria } from "@/lib/regla-ventas";
import { TELEFONO_PRUEBA, confirmarVinculo } from "./infobip";
import { normalizarTelefono } from "@/lib/identidad/contacto";

export interface EntradaFlujoReal {
  /**
   * Prod: el aviso al asesor le llega al asesor. Cualquier otro (Test, emulación): siempre al correo de prueba
   * (`CORREO_AVISO_PRUEBA`), para que las pruebas no le lleguen a asesores reales.
   */
  ambiente?: "prod" | "test";
  dni: string;
  /** Código(s) CRM separados por "::". */
  programa: string;
  correo: string;
  /** Resultado real de Validar correo; null = no se probó (no se escribe). */
  correoValido: boolean | null;
  /** Resultado real de Validar teléfono (para el aviso al asesor); null = no se probó. */
  telefonoValido?: boolean | null;
  /** Cuerpo de Eloqua para el lead; sin esto, el de prueba. */
  payload?: Record<string, unknown>;
  /** Programas que ya terminaron en un intento anterior: un reintento no los repite. */
  omitirProgramas?: string[];
  /** CTRTipoDeAccion_c de Eloqua; sin esto, TR_MARKETING. */
  tipoAccion?: string;
  /** CTREloquaRDV_c de Eloqua: asesor del link personalizado. */
  rdvLink?: string;
  /** Lo que dejó la identidad; sin esto, DNI y nombre no se tocan. */
  identidad?: { dni: string; nombres: string; apellidoPaterno: string; apellidoMaterno: string } | null;
}

export interface ObservadorFlujo {
  inicio: (paso: EventoPaso["paso"]) => void;
  fin: (evento: EventoPaso) => void;
  /** Antes de empezar cada programa. */
  programa?: (codigoCrm: string) => Promise<void>;
  /** Resultado de Unificar duplicados, para la vista Duplicados. */
  duplicado?: (registro: RegistroDuplicado) => Promise<void> | void;
}

export interface ResultadoFlujoReal {
  eventos: EventoPaso[];
  ok: boolean;
  pasoFinal: EventoPaso["paso"];
  motivo: string | null;
  /** LeadNumber y conversación de cada programa que llegó al final. */
  leads: { codigoCrm: string; leadId: string; leadNumber: string; rdvPartyNumber: string; accion: "CREADO" | "ACTUALIZADO"; conversationId: string | null; infobipError?: string | null }[];
}

/** Datos del cuerpo de Eloqua que la prueba manda al lead: los UTM y la fuente los pone Eloqua. */
const PAYLOAD_PRUEBA = { CTREloquaTipoDeFormulario_c: "MASINFO", CTRObservacion_c: "Prueba desde la plataforma (flujo Eloqua → Oracle)" };

export async function ejecutarFlujoReal(e: EntradaFlujoReal, o: ObservadorFlujo): Promise<ResultadoFlujoReal> {
  const eventos: EventoPaso[] = [];
  const leads: ResultadoFlujoReal["leads"] = [];
  const emitir = (ev: EventoPaso) => {
    eventos.push(ev);
    o.fin(ev);
  };
  const detener = (pasoFinal: EventoPaso["paso"], motivo: string): ResultadoFlujoReal => ({ eventos, ok: false, pasoFinal, motivo, leads });

  const dni = e.identidad?.dni || e.dni;
  o.inicio("BUSCAR_CONTACTO");
  const b = await buscarContacto(dni);
  emitir(b.evento);
  if (b.salida.estado === "ERROR") return detener("BUSCAR_CONTACTO", b.salida.motivo);

  // Prod: sin candados, el celular y el WhatsApp son los del cliente. Test: siempre tu celular y solo tu contacto
  // (Oracle es uno solo; así nunca se le escribe ni se le cambia el teléfono a un cliente real).
  const enProd = e.ambiente === "prod";
  const celularCliente = normalizarTelefono(campoPayload(e.payload ?? {}, "MobileNumber")).numero ?? "";

  // Lo que trae la solicitud para el contacto: identidad validada (todo el nombre en Nombres y un espacio en el
  // apellido), campos del formulario, RUC validado. En Test el celular es siempre el de prueba.
  const desdeSolicitud: DatosContacto = {
    ...datosContactoDeSolicitud(e.payload ?? {}, dni, e.correoValido, true),
    dni,
    correo: e.correo,
    correoValido: e.correoValido,
    celular: enProd ? celularCliente : TELEFONO_PRUEBA,
    telefonoValido: enProd ? (e.telefonoValido ?? null) : true,
  };

  let partyNumber: string;
  let unificado = false;
  let creado: DatosContacto | null = null;
  if (b.salida.estado === "NO_EXISTE") {
    const nuevo = desdeSolicitud;
    if (!nuevo.nombres.trim() && !nuevo.apellidoPaterno.trim()) {
      emitir({ paso: "CREAR_CONTACTO", resultado: "ERROR", duracion_ms: 0, detalle: { error: "No hay nombre para crear el contacto", error_tipo: "VALIDACION" } });
      return detener("CREAR_CONTACTO", "No hay nombre para crear el contacto: ni la identidad ni Eloqua lo trajeron");
    }
    o.inicio("CREAR_CONTACTO");
    const c = await crearContacto(nuevo);
    if (!c.salida.ok) {
      emitir(c.evento);
      return detener("CREAR_CONTACTO", c.salida.motivo);
    }
    // crearContacto ya apagó la bandera del trigger viejo si Oracle la dejó activa (detalle.control_eloqua).
    emitir(c.evento);
    emitir({ paso: "ACTUALIZAR_CONTACTO", resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: "El contacto no existía: se creó con estos datos" } });
    partyNumber = c.salida.partyNumber;
    creado = nuevo;
  } else if (b.salida.estado === "DUPLICADOS") {
    // Candado de Test: unificar mueve leads y elimina contactos. Solo si todos son tuyos (tu celular o ninguno).
    const detalles = enProd ? [] : await Promise.all(b.salida.contactos.map((c) => contactoDetalle(c.partyNumber)));
    const ajeno = detalles.find((d) => d.celular && d.celular !== TELEFONO_PRUEBA);
    if (!enProd && (ajeno || !detalles.some((d) => d.celular === TELEFONO_PRUEBA))) {
      return detener("BUSCAR_CONTACTO", `Candado: ${ajeno ? `el contacto ${ajeno.partyNumber} tiene otro celular` : "ninguno de los duplicados tiene tu celular"} (${TELEFONO_PRUEBA}): el flujo real solo unifica tus contactos`);
    }
    o.inicio("UNIFICAR_CONTACTOS");
    const u = await unificarContactos(dni, b.salida.contactos);
    emitir(u.evento);
    if (u.registro) await o.duplicado?.(u.registro);
    if (!u.salida.ok) return detener("UNIFICAR_CONTACTOS", u.salida.motivo);
    partyNumber = u.salida.elegido.partyNumber;
    unificado = true;
  } else {
    emitir({ paso: "UNIFICAR_CONTACTOS", resultado: "OMITIDO", duracion_ms: 0, detalle: { motivo: "Un solo contacto con ese DNI" } });
    partyNumber = b.salida.contacto.partyNumber;
  }

  const contacto = await contactoDetalle(partyNumber);
  // Tras unificar, el que se queda puede ser el duplicado sin celular: Actualizar contacto le pone el tuyo.
  if (!enProd && !creado && contacto.celular !== TELEFONO_PRUEBA && !(unificado && !contacto.celular)) {
    return detener("BUSCAR_CONTACTO", `El contacto ${partyNumber} no tiene tu celular (${TELEFONO_PRUEBA}) en Oracle: el flujo real solo corre con tu contacto`);
  }

  // El celular no cambia, para no perder el acceso a la prueba ni escribirle a otro número.
  // Sin identidad validada el nombre no se escribe (solo se usa para el lead): si no vino, el de Oracle.
  const datos: DatosContacto = creado ?? {
    ...desdeSolicitud,
    nombres: desdeSolicitud.nombres || contacto.nombres,
    apellidoPaterno: desdeSolicitud.identidadValidada ? desdeSolicitud.apellidoPaterno : desdeSolicitud.apellidoPaterno || contacto.apellidoPaterno,
    apellidoMaterno: desdeSolicitud.identidadValidada ? desdeSolicitud.apellidoMaterno : desdeSolicitud.apellidoMaterno || contacto.apellidoMaterno,
  };
  if (!creado) {
    o.inicio("ACTUALIZAR_CONTACTO");
    const a = await actualizarContacto(partyNumber, datos);
    emitir(a.evento);
    if (!a.salida.ok) return detener("ACTUALIZAR_CONTACTO", a.salida.motivo);
  }

  const codigos = [...new Set(e.programa.split("::").map((c) => c.trim()).filter(Boolean))];
  const catalogo = await programasPorCodigo(codigos);
  const activos = codigos.filter((c) => catalogo.get(c)?.estado === "Activo");
  if (!activos.length) return detener("EXISTE_LEAD", `Ningún programa activo en: ${codigos.join(", ")}`);

  const payloadLead = e.payload ?? PAYLOAD_PRUEBA;
  for (const codigoCrm of activos.filter((c) => !e.omitirProgramas?.includes(c))) {
    await o.programa?.(codigoCrm);
    o.inicio("EXISTE_LEAD");
    const existe = await existeLead(contacto.partyId, codigoCrm);
    emitir(existe.evento);
    if ("error" in existe.salida) return detener("EXISTE_LEAD", existe.salida.error);

    let lead: { leadId: string; leadNumber: string; ownerId: string; rdvPartyNumber: string; accion: "CREADO" | "ACTUALIZADO"; via?: string; correoRegla?: string; dadoDeBaja?: boolean; convertido?: boolean };
    if (existe.salida.existe) {
      const l = existe.salida.lead;
      o.inicio("ACTUALIZAR_LEAD");
      const u = await actualizarLead(l, payloadLead);
      emitir(u.evento);
      if (!u.ok) return detener("ACTUALIZAR_LEAD", "Oracle rechazó la actualización del lead");
      lead = { leadId: l.leadId, leadNumber: l.leadNumber, ownerId: l.ownerId, rdvPartyNumber: l.ownerPartyNumber, accion: "ACTUALIZADO", dadoDeBaja: l.estado === "RETIRED", convertido: l.estado === "CONVERTED" };
    } else {
      o.inicio("OBTENER_RDV");
      const rdv = await obtenerRdv(codigoCrm, contacto.partyNumber, { tipoAccion: e.tipoAccion, rdvLink: e.rdvLink });
      emitir(rdv.evento);
      rdv.pasos.forEach(emitir);
      const auditar = { codigoCrm, contactoPartyNumber: contacto.partyNumber };
      if (!rdv.salida.ok) {
        await registrarAuditoria(rdv, { ...auditar, resultado: "SIN_ASESORA" });
        return detener("OBTENER_RDV", rdv.salida.motivo);
      }
      o.inicio("CREAR_LEAD");
      const c = await crearLead({
        contactoPartyId: contacto.partyId,
        nombreCliente: `${datos.nombres} ${datos.apellidoPaterno}`.trim(),
        nombrePrograma: catalogo.get(codigoCrm)?.nombre ?? codigoCrm,
        codigoCrm,
        ownerId: rdv.salida.ownerId,
        payload: payloadLead,
      });
      if (!c.salida.ok) {
        emitir(c.evento);
        await registrarAuditoria(rdv, { ...auditar, resultado: "LEAD_NO_CREADO", motivo: c.salida.motivo });
        return detener("CREAR_LEAD", c.salida.motivo);
      }
      const creado = c.evento;
      await completarAsignacion(rdv, { ...auditar, leadId: c.salida.leadId, leadNumber: c.salida.leadNumber }, {
        trasAsignar: (asignacion) => {
          creado.detalle.asignacion = asignacion;
          emitir(creado);
        },
        inicio: o.inicio,
        fin: emitir,
      });
      lead = { leadId: c.salida.leadId, leadNumber: c.salida.leadNumber, ownerId: rdv.salida.ownerId, rdvPartyNumber: rdv.salida.rdvPartyNumber, accion: "CREADO", via: rdv.salida.via, correoRegla: rdv.salida.asignacion.email };
    }

    o.inicio("INFOBIP_LLAMADA");
    const r = await confirmarVinculo(
      await ventaActiva({
        dni,
        contactoPartyId: contacto.partyId,
        contactoPartyNumber: contacto.partyNumber,
        telefono: enProd ? celularCliente : TELEFONO_PRUEBA,
        rdvPartyId: lead.ownerId,
        rdvPartyNumber: lead.rdvPartyNumber,
        codigoCrm,
        leadNumber: lead.leadNumber,
      }),
      lead.leadId,
      lead.leadNumber,
    );
    r.eventos.forEach(emitir);
    // Si InfobipExt falla, el flujo sigue (el lead ya existe): su paso queda en ERROR en el lienzo y el correo al
    // asesor sale sin chat, con el motivo en sus palabras.
    const sinConversacion = r.ok ? null : motivoSinChat(r.pasoError, r.errorTipo);
    leads.push({ codigoCrm, leadId: lead.leadId, leadNumber: lead.leadNumber, rdvPartyNumber: lead.rdvPartyNumber, accion: lead.accion, conversationId: r.conversationId, infobipError: r.ok ? null : (r.motivo ?? "InfobipExt falló") });

    // Aviso al asesor que atiende este lead. Nunca detiene el flujo: el lead ya existe.
    o.inicio("NOTIFICAR_CORREO");
    emitir(
      await avisarAsesor({
        ambiente: e.ambiente,
        lead,
        programa: { codigo: codigoCrm, nombre: catalogo.get(codigoCrm)?.nombre ?? codigoCrm },
        cliente: {
          nombre: [datos.nombres, datos.apellidoPaterno, datos.apellidoMaterno].join(" ").replace(/\s+/g, " ").trim(),
          dni,
          correo: e.correo,
          celular: campoPayload(payloadLead, "MobileNumber") || datos.celular,
          empresa: campoPayload(payloadLead, "empresa", "razon_social", "CTRCompania_c"),
          ruc: campoPayload(payloadLead, "CTRRUC_c", "ruc", "RUC"),
          tipoDocumento: campoPayload(payloadLead, "PersonDEO_CTRTipodedocumento_c") || "DNI",
        },
        payload: payloadLead,
        contactoPartyId: contacto.partyId,
        contacto: { telefonoValido: e.telefonoValido ?? null, correoValido: e.correoValido, identidadValidada: !!e.identidad, conversacionInfobip: r.conversationId, sinConversacion, dadoDeBaja: lead.dadoDeBaja, convertido: lead.convertido },
      }),
    );
  }

  const resumen = leads.map((l) => `lead ${l.leadNumber} ${l.accion.toLowerCase()} · ${l.infobipError ? `sin conversación (${l.infobipError})` : `conversación ${l.conversationId ?? "—"}`}`).join(" · ");
  return { eventos, ok: true, pasoFinal: "INFOBIP_ETIQUETAS", motivo: resumen, leads };
}

/** Fuera de Prod, el aviso al asesor va siempre aquí (no al asesor real). */
export const CORREO_AVISO_PRUEBA = () => process.env.CORREO_AVISO_PRUEBA?.trim() || "andre.zambrano@pucp.edu.pe";

/** En Prod, el aviso al asesor va con copia (CC) a estos correos; `CORREO_AVISO_COPIA` los cambia (varios separados por coma). */
export const CORREO_AVISO_COPIA = () => process.env.CORREO_AVISO_COPIA?.trim() || "andre.zambrano@pucp.edu.pe, centrum.informes@pucp.pe";

/**
 * El aviso al asesor sale a nombre de Isidoro y las respuestas le llegan a él (pedido del 16/12/2026).
 * Con `CORREO_AVISO_SMTP_USUARIO` + `CORREO_AVISO_SMTP_CLAVE` sale de su propio buzón (Gmail: contraseña de aplicación);
 * sin ellas, por la cuenta general (`CORREO_SMTP_*`) con su nombre y Reply-To. Validar correo no cambia.
 * No se pone su dirección en el From de la cuenta general: pucp.edu.pe tiene DMARC p=quarantine y caería en spam.
 */
export const CORREO_AVISO_RESPONDER_A = () => process.env.CORREO_AVISO_RESPONDER_A?.trim() || "isidoro.santivanez@pucp.edu.pe";
export const CORREO_AVISO_NOMBRE = () => process.env.CORREO_AVISO_REMITENTE_NOMBRE?.trim() || "Isidoro Santivañez · CENTRUM PUCP";

/**
 * NOTIFICAR_CORREO: correo al asesor del lead (el de la regla de ventas si se creó; el dueño en Oracle si ya existía).
 * En Prod va al asesor (sin su correo queda OMITIDO); fuera de Prod, siempre a `CORREO_AVISO_PRUEBA`, con el asesor
 * real en el asunto. Si el envío falla, ERROR. En ningún caso detiene el flujo.
 */
async function avisarAsesor(a: {
  ambiente?: "prod" | "test";
  lead: { leadNumber: string; rdvPartyNumber: string; accion: "CREADO" | "ACTUALIZADO"; via?: string; correoRegla?: string };
  programa: { codigo: string; nombre: string };
  cliente: { nombre: string; dni: string; correo: string; celular: string; empresa: string; ruc: string; tipoDocumento: string };
  payload: Record<string, unknown>;
  contactoPartyId: string;
  contacto: { telefonoValido: boolean | null; correoValido: boolean | null; identidadValidada: boolean; conversacionInfobip: string | null; sinConversacion?: string | null; dadoDeBaja?: boolean; convertido?: boolean };
}): Promise<EventoPaso> {
  const t0 = Date.now();
  const paso = "NOTIFICAR_CORREO" as const;
  const base = { asesor_party_number: a.lead.rdvPartyNumber, codigo_crm: a.programa.codigo, lead_number: a.lead.leadNumber, lead: a.lead.accion.toLowerCase() };
  const recurso = await recursoPorPartyNumber(a.lead.rdvPartyNumber).catch(() => null);
  const correoAsesorReal = (a.lead.correoRegla || recurso?.correo || "").trim();
  const nombre = recurso?.nombre ?? "";
  const prueba = a.ambiente !== "prod";
  const correo = prueba ? CORREO_AVISO_PRUEBA() : correoAsesorReal;
  if (!correo) {
    return { paso, resultado: "OMITIDO", duracion_ms: Date.now() - t0, detalle: { ...base, asesor: nombre || null, motivo: `El asesor ${a.lead.rdvPartyNumber} no tiene correo ni en la regla de ventas ni en Oracle: no se le avisó` } };
  }
  // Puntaje de contactabilidad: últimos 10 leads y oportunidades del contacto (ya con este lead). Sin Oracle, sin puntaje.
  const historial = await historialContactabilidad(a.contactoPartyId).catch(() => null);
  const contactabilidad = historial ? calcularContactabilidad({ telefonoValido: a.contacto.telefonoValido, correoValido: a.contacto.correoValido, ...historial }) : null;
  // Botones del correo: la conversación en Infobip y el lead en Oracle (el LeadId sale del historial).
  const leadId = historial?.leads.find((l) => l.numero === a.lead.leadNumber)?.id ?? "";
  const enlaces = {
    infobip: enlaceConversacionInfobip(a.contacto.conversacionInfobip, process.env.INFOBIP_CONVERSACION_URL),
    crm: process.env.ORACLE_CRM_URL ? enlaceLeadCrm({ host: process.env.ORACLE_CRM_URL.replace(/^["']|["']$/g, ""), leadId, leadNumber: a.lead.leadNumber, plantilla: process.env.ORACLE_CRM_LEAD_URL }) : null,
  };
  const m = correoAsesor({
    asesor: { nombre, correo },
    historialLeads: historial?.leads ?? [],
    payload: a.payload,
    enlaces,
    contacto: a.contacto,
    contactabilidad,
    accion: a.lead.accion,
    via: a.lead.via ?? null,
    programa: a.programa,
    leadNumber: a.lead.leadNumber,
    cliente: a.cliente,
    origen: origenDe(a.payload),
    formulario: formularioDePayload(a.payload),
  });
  // Fuera de Prod el asunto dice a quién le habría llegado, para revisar la asignación sin escribirle al asesor.
  const asunto = prueba ? `[PRUEBA · para ${nombre || "asesor sin nombre"} <${correoAsesorReal || "sin correo"}>] ${m.asunto}` : m.asunto;
  // En Prod va con copia (en Test el correo de prueba ya es el destinatario).
  const copia = prueba ? "" : CORREO_AVISO_COPIA();
  const responderA = CORREO_AVISO_RESPONDER_A();
  const envio = await enviarCorreoSmtp({ para: correo, copia, asunto, texto: m.texto, html: m.html, cuenta: "CORREO_AVISO", nombreRemitente: CORREO_AVISO_NOMBRE(), responderA });
  return {
    paso,
    resultado: envio.ok ? "OK" : "ERROR",
    duracion_ms: Date.now() - t0,
    detalle: {
      ...base,
      asesor: nombre || null,
      enviado_a: correo,
      ...(copia ? { copia } : {}),
      ...(prueba ? { prueba: `Fuera de Prod: va al correo de prueba, no al asesor (${correoAsesorReal || "sin correo"})`, asesor_correo: correoAsesorReal || null } : {}),
      correo_de: a.lead.correoRegla ? "regla de ventas" : "Oracle (dueño del lead)",
      contactabilidad: contactabilidad ?? "no se pudo leer el historial en Oracle",
      asunto,
      enlaces,
      remitente: envio.remitente,
      responder_a: responderA,
      ...(envio.ok ? { message_id: envio.messageId } : { motivo: envio.motivo, error: envio.error, error_tipo: "TEMPORAL" }),
    },
  };
}
