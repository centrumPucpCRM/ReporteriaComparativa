/**
 * Procesa la cola Eloqua → Oracle en Vercel (server-only), igual en Prod y Test: identidad y, si pasa,
 * contacto, lead e Infobip. Cada paso queda en Supabase, así el avance sobrevive a recargar la página.
 *
 * Se lanza con `after()` al recibir una solicitud o al reintentar. reclamar_solicitud garantiza que nunca
 * corran dos del mismo DNI; la que tuvo que esperar la toma quien termine la primera.
 */
import { createHmac } from "node:crypto";
import { PASOS, campoPayload, tipoAccionDePayload, type Ambiente, type PasoId, type Solicitud, type TipoError } from "@/lib/eloqua-oracle";
import type { EventoPaso } from "@/lib/identidad/pasos";
import { avisosEnviados } from "./aviso";
import { ejecutarFlujoReal } from "./flujo-real";
import { etapaIdentidad } from "./identidad";
import { TELEFONO_PRUEBA, TELEFONOS_FICTICIOS_TEST } from "./infobip";
import * as repo from "./repo";
import { urlPropia } from "@/lib/url-propia";
import { estadoEntrega } from "@/lib/identidad/entrega-whatsapp";

type AmbienteReal = Exclude<Ambiente, "demo">;

/** No se toma una solicitud nueva pasado este tiempo: una completa puede tardar hasta unos 230 s y el límite es 300 s. */
const TOPE_PARA_TOMAR_MS = 60_000;
/** En local no hay límite de tiempo: se sigue con la cola sin relanzar. */
const EN_VERCEL = !!process.env.VERCEL;

/**
 * Token del relanzamiento interno: un HMAC del service role, que ya está en el servidor. No depende de
 * ninguna variable extra y nunca viaja la clave en sí.
 */
export function tokenRelanzar(): string {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!base) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
  return createHmac("sha256", base).update("eloqua-oracle/procesar").digest("hex");
}
/** Si Supabase falla, se espera esto y se relanza igual (como máximo MAX_RELANZAR_TRAS_ERROR veces seguidas). */
const ESPERA_TRAS_ERROR_MS = 20_000;
const MAX_RELANZAR_TRAS_ERROR = 10;
/** Más que cualquier ejecución: lo que siga EN_PROCESO después de esto se cortó. */
const MINUTOS_HUERFANA = 10;

const NIVEL = Object.fromEntries(PASOS.map((p) => [p.id, p.nivel])) as Record<PasoId, "solicitud" | "programa">;
const TIPOS_ERROR: TipoError[] = ["VALIDACION", "TEMPORAL", "PERMANENTE", "AUTENTICACION"];
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Candado de Test (Oracle es uno solo): solo pasan tu celular, uno ficticio de TELEFONOS_FICTICIOS_TEST o ninguno, para
 * no escribirle nunca a un número real ajeno. En Prod no hay candado: se procesa todo (03/12/2026, pedido del usuario).
 */
function candado(ambiente: AmbienteReal, s: Solicitud): string | null {
  if (ambiente === "prod") return null;
  const celular = campoPayload(s.payload, "MobileNumber").replace(/\D/g, "");
  if (!celular) return null;
  const nueve = celular.slice(-9);
  if (nueve === TELEFONO_PRUEBA.slice(-9) || TELEFONOS_FICTICIOS_TEST.some((f) => f.slice(-9) === nueve)) return null;
  return `Candado de Test: solo se procesan solicitudes con tu celular (${TELEFONO_PRUEBA}), uno ficticio (${TELEFONOS_FICTICIOS_TEST.join(", ")}) o sin celular. No se envió nada ni se tocó Oracle.`;
}

