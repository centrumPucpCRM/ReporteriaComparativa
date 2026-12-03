/**
 * Regla de ventas: la decisión, sin E/S. Porta la decisión de la Lambda
 * AreaComercial-Infobip-ReglaDeVenta-Principal (lambda_function.py, FuncionesAjustes, FuncionesFlujo
 * y Ruleteo), para TR_MARKETING y TR_VENTAS. El descuento de esfuerzo es la función SQL ajustar_esfuerzo.
 * Las reasignaciones siguen en la Lambda.
 *
 * Además de decidir, deja el rastro para auditar un lead: por qué nodos pasó (`traza`) y qué se hizo con
 * cada vendedor y cada lead del historial (`auditoria`).
 */

export type Fila = Record<string, unknown>;

export interface Territorio {
  codigo: string;
  territorio: string;
  programa: string;
  partyId: string;
  vendedor: string;
  nombreVendedor: string;
  email: string;
  ruleta: boolean;
  peso: number;
  esfuerzo: number;
}

export interface CarteraJp {
  clave: string;
  vendedor: string;
  safe: boolean;
  castigo: boolean;
}

export interface Prioridad {
  clave: string;
  leadId: string;
}

export interface LeadHistorial {
  leadId: string;
  creado: string;
  dueno: string;
  cartera: string;
  jp: string;
  /** LeadNumber y programa: solo para mostrarlos al asesor. */
  numero?: string;
  nombrePrograma?: string;
}

export interface ProgramaRegla {
  cartera: string;
  jp: string;
  grado: string;
}

export interface EntradaDecision {
  codigoCrm: string;
  programa: ProgramaRegla;
  territorios: Territorio[];
  carteras: CarteraJp[];
  /** De la más reciente a la más antigua. */
  prioridades: Prioridad[];
  /** Leads del contacto del último año, del más nuevo al más antiguo. */
  historial: LeadHistorial[];
  /** Cuántos leads devolvió Oracle antes de quitar los de más de un año. */
  leadsLeidos?: number;
  /** TR_VENTAS (comercial) = el link apunta a un asesor; TR_MARKETING = link genérico. Por defecto TR_MARKETING. */
  tipoAccion?: TipoAccion;
  /** PartyNumber del asesor del link personalizado, ya resuelto (`resolverLink`). */
  rdvLink?: string | null;
  vacaciones: Set<string>;
  /** PersonDEO_CTRControlEventoPV_c del contacto; null = no se pudo leer. */
  controlEvento: boolean | null;
  azar?: () => number;
}

export type TipoAccion = "TR_MARKETING" | "TR_VENTAS";

/** Convierte lo que manda Eloqua: cualquier otro valor se trata como marketing. */
export const aTipoAccion = (v: unknown): TipoAccion => (String(v ?? "").trim().toUpperCase() === "TR_VENTAS" ? "TR_VENTAS" : "TR_MARKETING");

/** El asesor del link llega como PartyId; se acepta también su PartyNumber. null = ya no vende. */
export function resolverLink(territorios: Territorio[], valor: unknown): string | null {
  const v = claveTexto(valor);
  if (!v) return null;
  return (territorios.find((t) => t.partyId === v) ?? territorios.find((t) => t.vendedor === v))?.vendedor ?? null;
}

/** Marketing siempre descuenta. Ventas solo si el lead terminó con un asesor distinto al del link. */
export const descuentaEsfuerzo = (tipo: TipoAccion, rdv: string, rdvLink: string | null) => tipo === "TR_MARKETING" || (!!rdvLink && rdv !== rdvLink);

export type PasoRegla =
  | "REGLA_ES_LINK"
  | "REGLA_POR_LINK"
  | "REGLA_VENDEDORES"
  | "REGLA_HISTORIAL"
  | "REGLA_ES_CRUZADA"
  | "REGLA_MISMA_CARTERA"
  | "REGLA_ES_CVC"
  | "REGLA_CASTIGADOS"
  | "REGLA_GR1"
  | "REGLA_REORDENA"
  | "REGLA_DUENO"
  | "REGLA_POR_HISTORIAL"
  | "REGLA_HAY_RULETA"
  | "REGLA_RULETA";

