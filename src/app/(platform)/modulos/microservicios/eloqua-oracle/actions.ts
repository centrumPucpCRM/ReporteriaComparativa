"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireUser } from "@/components/data-table/createTableActions";
import { COOKIE_AMBIENTE, normalizarDni, resumenEvento, type Ambiente, type PasoId } from "@/lib/eloqua-oracle";
import { FORMULARIOS, faltantes, payloadDeFormulario, type FormularioId } from "@/lib/eloqua-oracle-formularios";
import { ejecutarIdentidad, type EventoPaso, type QuePrueba, type ResultadoIdentidad } from "@/lib/identidad/pasos";
import { probarPasoUnitario, type EntradaPrueba } from "@/lib/identidad/unitarios";
import { leerManifest } from "@/lib/identidad/padron";
import { programasPorCodigo } from "@/lib/oracle-crm";
import { apiReniecConfigurada } from "@/lib/identidad/externa";
import { sincronizarExcels } from "@/lib/regla-ventas/sincronizar";
import * as repo from "./_lib/repo";
import { crearYEjecutar, ejecutarDesdePaso, resumen, type LeadPrueba, type PasoInicio } from "./_lib/identidad";
import { probarPasoContactoLead as pruebaPaso, type EntradaPaso, type PasoContactoLead, type ResultadoPaso } from "./_lib/contacto-lead";
import { TELEFONO_PRUEBA, probarVentaActiva, type PruebaInfobip } from "./_lib/infobip";
import { procesarPendientes } from "./_lib/procesador";

const BASE = "/modulos/microservicios/eloqua-oracle";

type Resultado = { ok: true; mensaje: string } | { ok: false; error: string };

/**
 * `revalidar = false`: no vuelve a armar la página en el servidor antes de responder. Para acciones del dashboard que ya
 * se reflejan solas por los avisos en vivo: con Supabase lento, esa recarga dejaba el botón cargando mucho rato y
 * encolaba la siguiente acción.
 */
