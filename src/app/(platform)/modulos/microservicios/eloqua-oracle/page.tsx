import Link from "next/link";
import { ESTADO_ESTILO, type Cola, type EstadoSolicitud, type Resumen, type TiemposReales } from "@/lib/eloqua-oracle";
import { leerAmbiente, leerUmbralDni, listarSolicitudes, obtenerCola, obtenerResumen, obtenerTiemposReales } from "./_lib/repo";
import { reanudar, sincronizarExcelsReglaVentas } from "./actions";
import { BotonAccion } from "./_components/controles";
import CanvasCola from "./_components/CanvasCola";
import RefrescoCola from "./_components/RefrescoCola";
import { AvisoError, BASE, Encabezado, Paginador, TablaSolicitudes, Tarjeta } from "./_components/ui";

export const dynamic = "force-dynamic";
// Reintentar y lanzar pruebas procesan la cola al responder: cada solicitud tarda hasta unos 230 s.
export const maxDuration = 300;

const ORDEN: EstadoSolicitud[] = ["PENDIENTE", "EN_PROCESO", "OK", "PARCIAL", "ERROR", "EN_ESPERA", "SIN_CONTACTO", "CODIGO_INACTIVO", "DESCARTADO"];
/** «Últimas solicitudes» conserva su tamaño de siempre (8 filas) y se pagina. */
const RECIENTES_POR_PAGINA = 8;

export default async function ResumenPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const page = Math.max(1, Number(sp.page) || 1);
  const ambiente = await leerAmbiente();
  let resumen: Resumen | null = null;
  let cola: Cola | null = null;
  let umbralDni: number | null = null;
  let tiempos: TiemposReales = {};
  let recientes: Awaited<ReturnType<typeof listarSolicitudes>> | null = null;
  let error: string | null = null;
  try {
    [resumen, cola, umbralDni, tiempos, recientes] = await Promise.all([
      obtenerResumen(ambiente),
      obtenerCola(ambiente),
      leerUmbralDni(ambiente),
      // Solo alimenta la emulación del lienzo: si falla, se emula sin mediciones.
      obtenerTiemposReales(ambiente).catch(() => ({})),
      listarSolicitudes(ambiente, { estados: Object.keys(ESTADO_ESTILO) as EstadoSolicitud[], buscar: q, page, pageSize: RECIENTES_POR_PAGINA }),
    ]);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8">
      <Encabezado
        titulo="Eloqua → Oracle Sales Cloud"
        descripcion="Registros que envía Eloqua: se encolan en el EC2 y se procesan uno por uno hasta crear o actualizar el lead."
      />

      {error && <AvisoError mensaje={error} />}

      {resumen && cola && (
        <>
          <RefrescoCola ambiente={ambiente} activo={ambiente !== "demo" && (cola.pendientes > 0 || Object.values(cola.porPaso).some((p) => p.enCurso > 0))} />
          {resumen.control.pausado && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3">
              <div className="text-sm text-red-800">
                <span className="font-semibold">La cola está pausada.</span> {resumen.control.motivo ?? ""}
              </div>
              <BotonAccion accion={reanudar} label="Reanudar cola" confirmar="¿Reanudar el procesamiento de la cola?" variante="peligro" />
            </div>
          )}

          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Recibidos hoy</div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-9">
              {ORDEN.map((e) => (
                <Tarjeta key={e} className="p-4">
                  <div className="text-xs font-semibold text-gray-500">{ESTADO_ESTILO[e].label}</div>
                  <div className="mt-1 text-2xl font-bold text-gray-900">{resumen.hoy[e]}</div>
                </Tarjeta>
              ))}
              <Link href={`${BASE}/duplicados`} className="block">
                <Tarjeta className="h-full p-4 transition hover:border-amber-300">
                  <div className="text-xs font-semibold text-amber-700">Duplicados DNI</div>
                  <div className="mt-1 text-2xl font-bold text-gray-900">{resumen.duplicadosPendientes}</div>
                </Tarjeta>
              </Link>
            </div>
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-gray-900">Lienzo de la integración</h3>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-gray-500">Azul = en curso · Rojo = detenidas con error · Ámbar = esperan al cliente · Gris = salieron hoy · clic en un paso para reintentar</span>
                <BotonAccion
                  accion={sincronizarExcelsReglaVentas}
                  label="Sincronizar Excels"
                  confirmar="Trae a Supabase los datos actuales de los Excel de la regla de ventas. El esfuerzo queda igual al del Excel. ¿Continuar?"
                />
              </div>
            </div>
            <CanvasCola cola={cola} umbralDni={umbralDni} tiempos={tiempos} ambiente={ambiente} />
          </div>

          {recientes && (
            <div id="ultimas" className="scroll-mt-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-gray-900">Últimas solicitudes</h3>
                {/* El #ultimas deja la página en la tabla al buscar o cambiar de página, no arriba del lienzo. */}
                <form method="get" action={`${BASE}#ultimas`} className="flex flex-wrap items-center gap-2">
                  <input
                    name="q"
                    defaultValue={q}
                    placeholder="DNI, correo, celular o nombre"
                    className="w-72 rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-900 focus:border-violet-500 focus:outline-none"
                  />
                  <button type="submit" className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-700">
                    Buscar
                  </button>
                  {q && (
                    <Link href={`${BASE}#ultimas`} className="text-sm font-semibold text-violet-700 hover:underline">
                      Limpiar
                    </Link>
                  )}
                </form>
              </div>
              <TablaSolicitudes
                filas={recientes.filas}
                vacio={q ? "Ninguna solicitud coincide con la búsqueda." : "Todavía no llegan solicitudes."}
              />
              <Paginador
                page={page}
                total={recientes.total}
                pageSize={RECIENTES_POR_PAGINA}
                href={(p) => `${BASE}?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}#ultimas`}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
