import { after, NextRequest, NextResponse } from "next/server";
import { reintentarDesdeCron } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/procesador";
import { checkApiKey } from "@/lib/api-auth";
import { revisarCron } from "@/lib/identidad/sincronizar-padron";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/identidad/padron/cron
 *
 * Cron diario de Vercel (vercel.json, 05:00 hora Lima): si SUNAT publicó un padrón más nuevo que el cargado,
 * empieza a actualizarlo por tramos; si había uno detenido, lo continúa. Vercel manda `Bearer <CRON_SECRET>`.
 * También reintenta lo detenido por error en la cola Eloqua → Oracle (los dos crons diarios lo hacen: 2 veces al día).
 */
export async function GET(req: NextRequest) {
  const auth = checkApiKey(req, "CRON_SECRET");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  after(() => reintentarDesdeCron(new URL(req.url).origin));
  try {
    const hecho = await revisarCron(new URL(req.url).origin);
    console.log("[identidad/padron/cron]", hecho);
    return NextResponse.json({ ok: true, hecho });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[identidad/padron/cron]", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
