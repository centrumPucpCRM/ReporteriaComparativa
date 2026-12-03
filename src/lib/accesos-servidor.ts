// Solo servidor (usa el service role).
import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { ROLES_INICIALES, esModulo, estadoAcceso, listaAdmins, type EstadoAcceso, type MetaAcceso, type Rol } from "@/lib/accesos";

export const adminsArranque = () => listaAdmins(process.env.PLATAFORMA_ADMINS);

export function estadoDe(user: Pick<User, "email" | "app_metadata"> | null): EstadoAcceso {
  return estadoAcceso(user?.email, (user?.app_metadata ?? null) as MetaAcceso | null, adminsArranque());
}

/** Usuario con sesión y lo que puede ver (para menús y páginas). */
export async function usuarioActual(): Promise<{ user: User | null; estado: EstadoAcceso }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { user, estado: estadoDe(user) };
}

export async function requireAdminPlataforma(): Promise<User> {
  const { user, estado } = await usuarioActual();
  if (!user || !estado.admin) throw new Error("Solo un administrador puede gestionar los accesos.");
  return user;
}

/** Roles de la tabla `public.plataforma_rol`; si aún no existe, los iniciales (solo lectura). */
export async function leerRoles(): Promise<{ roles: Rol[]; sinTabla: string | null }> {
  const { data, error } = await createAdminClient().from("plataforma_rol").select("id, nombre, modulos, es_admin").order("es_admin", { ascending: false }).order("nombre");
  if (error) return { roles: ROLES_INICIALES, sinTabla: error.message };
  return {
    roles: (data ?? []).map((r) => ({ id: r.id, nombre: r.nombre, modulos: (r.modulos ?? []).filter(esModulo), es_admin: !!r.es_admin })),
    sinTabla: null,
  };
}

export async function listarUsuarios(): Promise<User[]> {
  const admin = createAdminClient();
  const todos: User[] = [];
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    todos.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return todos;
}
