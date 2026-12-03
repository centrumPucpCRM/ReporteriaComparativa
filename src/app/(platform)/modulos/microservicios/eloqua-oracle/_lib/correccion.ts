/**
 * Corrección por el cliente (server-only). Ver la parte pura en src/lib/eloqua-oracle-correccion.ts.
 *
 *   La identidad no pasa → `avisarCorreccion`: abre (o reutiliza) el seguimiento, guarda en `payload._correccion` qué
 *   se le pide y por qué, y envía el correo con el enlace. La solicitud queda EN ESPERA en NOTIFICAR_DNI / _RUC.
 *
 *   El cliente envía la página → `aplicarCorreccionCliente`: reemplaza solo esos campos (el antes y después queda en
 *   `_correcciones`), registra «Desatorar solicitud» y vuelve a correr la identidad desde Validar DNI, en la MISMA
 *   solicitud. Si pasa, queda PENDIENTE y el procesador la sigue (contacto, lead, Infobip); si no, la página le
 *   muestra el nuevo motivo.
 */
import { CORREO_AVISO_PRUEBA } from "./flujo-real";
import { campoPayload, type Ambiente, type Solicitud } from "@/lib/eloqua-oracle";
import {
  MAX_INTENTOS_PAGINA,
  PASO_AVISO,
  PASO_REANUDAR,
  PASO_REVALIDAR,
  aplicarCorreccion,
  camposCorreccion,
  codigoValido,
  correoCorreccion,
  enlaceCorreccion,
  intentosDe,
  motivoDePaso,
  nuevoCodigo,
  porqueCliente,
  validarCorreccion,
  type CampoCorreccion,
  type CorreccionAbierta,
  type MotivoCorreccion,
} from "@/lib/eloqua-oracle-correccion";
import { enviarCorreoSmtp } from "@/lib/correo-smtp";
import type { ResultadoIdentidad } from "@/lib/identidad/pasos";
import * as repo from "./repo";

type AmbienteReal = Exclude<Ambiente, "demo">;

const nombreDe = (p: Record<string, unknown>) => [campoPayload(p, "FirstName"), campoPayload(p, "LastName")].filter(Boolean).join(" ");

/**
 * La identidad no pasó: deja la corrección abierta y avisa al cliente por correo. `avisar = false` cuando el cliente
 * está en la página (envió una corrección que todavía no coincide): ahí ve el motivo, no hace falta otro correo.
 * Devuelve el texto para `error_motivo` y el payload actualizado (lo guarda quien llama, junto con el estado).
 */
