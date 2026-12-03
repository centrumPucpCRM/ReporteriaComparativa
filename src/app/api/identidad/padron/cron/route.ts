import { NextRequest, NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { revisarCron } from "@/lib/identidad/sincronizar-padron";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/identidad/padron/cron
 *
 * Cron diario de Vercel (vercel.json, 05:00 hora Lima): si SUNAT publicó un padrón más nuevo que el cargado,
 * empieza a actualizarlo por tramos; si había uno detenido, lo continúa. Vercel manda `Bearer <CRON_SECRET>`.
 */
export async function GET(req: NextRequest) {
  const auth = checkApiKey(req, "CRON_SECRET");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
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
