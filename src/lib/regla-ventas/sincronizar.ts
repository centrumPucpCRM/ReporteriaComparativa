/**
 * Trae a Supabase el esfuerzo y la distribución que hay hoy en los Excel de S3 (server-only). Solo escribe
 * lo que cambió y nunca borra. La tabla de prioridad no pasa por aquí: se lee y se escribe solo en Supabase.
 */
import { cambiosDistribucion, cambiosEsfuerzo } from "./cambios";
import { guardarDistribucion, guardarEsfuerzo, leerDistribucion, leerEsfuerzos } from "./datos";
import { ARCHIVOS, leerExcel } from "./s3";

export async function sincronizarExcels(): Promise<{ esfuerzo: number; distribucion: number }> {
  const [territorios, distribucionExcel, esfuerzos, distribucion] = await Promise.all([
    leerExcel(ARCHIVOS.territorios),
    leerExcel(ARCHIVOS.distribucion),
    leerEsfuerzos(),
    leerDistribucion(),
  ]);
  const esfuerzo = cambiosEsfuerzo(territorios, esfuerzos);
  const dist = cambiosDistribucion(distribucionExcel, distribucion);
  await Promise.all([guardarEsfuerzo(esfuerzo), guardarDistribucion(dist)]);
  return { esfuerzo: esfuerzo.length, distribucion: dist.length };
}
