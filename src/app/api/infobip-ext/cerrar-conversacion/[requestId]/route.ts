import { NextRequest, NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { leerCierre, leerLog, publico } from "@/lib/infobip-cierre-cola";

export const dynamic = "force-dynamic";

/** GET /api/infobip-ext/cerrar-conversacion/{requestId}   Authorization: Bearer <ELOQUA_ORACLE_API_KEY>
 *  Estado de la solicitud + `log` con cada paso (recibida, intentos, conversación, nota, cierre). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  const auth = checkApiKey(req, "ELOQUA_ORACLE_API_KEY");
  if (!auth.ok) return NextResponse.json({ errorCode: "UNAUTHORIZED", error: auth.error }, { status: auth.status });

  const { requestId } = await params;
  if (!/^[0-9a-f]{64}$/.test(requestId)) return NextResponse.json({ errorCode: "INVALID_REQUEST_ID" }, { status: 400 });
  try {
    const fila = await leerCierre(requestId);
    if (!fila) return NextResponse.json({ errorCode: "JOB_NOT_FOUND" }, { status: 404 });
    return NextResponse.json({ ...publico(fila), log: await leerLog(requestId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[cerrar-conversacion/estado]", e);
    return NextResponse.json({ errorCode: "SERVICE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}
