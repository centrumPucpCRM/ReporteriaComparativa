/**
 * Envío de correos por el SMTP de la plataforma (server-only): las mismas variables que usa Validar correo
 * (CORREO_SMTP_HOST / _PUERTO / _USUARIO / _CLAVE, remitente en CORREO_REMITENTE y CORREO_REMITENTE_NOMBRE).
 *
 * `cuenta` (p. ej. "CORREO_AVISO") permite que un envío salga por otra cuenta sin tocar la de Validar correo:
 * si existen `{cuenta}_SMTP_USUARIO` y `{cuenta}_SMTP_CLAVE`, usa esa cuenta (`{cuenta}_SMTP_HOST`, por defecto
 * smtp.gmail.com; `{cuenta}_SMTP_PUERTO`, por defecto 465; remitente `{cuenta}_REMITENTE` o el usuario). Si no, la general.
 */
const env = (k: string) => process.env[k]?.trim() ?? "";

export const smtpListo = () => !!(env("CORREO_SMTP_HOST") && env("CORREO_SMTP_USUARIO") && env("CORREO_SMTP_CLAVE"));

type Cuenta = { host: string; puerto: number; usuario: string; clave: string; remitente: string; nombre: string; propia: boolean };

export function cuentaSmtp(cuenta?: string): Cuenta {
  if (cuenta && env(`${cuenta}_SMTP_USUARIO`) && env(`${cuenta}_SMTP_CLAVE`)) {
    const usuario = env(`${cuenta}_SMTP_USUARIO`);
    const remitente = env(`${cuenta}_REMITENTE`) || usuario;
    return {
      host: env(`${cuenta}_SMTP_HOST`) || "smtp.gmail.com",
      puerto: Number(env(`${cuenta}_SMTP_PUERTO`) || 465),
      usuario,
      clave: env(`${cuenta}_SMTP_CLAVE`),
      remitente,
      nombre: env(`${cuenta}_REMITENTE_NOMBRE`) || remitente,
      propia: true,
    };
  }
  const usuario = env("CORREO_SMTP_USUARIO");
  const remitente = env("CORREO_REMITENTE") || usuario;
  return { host: env("CORREO_SMTP_HOST"), puerto: Number(env("CORREO_SMTP_PUERTO") || 465), usuario, clave: env("CORREO_SMTP_CLAVE"), remitente, nombre: env("CORREO_REMITENTE_NOMBRE") || remitente, propia: false };
}

export type EnvioCorreo = { ok: true; messageId: string; remitente: string } | { ok: false; motivo: string; remitente: string; error?: Record<string, unknown> };

export async function enviarCorreoSmtp(m: {
  para: string;
  copia?: string;
  asunto: string;
  texto: string;
  html?: string;
  cabeceras?: Record<string, string>;
  /** Prefijo de variables de una cuenta propia (ver arriba). */
  cuenta?: string;
  /** Nombre visible del remitente; si no, el de la cuenta. */
  nombreRemitente?: string;
  /** Reply-To: a quién le llegan las respuestas. */
  responderA?: string;
}): Promise<EnvioCorreo> {
  const c = cuentaSmtp(m.cuenta);
  if (!(c.host && c.usuario && c.clave)) return { ok: false, remitente: c.remitente, motivo: "Falta configurar CORREO_SMTP_* en el servidor" };
  const { default: nodemailer } = await import("nodemailer");
  const transporte = nodemailer.createTransport({
    host: c.host,
    port: c.puerto,
    secure: c.puerto === 465,
    auth: { user: c.usuario, pass: c.clave },
    connectionTimeout: 10_000,
  });
  const remitente = c.remitente;
  try {
    const info = await transporte.sendMail({
      from: { name: m.nombreRemitente || c.nombre, address: remitente },
      to: m.para,
      ...(m.copia ? { cc: m.copia } : {}),
      ...(m.responderA ? { replyTo: m.responderA } : {}),
      subject: m.asunto,
      text: m.texto,
      ...(m.html ? { html: m.html } : {}),
      ...(m.cabeceras ? { headers: m.cabeceras } : {}),
    });
    if (info.rejected?.length) return { ok: false, remitente, motivo: "El servidor SMTP rechazó el destinatario", error: { rechazados: info.rejected, respuesta: info.response } };
    return { ok: true, messageId: info.messageId, remitente };
  } catch (e) {
    const err = e as { code?: string; responseCode?: number; response?: string; message?: string };
    return { ok: false, remitente, motivo: "No se pudo enviar el correo", error: { codigo: err.code ?? null, smtp: err.responseCode ?? null, detalle: err.response ?? err.message ?? String(e) } };
  } finally {
    transporte.close();
  }
}
