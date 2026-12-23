/**
 * Fuente y Detalle «humanos» para leer (asunto del aviso al asesor; 23/12/2026, pedido del usuario). En Oracle y en
 * Eloqua siguen los códigos tal cual (FACEBOOK, FB LEAD ADS…); esto es solo cómo se muestran. Se irán sumando casos:
 * agregarlos en FUENTE_LEGIBLE o DETALLE_LEGIBLE.
 */

/** Fuentes que no salen bien solo con mayúscula inicial (tildes, marcas). El resto: «FACEBOOK» → «Facebook». */
const FUENTE_LEGIBLE: Record<string, string> = {
  PAGINA_WEB: "Página web",
  TELEFONO: "Teléfono",
  ENVIO_MASIVO: "Envío masivo",
  ENVIO_MASIVO_EXTERNO: "Envío masivo externo",
  LINKEDIN: "LinkedIn",
  LINKEDIN_ADS: "LinkedIn ads",
  TIKTOK: "TikTok",
  WHATSAPP: "WhatsApp",
  CENTRUM_THINK: "Centrum Think",
};

/** Detalles que se traducen, en orden: el primero que calza gana. Sin regla, el Detalle va tal cual. */
const DETALLE_LEGIBLE: { si: RegExp; es: string }[] = [
  // FB LEAD ADS, FB LINK ADS (y los de otras redes: IN LEAD ADS, GO LINK ADS…).
  { si: /\bL(EAD|INK)\s*ADS$/i, es: "Pauta digital" },
];

export function fuenteLegible(fuente: string): string {
  const f = fuente.trim();
  if (!f) return "";
  const llave = f.toUpperCase().replace(/\s+/g, "_");
  if (FUENTE_LEGIBLE[llave]) return FUENTE_LEGIBLE[llave];
  const t = f.replace(/_/g, " ").toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function detalleLegible(detalle: string): string {
  const d = detalle.trim();
  return DETALLE_LEGIBLE.find((r) => r.si.test(d))?.es ?? d;
}
