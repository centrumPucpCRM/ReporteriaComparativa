import { after, NextRequest, NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { ErrorCierre, idSolicitud, validarSolicitud } from "@/lib/infobip-cierre";
import { hayQueProcesar, numerosCentrum, procesarCierre, publico, registrarCierre, registrarLog } from "@/lib/infobip-cierre-cola";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/infobip-ext/cerrar-conversacion   Authorization: Bearer <ELOQUA_ORACLE_API_KEY>
 *
 * Body: { telefono_cliente, numero_centrum, id_mensaje_entrante, accion: "no_interesado", dry_run? (true por defecto) }
 * Responde 202 = recibido (no cerrado). El resultado se consulta en GET {statusPath}.
 * El mismo body dos veces devuelve la misma solicitud (no duplica el trabajo).
 */
export async function POST(req: NextRequest) {
  const auth = checkApiKey(req, "ELOQUA_ORACLE_API_KEY");
  if (!auth.ok) return NextResponse.json({ errorCode: "UNAUTHORIZED", error: auth.error }, { status: auth.status });

  const texto = await req.text();
  if (texto.length > 8192) return NextResponse.json({ errorCode: "BODY_TOO_LARGE" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(texto);
  } catch {
    return NextResponse.json({ errorCode: "INVALID_JSON" }, { status: 400 });
  }

  try {
    const solicitud = validarSolicitud(body, await numerosCentrum());
    const requestId = idSolicitud(solicitud);
    const fila = await registrarCierre(requestId, solicitud);
    await registrarLog(requestId, "solicitud_recibida", { dry_run: solicitud.dry_run, estadoActual: fila.estado });
    if (!hayQueProcesar(fila)) return NextResponse.json(publico(fila), { status: fila.estado === "PROCESSING" ? 202 : 200 });
    after(() => procesarCierre(requestId).catch((e) => console.error(`[cierre ${requestId}]`, e)));
    return NextResponse.json(publico(fila), { status: 202 });
  } catch (e) {
    if (e instanceof ErrorCierre) return NextResponse.json({ errorCode: e.codigo }, { status: 400 });
    console.error("[cerrar-conversacion]", e);
    return NextResponse.json({ errorCode: "SERVICE_UNAVAILABLE", retryable: true }, { status: 503 });
  }
}
