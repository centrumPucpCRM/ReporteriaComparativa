import { after, NextRequest, NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { campoPayload, normalizarDni } from "@/lib/eloqua-oracle";
import { procesarPendientes } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/procesador";
import { encolar } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/repo";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/eloqua-oracle/{prod|test}/solicitudes   Authorization: Bearer <ELOQUA_ORACLE_API_KEY>
 *
 * Recibe de Eloqua un registro (objeto) o varios (array): los guarda en la cola, responde 202 con sus ids
 * y sigue procesándolos después de responder. Eloqua no espera el proceso.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ ambiente: string }> }) {
  const { ambiente } = await params;
  if (ambiente !== "prod" && ambiente !== "test") {
    return NextResponse.json({ error: "Ambiente inválido: usa prod o test." }, { status: 404 });
  }

  const auth = checkApiKey(req, "ELOQUA_ORACLE_API_KEY");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await req.json().catch(() => null)) as unknown;
  const lista = Array.isArray(body) ? body : [body];
  if (!lista.length || lista.some((r) => !r || typeof r !== "object" || Array.isArray(r))) {
    return NextResponse.json({ error: "Body JSON inválido: se espera un objeto o un array de objetos." }, { status: 400 });
  }
  const registros = (lista as Record<string, unknown>[]).map((payload) => ({ payload, dni: normalizarDni(campoPayload(payload, "dni")) }));

  try {
    const ids = await encolar(ambiente, "eloqua", registros);
    const origen = new URL(req.url).origin;
    after(() => procesarPendientes(ambiente, origen));
    return NextResponse.json({ encolados: ids.length, ids }, { status: 202 });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[eloqua-oracle/${ambiente}] No se pudo encolar:`, message);
    return NextResponse.json({ error: "No se pudo guardar la solicitud. Reintentar." }, { status: 502 });
  }
}