async function etapaLeads(ambiente: AmbienteReal, s: Solicitud): Promise<void> {
  const identidad = s.payload._identidad as { dni?: string; nombres?: string; apellido_paterno?: string; apellido_materno?: string } | undefined;
  const yaListos = (await repo.programasDeSolicitud(ambiente, s.id)).filter((p) => p.estado === "OK");

  // Los eventos se escriben en orden aunque el flujo no espere a cada uno.
  let cadena: Promise<void> = Promise.resolve();
  let errorGuardando: unknown = null;
  const enOrden = (f: () => Promise<void>) => {
    cadena = cadena.then(f).catch((e) => void (errorGuardando ??= e));
  };
  let programa: { id: number; codigo: string } | null = null;
  const ids = new Map<string, number>();
  let orden = yaListos.length;

  const r = await ejecutarFlujoReal(
    {
      ambiente,
      dni: identidad?.dni || s.dni,
      programa: campoPayload(s.payload, "CTRSalesPrograma_c"),
      correo: campoPayload(s.payload, "EmailAddress"),
      correoValido: s.correo_valido ?? null,
      telefonoValido: s.telefono_valido ?? null,
      identidad: identidad?.nombres ? { dni: identidad.dni || s.dni, nombres: identidad.nombres, apellidoPaterno: identidad.apellido_paterno ?? "", apellidoMaterno: identidad.apellido_materno ?? "" } : null,
      tipoAccion: tipoAccionDePayload(s.payload),
      rdvLink: campoPayload(s.payload, "CTREloquaRDV_c"),
      payload: s.payload,
      omitirProgramas: yaListos.map((p) => p.codigo_crm),
    },
    {
      programa: async (codigo) => {
        await cadena;
        const id = await repo.iniciarPrograma(ambiente, s.id, codigo, orden++);
        ids.set(codigo, id);
        programa = { id, codigo };
      },
      inicio: (paso) => {
        const actual = programa;
        enOrden(async () => {
          await repo.actualizarSolicitud(ambiente, s.id, { paso_actual: paso });
          if (actual && NIVEL[paso] === "programa") await repo.actualizarPrograma(ambiente, actual.id, { paso_actual: paso });
        });
      },
      fin: (evento: EventoPaso) => {
        const actual = programa;
        enOrden(() => repo.registrarEventoPrograma(ambiente, s.id, NIVEL[evento.paso] === "programa" ? (actual?.id ?? null) : null, evento));
      },
      duplicado: (registro) => enOrden(() => repo.guardarDuplicado(ambiente, s.id, identidad?.dni || s.dni, registro)),
    },
  );
  await cadena;
  if (errorGuardando) throw errorGuardando;

  for (const l of r.leads) {
    const id = ids.get(l.codigoCrm);
    if (id) await repo.actualizarPrograma(ambiente, id, { estado: "OK", accion: l.accion, lead_id: l.leadId, lead_number: l.leadNumber, rdv_party_number: l.rdvPartyNumber, conversacion_infobip_id: l.conversationId });
  }

  if (r.ok) {
    await repo.registrarEventoPrograma(ambiente, s.id, null, { paso: "FINALIZAR", resultado: "OK", duracion_ms: 0, detalle: { motivo: r.motivo } });
    await repo.actualizarSolicitud(ambiente, s.id, { estado: "OK", paso_actual: "FINALIZAR", error_paso: null, error_tipo: null, error_motivo: null, error_detalle: null, procesado_at: new Date().toISOString() });
    return;
  }

  const actual = programa as { id: number; codigo: string } | null;
  if (actual && !r.leads.some((l) => l.codigoCrm === actual.codigo)) await repo.actualizarPrograma(ambiente, actual.id, { estado: "ERROR", error_paso: r.pasoFinal, error_motivo: r.motivo });
  const tipo = r.eventos.findLast((e) => e.resultado === "ERROR")?.detalle.error_tipo;
  await repo.actualizarSolicitud(ambiente, s.id, {
    estado: r.leads.length || yaListos.length ? "PARCIAL" : "ERROR",
    paso_actual: r.pasoFinal,
    error_paso: r.pasoFinal,
    error_tipo: TIPOS_ERROR.includes(tipo as TipoError) ? (tipo as TipoError) : "TEMPORAL",
    error_motivo: r.motivo,
  });
}

/**
 * Segunda consulta del WhatsApp de prueba antes de crear el contacto y el lead (11/12/2026): si Validar teléfono no vio la
 * entrega en su espera pero ahora Infobip la confirma, el teléfono pasa a válido (se escribe en Oracle, suma al puntaje y
 * el aviso al asesor lo muestra bien). Un rechazo real de WhatsApp no cambia nada.
 */
async function reconfirmarTelefono(ambiente: AmbienteReal, s: Solicitud): Promise<Solicitud> {
  if (s.telefono_valido !== false || !s.telefono_prueba_id) return s;
  const t0 = Date.now();
  const e = await estadoEntrega(s.telefono_prueba_id).catch(() => null);
  if (e?.grupo !== "DELIVERED") return s;
  await repo.actualizarSolicitud(ambiente, s.id, { telefono_valido: true });
  await repo.registrarEventoPrograma(ambiente, s.id, null, {
    paso: "VALIDAR_TELEFONO",
    resultado: "OK",
    duracion_ms: Date.now() - t0,
    detalle: {
      valido: true,
      reconfirmado: true,
      message_id: s.telefono_prueba_id,
      entrega: { estado: e.grupo, nombre: e.nombre, fuente: e.fuente },
      motivo: "WhatsApp confirmó la entrega después de la primera espera: el teléfono es válido",
    },
  });
  return { ...s, telefono_valido: true };
}