export async function avisarCorreccion(
  ambiente: AmbienteReal,
  s: Solicitud,
  r: ResultadoIdentidad,
  avisar: boolean,
): Promise<{ codigo: string; payload: Record<string, unknown>; resumen: string }> {
  const motivo = motivoDePaso(r.pasoFinal);
  const validacion = r.eventos.findLast((e) => e.paso === PASO_REVALIDAR[motivo])?.detalle;
  const porque = porqueCliente(motivo, validacion);
  const previa = s.payload._correccion as CorreccionAbierta | undefined;

  // Si la anterior era por el otro motivo (p. ej. el DNI ya pasó y ahora falla el RUC), esa quedó resuelta.
  if (previa && previa.motivo !== motivo) await repo.actualizarSeguimiento(ambiente, previa.codigo, { estado: "RESUELTO", resuelto_por_id: s.id });
  const mismo = previa?.motivo === motivo ? previa : undefined;
  const codigo = mismo?.codigo ?? nuevoCodigo();
  if (!mismo) await repo.crearSeguimiento(ambiente, { codigo, solicitudId: s.id, dni: s.dni, motivo });

  const abierta: CorreccionAbierta = { codigo, motivo, porque, abierta_at: mismo?.abierta_at ?? new Date().toISOString() };
  const payload = { ...s.payload, _correccion: abierta };
  const paso = PASO_AVISO[motivo];
  // Test: el correo al cliente va siempre al correo de prueba (nunca a un cliente real). Prod: al cliente.
  const correoCliente = campoPayload(payload, "EmailAddress");
  const correo = ambiente === "prod" || !correoCliente ? correoCliente : CORREO_AVISO_PRUEBA();
  const base = { seguimiento: codigo, motivo_cliente: porque };
  let resumen: string;

  if (!avisar) {
    // El correo ya se envió antes: el paso sigue cumplido, solo que esta vez no hace falta otro aviso.
    await repo.registrarEventos(ambiente, s.id, [{ paso, resultado: "OK", duracion_ms: 0, detalle: { ...base, sin_correo_nuevo: true, motivo: "El cliente corrigió desde la página y todavía no coincide: ahí mismo ve el motivo, no se envió otro correo" } }]);
    resumen = "el cliente sigue corrigiendo desde la página";
  } else if (!correo || s.correo_valido === false) {
    await repo.registrarEventos(ambiente, s.id, [{ paso, resultado: "OMITIDO", duracion_ms: 0, detalle: { ...base, motivo: "No hay un correo válido al cual enviar el enlace de corrección" } }]);
    resumen = "sin correo válido para avisar al cliente";
  } else {
    const seg = await repo.leerSeguimiento(ambiente, codigo);
    const intento = (seg?.intentos ?? 0) + 1;
    const enlace = enlaceCorreccion(codigo);
    const mensaje = correoCorreccion({ nombre: nombreDe(payload), motivo, porque, enlace, intento });
    const t0 = Date.now();
    const envio = await enviarCorreoSmtp({ para: correo, asunto: mensaje.asunto, texto: mensaje.texto, html: mensaje.html, cabeceras: { "X-Centrum-Seguimiento": codigo } });
    const detalle = { ...base, canal: "correo", enviado_a: correo, intento, enlace, asunto: mensaje.asunto, remitente: envio.remitente, ...(envio.ok ? { message_id: envio.messageId } : { motivo: envio.motivo, error: envio.error }) };
    await repo.registrarNotificacion(ambiente, { seguimiento: codigo, solicitudId: s.id, intento, canal: "CORREO", destino: correo, resultado: envio.ok ? "ENVIADO" : "ERROR", detalle });
    if (envio.ok) await repo.actualizarSeguimiento(ambiente, codigo, { intentos: intento });
    await repo.registrarEventos(ambiente, s.id, [{ paso, resultado: envio.ok ? "OK" : "ERROR", duracion_ms: Date.now() - t0, detalle }]);
    resumen = envio.ok ? `se envió el enlace de corrección a ${correo}${intento > 1 ? ` (intento ${intento})` : ""}` : `no se pudo enviar el correo: ${envio.motivo}`;
  }
  return { codigo, payload, resumen };
}

/** La identidad pasó: si venía de una corrección del cliente, la cierra. Devuelve el evento de «¿Es corrección?». */
export async function cerrarCorreccion(ambiente: AmbienteReal, s: Solicitud): Promise<{ evento: repo.EventoNuevo; payload: Record<string, unknown> }> {
  const abierta = s.payload._correccion as CorreccionAbierta | undefined;
  if (!abierta?.aplicada_at) {
    return { evento: { paso: "ES_CORRECCION", resultado: "OK", duracion_ms: 0, detalle: { es_correccion: false } }, payload: s.payload };
  }
  await repo.actualizarSeguimiento(ambiente, abierta.codigo, { estado: "RESUELTO", resuelto_por_id: s.id });
  const { _correccion: _cerrada, ...payload } = s.payload;
  void _cerrada;
  return {
    evento: { paso: "ES_CORRECCION", resultado: "OK", duracion_ms: 0, detalle: { es_correccion: true, seguimiento: abierta.codigo, motivo: abierta.motivo, correcciones: intentosDe(s.payload, abierta.codigo) } },
    payload,
  };
}

/* ── La página pública ───────────────────────────────────────────────────── */

export type VistaCorreccion =
  | { estado: "NO_EXISTE" }
  | { estado: "CERRADA"; mensaje: string }
  | { estado: "ABIERTA"; motivo: MotivoCorreccion; porque: string; campos: CampoCorreccion[]; nombre: string; quedan: number };

