import { NextResponse } from "next/server";
import { requireUser } from "@/components/data-table/createTableActions";
import { conObservador, ejecutarIdentidad, validarEntrada, type ResultadoIdentidad } from "@/lib/identidad/pasos";
import { leerAmbiente, leerUmbralDni } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/repo";
import { ejecutarFlujoReal } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/flujo-real";
import type { EtapaReal, MensajeReal, PrevioEscritura } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/emulacion";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Etapa real de un caso de la emulación del lienzo (CanvasCola): mismo cálculo que la prueba unitaria
 * (probarIdentidad sin guardar), pero como ruta para que cada caso corra en paralelo: las server
 * actions del cliente van de a una. Requiere sesión. No escribe nada, salvo la etapa ESCRITURA (contacto,
 * lead e InfobipExt), que solo corre con el contacto de prueba (_lib/flujo-real). maxDuration no limita
 * en local, donde puede tardar lo que tarden la regla de ventas e InfobipExt.
 *
 *   POST /api/eloqua-oracle/emulacion   { "lead": { dni, nombre, programa, ruc, empresa, correo, celular }, "etapa": "VALIDAR" | "AMBOS" | "TODO" | "ESCRITURA", "previo": PrevioEscritura }
 *
 * Responde mientras corre, una línea JSON por mensaje (MensajeReal): `inicio` y `fin` de cada paso, y
 * `final` con el resultado. Así la ficha avanza apenas responde cada endpoint.
 */
export async function POST(req: Request) {
  try {
    await requireUser();
  } catch {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { lead?: Record<string, unknown>; etapa?: string; previo?: PrevioEscritura | null } | null;
  const l = body?.lead ?? {};
  const texto = (k: string) => (typeof l[k] === "string" ? (l[k] as string).trim() : "");
  if (!texto("dni")) return NextResponse.json({ error: "Falta el DNI" }, { status: 400 });
  const etapa: EtapaReal = body?.etapa === "VALIDAR" || body?.etapa === "TODO" || body?.etapa === "ESCRITURA" ? body.etapa : "AMBOS";

  const correrEtapa = async (enviar: (m: MensajeReal) => void): Promise<ResultadoIdentidad> => {
    if (etapa === "VALIDAR") {
      // También consulta el catálogo de Oracle: un código CRM inactivo la detiene.
      enviar({ tipo: "inicio", paso: "VALIDAR" });
      const v = await validarEntrada({ dni: texto("dni"), CTRSalesPrograma_c: texto("programa") });
      v.eventos.forEach((evento) => enviar({ tipo: "fin", evento }));
      return v.salida.ok
        ? { eventos: v.eventos, contacto: null, dni: null, ruc: null, final: "PASA", pasoFinal: "VALIDAR_CORREO", motivo: null }
        : { eventos: v.eventos, contacto: null, dni: null, ruc: null, final: "ERROR", pasoFinal: v.eventos.at(-1)?.paso ?? "VALIDAR", motivo: v.salida.motivo };
    }
    if (etapa === "ESCRITURA") {
      const r = await ejecutarFlujoReal(
        { dni: texto("dni"), programa: texto("programa"), correo: texto("correo"), correoValido: body?.previo?.correoValido ?? null, identidad: body?.previo?.identidad ?? null },
        { inicio: (paso) => enviar({ tipo: "inicio", paso }), fin: (evento) => enviar({ tipo: "fin", evento }) },
      );
      return { eventos: r.eventos, contacto: null, dni: null, ruc: null, final: r.ok ? "PASA" : "ERROR", pasoFinal: r.pasoFinal, motivo: r.motivo };
    }
    const umbralDni = await leerUmbralDni(await leerAmbiente());
    return conObservador(
      { inicio: (paso) => enviar({ tipo: "inicio", paso }), fin: (evento) => enviar({ tipo: "fin", evento }) },
      () =>
        ejecutarIdentidad(
          { dni: texto("dni"), nombre: texto("nombre"), ruc: texto("ruc"), empresa: texto("empresa"), correo: texto("correo"), celular: texto("celular") },
          etapa,
          { umbralDni },
        ),
    );
  };

  const cifrar = new TextEncoder();
  let cancelada = false;
  const flujo = new ReadableStream<Uint8Array>({
    async start(salida) {
      const enviar = (m: MensajeReal) => {
        if (!cancelada) salida.enqueue(cifrar.encode(`${JSON.stringify(m)}\n`));
      };
      try {
        enviar({ tipo: "final", res: { ok: true, r: await correrEtapa(enviar) } });
      } catch (e) {
        enviar({ tipo: "final", res: { ok: false, error: e instanceof Error ? e.message : String(e) } });
      }
      if (!cancelada) salida.close();
    },
    cancel() {
      cancelada = true;
    },
  });
  // no-transform: que la compresión no retenga las líneas hasta el final.
  return new Response(flujo, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
}