/** Un nodo por el que pasó el lead. Las decisiones son OK con la respuesta en `detalle`. */
export interface TrazaRegla {
  paso: PasoRegla;
  resultado: "OK" | "ERROR";
  texto: string;
  detalle: Record<string, unknown>;
}

export interface VendedorAuditado {
  vendedor: string;
  nombre: string;
  ruleta: boolean;
  peso: number;
  esfuerzo: number;
  estado: "DISPONIBLE" | "VACACIONES" | "CASTIGADO";
  resultado: string;
}

export interface LeadAuditado {
  lead_id: string;
  creado: string;
  dueno: string;
  cartera: string;
  jp: string;
  posicion_prioridad: number | null;
  resultado: string;
}

export interface Auditoria {
  tipo_accion: TipoAccion;
  /** PartyNumber del asesor del link personalizado; null si no vino o ya no vende. */
  rdv_link: string | null;
  clave: string;
  programa: ProgramaRegla;
  control_evento: boolean | null;
  leads_leidos: number;
  vendedores: VendedorAuditado[];
  historial: LeadAuditado[];
}

export type Via = "HISTORIAL" | "LINK" | "RULETA";

export type Decision =
  | { ok: true; rdv: string; email: string; via: Via; prioridad: boolean; carteraJPKey: string; actividad: string; resumenAsesor: string; candidatos: string[]; traza: TrazaRegla[]; auditoria: Auditoria }
  | { ok: false; motivo: string; traza: TrazaRegla[]; auditoria: Auditoria };

/** Texto comparable de una llave: 66036, 66036.0 y "66036" son la misma. */
export function claveTexto(v: unknown): string {
  if (v === null || v === undefined) return "";
  const t = String(v).trim();
  return t.endsWith(".0") ? t.slice(0, -2) : t;
}

const VERDADEROS = new Set(["true", "si", "sí", "yes", "verdad", "verdadero", "1"]);
const esVerdadero = (v: unknown) => VERDADEROS.has(String(v ?? "").trim().toLowerCase());
const numero = (v: unknown) => Number(v) || 0;
const texto = (v: unknown) => String(v ?? "");

export const aTerritorio = (f: Fila): Territorio => ({
  codigo: claveTexto(f.P_CTRNumProducto_c),
  territorio: texto(f.T_Name),
  programa: texto(f.P_ProductGroupName),
  partyId: claveTexto(f.V_PartyId),
  vendedor: claveTexto(f.V_ResourceNumber),
  nombreVendedor: texto(f.V_ResourceName),
  email: texto(f.V_Email),
  ruleta: esVerdadero(f.V_CTRRuleta_c),
  peso: numero(f.V_CTRPesoRuleta_c),
  esfuerzo: 0, // vive en Supabase, no en el Excel
});

export const aCartera = (f: Fila): CarteraJp => ({
  clave: texto(f["Cartera + JP"]),
  vendedor: claveTexto(f.ResourceNumber),
  safe: esVerdadero(f.safe),
  castigo: esVerdadero(f.Castigo),
});

/** Solo el último año y del más nuevo al más antiguo. */
export function historialVigente<T extends { creado: string }>(leads: T[], ahora = Date.now()): T[] {
  const limite = ahora - 365 * 86_400_000;
  const conFecha = leads.map((l) => ({ l, t: Date.parse(l.creado) })).filter((x) => x.t >= limite);
  return conFecha.sort((a, b) => b.t - a.t).map((x) => x.l);
}

function textoVacaciones(codigoCrm: string, enVacaciones: Territorio[]): string {
  if (!enVacaciones.length) return `No hay vendedores de vacaciones en el programa ${codigoCrm}`;
  const nombres = enVacaciones.map((v) => v.nombreVendedor).join(", ");
  return `Los vendedores del programa ${enVacaciones[0].programa} están de vacaciones: ${nombres} a la creacion del lead`;
}

const MAX_LEADS_RESUMEN = 15;
const fechaCorta = (iso: string) => new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));

/** Lista con tope: la actividad no debe crecer sin límite si el contacto tiene muchos leads. */
function conTope(lineas: string[]): string[] {
  return lineas.length > MAX_LEADS_RESUMEN ? [...lineas.slice(0, MAX_LEADS_RESUMEN), `(y ${lineas.length - MAX_LEADS_RESUMEN} más)`] : lineas;
}