/** Lo que muestra `/correccion/[codigo]`. Nunca expone datos que el cliente no escribió. */
export async function verCorreccion(codigo: string): Promise<VistaCorreccion> {
  if (!codigoValido(codigo)) return { estado: "NO_EXISTE" };
  const hallado = await repo.buscarSeguimiento(codigo);
  if (!hallado) return { estado: "NO_EXISTE" };
  const { ambiente, seguimiento } = hallado;
  if (seguimiento.estado !== "ABIERTO") return { estado: "CERRADA", mensaje: "Tus datos ya fueron validados y tu solicitud continúa. No necesitas hacer nada más." };
  const s = await repo.leerSolicitud(ambiente, seguimiento.solicitud_original_id);
  const abierta = s?.payload._correccion as CorreccionAbierta | undefined;
  if (!s || abierta?.codigo !== codigo) return { estado: "CERRADA", mensaje: "Este enlace ya no está vigente. Si recibiste uno más reciente, usa ese." };
  if (s.estado !== "EN_ESPERA") return { estado: "CERRADA", mensaje: "Ya recibimos tus datos y estamos procesando tu solicitud." };
  const quedan = MAX_INTENTOS_PAGINA - intentosDe(s.payload, codigo);
  if (quedan <= 0) return { estado: "CERRADA", mensaje: "Superaste el número de intentos. Nuestro equipo revisará tu solicitud y te contactará." };
  return { estado: "ABIERTA", motivo: abierta.motivo, porque: abierta.porque, campos: camposCorreccion(abierta.motivo, s.payload), nombre: campoPayload(s.payload, "FirstName"), quedan };
}

export type ResultadoCorreccion =
  | { ok: true; mensaje: string; ambiente: AmbienteReal }
  | { ok: false; errores?: Record<string, string>; porque?: string; siguiente?: string; mensaje?: string };

/**
 * El cliente envió sus datos: los aplica a la misma solicitud y vuelve a correr la identidad desde el paso que falló.
 * `ejecutar` es `ejecutarDesdePaso` (inyectado para no crear un ciclo de imports con identidad.ts).
 */
export async function aplicarCorreccionCliente(
  codigo: string,
  valores: Record<string, unknown>,
  ejecutar: (ambiente: AmbienteReal, id: number, paso: typeof PASO_REANUDAR, usuario: string, opciones: { avisarCliente: boolean }) => Promise<ResultadoIdentidad>,
): Promise<ResultadoCorreccion> {
  const vista = await verCorreccion(codigo);
  if (vista.estado !== "ABIERTA") return { ok: false, mensaje: vista.estado === "CERRADA" ? vista.mensaje : "El enlace no es válido." };
  const v = validarCorreccion(vista.motivo, vista.campos, valores);
  if (!v.ok) return { ok: false, errores: v.errores };

  const { ambiente, seguimiento } = (await repo.buscarSeguimiento(codigo))!;
  const s = (await repo.leerSolicitud(ambiente, seguimiento.solicitud_original_id))!;
  const { payload, cambios } = aplicarCorreccion(s.payload, v.limpios);
  await repo.actualizarSolicitud(ambiente, s.id, { payload, ...(v.limpios.dni ? { dni: v.limpios.dni } : {}) });
  await repo.registrarEventos(ambiente, s.id, [
    {
      paso: "DESATORAR_ORIGINAL",
      resultado: "OK",
      duracion_ms: 0,
      detalle: { seguimiento: codigo, motivo: vista.motivo, cambios, por: "cliente (enlace del correo)", vuelve_a: PASO_REANUDAR },
    },
  ]);

  const r = await ejecutar(ambiente, s.id, PASO_REANUDAR, "cliente", { avisarCliente: false });
  if (r.final === "PASA") return { ok: true, ambiente, mensaje: "¡Gracias! Validamos tus datos y tu solicitud continúa. Pronto un asesor se comunicará contigo." };
  if (r.final === "EN_ESPERA") {
    const ahora = await repo.leerSolicitud(ambiente, s.id);
    const abierta = ahora?.payload._correccion as CorreccionAbierta | undefined;
    if (abierta && abierta.codigo !== codigo) return { ok: false, siguiente: abierta.codigo };
    return { ok: false, porque: abierta?.porque ?? "Los datos todavía no coinciden." };
  }
  return { ok: false, mensaje: "No pudimos validar tus datos en este momento. Ya quedaron registrados y nuestro equipo continuará con tu solicitud." };
}
