/**
 * Corrección por el cliente (Eloqua → Oracle), parte pura: sin red ni base de datos.
 *
 * Cuando la identidad no pasa (Validar DNI o Validar RUC), la solicitud queda EN ESPERA y el cliente recibe un correo
 * con un enlace único (`/correccion/{codigo}`). La página le pide **solo** lo que falló, con el porqué en palabras
 * simples, y al enviarlo la **misma** solicitud vuelve al paso de validación que falló y sigue desde ahí: no se crea
 * otra ni se borra su historial (cada corrección queda en `payload._correcciones`).
 */
import { randomBytes } from "node:crypto";
import { campoPayload, normalizarDni, type PasoId } from "./eloqua-oracle";

export type MotivoCorreccion = "DNI" | "RUC";

/** Paso en el que se avisa y paso al que vuelve la solicitud cuando el cliente corrige. */
export const PASO_AVISO: Record<MotivoCorreccion, PasoId> = { DNI: "NOTIFICAR_DNI", RUC: "NOTIFICAR_RUC" };
export const PASO_REVALIDAR: Record<MotivoCorreccion, "VALIDAR_DNI" | "VALIDAR_RUC"> = { DNI: "VALIDAR_DNI", RUC: "VALIDAR_RUC" };
/**
 * Desde dónde se retoma al corregir: siempre desde Validar DNI (DNI y RUC). Si falló el RUC, el DNI ya había pasado y
 * vuelve a pasar en segundos; así la identidad validada (nombre oficial, DNI y RUC) queda completa en `_identidad`.
 */
export const PASO_REANUDAR = "VALIDAR_DNI" as const;
export const motivoDePaso = (paso: string): MotivoCorreccion => (paso === "NOTIFICAR_RUC" ? "RUC" : "DNI");

/** Más intentos desde la misma página que esto y se le pide que escriba al equipo. */
export const MAX_INTENTOS_PAGINA = 5;

/** Corrección pedida y aún abierta (`payload._correccion`). */
export interface CorreccionAbierta {
  codigo: string;
  motivo: MotivoCorreccion;
  /** El porqué, como lo lee el cliente. */
  porque: string;
  abierta_at: string;
  /** El cliente ya envió sus datos: la próxima validación que pase es una corrección. */
  aplicada_at?: string;
}

/** Cada envío del cliente (`payload._correcciones`). */
export interface CorreccionHecha {
  codigo: string;
  motivo: MotivoCorreccion;
  fecha: string;
  cambios: { campo: string; antes: string; despues: string }[];
}

/** Código del enlace: 24 caracteres aleatorios (no se puede adivinar el de otro cliente). */
export const nuevoCodigo = () => randomBytes(18).toString("base64url");
export const codigoValido = (c: string) => /^[A-Za-z0-9_-]{24}$/.test(c);

/** Base pública de los enlaces: APP_URL o, en Vercel, el dominio de producción. */
export function basePublica(env: Record<string, string | undefined> = process.env): string {
  const propia = env.APP_URL?.trim();
  if (propia) return propia.replace(/\/+$/, "");
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL?.trim() || env.VERCEL_URL?.trim();
  return vercel ? `https://${vercel.replace(/\/+$/, "")}` : "http://localhost:3000";
}
export const enlaceCorreccion = (codigo: string, base = basePublica()) => `${base}/correccion/${codigo}`;

/* ── Qué se le pide y por qué ────────────────────────────────────────────── */

export type CampoCorreccion = { llave: string; etiqueta: string; valor: string; ayuda: string; modo: "numeric" | "text" };

/** La llave del payload donde está el RUC (la que usó Eloqua) o «ruc» si no vino. */
const llaveRuc = (p: Record<string, unknown>) => ["CTRRUC_c", "ruc", "RUC"].find((k) => campoPayload(p, k)) ?? "CTRRUC_c";