/** Motivo del descarte en palabras del asesor: la auditoría guarda el técnico. */
function motivoParaAsesor(resultado: string): string {
  if (resultado.includes("castigado")) return "su asesor no está habilitado en esta cartera";
  if (resultado.includes("venta cruzada")) return "es de una cartera no relacionada";
  if (resultado.includes("otra Cartera")) return "es de otra cartera";
  return "no aplica";
}

/** Detalle para la actividad del lead: lo lee el asesor, así que sin campos ni códigos internos. */
function armarResumen(d: {
  auditoria: Auditoria;
  elegido: Territorio;
  via: Via;
  origen: string;
  motivoLink: string;
  empatados: number;
  candidatos: Set<string>;
  revisados: LeadHistorial[];
  programa: string;
  pasos: string[];
  leadsPorId: Map<string, LeadHistorial>;
}): string {
  const nombres = new Map(d.auditoria.vendedores.map((v) => [v.vendedor, v.nombre]));
  const asesor = (n: string) => nombres.get(n.trim()) ?? `Asesor ${n} (ya no está en este programa)`;
  const describeLead = (l: LeadHistorial) => `Lead ${l.numero || l.leadId} · ${fechaCorta(l.creado)}${l.nombrePrograma ? ` · ${l.nombrePrograma}` : ""} · ${asesor(l.dueno)} · cartera ${l.cartera} · jefe de producto ${l.jp}`;

  // Quién compite primero y, dentro de eso, de más a menos turnos.
  const peso = (v: VendedorAuditado) => (v.vendedor === d.elegido.vendedor ? 0 : v.estado !== "DISPONIBLE" ? 3 : d.via === "RULETA" && !v.ruleta ? 2 : 1);
  const turnos = (v: VendedorAuditado) => (v.ruleta ? `turnos disponibles: ${v.esfuerzo} · reparto: ${v.peso}` : "no participa en los turnos");
  const estadoAsesor = (v: VendedorAuditado): string => {
    if (v.estado === "VACACIONES") return v.ruleta ? `de vacaciones, no participó · ${turnos(v)}` : "de vacaciones, no participó";
    if (v.estado === "CASTIGADO") return "no habilitado en esta cartera, no participó";
    if (v.vendedor === d.elegido.vendedor) return d.via === "HISTORIAL" ? `ASIGNADO · ya atendió antes a este contacto · ${turnos(v)}` : d.via === "LINK" ? `ASIGNADO · ${d.motivoLink} · ${turnos(v)}` : `ASIGNADO · ${turnos(v)}`;
    if (d.via === "HISTORIAL") return `disponible, pero el historial del contacto indicó a otro asesor · ${turnos(v)}`;
    if (d.via === "LINK") return `disponible, pero el lead indicaba a otro asesor · ${turnos(v)}`;
    if (!v.ruleta) return "disponible, pero no participa en los turnos";
    return d.candidatos.has(v.vendedor) ? `empató, no salió en el sorteo · ${turnos(v)}` : turnos(v);
  };
  const asesores = [...d.auditoria.vendedores].sort((a, b) => peso(a) - peso(b) || b.esfuerzo - a.esfuerzo);

  const ids = new Set(d.revisados.map((l) => l.leadId));
  const resultadoLead = (l: LeadHistorial) => d.auditoria.historial.find((a) => a.lead_id === l.leadId);
  const estadoRevisado = (l: LeadHistorial) => {
    const a = resultadoLead(l);
    const prioridad = a?.posicion_prioridad !== null && a?.posicion_prioridad !== undefined ? " · con prioridad" : "";
    const r = a?.resultado ?? "";
    return `${prioridad}${r.startsWith("ELEGIDO") ? " · de aquí salió la asignación" : r.startsWith("Evaluado") ? " · su asesor no está disponible" : " · no hizo falta revisarlo"}`;
  };
  const revisados = conTope(d.revisados.map((l, i) => `${i + 1}. ${describeLead(l)}${estadoRevisado(l)}`));
  const descartados = conTope(
    d.auditoria.historial
      .filter((a) => !ids.has(a.lead_id))
      .map((a) => {
        const l = d.leadsPorId.get(a.lead_id);
        return `- ${l ? describeLead(l) : `Lead ${a.lead_id}`}: ${motivoParaAsesor(a.resultado)}`;
      }),
  );

  const resultado =
    d.via === "HISTORIAL"
      ? `Se asignó a ${d.elegido.nombreVendedor} porque ya atendió antes a este contacto.`
      : d.via === "LINK"
        ? `Se asignó a ${d.elegido.nombreVendedor} porque ${d.motivoLink} y no había un asesor anterior disponible.`
        : `No había un asesor anterior disponible, así que se asignó a ${d.elegido.nombreVendedor} por tener más turnos disponibles${d.empatados > 1 ? `, en sorteo entre ${d.empatados} asesores empatados` : ""}.`;

  return [
    "Cómo se asignó este lead:",
    "",
    `RESULTADO: ${resultado}`,
    d.origen,
    d.programa,
    "",
    "Paso a paso:",
    ...d.pasos.map((p, i) => `${i + 1}. ${p}`),
    "",
    `Asesores del programa, en orden final (${asesores.length}):`,
    ...asesores.map((v, i) => `${i + 1}. ${v.nombre}: ${estadoAsesor(v)}`),
    "",
    `Leads anteriores del contacto en el último año: ${d.auditoria.historial.length}`,
    ...(revisados.length ? ["", "Revisados en este orden:", ...revisados] : []),
    ...(descartados.length ? ["", "No se tomaron en cuenta:", ...descartados] : []),
  ].join("\n");
}

