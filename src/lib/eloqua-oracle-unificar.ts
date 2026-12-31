/**
 * UNIFICAR_CONTACTOS (server-only): el DNI trae dos o más contactos en Oracle. Acuerdo
 * (sql/004_unificar_duplicados.sql en IntegracionEloquaOracleSalesCloud):
 *
 *   - Se queda el contacto con el lead más reciente (empate o sin leads: el que tiene más leads; luego
 *     el más antiguo, PartyNumber menor).
 *   - A ese se le pasan por API todos los leads de los otros, también los convertidos (CustomerId), sus
 *     oportunidades (TargetPartyId; las líneas de ingreso las sigue Oracle) y todas sus actividades (AccountId).
 *   - En cada lead movido se crea una tarea completada «Contactos unificados por DNI …» que dice de qué
 *     contacto vino, a cuál pasó y por qué, y si el otro se eliminó. Si falla, no cambia el resultado.
 *   - Cada contacto que queda vacío (sin leads, oportunidades ni actividades) se elimina: Oracle lo deja
 *     inactivo (PartyStatus = I). Antes se le cambia el DNI por 99 + PartyNumber, o seguiría bloqueándolo para crear otro. Si aún le queda algo o Oracle no deja eliminarlo, queda para revisión
 *     (PARCIAL) y el flujo sigue con el que se queda.
 *   - Un lead antiguo que Oracle no deja editar por su propia validación (`esLeadBloqueadoPorOracle`: calificados de
 *     2015-2016 sin actividad válida) se queda en su contacto, que no se elimina: PARCIAL y el flujo sigue.
 *   - Si falla cualquier otro movimiento, ERROR: el flujo se detiene y al reintentar retoma lo que faltó (lo ya
 *     movido ya es del que se queda, que sigue teniendo el lead más reciente: no se duplica nada).
 *
 * El DNI del que se queda lo corrige después ACTUALIZAR_CONTACTO (p. ej. "73040421 " con espacio).
 */
