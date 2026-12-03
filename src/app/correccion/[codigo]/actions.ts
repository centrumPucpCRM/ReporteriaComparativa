"use server";

import { after } from "next/server";
import { aplicarCorreccionCliente, type ResultadoCorreccion } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/correccion";
import { ejecutarDesdePaso } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/identidad";
import { procesarPendientes } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/procesador";

/**
 * Envío de la página pública de corrección. Sin sesión: el código del enlace es la única llave (24 caracteres
 * aleatorios). Si la identidad pasa, la solicitud queda PENDIENTE y se lanza el procesador para que siga.
 */
export async function enviarCorreccion(codigo: string, valores: Record<string, string>): Promise<ResultadoCorreccion> {
  try {
    const r = await aplicarCorreccionCliente(codigo, valores, ejecutarDesdePaso);
    if (r.ok) after(() => procesarPendientes(r.ambiente, "correccion-cliente"));
    return r;
  } catch (e) {
    console.error("[correccion]", codigo, e);
    return { ok: false, mensaje: "No pudimos guardar tus datos en este momento. Inténtalo de nuevo en unos minutos." };
  }
}