/** Solo los campos que fallaron, con lo que la persona escribió la vez anterior. */
export function camposCorreccion(motivo: MotivoCorreccion, payload: Record<string, unknown>): CampoCorreccion[] {
  if (motivo === "RUC") {
    return [{ llave: llaveRuc(payload), etiqueta: "RUC de la empresa", valor: campoPayload(payload, "CTRRUC_c", "ruc", "RUC"), ayuda: "11 dígitos, tal como figura en SUNAT", modo: "numeric" }];
  }
  return [
    { llave: "dni", etiqueta: "Número de DNI", valor: campoPayload(payload, "dni"), ayuda: "8 dígitos", modo: "numeric" },
    { llave: "FirstName", etiqueta: "Nombres", valor: campoPayload(payload, "FirstName"), ayuda: "Tal como aparecen en tu DNI", modo: "text" },
    { llave: "LastName", etiqueta: "Apellidos", valor: campoPayload(payload, "LastName"), ayuda: "Paterno y materno, tal como aparecen en tu DNI", modo: "text" },
  ];
}

/**
 * El porqué para el cliente, a partir del evento de validación que falló. Nunca muestra el nombre oficial del DNI
 * (sería revelar datos de otra persona si el DNI está mal escrito).
 */
export function porqueCliente(motivo: MotivoCorreccion, detalle: Record<string, unknown> | undefined): string {
  const d = detalle ?? {};
  if (motivo === "RUC") {
    const ruc = String(d.ruc ?? "").trim();
    return /dígito verificador|formato/i.test(String(d.motivo ?? ""))
      ? `El RUC ${ruc} no es un número de RUC válido. Revisa que tenga los 11 dígitos correctos.`
      : `No encontramos el RUC ${ruc} en SUNAT. Revisa que esté bien escrito.`;
  }
  const dni = String(d.dni ?? d.documento ?? "").trim();
  if (d.falta_dni || !dni) return "No registraste tu número de DNI. Escríbelo junto con tu nombre, tal como aparecen en tu documento.";
  if (d.dni_existe === false) return `No encontramos el DNI ${dni} en el registro de identidad. Revisa que esté bien escrito.`;
  if (d.valido === false && /DNI peruano/.test(String(d.motivo ?? ""))) return `El número ${dni} no es un DNI peruano válido (debe tener 8 dígitos).`;
  const registrado = String(d.nombre_registrado ?? "").trim();
  return `El nombre que registraste${registrado ? ` («${registrado}»)` : ""} no coincide con el que figura para el DNI ${dni}. Escríbelo tal como aparece en tu DNI, o corrige el número si estaba mal.`;
}

/* ── Lo que envía el cliente ─────────────────────────────────────────────── */

const limpiar = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** Revisa lo que escribió el cliente. Devuelve los valores limpios o el error de cada campo. */
export function validarCorreccion(
  motivo: MotivoCorreccion,
  campos: CampoCorreccion[],
  valores: Record<string, unknown>,
): { ok: true; limpios: Record<string, string> } | { ok: false; errores: Record<string, string> } {
  const errores: Record<string, string> = {};
  const limpios: Record<string, string> = {};
  for (const c of campos) {
    const v = limpiar(valores[c.llave]);
    if (!v) {
      errores[c.llave] = "Completa este campo";
      continue;
    }
    if (motivo === "RUC") {
      const d = v.replace(/\D/g, "");
      if (d.length !== 11) errores[c.llave] = "El RUC tiene 11 dígitos";
      else limpios[c.llave] = d;
    } else if (c.llave === "dni") {
      const d = v.replace(/\D/g, "");
      if (d.length < 7 || d.length > 8 || d.length !== v.replace(/[\s.-]/g, "").length) errores[c.llave] = "El DNI tiene 8 dígitos (solo números)";
      else limpios[c.llave] = normalizarDni(d);
    } else if (!/^[\p{L}][\p{L}' .-]*$/u.test(v) || v.replace(/[^\p{L}]/gu, "").length < 2) {
      errores[c.llave] = "Escribe solo letras";
    } else {
      limpios[c.llave] = v;
    }
  }
  return Object.keys(errores).length ? { ok: false, errores } : { ok: true, limpios };
}

/**
 * Aplica la corrección al payload sin perder nada: reemplaza solo los campos corregidos, guarda el antes y después en
 * `_correcciones` y marca `_correccion.aplicada_at`.
 */
export function aplicarCorreccion(
  payload: Record<string, unknown>,
  limpios: Record<string, string>,
  ahora = new Date().toISOString(),
): { payload: Record<string, unknown>; cambios: CorreccionHecha["cambios"] } {
  const abierta = payload._correccion as CorreccionAbierta | undefined;
  if (!abierta) throw new Error("La solicitud no tiene una corrección abierta");
  const cambios = Object.entries(limpios)
    .map(([campo, despues]) => ({ campo, antes: campoPayload(payload, campo), despues }))
    .filter((c) => c.antes !== c.despues);
  const historial = Array.isArray(payload._correcciones) ? (payload._correcciones as CorreccionHecha[]) : [];
  return {
    payload: {
      ...payload,
      ...limpios,
      _correccion: { ...abierta, aplicada_at: ahora },
      _correcciones: [...historial, { codigo: abierta.codigo, motivo: abierta.motivo, fecha: ahora, cambios }],
    },
    cambios,
  };
}

/** Cuántas veces el cliente envió datos para esta corrección. */
export const intentosDe = (payload: Record<string, unknown>, codigo: string) =>
  (Array.isArray(payload._correcciones) ? (payload._correcciones as CorreccionHecha[]) : []).filter((c) => c.codigo === codigo).length;

/* ── El correo ───────────────────────────────────────────────────────────── */

const escapar = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const nombrePropio = (n: string) => n.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());