import { esLeadBloqueadoPorOracle, type CandidatoDuplicado, type DuplicadoDni } from "@/lib/eloqua-oracle";
import { camposTareaLead } from "@/lib/eloqua-oracle-lead";
import type { EventoPaso } from "@/lib/identidad/pasos";
import {
  actividadesDeContacto,
  actualizarContactoOracle,
  contactoDetalle,
  crearActividadOracle,
  eliminarContactoOracle,
  leadsDeContacto,
  moverActividadAContacto,
  moverLeadAContacto,
  moverOportunidadAContacto,
  oportunidadesDeContacto,
  type ActividadDeContacto,
  type ContactoOracle,
  type LeadDeContacto,
} from "@/lib/oracle-crm";

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const fechaLima = (iso: string) => (iso ? new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", dateStyle: "short", timeStyle: "short" }) : "—");

export interface PlanUnificar {
  elegido: ContactoOracle;
  leadsElegido: LeadDeContacto[];
  /** Por qué se queda ese, en palabras. */
  motivo: string;
  otros: { contacto: ContactoOracle; leads: LeadDeContacto[]; actividades: ActividadDeContacto[]; oportunidades: { numero: string; nombre: string; estado: string }[] }[];
}

/** Registro para la tabla duplicado_dni (vista Duplicados). */
export type RegistroDuplicado = Pick<DuplicadoDni, "candidatos" | "elegido_party_id" | "estado">;

export type SalidaUnificar =
  | { ok: true; elegido: ContactoOracle; estado: "UNIFICADO" | "PARCIAL" }
  | { ok: false; motivo: string };

const ultimo = (leads: LeadDeContacto[]) => Math.max(0, ...leads.map((l) => Date.parse(l.creado) || 0));

/** Solo lee Oracle: quién se queda y qué se le pasaría. */
export async function planUnificar(contactos: ContactoOracle[]): Promise<PlanUnificar> {
  const conLeads = await Promise.all(contactos.map(async (contacto) => ({ contacto, leads: await leadsDeContacto(contacto.partyId) })));
  conLeads.sort((a, b) => ultimo(b.leads) - ultimo(a.leads) || b.leads.length - a.leads.length || Number(a.contacto.partyNumber) - Number(b.contacto.partyNumber));
  const [primero, ...resto] = conLeads;
  const reciente = primero.leads[0];
  const motivo = reciente
    ? `tiene el lead más reciente: ${reciente.leadNumber} (${reciente.programa || "sin programa"}), creado el ${fechaLima(reciente.creado)}`
    : "ninguno tiene leads: se queda el contacto más antiguo";
  const otros = await Promise.all(
    resto.map(async (x) => {
      const [actividades, oportunidades] = await Promise.all([actividadesDeContacto(x.contacto.partyId), oportunidadesDeContacto(x.contacto.partyId)]);
      return { ...x, actividades, oportunidades };
    }),
  );
  return { elegido: primero.contacto, leadsElegido: primero.leads, motivo, otros };
}

/** Detalle del plan para el evento (y para la prueba del nodo). */
export function detallePlan(dni: string, p: PlanUnificar): Record<string, unknown> {
  return {
    dni,
    encontrados: p.otros.length + 1,
    se_queda: { party_number: p.elegido.partyNumber, nombre: p.elegido.nombre, dni_en_oracle: p.elegido.documento, leads: p.leadsElegido.length, por_que: p.motivo },
    se_le_pasa: p.otros.map((o) => ({
      party_number: o.contacto.partyNumber,
      nombre: o.contacto.nombre,
      dni_en_oracle: o.contacto.documento,
      leads: o.leads.map((l) => `${l.leadNumber} · ${l.programa || "sin programa"} · ${l.estado}`),
      oportunidades: o.oportunidades.map((x) => `${x.numero} · ${x.nombre.slice(0, 60)} · ${x.estado}`),
      actividades: o.actividades.length,
      se_elimina: "sí, si queda vacío (Oracle lo deja inactivo)",
    })),
    actividad_en_cada_lead_movido: `tarea completada «${asuntoUnificacion(dni)}» con de qué contacto vino y por qué`,
  };
}

const asuntoUnificacion = (dni: string) => `Contactos unificados por DNI ${dni}`;

/** Texto de la tarea que se deja en cada lead movido. */
function textoUnificacion(x: {
  dni: string;
  leadNumber: string;
  plan: PlanUnificar;
  otro: ContactoOracle;
  leadsMovidos: number;
  oportunidadesMovidas: number;
  actividadesMovidas: number;
  eliminado: boolean;
  noEliminado: string | null;
}): string {
  const de = `${x.otro.partyNumber} (${x.otro.nombre || "sin nombre"})`;
  const a = `${x.plan.elegido.partyNumber} (${x.plan.elegido.nombre || "sin nombre"})`;
  const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
  return [
    asuntoUnificacion(x.dni),
    `Este lead (${x.leadNumber}) era del contacto ${de}, que tenía el mismo DNI.`,
    `Se pasó al contacto ${a} porque ${x.plan.motivo}${x.plan.motivo.endsWith(".") ? "" : "."}`,
    `Del contacto ${x.otro.partyNumber} se pasaron ${plural(x.leadsMovidos, "lead", "leads")}, ${plural(x.oportunidadesMovidas, "oportunidad", "oportunidades")} y ${plural(x.actividadesMovidas, "actividad", "actividades")}.`,
    x.eliminado ? `El contacto ${x.otro.partyNumber} fue eliminado porque quedó vacío (antes se le cambió el DNI ${x.otro.documento.trim() || "—"} por ${documentoDesactivado(x.otro.partyNumber)} para liberarlo).` : `El contacto ${x.otro.partyNumber} no se eliminó (${x.noEliminado ?? "sin motivo"}): queda para revisión.`,
    `Hecho por el servicio Eloqua → Oracle el ${fechaLima(new Date().toISOString())}`,
  ].join("\n");
}

/**
 * Documento que se le deja al contacto desactivado en lugar de su DNI: "99" + PartyNumber a 8 dígitos
 * (1464848 → 9901464848). Oracle no acepta vacío (su validación «ya está en uso» choca con otros sin
 * documento) ni letras («debe ser de formato numérico»); 10 dígitos nunca son un DNI y el PartyNumber es único.
 */
export const documentoDesactivado = (partyNumber: string) => `99${partyNumber.padStart(8, "0")}`;

/**
 * Desactiva el contacto vacío (DELETE: Oracle lo deja con PartyStatus = I). Antes le cambia el DNI por
 * `documentoDesactivado`: la validación de Oracle «El número de documento … ya está en uso» cuenta también
 * los inactivos, y una vez inactivo la API REST ya no lo deja editar (404; solo el SOAP PersonService).
 * Si la desactivación falla, le devuelve el DNI. El DNI que tenía queda en duplicado_dni (candidatos[].dni).
 */
async function desactivarSinDni(c: ContactoOracle): Promise<void> {
  const detalle = await contactoDetalle(c.partyNumber);
  // Con la bandera del trigger viejo activa, editar el contacto haría que Oracle cree leads.
  const trigger = detalle.controlEloqua ? { PersonDEO_CTREloquaControlDeActualizacion_c: false } : {};
  if (c.documento) await actualizarContactoOracle(c.partyNumber, { PersonDEO_CTRNrodedocumento_c: documentoDesactivado(c.partyNumber), ...trigger });
  try {
    await eliminarContactoOracle(c.partyNumber);
  } catch (e) {
    if (c.documento) await actualizarContactoOracle(c.partyNumber, { PersonDEO_CTRNrodedocumento_c: c.documento }).catch(() => undefined);
    throw e;
  }
}

function candidato(c: ContactoOracle, leads: LeadDeContacto[]): CandidatoDuplicado {
  const u = ultimo(leads);
  return { party_id: c.partyId, party_number: c.partyNumber, dni: c.documento, nombre: c.nombre, n_leads: leads.length, ultimo_lead_at: u ? new Date(u).toISOString() : null };
}

export async function unificarContactos(dni: string, contactos: ContactoOracle[]): Promise<{ evento: EventoPaso; salida: SalidaUnificar; registro: RegistroDuplicado | null }> {
  const t0 = Date.now();
  let plan: PlanUnificar;
  try {
    plan = await planUnificar(contactos);
  } catch (e) {
    const motivo = `No se pudieron leer los leads, oportunidades o actividades de los duplicados: ${mensaje(e)}`;
    return {
      evento: { paso: "UNIFICAR_CONTACTOS", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { dni, encontrados: contactos.length, error: motivo, error_tipo: "TEMPORAL" } },
      salida: { ok: false, motivo },
      registro: null,
    };
  }

  const destino = plan.elegido.partyId;
  const candidatos: CandidatoDuplicado[] = [candidato(plan.elegido, plan.leadsElegido)];
  const desde: Record<string, unknown>[] = [];
  const errores: string[] = [];

  // De a uno: cada cambio dispara procesos de Oracle. Orden: leads, oportunidades (ligadas a su lead convertido), actividades.
  for (const o of plan.otros) {
    const leadsMovidos: string[] = [];
    const oportunidadesMovidas: string[] = [];
    let actividadesMovidas = 0;
    const fallos: string[] = [];
    const bloqueados: string[] = [];
    for (const l of o.leads) {
      try {
        await moverLeadAContacto(l.leadId, destino);
        leadsMovidos.push(l.leadNumber);
      } catch (e) {
        (esLeadBloqueadoPorOracle(mensaje(e)) ? bloqueados : fallos).push(`lead ${l.leadNumber}: ${mensaje(e)}`);
      }
    }
    for (const op of o.oportunidades) {
      try {
        await moverOportunidadAContacto(op.numero, destino);
        oportunidadesMovidas.push(op.numero);
      } catch (e) {
        fallos.push(`oportunidad ${op.numero}: ${mensaje(e)}`);
      }
    }
    for (const a of o.actividades) {
      try {
        await moverActividadAContacto(a.activityNumber, destino);
        actividadesMovidas++;
      } catch (e) {
        fallos.push(`actividad ${a.activityNumber}: ${mensaje(e)}`);
      }
    }

    let eliminado = false;
    let noEliminado: string | null = null;
    if (fallos.length) {
      noEliminado = `No se movió todo: ${fallos.length} con error`;
    } else if (bloqueados.length) {
      noEliminado = `Oracle no deja mover ${bloqueados.length === 1 ? "1 lead antiguo" : `${bloqueados.length} leads antiguos`}: ${bloqueados[0]}`;
    } else {
      // Se vuelve a mirar antes de borrar: pudo entrarle algo mientras tanto. Nada puede quedar colgado de un contacto inactivo.
      try {
        const [quedanLeads, quedanOportunidades, quedanActividades] = await Promise.all([
          leadsDeContacto(o.contacto.partyId),
          oportunidadesDeContacto(o.contacto.partyId),
          actividadesDeContacto(o.contacto.partyId),
        ]);
        if (quedanLeads.length || quedanOportunidades.length || quedanActividades.length) {
          noEliminado = `Aún tiene ${quedanLeads.length} leads, ${quedanOportunidades.length} oportunidades y ${quedanActividades.length} actividades`;
        } else {
          await desactivarSinDni(o.contacto);
          eliminado = true;
        }
      } catch (e) {
        noEliminado = `Oracle no lo eliminó: ${mensaje(e)}`;
      }
    }
    // Una tarea en cada lead movido, para que quien abra el lead vea de dónde vino. Si falla no cambia el estado.
    const tareas = await Promise.all(
      leadsMovidos.map(async (leadNumber) => {
        const texto = textoUnificacion({ dni, leadNumber, plan, otro: o.contacto, leadsMovidos: leadsMovidos.length, oportunidadesMovidas: oportunidadesMovidas.length, actividadesMovidas, eliminado, noEliminado });
        try {
          const r = await crearActividadOracle(camposTareaLead({ asunto: asuntoUnificacion(dni), contactoPartyNumber: plan.elegido.partyNumber, leadNumber, texto }));
          return { leadNumber, actividad: r.activityNumber };
        } catch (e) {
          return { leadNumber, error: mensaje(e) };
        }
      }),
    );

    errores.push(...fallos);
    candidatos.push({
      ...candidato(o.contacto, o.leads),
      leads_movidos: leadsMovidos.length,
      oportunidades_movidas: oportunidadesMovidas.length,
      actividades_movidas: actividadesMovidas,
      eliminado,
      no_eliminado_motivo: noEliminado,
    });
    desde.push({
      party_number: o.contacto.partyNumber,
      nombre: o.contacto.nombre,
      dni_en_oracle: o.contacto.documento,
      leads_movidos: leadsMovidos,
      oportunidades_movidas: oportunidadesMovidas,
      actividades_movidas: `${actividadesMovidas} de ${o.actividades.length}`,
      eliminado,
      ...(noEliminado ? { no_eliminado: noEliminado } : {}),
      ...(fallos.length ? { errores: fallos } : {}),
      ...(bloqueados.length ? { leads_bloqueados: bloqueados } : {}),
      ...(tareas.length ? { actividad_en_cada_lead: tareas } : {}),
    });
  }

  const estado = errores.length ? "ERROR" : candidatos.some((c) => c.no_eliminado_motivo) ? "PARCIAL" : "UNIFICADO";
  const base = detallePlan(dni, plan);
  const detalle = { dni, encontrados: base.encontrados, se_queda: base.se_queda, desde, estado };
  const registro: RegistroDuplicado = { candidatos, elegido_party_id: destino, estado };
  if (estado === "ERROR") {
    const motivo = `No se pudo pasar todo al contacto ${plan.elegido.partyNumber}: ${errores[0]}${errores.length > 1 ? ` (y ${errores.length - 1} más)` : ""}`;
    return { evento: { paso: "UNIFICAR_CONTACTOS", resultado: "ERROR", duracion_ms: Date.now() - t0, detalle: { ...detalle, error: motivo, error_tipo: "TEMPORAL" } }, salida: { ok: false, motivo }, registro };
  }
  return { evento: { paso: "UNIFICAR_CONTACTOS", resultado: "OK", duracion_ms: Date.now() - t0, detalle }, salida: { ok: true, elegido: plan.elegido, estado }, registro };
}
