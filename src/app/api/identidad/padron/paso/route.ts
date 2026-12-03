import { timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { ejecutarPaso, relanzarPaso, tokenPaso } from "@/lib/identidad/sincronizar-padron";

export const dynamic = "force-dynamic";
// Un tramo lee el zip completo de SUNAT (~400 MB) y sube ~510 archivos: unos 3 a 6 minutos.
export const maxDuration = 800;

/**
 * POST /api/identidad/padron/paso   Authorization: Bearer <token interno>
 *
 * Corre un tramo de la actualización del padrón y lanza el siguiente en otra ejecución. La llaman el botón de la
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