async function ejecutar(fn: (ambiente: Ambiente, usuario: string) => Promise<string>, revalidar = true): Promise<Resultado> {
  try {
    const user = await requireUser();
    const ambiente = await repo.leerAmbiente();
    const mensaje = await fn(ambiente, user.email ?? user.id);
    if (revalidar) revalidatePath(BASE, "layout");
    return { ok: true, mensaje: ambiente === "demo" ? `${mensaje} (Demo: no se guardó nada)` : mensaje };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Los últimos pasos de una solicitud, uno por línea, para la tarjeta de su ficha en el lienzo (al pasar el mouse):
 * «Último: Validar teléfono · OK · 17,2 s · válido · hace 20 s».
 */
export async function ultimosPasosFicha(id: number): Promise<string[]> {
  await requireUser();
  const ambiente = await repo.leerAmbiente();
  const eventos = await repo.ultimosEventos(ambiente, id, 3);
  const hace = (iso: string) => {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return `hace ${s} s`;
    if (s < 3600) return `hace ${Math.round(s / 60)} min`;
    if (s < 86_400) return `hace ${Math.round(s / 3600)} h`;
    return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  };
  return eventos.length ? eventos.map((e, i) => `${i === 0 ? "Último paso" : "Antes"}: ${resumenEvento(e)} · ${hace(e.created_at)}`) : ["Todavía no tiene pasos registrados."];
}

export async function cambiarAmbiente(ambiente: Ambiente): Promise<void> {
  await requireUser();
  (await cookies()).set(COOKIE_AMBIENTE, ambiente, { path: BASE, sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  revalidatePath(BASE, "layout");
}

/** Escribe de verdad en los tres ambientes, Demo incluido: las tablas de la regla de ventas son una sola. */
export async function sincronizarExcelsReglaVentas(): Promise<Resultado> {
  try {
    await requireUser();
    const r = await sincronizarExcels();
    revalidatePath(BASE, "layout");
    return { ok: true, mensaje: `Sincronizado: ${r.esfuerzo} esfuerzos y ${r.distribucion} filas de distribución` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** URL base de esta app, para que el procesador pueda relanzarse. */
async function origenApp(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

/** Procesa la cola después de responder; en Demo no hay cola real. */
const procesarDespues = async (ambiente: Ambiente) => {
  if (ambiente === "demo") return;
  const origen = await origenApp();
  after(() => procesarPendientes(ambiente, origen));
};

/** Botón «Procesar ahora» de la cola: destraba lo que haya quedado pendiente. */
export async function procesarCola(): Promise<Resultado> {
  return ejecutar(async (amb) => {
    if (amb === "demo") return "En Demo no hay cola real";
    await procesarDespues(amb);
    return "Procesando la cola: actualiza en unos segundos";
  });
}

export interface CasoCola {
  /** Pestaña de «+ Probar un caso»: el simple o uno de los 4 formularios de Eloqua. */
  formulario: FormularioId;
  /** Lo llenado, con los nombres de campo del formulario. */
  valores: Record<string, string>;
  programa: string;
  tipoAccion?: string;
  rdvLink?: string;
}

/**
 * «+ Probar un caso» en Test: una solicitud real en la cola, con el mismo proceso que las de Eloqua. El payload se
 * arma con `payloadDeFormulario`, el mismo contrato que debe mandar el webhook de Eloqua.
 */
export async function encolarCasoPrueba(c: CasoCola): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    if (amb !== "test") throw new Error("Los casos de prueba solo se guardan en el ambiente Test.");
    if (!FORMULARIOS[c.formulario]) throw new Error(`Formulario desconocido: ${c.formulario}`);
    const falta = faltantes(c.formulario, c.valores);
    if (falta.length) throw new Error(`Faltan campos obligatorios del formulario: ${falta.join(", ")}`);
    if (!c.programa.trim()) throw new Error("Falta el código CRM del programa.");
    const payload: Record<string, unknown> = {
      ...payloadDeFormulario(c.formulario, c.valores, { programa: c.programa.trim(), tipoAccion: c.tipoAccion, rdvLink: c.rdvLink, celularPorDefecto: TELEFONO_PRUEBA }),
      _prueba: { creada_por: usuario, desde: "plataforma", formulario: c.formulario },
    };
    const dni = String(payload.dni ?? "");
    if (!dni) throw new Error("Falta el número de documento.");
    const [id] = await repo.encolar(amb, "plataforma", [{ dni: normalizarDni(dni), payload }]);
    await procesarDespues(amb);
    return `Solicitud #${id} (${FORMULARIOS[c.formulario].titulo}) guardada en la cola: puedes recargar la página, el avance no se pierde`;
  });
}

export async function reintentarSolicitudes(ids: number[]): Promise<Resultado> {
  return ejecutar(async (amb) => {
    const n = await repo.reintentar(amb, ids);
    await procesarDespues(amb);
    return `${n} solicitud(es) vuelven a la cola`;
  });
}

/**
 * «Código CRM inactivo» → poner el código correcto: lo valida en Oracle en el momento (que exista y esté Activo) y, si
 * pasa, la solicitud retoma el flujo desde Validar, que lo vuelve a comprobar. Acepta varios códigos (con «::», coma o
 * espacio).
 */
export async function corregirCodigoCrm(id: number, texto: string): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    const codigos = [...new Set(texto.split(/::|[,;\s]+/).map((c) => c.replace(/\D/g, "")).filter(Boolean))];
    if (!codigos.length) throw new Error("Escribe el código CRM (solo números).");
    const catalogo = await programasPorCodigo(codigos);
    const malos = codigos
      .map((c) => ({ c, p: catalogo.get(c) }))
      .filter((x) => x.p?.estado !== "Activo")
      .map((x) => `${x.c}: ${!x.p ? "no existe en el catálogo de Oracle" : x.p.estado ? `está ${x.p.estado}` : "no tiene estado"}`);
    if (malos.length) throw new Error(`No se retomó: ${malos.join(" · ")}.`);
    if (amb === "demo") return `Demo: ${codigos.join(", ")} es válido, pero no se guarda nada`;
    // Ya quedó en la cola (PENDIENTE desde Validar). El evento y el proceso van después de responder.
    const evento = await repo.corregirCodigoCrm(amb, id, codigos, usuario);
    const origen = await origenApp();
    after(async () => {
      await repo.registrarEventos(amb, id, [evento]).catch((e) => console.error("[eloqua-oracle] evento de corrección:", e));
      await procesarPendientes(amb, origen);
    });
    return `Código corregido a ${codigos.map((c) => `${catalogo.get(c)!.nombre} (${c})`).join(", ")}: la solicitud #${id} retoma el flujo desde Validar`;
  }, false);
}

/** Archivar (sacar del lienzo) o desarchivar una solicitud. No cambia su estado ni la procesa. */
export async function archivarSolicitud(id: number, archivar: boolean): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    if (amb === "demo") return archivar ? `#${id} se archivaría` : `#${id} se desarchivaría`;
    const evento = await repo.cambiarArchivo(amb, id, archivar, usuario);
    after(() => repo.registrarEventos(amb, id, [evento]).catch((e) => console.error("[eloqua-oracle] evento de archivo:", e)));
    return archivar ? `#${id} archivada: ya no se ve en el lienzo` : `#${id} desarchivada: vuelve al lienzo`;
  });
}

