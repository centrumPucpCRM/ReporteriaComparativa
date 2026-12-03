import { timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { procesarPendientes, tokenRelanzar } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/procesador";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/eloqua-oracle/{prod|test}/procesar   Authorization: Bearer <token interno>
 *
 * Continúa la cola en una ejecución nueva: la llama el propio procesador cuando se queda sin tiempo con
 * pendientes (solo en Vercel). El token es interno (`tokenRelanzar`). Responde 202 y procesa después.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ ambiente: string }> }) {
  const { ambiente } = await params;
  if (ambiente !== "prod" && ambiente !== "test") return NextResponse.json({ error: "Ambiente inválido: usa prod o test." }, { status: 404 });
  const recibido = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  const esperado = Buffer.from(tokenRelanzar());
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const origen = new URL(req.url).origin;
  const erroresSeguidos = Math.max(0, Number(req.headers.get("x-errores-seguidos") ?? 0) || 0);
  after(() => procesarPendientes(ambiente, origen, erroresSeguidos));
  return NextResponse.json({ procesando: true }, { status: 202 });
}
