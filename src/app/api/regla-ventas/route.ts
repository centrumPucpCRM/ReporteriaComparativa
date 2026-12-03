import { NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { completarAsignacion, obtenerRdv, registrarAuditoria, type RdvObtenido } from "@/lib/regla-ventas";

export const dynamic = "force-dynamic";
export const maxDuration = 150; // la actividad en Oracle puede tardar hasta 120 s

/**
 * Regla de ventas para el worker del EC2 (Eloqua → Oracle). El worker crea el lead; aquí se decide la
 * asesora y se registra lo demás, con el mismo código que usa la plataforma.
 *
 *   POST /api/regla-ventas   Authorization: Bearer <REGLA_VENTAS_API_KEY>
 *
 * 1. Antes de crear el lead. No escribe nada.
 *    { "que": "DECIDIR", "codigoCrm": "300…", "contactoPartyNumber": "1099550",
 *      "tipoAccion": <CTRTipoDeAccion_c>, "rdvLink": <CTREloquaRDV_c> }
 *    → { evento, pasos, salida, auditoria, traza } · evento y pasos: mismo formato que la tabla `evento`.
 *      salida.ok = true: crear el lead con salida.ownerId. salida.ok = false: el error viene en `evento`
 *      (error_tipo TEMPORAL = reintentar).
 *
 * 2. Con el lead creado: contadores, actividad, prioridad y auditoría.
 *    { "que": "ASIGNAR", "rdv": <respuesta de DECIDIR>, "codigoCrm", "contactoPartyNumber", "leadId", "leadNumber" }
 *    → { asignacion, eventos } · Un fallo parcial no es error HTTP: queda en `asignacion` y `eventos`.
 *    No reintentar si ya respondió: volvería a sumar en los contadores.
 *
 * 3. Si no se creó el lead o la regla no eligió asesora, para que quede en la auditoría.
 *    { "que": "SIN_LEAD", "rdv": <respuesta de DECIDIR>, "codigoCrm", "contactoPartyNumber", "motivo": "…" }
 *    → { auditoria: "registrada" }
 */
export async function POST(req: Request) {
  const auth = checkApiKey(req, "REGLA_VENTAS_API_KEY");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 });

  const texto = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
  const faltan = (...campos: string[]) => {
    const f = campos.filter((c) => !texto(c));
    return f.length ? NextResponse.json({ error: `Falta ${f.join(", ")}` }, { status: 400 }) : null;
  };
  const codigoCrm = texto("codigoCrm");
  const contactoPartyNumber = texto("contactoPartyNumber");
  const base = faltan("codigoCrm", "contactoPartyNumber");
  if (base) return base;

  try {
    if (body.que === "DECIDIR") return NextResponse.json(await obtenerRdv(codigoCrm, contactoPartyNumber, { tipoAccion: body.tipoAccion, rdvLink: body.rdvLink }));

    if (body.que !== "ASIGNAR" && body.que !== "SIN_LEAD") return NextResponse.json({ error: 'que debe ser "DECIDIR", "ASIGNAR" o "SIN_LEAD"' }, { status: 400 });

    const rdv = body.rdv as RdvObtenido | undefined;
    if (!rdv?.salida || typeof rdv.salida !== "object") return NextResponse.json({ error: "Falta rdv: la respuesta de DECIDIR" }, { status: 400 });

    if (body.que === "ASIGNAR") {
      if (!rdv.salida.ok) return NextResponse.json({ error: "rdv no tiene asesora: usa SIN_LEAD" }, { status: 400 });
      const sinLead = faltan("leadId", "leadNumber");
      if (sinLead) return sinLead;
      return NextResponse.json(await completarAsignacion(rdv, { codigoCrm, contactoPartyNumber, leadId: texto("leadId"), leadNumber: texto("leadNumber") }));
    }

    const auditoria = await registrarAuditoria(rdv, { codigoCrm, contactoPartyNumber, resultado: rdv.salida.ok ? "LEAD_NO_CREADO" : "SIN_ASESORA", motivo: texto("motivo") || undefined });
    return NextResponse.json({ auditoria });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
