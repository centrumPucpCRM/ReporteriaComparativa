import { timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { ejecutarPaso, relanzarPaso, tokenPaso } from "@/lib/identidad/sincronizar-padron";

export const dynamic = "force-dynamic";
// Tope del plan Hobby de Vercel. Un paso dura ~20 a 60 s: leer el zip de SUNAT (~13 s en local) y procesar 1/16.
export const maxDuration = 300;

/**
 * POST /api/identidad/padron/paso   Authorization: Bearer <token interno>
 *
 * Corre un paso de la actualización del padrón y lanza el siguiente en otra ejecución. La llaman el botón de la
 * plataforma, el cron y el propio paso. Responde 202 y trabaja después.
 */
export async function POST(req: NextRequest) {
  const recibido = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  const esperado = Buffer.from(tokenPaso());
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const origen = new URL(req.url).origin;
  after(async () => {
    if ((await ejecutarPaso()) === "SEGUIR") await relanzarPaso(origen);
  });
  return NextResponse.json({ ok: true }, { status: 202 });
}