export function decidirVendedora(e: EntradaDecision): Decision {
  const clave = `${e.programa.cartera} - ${e.programa.jp}`;
  const delPrograma = e.territorios.filter((t) => t.codigo === e.codigoCrm);
  const tipoAccion = e.tipoAccion ?? "TR_MARKETING";
  const rdvLink = e.rdvLink ?? null;

  const auditoria: Auditoria = {
    tipo_accion: tipoAccion,
    rdv_link: rdvLink,
    clave,
    programa: e.programa,
    control_evento: e.controlEvento,
    leads_leidos: e.leadsLeidos ?? e.historial.length,
    vendedores: delPrograma.map((v) => ({
      vendedor: v.vendedor,
      nombre: v.nombreVendedor,
      ruleta: v.ruleta,
      peso: v.peso,
      esfuerzo: v.esfuerzo,
      estado: e.vacaciones.has(v.vendedor) ? "VACACIONES" : "DISPONIBLE",
      resultado: e.vacaciones.has(v.vendedor) ? "No considerada: de vacaciones" : "",
    })),
    historial: [],
  };
  const auditVendedor = new Map(auditoria.vendedores.map((v) => [v.vendedor, v]));
  const posiciones = new Map<string, number>();
  e.prioridades.filter((p) => p.clave === clave).forEach((p, i) => posiciones.set(p.leadId, i));
  auditoria.historial = e.historial.map((l) => ({ lead_id: l.leadId, creado: l.creado, dueno: l.dueno, cartera: l.cartera, jp: l.jp, posicion_prioridad: posiciones.get(l.leadId) ?? null, resultado: "" }));
  const auditLead = new Map(auditoria.historial.map((l) => [l.lead_id, l]));
  const marcar = (l: LeadHistorial, resultado: string) => {
    const a = auditLead.get(l.leadId);
    if (a && !a.resultado) a.resultado = resultado;
  };

  const traza: TrazaRegla[] = [];
  const paso = (p: PasoRegla, texto: string, detalle: Record<string, unknown> = {}) => traza.push({ paso: p, resultado: "OK", texto, detalle });
  const fallo = (p: PasoRegla, motivo: string, detalle: Record<string, unknown> = {}): Decision => {
    traza.push({ paso: p, resultado: "ERROR", texto: motivo, detalle: { ...detalle, error: motivo, error_tipo: "PERMANENTE" } });
    return { ok: false, motivo, traza, auditoria };
  };

  if (!delPrograma.length) return fallo("REGLA_VENDEDORES", `El programa ${e.codigoCrm} no tiene territorio en DetalleTerritorios`);

  const enVacaciones = delPrograma.filter((t) => e.vacaciones.has(t.vendedor));
  let vendedores = delPrograma.filter((t) => !e.vacaciones.has(t.vendedor));
  const actividad = textoVacaciones(e.codigoCrm, enVacaciones);
  paso("REGLA_VENDEDORES", `${delPrograma.length} vendedores en el territorio, ${vendedores.length} disponibles y ${enVacaciones.length} de vacaciones`, {
    del_programa: delPrograma.map((v) => v.vendedor),
    de_vacaciones: enVacaciones.map((v) => v.vendedor),
  });
  paso("REGLA_HISTORIAL", `${e.historial.length} leads del contacto en el último año (Oracle devolvió ${auditoria.leads_leidos})`, { leads: e.historial.length, leidos: auditoria.leads_leidos });

  const claves = new Set(e.carteras.map((c) => c.clave));
  const conVentaCruzada = claves.has(clave);
  const esCvc = delPrograma.some((t) => t.territorio.includes("CVC"));
  let historial = e.historial;

  paso("REGLA_ES_CRUZADA", conVentaCruzada ? `«${clave}» tiene venta cruzada` : `«${clave}» no tiene venta cruzada`, { respuesta: conVentaCruzada, clave });
  if (!conVentaCruzada) {
    const antes = historial.length;
    historial = historial.filter((l) => {
      const queda = `${l.cartera} - ${l.jp}` === clave;
      if (!queda) marcar(l, `Descartado: es de otra Cartera + JP (${l.cartera} - ${l.jp})`);
      return queda;
    });
    paso("REGLA_MISMA_CARTERA", `Solo cuentan los leads de «${clave}»: quedan ${historial.length} de ${antes}`, { antes, quedan: historial.length });
  } else {
    paso("REGLA_ES_CVC", esCvc ? "El territorio del programa es CVC" : "El territorio del programa no es CVC: se usa todo el historial, sin filtrar castigados", { respuesta: esCvc });
    if (esCvc) {
      const noCastigados = new Set(e.carteras.filter((c) => c.clave === clave && !c.castigo).map((c) => c.vendedor));
      const orden = new Map<string, number>();
      const deLaClave = e.prioridades.filter((p) => p.clave === clave);
      deLaClave.forEach((p, i) => orden.set(p.leadId, i));
      const posicion = (l: LeadHistorial) => orden.get(l.leadId) ?? deLaClave.length;
      const antes = historial.length;
      historial = historial
        .filter((l) => {
          if (!noCastigados.has(l.dueno)) {
            marcar(l, "Descartado: su dueño está castigado o no pertenece a esta cartera");
            return false;
          }
          if (!claves.has(`${l.cartera} - ${l.jp}`)) {
            marcar(l, `Descartado: ${l.cartera} - ${l.jp} no tiene venta cruzada`);
            return false;
          }
          return true;
        })
        .sort((a, b) => posicion(a) - posicion(b));
      vendedores = vendedores.filter((v) => {
        const queda = noCastigados.has(v.vendedor);
        const a = auditVendedor.get(v.vendedor);
        if (!queda && a) {
          a.estado = "CASTIGADO";
          a.resultado = "No considerada: castigada o sin esta cartera";
        }
        return queda;
      });
      paso("REGLA_CASTIGADOS", `Quedan ${historial.length} de ${antes} leads, ${historial.filter((l) => orden.has(l.leadId)).length} con prioridad, y ${vendedores.length} vendedores sin castigo`, {
        leads_antes: antes,
        leads_quedan: historial.map((l) => l.leadId),
        vendedores_quedan: vendedores.map((v) => v.vendedor),
      });
    }
  }

  const aplicaGr1 = !e.controlEvento && e.programa.grado === "GR1";
  paso("REGLA_GR1", aplicaGr1 ? "Programa GR1 y el contacto no tiene control de evento" : e.programa.grado === "GR1" ? "Programa GR1, pero el contacto ya tenía control de evento" : `El programa no es GR1 (${e.programa.grado})`, {
    respuesta: aplicaGr1,
    grado: e.programa.grado,
    control_evento: e.controlEvento,
  });
  if (aplicaGr1) {
    const misma = historial.filter((l) => l.cartera === e.programa.cartera);
    historial = [...misma, ...historial.filter((l) => l.cartera !== e.programa.cartera)];
    paso("REGLA_REORDENA", `Suben al inicio ${misma.length} leads de la cartera ${e.programa.cartera}`, { orden: historial.map((l) => l.leadId) });
  }

  let elegido: Territorio | undefined;
  let leadElegido: LeadHistorial | undefined;
  for (const l of historial) {
    if (elegido) {
      marcar(l, "No evaluado: ya se había elegido asesora");
      continue;
    }
    elegido = vendedores.find((v) => v.vendedor === l.dueno.trim());
    if (elegido) {
      leadElegido = l;
      marcar(l, "ELEGIDO: su dueño sigue disponible");
    } else marcar(l, "Evaluado: su dueño no está disponible en el territorio");
  }
  paso("REGLA_DUENO", elegido ? `Sí: ${elegido.nombreVendedor} (${elegido.vendedor}), dueña del lead ${leadElegido?.leadId}` : `No: ninguno de los ${historial.length} leads evaluados tiene dueño disponible`, {
    respuesta: !!elegido,
    vendedor: elegido?.vendedor ?? null,
    lead_id: leadElegido?.leadId ?? null,
    leads_evaluados: historial.length,
  });

  let via: Via = elegido ? "HISTORIAL" : "RULETA";
  let candidatos = elegido ? [elegido] : [];
  let maximo: number | null = null;
  const delLink = rdvLink ? vendedores.find((v) => v.vendedor === rdvLink) : undefined;

  if (!elegido) {
    paso("REGLA_ES_LINK", delLink ? `Sí: llegó por el link de ${delLink.nombreVendedor}, que está disponible` : rdvLink ? `Trae link del asesor ${rdvLink}, pero no está disponible en este programa` : "No trae link personalizado de un asesor", { respuesta: !!delLink, rdv_link: rdvLink, tipo_accion: tipoAccion });
  }

  if (elegido) {
    paso("REGLA_POR_HISTORIAL", `Asignada a ${elegido.nombreVendedor} por historial, sin ruleta`, { vendedor: elegido.vendedor });
  } else if (delLink) {
    elegido = delLink;
    via = "LINK";
    candidatos = [delLink];
    paso("REGLA_POR_LINK", `Asignada a ${delLink.nombreVendedor} por su link personalizado, sin ruleta`, { vendedor: delLink.vendedor });
  } else {
    const enRuleta = vendedores.filter((v) => v.ruleta);
    if (!enRuleta.length) return fallo("REGLA_HAY_RULETA", `El programa ${e.codigoCrm} no tiene vendedores disponibles en ruleta`, { respuesta: false, disponibles: vendedores.length });
    paso("REGLA_HAY_RULETA", `Sí: ${enRuleta.length} vendedores con ruleta activa`, { respuesta: true, en_ruleta: enRuleta.map((v) => ({ vendedor: v.vendedor, esfuerzo: v.esfuerzo, peso: v.peso })) });
    maximo = Math.max(...enRuleta.map((v) => v.esfuerzo));
    candidatos = enRuleta.filter((v) => v.esfuerzo === maximo);
    elegido = candidatos[Math.floor((e.azar ?? Math.random)() * candidatos.length)];
    paso(
      "REGLA_RULETA",
      candidatos.length > 1 ? `Empate con esfuerzo ${maximo} entre ${candidatos.length} vendedores: salió ${elegido.nombreVendedor} (${elegido.vendedor}) al azar` : `${elegido.nombreVendedor} (${elegido.vendedor}) tiene el mayor esfuerzo (${maximo})`,
      { mayor_esfuerzo: maximo, empatados: candidatos.map((c) => c.vendedor), elegido: elegido.vendedor },
    );
  }

  const candidatosSet = new Set(candidatos.map((c) => c.vendedor));
  for (const a of auditoria.vendedores) {
    if (a.vendedor === elegido.vendedor) a.resultado = via === "HISTORIAL" ? "ELEGIDA por historial" : via === "LINK" ? "ELEGIDA por su link personalizado" : "ELEGIDA por ruleta";
    else if (a.resultado) continue;
    else if (via === "HISTORIAL") a.resultado = "Disponible: no era dueña de un lead anterior";
    else if (via === "LINK") a.resultado = "Disponible: el lead llegó por el link de otra asesora";
    else if (!a.ruleta) a.resultado = "No considerada: sin ruleta activa";
    else if (candidatosSet.has(a.vendedor)) a.resultado = `Empató con esfuerzo ${maximo}: no salió en el sorteo`;
    else a.resultado = `No elegida: esfuerzo ${a.esfuerzo}, menor que ${maximo}`;
  }

  const resumenAsesor = armarResumen({
    auditoria,
    elegido,
    via,
    origen:
      tipoAccion === "TR_VENTAS"
        ? `Origen del lead: Comercial (TR Ventas), link personalizado${rdvLink ? ` de ${auditVendedor.get(rdvLink)?.nombre ?? "un asesor que ya no está en este programa"}` : " de un asesor"}.`
        : "Origen del lead: Marketing (TR Marketing), link genérico, sin apuntar a un asesor.",
    motivoLink: tipoAccion === "TR_VENTAS" ? "el lead llegó por su link personalizado" : "Eloqua lo indicó como asesor sugerido",
    empatados: candidatos.length,
    candidatos: candidatosSet,
    revisados: historial,
    programa: `Programa: ${delPrograma[0].programa} · Cartera: ${e.programa.cartera} · Jefe de producto: ${e.programa.jp} · Grado: ${e.programa.grado}`,
    pasos: [
      `Se revisaron ${delPrograma.length} asesores del programa: ${vendedores.length} ${vendedores.length === 1 ? "podía" : "podían"} participar${enVacaciones.length ? ` (${enVacaciones.length} de vacaciones ${enVacaciones.length === 1 ? "quedó" : "quedaron"} fuera)` : ""}.`,
      `Leads del contacto en el último año: ${e.historial.length}.`,
      !conVentaCruzada
        ? `Solo se tomaron en cuenta sus leads de esta misma cartera. Leads por revisar: ${historial.length}.`
        : esCvc
          ? `También se tomaron en cuenta sus leads de carteras relacionadas. Leads por revisar: ${historial.length}, con prioridad: ${historial.filter((l) => posiciones.has(l.leadId)).length} (van primero).`
          : `Se tomaron en cuenta todos sus leads anteriores. Leads por revisar: ${historial.length}.`,
      ...(aplicaGr1 ? ["Como es la primera vez que se le asigna asesor a este contacto, se dio preferencia a sus leads de esta cartera."] : []),
      via === "HISTORIAL"
        ? `Se buscó en orden si algún asesor anterior seguía disponible: ${elegido.nombreVendedor} sí lo estaba.`
        : historial.length
          ? "Se buscó en orden si algún asesor anterior seguía disponible: ninguno lo estaba."
          : "No había leads anteriores que revisar, así que no había un asesor anterior.",
      ...(via === "LINK" ? [tipoAccion === "TR_VENTAS" ? `El lead llegó por el link personalizado de ${elegido.nombreVendedor}, que estaba disponible.` : `Eloqua indicó a ${elegido.nombreVendedor} como asesor sugerido, y estaba disponible.`] : []),
      ...(via === "RULETA" && rdvLink ? [tipoAccion === "TR_VENTAS" ? "El asesor del link personalizado no estaba disponible en este programa." : "El asesor sugerido por Eloqua no estaba disponible en este programa."] : []),
      ...(via === "RULETA"
        ? [`Se repartió por turnos entre ${vendedores.filter((v) => v.ruleta).length} asesores: gana quien tiene más turnos disponibles (${maximo})${candidatos.length > 1 ? ` y, si hay empate, por sorteo` : ""}.`]
        : []),
    ],
    leadsPorId: new Map(e.historial.map((l) => [l.leadId, l])),
  });

  const prioridad = e.carteras.some((c) => c.clave === clave && c.vendedor === elegido.vendedor && c.safe);
  return { ok: true, rdv: elegido.vendedor, email: elegido.email, via, prioridad, carteraJPKey: clave, actividad, resumenAsesor, candidatos: candidatos.map((c) => c.vendedor), traza, auditoria };
}
