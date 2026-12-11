/**
 * Envío de correos por el SMTP de la plataforma (server-only): las mismas variables que usa Validar correo
 * (CORREO_SMTP_HOST / _PUERTO / _USUARIO / _CLAVE, remitente en CORREO_REMITENTE y CORREO_REMITENTE_NOMBRE).
 */
const env = (k: string) => process.env[k]?.trim() ?? "";

export const smtpListo = () => !!(env("CORREO_SMTP_HOST") && env("CORREO_SMTP_USUARIO") && env("CORREO_SMTP_CLAVE"));

export type EnvioCorreo = { ok: true; messageId: string; remitente: string } | { ok: false; motivo: string; remitente: string; error?: Record<string, unknown> };

export async function enviarCorreoSmtp(m: { para: string; copia?: string; asunto: string; texto: string; html?: string; cabeceras?: Record<string, string> }): Promise<EnvioCorreo> {
  const usuario = env("CORREO_SMTP_USUARIO");
  const remitente = env("CORREO_REMITENTE") || usuario;
  if (!smtpListo()) return { ok: false, remitente, motivo: "Falta configurar CORREO_SMTP_* en el servidor" };
  const { default: nodemailer } = await import("nodemailer");
  const puerto = Number(env("CORREO_SMTP_PUERTO") || 465);
  const transporte = nodemailer.createTransport({
    host: env("CORREO_SMTP_HOST"),
    port: puerto,
    secure: puerto === 465,
    auth: { user: usuario, pass: env("CORREO_SMTP_CLAVE") },
    connectionTimeout: 10_000,
  });
  try {
    const info = await transporte.sendMail({
      from: { name: env("CORREO_REMITENTE_NOMBRE") || remitente, address: remitente },
      to: m.para,
      ...(m.copia ? { cc: m.copia } : {}),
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
