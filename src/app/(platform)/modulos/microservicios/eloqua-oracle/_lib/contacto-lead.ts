/**
 * Prueba unitaria de los pasos de contacto y lead desde el pop-up de cada nodo (server-only). Cada una
 * corre solo su paso, con el código real de eloqua-oracle-contacto.ts y eloqua-oracle-lead.ts.
 *
 * `ejecutar = false` solo lee Oracle y muestra lo que se enviaría. `ejecutar = true` escribe de verdad:
 * Oracle es uno solo (no hay ambiente de prueba), así que solo se permite con un contacto que ya tiene
 * el celular de prueba. Obtener RDV solo calcula la regla de ventas: no escribe nada ni cuenta para la
 * distribución. Crear un lead dispara la asignación y los correos de Oracle, y el RDV lo verá
 * en su bandeja. ¿Existe lead? solo lee. Crear contacto solo simula: ejecutarlo dejaría en Oracle un
 * contacto de prueba con un documento inventado.
 */
import { normalizarDni, variantesDni } from "@/lib/eloqua-oracle";
import { actualizarContacto, camposCrearContacto, planActualizarContacto, type DatosContacto } from "@/lib/eloqua-oracle-contacto";
import { detallePlan, planUnificar, unificarContactos } from "@/lib/eloqua-oracle-unificar";
import { actualizarLead, camposActividad, camposActualizarLead, camposCrearLead, crearActividadLead, crearLead, existeLead } from "@/lib/eloqua-oracle-lead";
import type { EventoPaso } from "@/lib/identidad/pasos";
import { contactoDetalle, contactosPorDocumento, ownerIdDeVendedor, programasPorCodigo, type ContactoDetalle } from "@/lib/oracle-crm";
import { camposPrioridad, obtenerRdv, registrarPrioridad } from "@/lib/regla-ventas";
import { TELEFONO_PRUEBA } from "./infobip";

export type PasoContactoLead = "UNIFICAR_CONTACTOS" | "CREAR_CONTACTO" | "ACTUALIZAR_CONTACTO" | "EXISTE_LEAD" | "OBTENER_RDV" | "CREAR_LEAD" | "ACTUALIZAR_LEAD" | "CREAR_ACTIVIDAD" | "PRIORIDAD";

export interface EntradaPaso {
  dni: string;
  nombres?: string;
  apellidos?: string;
  correo?: string;
  celular?: string;
  codigoCrm?: string;
  /** PartyNumber del RDV dueño (Crear lead); vacío = lo decide la regla de ventas. */
  rdvPartyNumber?: string;
  /** Texto de la actividad (lo que devolvería la regla en actividad_vacaciones). */
  texto?: string;
  /** Clave "Cartera - JP" (la que devolvería la regla en carteraJPKey). */
  carteraJPKey?: string;
}

export interface ResultadoPaso {
  evento: EventoPaso | null;
  ejecutado: boolean;
  /** Por qué este paso no correría o no se puede probar (null = corrió). */
  detenido: string | null;
  leadNumber: string | null;
}

/** Solo lo que identifica la prueba: los UTM y la fuente los manda Eloqua. */
const PAYLOAD_PRUEBA = { CTREloquaTipoDeFormulario_c: "MASINFO", CTRObservacion_c: "Prueba desde la plataforma (flujo Eloqua → Oracle)" };

const simulado = (paso: EventoPaso["paso"], detalle: Record<string, unknown>): EventoPaso => ({ paso, resultado: "OK", duracion_ms: 0, detalle: { simulado: true, ...detalle } });
const detenido = (motivo: string): ResultadoPaso => ({ evento: null, ejecutado: false, detenido: motivo, leadNumber: null });

/** El único contacto con ese DNI, o el motivo por el que no se puede usar. */
async function contactoUnico(dni: string): Promise<ContactoDetalle | string> {
  const contactos = await contactosPorDocumento(variantesDni(dni));
  if (!contactos.length) return "Ese DNI no tiene contacto en Oracle";
  if (contactos.length > 1) return `Hay ${contactos.length} contactos con ese DNI (${contactos.map((c) => c.partyNumber).join(", ")}): primero hay que unificarlos (prueba de Unificar duplicados)`;
  return contactoDetalle(contactos[0].partyNumber);
}

/** Como contactoUnico, y además tiene que tener el celular de prueba: el resto de contactos son de clientes reales. */
async function tuContacto(dni: string): Promise<ContactoDetalle | string> {
  const c = await contactoUnico(dni);
  if (typeof c === "string") return c;
  return c.celular === TELEFONO_PRUEBA ? c : `El contacto ${c.partyNumber} no tiene tu celular (${TELEFONO_PRUEBA}) en Oracle: esta prueba solo se permite con tu contacto`;
}

