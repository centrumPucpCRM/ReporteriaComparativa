/**
 * Avisos en vivo del procesador (server-only): cada vez que se guarda un paso se manda un broadcast de
 * Supabase Realtime al canal del ambiente, y el lienzo mueve la ficha sin esperar a releer la cola.
 *
 * Por la API REST de Realtime con el service role: no hace falta suscribirse ni abrir las tablas (siguen
 * con RLS). Solo viaja el id de la solicitud, el paso y el estado: nada personal. Los avisos salen en
 * cadena (en el orden en que se guardaron) y nunca frenan ni rompen el flujo: si uno falla, el lienzo
 * igual se pone al día con el refresco de respaldo.
 */
import { canalAvance, type Ambiente, type AvisoAvance } from "@/lib/eloqua-oracle";

const env = (n: string) => (process.env[n] || "").trim().replace(/^['"]|['"]$/g, "");

let cadena: Promise<void> = Promise.resolve();

export function avisar(ambiente: Exclude<Ambiente, "demo">, ...avisos: AvisoAvance[]): void {
  const url = env("NEXT_PUBLIC_SUPABASE_URL").replace(/\/+$/, "");
  const clave = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !clave || !avisos.length) return;
  const cuerpo = JSON.stringify({ messages: avisos.map((payload) => ({ topic: canalAvance(ambiente), event: "avance", payload })) });
  cadena = cadena.then(async () => {
    try {
      await fetch(`${url}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: { apikey: clave, Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
        body: cuerpo,
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // Sin aviso el lienzo se pone al día con el refresco de respaldo.
    }
  });
}

/** Espera a que salgan los avisos pendientes (antes de que termine la ejecución en Vercel). */
export const avisosEnviados = (): Promise<void> => cadena;