export async function reintentarPaso(paso: string): Promise<Resultado> {
  return ejecutar(async (amb) => {
    const n = await repo.reintentarPorPaso(amb, paso);
    await procesarDespues(amb);
    return `${n} solicitud(es) detenidas en ese paso vuelven a la cola`;
  });
}

export async function descartarSolicitudes(ids: number[]): Promise<Resultado> {
  return ejecutar(async (amb) => `${await repo.descartar(amb, ids)} solicitud(es) descartadas`);
}

export async function marcarRevisado(id: number): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    await repo.marcarDuplicadoRevisado(amb, id, usuario);
    return "Duplicado marcado como revisado";
  });
}

/** Umbral de "¿Alguno ≥X% en Oracle?" en %, 1–100. Vacío = vuelve al 80% por defecto. */
export async function guardarUmbralDni(porcentaje: string): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    const t = porcentaje.trim().replace(",", ".").replace("%", "");
    if (!t) {
      await repo.guardarUmbralDni(amb, null, usuario);
      return "Umbral borrado: se usa el 80% por defecto";
    }
    const n = Number(t);
    if (!Number.isFinite(n) || n < 1 || n > 100) throw new Error("El umbral debe ser un porcentaje entre 1 y 100");
    await repo.guardarUmbralDni(amb, Math.round(n * 10) / 1000, usuario);
    return `Umbral guardado: ${n}%`;
  });
}

export async function reanudar(): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => {
    await repo.reanudarCola(amb, usuario);
    return "Cola reanudada";
  });
}

// ─── Pasos de identidad (Validar DNI / Validar RUC) ──────────────────────────

/** Mueve una solicitud atorada a Validar correo, Validar DNI o Validar RUC y ejecuta los pasos desde ahí. */
export async function ejecutarDesde(id: number, paso: PasoInicio): Promise<Resultado> {
  return ejecutar(async (amb, usuario) => resumen(await ejecutarDesdePaso(amb, id, paso, usuario)));
}

