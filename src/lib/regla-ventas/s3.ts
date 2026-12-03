/**
 * Los Excel que la regla de ventas solo lee (server-only). Los mantiene la Lambda de sincronización y se
 * leen por su enlace público: si el bucket se cierra, hay que apuntar REGLA_VENTAS_S3_URL a otro origen.
 */
import { leerHoja, type FilaExcel } from "./excel";

const BASE = (process.env.REGLA_VENTAS_S3_URL?.trim() || "https://area-comercial-proyectos.s3.us-east-1.amazonaws.com/Infobip/Territorios").replace(/\/+$/, "");

export const ARCHIVOS = {
  territorios: { nombre: "DetalleTerritorios.xlsx", hoja: "Detalle" },
  carteras: { nombre: "CarteraPlusJP.xlsx", hoja: "CarteraPlusJP" },
  distribucion: { nombre: "DistribucionLeads.xlsx", hoja: "Detalle" },
} as const;

export async function leerExcel(a: (typeof ARCHIVOS)[keyof typeof ARCHIVOS]): Promise<FilaExcel[]> {
  const res = await fetch(`${BASE}/${a.nombre}`, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`S3 respondió ${res.status} al leer ${a.nombre}`);
  return leerHoja(new Uint8Array(await res.arrayBuffer()), a.hoja);
}