async function procesarUna(ambiente: AmbienteReal, tomada: Solicitud): Promise<void> {
  let s = tomada;
  try {
    const bloqueo = candado(ambiente, s);
    if (bloqueo) {
      await repo.actualizarSolicitud(ambiente, s.id, { estado: "ERROR", paso_actual: "VALIDAR", error_paso: "VALIDAR", error_tipo: "PERMANENTE", error_motivo: bloqueo });
      return;
    }
    if (!s.payload._identidad) {
      if (!(await etapaIdentidad(ambiente, s))) return;
      // Pasó: quedó PENDIENTE con su identidad. Se retoma aquí mismo, sin esperar otro disparo.
      const retomada = await repo.tomarSolicitud(ambiente, s.id, "EXISTE_LEAD");
      if (!retomada) return;
      s = retomada;
    }
    s = await reconfirmarTelefono(ambiente, s);
    await etapaLeads(ambiente, s);
  } catch (e) {
    await repo.actualizarSolicitud(ambiente, s.id, { estado: "ERROR", error_paso: s.paso_actual ?? "VALIDAR", error_tipo: "TEMPORAL", error_motivo: mensaje(e) }).catch((e2) => console.error(`[eloqua-oracle/${ambiente}] #${s.id}:`, mensaje(e2)));
  }
}

/**
 * Lanza otra ejecución en una función nueva (con su propio tiempo): la ruta responde enseguida y procesa
 * después, así que solo se espera esa respuesta.
 */
async function relanzar(ambiente: AmbienteReal, origen: string, erroresSeguidos = 0): Promise<void> {
  try {
    const r = await fetch(`${urlPropia(origen)}/api/eloqua-oracle/${ambiente}/procesar`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenRelanzar()}`, "X-Errores-Seguidos": String(erroresSeguidos) },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) console.error(`[eloqua-oracle/${ambiente}] El relanzamiento respondió ${r.status}`);
  } catch (e) {
    console.error(`[eloqua-oracle/${ambiente}] No se pudo relanzar la cola:`, mensaje(e));
  }
}

/**
 * Atiende la cola hasta vaciarla o quedarse sin tiempo. Si se queda sin tiempo con pendientes (por ejemplo,
 * una del mismo DNI que esperó a la anterior), se relanza en otra ejecución: nada queda esperando un disparo.
 * `origen` = la URL base de esta app. Si Supabase falla (lento o caído un momento), la cola no queda parada:
 * espera ESPERA_TRAS_ERROR_MS y se relanza, hasta MAX_RELANZAR_TRAS_ERROR veces seguidas (`erroresSeguidos`).
 */
export async function procesarPendientes(ambiente: AmbienteReal, origen: string, erroresSeguidos = 0): Promise<void> {
  const t0 = Date.now();
  let siguiente: "NADA" | "SEGUIR" | "TRAS_ERROR" = "NADA";
  try {
    if (await repo.colaPausada(ambiente)) return;
    await repo.liberarHuerfanas(ambiente, MINUTOS_HUERFANA);
    while (!EN_VERCEL || Date.now() - t0 < TOPE_PARA_TOMAR_MS) {
      const s = await repo.reclamarSolicitud(ambiente);
      // null: vacía, o lo que queda es de un DNI que otra ejecución está procesando (esa la tomará).
      if (!s) return;
      await procesarUna(ambiente, s);
    }
    if (await repo.hayPendientes(ambiente)) siguiente = "SEGUIR";
  } catch (e) {
    console.error(`[eloqua-oracle/${ambiente}] No se pudo procesar la cola:`, mensaje(e));
    if (EN_VERCEL && erroresSeguidos < MAX_RELANZAR_TRAS_ERROR) siguiente = "TRAS_ERROR";
  } finally {
    await avisosEnviados();
  }
  if (siguiente === "SEGUIR") await relanzar(ambiente, origen);
  if (siguiente === "TRAS_ERROR") {
    await new Promise((r) => setTimeout(r, ESPERA_TRAS_ERROR_MS));
    await relanzar(ambiente, origen, erroresSeguidos + 1);
  }
}

/**
 * Reintento automático de los crons diarios: devuelve a la cola lo detenido por un error del sistema y la procesa en una
 * ejecución aparte (con su propio tiempo). Nunca lanza: un fallo aquí no debe afectar al cron que lo llama.
 */
export async function reintentarDesdeCron(origen: string): Promise<void> {
  try {
    if (await repo.colaPausada("prod")) return console.log("[eloqua-oracle/reintentos] La cola está pausada: no se reintenta nada");
    const ids = await repo.reintentarDetenidas("prod");
    console.log(`[eloqua-oracle/reintentos] ${ids.length} vuelven a la cola: ${ids.join(", ")}`);
    await avisosEnviados();
    // Siempre se lanza: también retoma lo que quedó PENDIENTE o cortado a la mitad.
    await relanzar("prod", origen);
  } catch (e) {
    console.error("[eloqua-oracle/reintentos]", mensaje(e));
  }
}
