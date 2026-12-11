/**
 * Infobip empuja aquí el reporte de entrega del WhatsApp de prueba de Validar teléfono (`notifyUrl` del envío).
 * Sin sesión: la llave es el token `t` del enlace (ver entrega-whatsapp.ts). Siempre responde 200 a un token válido
 * para que Infobip no reintente en bucle.
 */
import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { guardarReportes, tokenEntrega } from "@/lib/identidad/entrega-whatsapp";

export const runtime = "nodejs";

function tokenOk(t: string | null): boolean {
  const esperado = tokenEntrega();
  if (!t || !esperado || t.length !== esperado.length) return false;
  return timingSafeEqual(Buffer.from(t), Buffer.from(esperado));
}

export async function POST(req: NextRequest) {
  if (!tokenOk(req.nextUrl.searchParams.get("t"))) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  let body: { results?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ guardados: 0, motivo: "cuerpo inválido" });
  }
  const results = Array.isArray(body?.results) ? body.results : [];
  try {
    const guardados = await guardarReportes(results as Parameters<typeof guardarReportes>[0]);
    return NextResponse.json({ guardados });
  } catch (e) {
    console.error("[entrega-whatsapp]", e instanceof Error ? e.message : e);
    return NextResponse.json({ guardados: 0 });
  }
}
