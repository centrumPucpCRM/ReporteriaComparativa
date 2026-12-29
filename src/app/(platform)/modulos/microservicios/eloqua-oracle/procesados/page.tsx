import { ESTADO_ESTILO, type EstadoSolicitud } from "@/lib/eloqua-oracle";
import { fuentesRecibidas, leerAmbiente, listarSolicitudes } from "../_lib/repo";
import { AvisoError, BASE, Encabezado, Paginador, TablaSolicitudes } from "../_components/ui";

export const dynamic = "force-dynamic";

const TAMANOS = [25, 50, 100];
const ARCHIVADAS = "ARCHIVADAS";
const TODOS = Object.keys(ESTADO_ESTILO) as EstadoSolicitud[];

/**
 * Todas las solicitudes que llegaron, con su estado y su origen (Fuente / Detalle y formulario), un buscador por DNI,
 * correo o celular (también nombre) y filtros por estado, Fuente y formulario (17/12/2026). Es la única lista del menú junto al Resumen (dashboard) y el Contrato Eloqua (03/12/2026).
 */
export default async function ProcesadosPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; estado?: string; tam?: string; fuente?: string; formulario?: string }> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  // 25 por página por defecto (pedido del usuario, 14/12/2026); también 50 o 100.
  const PAGE_SIZE = TAMANOS.includes(Number(sp.tam)) ? Number(sp.tam) : TAMANOS[0];
  const q = (sp.q ?? "").trim();
  const estado = TODOS.includes(sp.estado as EstadoSolicitud) ? (sp.estado as EstadoSolicitud) : null;
  // Las archivadas no salen en la lista: solo al elegir «Archivadas» en el filtro de estado (28/12/2026).
  const archivadas = sp.estado === ARCHIVADAS;
  const fuente = (sp.fuente ?? "").trim() || null;
  const formulario = sp.formulario === "MASINFO" || sp.formulario === "ADMISION" ? sp.formulario : null;
  const ambiente = await leerAmbiente();
  let fuentes: string[] = [];
  let datos: Awaited<ReturnType<typeof listarSolicitudes>> | null = null;
  let error: string | null = null;
  try {
    [datos, fuentes] = await Promise.all([
      listarSolicitudes(ambiente, { estados: estado ? [estado] : TODOS, buscar: q, fuente, formulario, archivadas, page, pageSize: PAGE_SIZE }),
      fuentesRecibidas(ambiente),
    ]);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const url = (p: number, tam: number) =>
    `${BASE}/procesados?${new URLSearchParams({
      ...(q ? { q } : {}),
      ...(estado ? { estado } : archivadas ? { estado: ARCHIVADAS } : {}),
      ...(fuente ? { fuente } : {}),
      ...(formulario ? { formulario } : {}),
      ...(tam !== TAMANOS[0] ? { tam: String(tam) } : {}),
      page: String(p),
    })}`;

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-4 py-8">
      <Encabezado
        titulo="Procesados"
        descripcion="Todas las solicitudes que llegaron de Eloqua, con su estado y de dónde vienen (Fuente / Detalle y formulario). Busca por DNI, correo o celular (o por nombre); haz clic en el número para ver su recorrido completo."
      />
      <form method="get" action={`${BASE}/procesados`} className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-4">
        <input
          name="q"
          defaultValue={q}
          placeholder="DNI, correo o celular (p. ej. 73040421, andre@…, 925934629)"
          className="min-w-[280px] flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-violet-500 focus:outline-none"
        />
        <select name="estado" defaultValue={archivadas ? ARCHIVADAS : (estado ?? "")} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900">
          <option value="">Todos los estados</option>
          {TODOS.map((e) => (
            <option key={e} value={e}>
              {ESTADO_ESTILO[e].label}
            </option>
          ))}
          <option value={ARCHIVADAS}>Archivadas</option>
        </select>
        <select name="fuente" defaultValue={fuente ?? ""} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900">
          <option value="">Todas las fuentes</option>
          {[...new Set([...fuentes, ...(fuente ? [fuente] : [])])].map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <select name="formulario" defaultValue={formulario ?? ""} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900">
          <option value="">Más info y admisión</option>
          <option value="MASINFO">Más info</option>
          <option value="ADMISION">Admisión</option>
        </select>
        {PAGE_SIZE !== TAMANOS[0] && <input type="hidden" name="tam" value={PAGE_SIZE} />}
        <button type="submit" className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700">
          Buscar
        </button>
        {(q || estado || archivadas || fuente || formulario) && (
          <a href={`${BASE}/procesados`} className="text-sm font-semibold text-violet-700 hover:underline">
            Limpiar
          </a>
        )}
        {datos && <span className="ml-auto text-sm text-gray-500">{datos.total.toLocaleString("es-PE")} solicitudes</span>}
      </form>
      {error && <AvisoError mensaje={error} />}
      {datos && (
        <>
          {/* La tabla no pasa del alto de la pantalla: se desplaza por dentro y el paginador queda a la vista. */}
          <TablaSolicitudes
            filas={datos.filas}
            vacio={q || estado || archivadas || fuente || formulario ? "Ninguna solicitud coincide con la búsqueda." : "Aún no llegó ninguna solicitud."}
            altoMaximo="max-h-[max(18rem,calc(100dvh-25rem))]"
          />
          <Paginador
            page={page}
            total={datos.total}
            pageSize={PAGE_SIZE}
            href={(p) => url(p, PAGE_SIZE)}
            tamanos={TAMANOS}
            hrefTamano={(n) => url(1, n)}
          />
        </>
      )}
    </div>
  );
}
