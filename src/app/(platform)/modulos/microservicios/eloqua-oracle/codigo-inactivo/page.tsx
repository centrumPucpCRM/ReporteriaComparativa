import { campoPayload, formatoFecha } from "@/lib/eloqua-oracle";
import { leerAmbiente, listarSolicitudes } from "../_lib/repo";
import { AvisoError, BASE, Encabezado, Paginador } from "../_components/ui";
import CorregirCodigo, { type FilaCodigoInactivo } from "./CorregirCodigo";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function CodigoInactivoPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const page = Number((await searchParams).page) || 1;
  const ambiente = await leerAmbiente();
  let datos: Awaited<ReturnType<typeof listarSolicitudes>> | null = null;
  let error: string | null = null;
  try {
    datos = await listarSolicitudes(ambiente, { estados: ["CODIGO_INACTIVO"], page, pageSize: PAGE_SIZE });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
      <Encabezado
        titulo="Código CRM inactivo"
        descripcion="Sus códigos CRM (CTRSalesPrograma_c) no son de un programa Activo en el catálogo de Oracle: no existen, no tienen estado o están Planificado, Finalizado o Cancelado. Quedan atoradas sin crear nada en Oracle. Si llegaron junto con códigos activos, estas son los clones con los inactivos: la original siguió con los activos. Escribe el código correcto: se comprueba en Oracle y, si está Activo, la solicitud retoma el flujo desde Validar. Si el programa solo falta activarlo, también puedes reintentar desde el nodo «Código CRM inactivo» del lienzo."
      />
      {error && <AvisoError mensaje={error} />}
      {datos && (
        <>
          {datos.filas.length ? (
            <div className="space-y-3">
              {datos.filas.map((s) => {
                const p = (s.payload ?? {}) as Record<string, unknown>;
                const fila: FilaCodigoInactivo = {
                  id: s.id,
                  recibido: formatoFecha(s.recibido_at),
                  dni: s.dni,
                  nombre: [campoPayload(p, "FirstName"), campoPayload(p, "LastName")].filter(Boolean).join(" ") || "Sin nombre",
                  codigos: campoPayload(p, "CTRSalesPrograma_c").split("::").filter(Boolean).join(", "),
                  motivo: s.error_motivo ?? "Código CRM inactivo",
                  clonadaDe: (s as { clonada_de?: number | null }).clonada_de ?? null,
                  correcciones: Array.isArray(p._correcciones_codigo) ? p._correcciones_codigo.length : 0,
                };
                return <CorregirCodigo key={s.id} fila={fila} base={BASE} />;
              })}
            </div>
          ) : (
            <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500">Ninguna solicitud tiene códigos CRM inactivos.</p>
          )}
          <Paginador page={page} total={datos.total} pageSize={PAGE_SIZE} href={(p) => `${BASE}/codigo-inactivo?page=${p}`} />
        </>
      )}
    </div>
  );
}
