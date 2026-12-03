import { leerAmbiente, listarSolicitudes } from "../_lib/repo";
import { AvisoError, BASE, Encabezado, Paginador, TablaSolicitudes } from "../_components/ui";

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
        descripcion="Sus códigos CRM (CTRSalesPrograma_c) no son de un programa Activo en el catálogo de Oracle: no existen, no tienen estado o están Planificado, Finalizado o Cancelado. Quedan atoradas sin crear nada en Oracle. Si llegaron junto con códigos activos, estas son los clones con los inactivos: la original siguió con los activos. Cuando el programa esté Activo, reintenta desde el nodo «Código CRM inactivo» del lienzo."
      />
      {error && <AvisoError mensaje={error} />}
      {datos && (
        <>
          <TablaSolicitudes filas={datos.filas} vacio="Ninguna solicitud tiene códigos CRM inactivos." />
          <Paginador page={page} total={datos.total} pageSize={PAGE_SIZE} href={(p) => `${BASE}/codigo-inactivo?page=${p}`} />
        </>
      )}
    </div>
  );
}
