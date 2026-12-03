import { requireUser } from "@/components/data-table/createTableActions";
import { estadoDe } from "@/lib/accesos-servidor";
import { ADMINS_LINKS, esAdminLinks, filasLinks, filasVisibles, type FilaLink } from "@/lib/links-personalizados";
import { ARCHIVOS, leerExcel } from "@/lib/regla-ventas/s3";
import GeneradorLinks from "./GeneradorLinks";

export const dynamic = "force-dynamic";

/**
 * Módulo «Links personalizados» (fuera de Eloqua → Oracle desde el 03/12/2026, para las ejecutivas). Links de los formularios (reemplaza al «Generador de Links» de Google Sheets, 03/12/2026). Lee
 * DetalleTerritorios de S3 (las mismas columnas que la hoja NuevosFomularios): un asesor ve solo sus programas, por el
 * correo con que inició sesión (= V_Email en Oracle); un admin (`ADMINS_LINKS` o `LINKS_ADMINS`) ve todo.
 */
export default async function LinksPage() {
  const user = await requireUser();
  const email = user.email ?? "";
  const admins = process.env.LINKS_ADMINS?.trim() ? process.env.LINKS_ADMINS.split(",").map((s) => s.trim()).filter(Boolean) : ADMINS_LINKS;
  // Admin de links: la lista del Apps Script o un admin de la plataforma (/modulos/accesos).
  const admin = esAdminLinks(email, admins) || estadoDe(user).admin;
  let filas: FilaLink[] = [];
  let error: string | null = null;
  try {
    const todas = filasLinks(await leerExcel(ARCHIVOS.territorios));
    filas = admin ? todas : filasVisibles(todas, email, admins);
  } catch (e) {
    error = `No se pudo leer DetalleTerritorios: ${e instanceof Error ? e.message : String(e)}`;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Links personalizados</h2>
        <p className="mt-1 text-sm text-gray-500">
          Ubica tu programa con los filtros y comparte el enlace de Admisión o de Más información. Quien llena el formulario desde tu enlace llega como
          Esfuerzo Comercial con tu nombre.
        </p>
      </div>
      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      ) : (
        <GeneradorLinks filas={filas} admin={admin} correo={email} />
      )}
    </div>
  );
}
