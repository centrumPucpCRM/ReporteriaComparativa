import { NextResponse } from "next/server";
import { checkApiKey } from "@/lib/api-auth";
import { buscarContacto, ejecutarIdentidad, validarEntrada, type QuePrueba } from "@/lib/identidad/pasos";
import { leerUmbralDni } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/repo";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Servicio de identidad para el worker del EC2 (Eloqua → Oracle): ejecuta Validar DNI y/o Validar
 * RUC con sus pasos siguientes y devuelve los eventos (mismo formato que la tabla `evento`) y la
 * salida de cada rama. No escribe nada en la cola: eso lo hace el worker.
 *
 *   POST /api/identidad/validar   Authorization: Bearer <IDENTIDAD_API_KEY>
 *   { "dni": "45215942", "nombre": "Carlos Garcia", "ruc": "", "empresa": "", "correo": "", "celular": "", "que": "AMBOS" }
 *   que: CORREO · TELEFONO (unitarios) · CONTACTO (los dos + decisión) · DNI · RUC · AMBOS · TODO
 *   que: "VALIDAR" + "payload": <body de Eloqua> → paso VALIDAR (+ CODIGO_CRM_INACTIVO): { eventos, salida }
 *     salida.ok = sigue con `programas` (activos); si trae `inactivos`, el worker clona la solicitud con esos
 *     códigos y el clon queda CODIGO_INACTIVO · tipo FALTAN = ERROR de validación · INACTIVO = la solicitud
 *     queda CODIGO_INACTIVO · ERROR = el catálogo de Oracle no respondió (reintentable).
 *   que: "BUSCAR_CONTACTO" + "dni" → { evento, salida }: NO_EXISTE (crear) · EXISTE (actualizar) ·
 *     DUPLICADOS (unificar) · ERROR (Oracle no respondió: reintentar, nunca crear).
 *   opcional: "umbral": 0.8 (o 80) para "¿Alguno ≥X% en Oracle?", o "ambiente": "prod"|"test" para usar
 *   el configurado en la plataforma. Sin ninguno = 80%. El umbral usado vuelve en el evento CONFIRMAR_DNI_ORACLE.
 */
export async function POST(req: Request) {
  const auth = checkApiKey(req, "IDENTIDAD_API_KEY");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 });
  if (body.que === "BUSCAR_CONTACTO") {
    if (typeof body.dni !== "string" || !body.dni.trim()) return NextResponse.json({ error: "Falta dni" }, { status: 400 });
    return NextResponse.json(await buscarContacto(body.dni));
  }
  if (body.que === "VALIDAR") {
    if (!body.payload || typeof body.payload !== "object") return NextResponse.json({ error: "Falta payload" }, { status: 400 });
    return NextResponse.json(await validarEntrada(body.payload as Record<string, unknown>));
  }
  const texto = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  const que = (["CORREO", "TELEFONO", "CONTACTO", "DNI", "RUC", "AMBOS", "TODO"].includes(texto("que")) ? texto("que") : "AMBOS") as QuePrueba;
  if (["DNI", "AMBOS", "TODO"].includes(que) && !texto("dni")) return NextResponse.json({ error: "Falta dni" }, { status: 400 });

  try {
    const lead = {
      dni: texto("dni"),
      nombre: texto("nombre"),
      ruc: texto("ruc"),
      empresa: texto("empresa"),
      correo: texto("correo"),
      celular: texto("celular"),
    };
    // Umbral de CONFIRMAR_DNI_ORACLE: `umbral` explícito (0–1 o %) o el configurado en `ambiente`; si no, 80%.
    const u = Number(body.umbral);
    const umbralDni =
      body.umbral != null && body.umbral !== "" && Number.isFinite(u) && u > 0
        ? (u > 1 ? u / 100 : u)
        : body.ambiente === "prod" || body.ambiente === "test"
          ? await leerUmbralDni(body.ambiente)
          : null;
    const r = await ejecutarIdentidad(lead, que, { umbralDni });
    return NextResponse.json(r);
  } catch (e) {
    console.error("[identidad] validar:", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
