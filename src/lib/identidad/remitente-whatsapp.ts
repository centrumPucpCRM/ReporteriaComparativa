/**
 * Número de WhatsApp (Infobip) desde el que sale el mensaje de Validar teléfono: el mismo que usará el asesor.
 *
 * InfobipExt (sales_orchestrator.py, `NUMEROS_INFOBIP_POR_CARTERA`) abre la conversación del asesor desde el número de
 * la cartera del programa (`CTRCartera_c`). Hasta el 23/12/2026 la validación salía siempre de un número fijo
 * (`INFOBIP_REMITENTE_CONFIRMACION`, Maestrías especializadas), así que el cliente recibía la validación de una cuenta
 * y el saludo del asesor de otra. Los 7 números comparten WABA: la plantilla de confirmación existe en todos.
 * Si el mapa cambia en InfobipExt, cambiarlo aquí también.
 */
import { programaParaRegla } from "@/lib/oracle-crm";

export const NUMEROS_INFOBIP_POR_CARTERA: Record<string, string> = {
  ALTA_DIRECCION: "51993263826",
  PERU_REGIONES: "51914158946",
  ME_SECTORIAL: "51993240119",
  ME: "51993240119",
  MADEN: "51993240119",
  LIMA_GRADO: "51914158946",
  INCOMPANY: "51993263826",
  EXECUTIVE: "51914158946",
  EE_TEC_INN_AGL: "51993459699",
  EE_OPE_LOG_SCM: "51993296673",
  EE_MKT_VTS_COM: "51993370025",
  EE_FUERA_LIMA: "51993296673",
  EE_FNZ_CON_RIE: "51993370025",
  CENTRUMX_PUCP: "51993240119",
  EE_AD_INCOM_B2B: "51993263826",
  EE_EDEX: "51993459699",
  EE_EST_GES_TAL: "51984714442",
};

export interface RemitenteWhatsapp {
  numero: string;
  cartera: string | null;
  codigo: string | null;
  /** Por qué se usó el número fijo, si no salió de la cartera. */
  motivo?: string;
}

/**
 * Número de la cartera del primer programa (`CTRSalesPrograma_c`, varios separados por «::»). Sin programa, sin cartera
 * mapeada o si Oracle falla, el número fijo `porDefecto`: la validación nunca se detiene por esto.
 */
export async function remitenteDePrograma(programa: string | undefined, porDefecto: string, carteraDe: (codigo: string) => Promise<string | null> = carteraDePrograma): Promise<RemitenteWhatsapp> {
  const codigo = (programa ?? "").split("::").map((c) => c.trim()).find((c) => /^\d+$/.test(c)) ?? null;
  if (!codigo) return { numero: porDefecto, cartera: null, codigo: null, motivo: "La solicitud no trae código de programa" };
  let cartera: string | null;
  try {
    cartera = await carteraDe(codigo);
  } catch (e) {
    return { numero: porDefecto, cartera: null, codigo, motivo: `No se pudo leer la cartera en Oracle: ${e instanceof Error ? e.message : String(e)}` };
  }
  const numero = cartera ? NUMEROS_INFOBIP_POR_CARTERA[cartera] : undefined;
  if (!numero) return { numero: porDefecto, cartera, codigo, motivo: cartera ? `La cartera ${cartera} no tiene número de WhatsApp` : "El programa no tiene cartera en Oracle" };
  return { numero, cartera, codigo };
}

async function carteraDePrograma(codigo: string): Promise<string | null> {
  return (await programaParaRegla(codigo))?.cartera || null;
}