/** Asunto, texto y HTML del aviso. `intento` > 1 = recordatorio. */
export function correoCorreccion(o: { nombre: string; motivo: MotivoCorreccion; porque: string; enlace: string; intento: number }) {
  const primerNombre = nombrePropio(o.nombre.trim().split(/\s+/)[0] ?? "");
  const saludo = primerNombre ? `Hola ${primerNombre},` : "Hola,";
  const que = o.motivo === "DNI" ? "tu DNI y tu nombre" : "el RUC de tu empresa";
  const asunto = `${o.intento > 1 ? "Recordatorio: " : ""}Necesitamos que revises ${que} para continuar con tu solicitud`;
  const texto = [
    saludo,
    "",
    `Recibimos tu solicitud de información en CENTRUM PUCP, pero no pudimos validar ${que}.`,
    "",
    `Motivo: ${o.porque}`,
    "",
    `Corrige tus datos aquí (te toma un minuto): ${o.enlace}`,
    "",
    "Cuando los envíes, tu solicitud continúa desde donde se quedó. No necesitas volver a llenar el formulario.",
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f5f3ff;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;border:1px solid #e9d5ff">
<tr><td style="padding:28px 28px 8px;font-size:15px;line-height:1.55">
<p style="margin:0 0 14px">${escapar(saludo)}</p>
<p style="margin:0 0 14px">Recibimos tu solicitud de información en <b>CENTRUM PUCP</b>, pero no pudimos validar ${escapar(que)}.</p>
<p style="margin:0 0 18px;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;color:#92400e"><b>Motivo:</b> ${escapar(o.porque)}</p>
<p style="margin:0 0 22px">Corrige tus datos en un minuto. Cuando los envíes, tu solicitud continúa desde donde se quedó: no necesitas volver a llenar el formulario.</p>
<p style="margin:0 0 26px;text-align:center"><a href="${escapar(o.enlace)}" style="display:inline-block;background:#6d28d9;color:#ffffff;text-decoration:none;font-weight:bold;padding:13px 26px;border-radius:10px">Corregir mis datos</a></p>
<p style="margin:0 0 6px;font-size:12px;color:#6b7280">Si el botón no funciona, copia este enlace en tu navegador:<br><a href="${escapar(o.enlace)}" style="color:#6d28d9;word-break:break-all">${escapar(o.enlace)}</a></p>
</td></tr><tr><td style="padding:14px 28px 24px;font-size:12px;color:#9ca3af">Este enlace es personal: no lo compartas.</td></tr>
</table></td></tr></table></body></html>`;
  return { asunto, texto, html };
}