export async function probarPasoContactoLead(paso: PasoContactoLead, e: EntradaPaso, ejecutar: boolean): Promise<ResultadoPaso> {
  const codigo = (e.codigoCrm ?? "").trim();

  if (paso === "CREAR_CONTACTO") {
    const c = await contactoUnico(e.dni);
    if (typeof c !== "string") return detenido(`Ese DNI ya es el contacto ${c.partyNumber}: este paso no correría (iría a Actualizar contacto)`);
    if (c !== "Ese DNI no tiene contacto en Oracle") return detenido(c);
    const datos: DatosContacto = {
      dni: e.dni.trim(),
      nombres: (e.nombres ?? "").trim(),
      apellidoPaterno: (e.apellidos ?? "").trim(),
      apellidoMaterno: "",
      identidadValidada: true,
      correo: e.correo ?? "",
      correoValido: (e.correo ?? "").trim() ? true : null,
      celular: e.celular ?? "",
      telefonoValido: (e.celular ?? "").trim() ? true : null,
    };
    return { evento: simulado(paso, { enviaria: camposCrearContacto(datos) }), ejecutado: false, detenido: null, leadNumber: null };
  }

  if (paso === "UNIFICAR_CONTACTOS") {
    const dni = normalizarDni(e.dni);
    const contactos = await contactosPorDocumento(variantesDni(dni));
    if (contactos.length < 2) return detenido(`Ese DNI tiene ${contactos.length} contacto${contactos.length === 1 ? "" : "s"} en Oracle: este paso no correría (solo con 2 o más)`);
    if (!ejecutar) return { evento: simulado(paso, detallePlan(dni, await planUnificar(contactos))), ejecutado: false, detenido: null, leadNumber: null };
    const detalles = await Promise.all(contactos.map((x) => contactoDetalle(x.partyNumber)));
    const ajeno = detalles.find((d) => d.celular && d.celular !== TELEFONO_PRUEBA);
    if (ajeno || !detalles.some((d) => d.celular === TELEFONO_PRUEBA)) {
      return detenido(`${ajeno ? `El contacto ${ajeno.partyNumber} tiene otro celular` : "Ninguno de los duplicados tiene tu celular"} (${TELEFONO_PRUEBA}): solo se unifican tus contactos`);
    }
    const u = await unificarContactos(dni, contactos);
    return { evento: u.evento, ejecutado: true, detenido: u.salida.ok ? null : u.salida.motivo, leadNumber: null };
  }

  if (paso === "EXISTE_LEAD") {
    const c = await contactoUnico(e.dni);
    if (typeof c === "string") return detenido(c);
    if (!codigo) return detenido("Falta el código CRM");
    const r = await existeLead(c.partyId, codigo);
    return { evento: r.evento, ejecutado: false, detenido: null, leadNumber: "existe" in r.salida && r.salida.existe ? r.salida.lead.leadNumber : null };
  }

  const c = await tuContacto(e.dni);
  if (typeof c === "string") return detenido(c);

  if (paso === "ACTUALIZAR_CONTACTO") {
    // El correo escrito se da por válido; el celular no cambia, para no perder el acceso a la prueba.
    const datos: DatosContacto = {
      dni: e.dni.trim(),
      nombres: c.nombres,
      apellidoPaterno: c.apellidoPaterno,
      apellidoMaterno: c.apellidoMaterno,
      identidadValidada: false,
      correo: e.correo ?? "",
      correoValido: (e.correo ?? "").trim() ? true : null,
      celular: TELEFONO_PRUEBA,
      telefonoValido: true,
    };
    if (ejecutar) {
      const a = await actualizarContacto(c.partyNumber, datos);
      return { evento: a.evento, ejecutado: true, detenido: a.salida.ok ? null : a.salida.motivo, leadNumber: null };
    }
    const p = planActualizarContacto(c, datos);
    return {
      evento: simulado(paso, { actualizados: p.actualizados, omitidos: p.omitidos, recuperados_de_oracle: p.recuperados, enviaria: p.campos }),
      ejecutado: false,
      detenido: null,
      leadNumber: null,
    };
  }

  if (!codigo) return detenido("Falta el código CRM");

  if (paso === "OBTENER_RDV") {
    if (ejecutar) {
      const r = await obtenerRdv(codigo, c.partyNumber);
      return { evento: r.evento, ejecutado: true, detenido: r.salida.ok ? null : r.salida.motivo, leadNumber: null };
    }
    return { evento: simulado(paso, { enviaria: { P_CodigoCRM: codigo, C_PartyNumber: c.partyNumber } }), ejecutado: false, detenido: null, leadNumber: null };
  }

  const existe = await existeLead(c.partyId, codigo);
  if ("error" in existe.salida) return detenido(existe.salida.error);

  if (paso === "ACTUALIZAR_LEAD") {
    if (!existe.salida.existe) return detenido("No hay un lead abierto de ese programa: este paso no correría (iría a Crear lead)");
    const lead = existe.salida.lead;
    if (ejecutar) {
      const a = await actualizarLead(lead, PAYLOAD_PRUEBA);
      return { evento: a.evento, ejecutado: true, detenido: a.ok ? null : "Oracle rechazó la actualización", leadNumber: lead.leadNumber };
    }
    return { evento: simulado(paso, { LeadNumber: lead.leadNumber, enviaria: camposActualizarLead(lead, PAYLOAD_PRUEBA) }), ejecutado: false, detenido: null, leadNumber: lead.leadNumber };
  }

  if (paso === "CREAR_ACTIVIDAD" || paso === "PRIORIDAD") {
    if (!existe.salida.existe) return detenido("No hay un lead abierto de ese programa para probar este paso");
    const lead = existe.salida.lead;
    const resultado = (evento: EventoPaso): ResultadoPaso => ({ evento, ejecutado: true, detenido: evento.resultado === "ERROR" ? String(evento.detalle.error) : null, leadNumber: lead.leadNumber });

    if (paso === "CREAR_ACTIVIDAD") {
      const texto = (e.texto ?? "").trim();
      if (!texto) return detenido("Falta el texto de la actividad");
      const actividad = { leadId: lead.leadId, leadNumber: lead.leadNumber, contactoPartyNumber: c.partyNumber, texto };
      if (ejecutar) return resultado((await crearActividadLead(actividad)).evento);
      return { evento: simulado(paso, { enviaria: camposActividad(actividad) }), ejecutado: false, detenido: null, leadNumber: lead.leadNumber };
    }

    const carteraJPKey = (e.carteraJPKey ?? "").trim();
    if (!carteraJPKey) return detenido("Falta la clave Cartera - JP");
    const prioridad = { prioridad: true, leadId: lead.leadId, rdvPartyNumber: lead.ownerPartyNumber, carteraJPKey };
    if (ejecutar) return resultado((await registrarPrioridad(prioridad)).evento);
    return { evento: simulado(paso, { enviaria: camposPrioridad(prioridad) }), ejecutado: false, detenido: null, leadNumber: lead.leadNumber };
  }

  if (paso === "CREAR_LEAD") {
    if (existe.salida.existe) return detenido(`Ya hay un lead abierto de ese programa (${existe.salida.lead.leadNumber}): este paso no correría (iría a Actualizar lead)`);
    const programa = (await programasPorCodigo([codigo])).get(codigo);
    if (!programa) return detenido(`El código ${codigo} no existe en el catálogo de Oracle`);
    if (programa.estado !== "Activo") return detenido(`El programa «${programa.nombre}» está ${programa.estado ?? "sin estado"}: solo se crean leads de programas activos`);
    const rdv = (e.rdvPartyNumber ?? "").trim();
    let ownerId: string | null = null;
    if (rdv) {
      ownerId = await ownerIdDeVendedor(rdv);
      if (!ownerId) return detenido(`No existe un vendedor con PartyNumber ${rdv}`);
    } else if (ejecutar) {
      const regla = await obtenerRdv(codigo, c.partyNumber);
      if (!regla.salida.ok) return detenido(regla.salida.motivo);
      ownerId = regla.salida.ownerId;
    }
    const nuevo = { contactoPartyId: c.partyId, nombreCliente: `${c.nombres} ${c.apellidoPaterno}`.trim(), nombrePrograma: programa.nombre, codigoCrm: codigo, ownerId, payload: PAYLOAD_PRUEBA };
    if (ejecutar) {
      const r = await crearLead(nuevo);
      return { evento: r.evento, ejecutado: true, detenido: r.salida.ok ? null : r.salida.motivo, leadNumber: r.salida.ok ? r.salida.leadNumber : null };
    }
    return { evento: simulado(paso, { enviaria: camposCrearLead(nuevo), ...(rdv ? {} : { OwnerId: "lo decide la regla de ventas al ejecutar" }) }), ejecutado: false, detenido: null, leadNumber: null };
  }

  throw new Error(`Paso sin prueba: ${String(paso)}`);
}
