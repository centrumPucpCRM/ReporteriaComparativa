import { estadoDe, leerRoles, listarUsuarios, requireAdminPlataforma } from "@/lib/accesos-servidor";
import { MODULOS, type MetaAcceso } from "@/lib/accesos";
import PanelAccesos, { type UsuarioFila } from "./PanelAccesos";

export const dynamic = "force-dynamic";

/** Usuarios que pueden entrar (SSO con Google o usuario y contraseña), su rol y los módulos de cada rol. */
export default async function AccesosPage() {
  const yo = await requireAdminPlataforma();
  const { roles, sinTabla } = await leerRoles();
  let usuarios: UsuarioFila[] = [];
  let error: string | null = null;
  try {
    usuarios = (await listarUsuarios())
      .map((u) => {
        const meta = (u.app_metadata ?? {}) as MetaAcceso;
        const e = estadoDe(u);
        return {
          id: u.id,
          email: u.email ?? "(sin correo)",
          entraCon: (meta.providers ?? [meta.provider ?? ""]).filter(Boolean),
          tipo: e.tipo,
          rol: meta.rol ?? null,
          ultimoIngreso: u.last_sign_in_at ?? null,
          yo: u.id === yo.id,
        };
      })
      .sort((a, b) => a.email.localeCompare(b.email));
  } catch (e) {
    error = `No se pudo leer los usuarios: ${e instanceof Error ? e.message : String(e)}`;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Accesos</h2>
        <p className="mt-1 text-sm text-gray-500">
          Solo entran con Google los correos que agregues aquí. Cada uno entra con un rol, y el rol define qué módulos ve.
        </p>
      </div>
      {sinTabla && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Falta la tabla de roles: corre <code>sql/plataforma_roles.sql</code> en Supabase → SQL Editor. Mientras tanto puedes dar acceso con los
          roles iniciales (Administrador y Ejecutivo), pero no editarlos.
        </div>
      )}
      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      ) : (
        <PanelAccesos usuarios={usuarios} roles={roles} modulos={MODULOS.map((m) => ({ id: m.id, nombre: m.nombre }))} rolesEditables={!sinTabla} />
      )}
    </div>
  );
}