/** Prueba unitaria de un nodo del lienzo: corre solo ese paso, sin tocar la cola. */
export async function probarPaso(paso: PasoId, entrada: EntradaPrueba): Promise<{ ok: true; eventos: EventoPaso[] } | { ok: false; error: string }> {
  try {
    await requireUser();
    const umbral = await repo.leerUmbralDni(await repo.leerAmbiente());
    return { ok: true, eventos: await probarPasoUnitario(paso, entrada, umbral) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type ResultadoPrueba =
  | { ok: true; r: ResultadoIdentidad; solicitudId: number | null }
  | { ok: false; error: string };

/**
 * Prueba unitaria de los pasos con un lead escrito a mano. `guardar` crea además una solicitud de
 * prueba en la cola de Test (para verla en el lienzo); sin guardar no escribe nada.
 */
export async function probarIdentidad(lead: LeadPrueba, que: QuePrueba, guardar: boolean): Promise<ResultadoPrueba> {
  try {
    const user = await requireUser();
    if (!lead.dni.trim() && ["DNI", "AMBOS", "TODO"].includes(que)) return { ok: false, error: "Falta el DNI" };
    if (!lead.ruc.trim() && que === "RUC") return { ok: false, error: "Falta el RUC" };
    if (que === "CORREO" && !lead.correo.trim()) return { ok: false, error: "Falta el correo" };
    if (que === "TELEFONO" && !lead.celular.trim()) return { ok: false, error: "Falta el celular" };
    if (que === "CONTACTO" && !lead.correo.trim() && !lead.celular.trim()) return { ok: false, error: "Falta el correo o el celular" };
    const ambiente = await repo.leerAmbiente();
    if (guardar && !lead.programa.trim()) return { ok: false, error: "Falta el programa: escribe un código CRM de un programa Activo en Oracle (Validar lo revisa en el catálogo)" };
    if (guardar) {
      const { id, r } = await crearYEjecutar(ambiente, lead, que, user.email ?? user.id);
      revalidatePath(BASE, "layout");
      return { ok: true, r, solicitudId: id };
    }
    // Prueba unitaria: el WhatsApp va al número escrito (el número de prueba solo se fuerza en la cola de Test).
    return { ok: true, r: await ejecutarIdentidad(lead, que, { umbralDni: await repo.leerUmbralDni(ambiente) }), solicitudId: null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ─── Paso Infobip (InfobipExt /sales/active) ──────────────────────────────────

/** Corre el flujo de venta activa del InfobipExt desplegado para un lead de prueba (contacto con tu celular). */
export async function probarInfobip(leadNumber: string): Promise<{ ok: true; r: PruebaInfobip } | { ok: false; error: string }> {
  try {
    await requireUser();
    if (!/^\d+$/.test(leadNumber.trim())) return { ok: false, error: "Escribe el LeadNumber (solo números)" };
    return { ok: true, r: await probarVentaActiva(leadNumber) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ─── Contacto y lead ──────────────────────────────────────────────────────────

const PASOS_CON_PRUEBA: PasoContactoLead[] = ["UNIFICAR_CONTACTOS", "CREAR_CONTACTO", "ACTUALIZAR_CONTACTO", "EXISTE_LEAD", "OBTENER_RDV", "CREAR_LEAD", "ACTUALIZAR_LEAD", "CREAR_ACTIVIDAD", "PRIORIDAD"];

/** Prueba unitaria de un paso. `ejecutar = false` solo muestra lo que haría; true escribe en Oracle (solo en tu contacto). */
export async function probarPasoContactoLead(paso: PasoContactoLead, entrada: EntradaPaso, ejecutar: boolean): Promise<{ ok: true; r: ResultadoPaso } | { ok: false; error: string }> {
  try {
    await requireUser();
    if (!PASOS_CON_PRUEBA.includes(paso)) return { ok: false, error: "Ese paso no tiene prueba" };
    if (!entrada.dni?.trim()) return { ok: false, error: "Falta el DNI" };
    return { ok: true, r: await pruebaPaso(paso, entrada, ejecutar) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface EstadoServicioIdentidad {
  cargado: boolean;
  fechaFuente: string | null;
  generadoEn: string | null;
  personas: number | null;
  empresas: number | null;
  fuenteExterna: string;
}

export async function estadoServicioIdentidad(): Promise<EstadoServicioIdentidad> {
  await requireUser();
  const m = await leerManifest().catch(() => null);
  return {
    cargado: !!m,
    fechaFuente: m?.fecha_fuente ?? null,
    generadoEn: m?.generado_en ?? null,
    personas: m?.conteos?.dni ?? null,
    empresas: m?.conteos?.ruc ?? null,
    fuenteExterna: apiReniecConfigurada() ? process.env.DNI_API_NOMBRE || "API RENIEC" : "eldni.com (no responde desde Vercel)",
  };
}
