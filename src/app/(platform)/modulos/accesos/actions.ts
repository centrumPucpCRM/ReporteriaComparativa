"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { adminsArranque, leerRoles, listarUsuarios, requireAdminPlataforma } from "@/lib/accesos-servidor";
import { correoValido, esModulo, idDeRol, metaDeRol, type MetaAcceso, type ModuloId } from "@/lib/accesos";

export type Resultado = { ok: true; mensaje: string } | { ok: false; error: string };

const RUTA = "/modulos/accesos";
const SIN_ACCESO_BAN = "876000h"; // ~100 años: además de acceso=false, que no pueda renovar la sesión.
const fallo = (e: unknown): Resultado => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

async function rolPorId(id: string) {
  const { roles } = await leerRoles();
  const rol = roles.find((r) => r.id === id);
  if (!rol) throw new Error(`No existe el rol «${id}».`);
  return rol;
}

/** Da acceso a un correo con un rol: si ya tiene cuenta (contraseña o Google) se actualiza; si no, se crea sin contraseña. */
export async function darAcceso(email: string, rolId: string): Promise<Resultado> {
  try {
    await requireAdminPlataforma();
    const correo = email.trim().toLowerCase();
    if (!correoValido(correo)) throw new Error("Correo no válido.");
    const rol = await rolPorId(rolId);
    const admin = createAdminClient();
    const existente = (await listarUsuarios()).find((u) => u.email?.toLowerCase() === correo);
    if (existente) {
      const { error } = await admin.auth.admin.updateUserById(existente.id, { app_metadata: metaDeRol(rol), ban_duration: "none" });
      if (error) throw new Error(error.message);
      revalidatePath(RUTA);
      return { ok: true, mensaje: `${correo} ya tenía cuenta: ahora entra como ${rol.nombre}.` };
    }
    const { error } = await admin.auth.admin.createUser({ email: correo, email_confirm: true, app_metadata: metaDeRol(rol) });
    if (error) throw new Error(error.message);
    revalidatePath(RUTA);
    return { ok: true, mensaje: `${correo} ya puede entrar con Google como ${rol.nombre}.` };
  } catch (e) {
    return fallo(e);
  }
}

/** Cambia el rol (y devuelve el acceso si se lo habían quitado). */
export async function asignarRol(userId: string, rolId: string): Promise<Resultado> {
  try {
    const yo = await requireAdminPlataforma();
    const rol = await rolPorId(rolId);
    if (userId === yo.id && !rol.es_admin && !adminsArranque().includes((yo.email ?? "").toLowerCase())) {
      throw new Error("No puedes quitarte a ti mismo el rol de administrador.");
    }
    const { data, error } = await createAdminClient().auth.admin.updateUserById(userId, { app_metadata: metaDeRol(rol), ban_duration: "none" });
    if (error) throw new Error(error.message);
    revalidatePath(RUTA);
    return { ok: true, mensaje: `${data.user.email}: ${rol.nombre}.` };
  } catch (e) {
    return fallo(e);
  }
}

export async function quitarAcceso(userId: string): Promise<Resultado> {
  try {
    const yo = await requireAdminPlataforma();
    if (userId === yo.id) throw new Error("No puedes quitarte el acceso a ti mismo.");
    const admin = createAdminClient();
    const { data: actual, error: e1 } = await admin.auth.admin.getUserById(userId);
    if (e1) throw new Error(e1.message);
    if (adminsArranque().includes((actual.user.email ?? "").toLowerCase())) {
      throw new Error("Es un administrador de arranque (PLATAFORMA_ADMINS): se quita desde las variables de Vercel.");
    }
    const meta = (actual.user.app_metadata ?? {}) as MetaAcceso;
    const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: { acceso: false, rol: meta.rol ?? null, modulos: [], admin: false }, ban_duration: SIN_ACCESO_BAN });
    if (error) throw new Error(error.message);
    revalidatePath(RUTA);
    return { ok: true, mensaje: `${actual.user.email} ya no puede entrar.` };
  } catch (e) {
    return fallo(e);
  }
}

/** Crea o actualiza un rol y reescribe los módulos de los usuarios que lo tienen. */
export async function guardarRol(entrada: { id?: string; nombre: string; modulos: string[]; es_admin: boolean }): Promise<Resultado> {
  try {
    await requireAdminPlataforma();
    const nombre = entrada.nombre.trim();
    if (!nombre) throw new Error("El rol necesita un nombre.");
    const id = entrada.id || idDeRol(nombre);
    if (!id) throw new Error("Nombre de rol no válido.");
    if (id === "admin" && !entrada.es_admin) throw new Error("El rol Administrador no puede dejar de ser admin.");
    const modulos = entrada.modulos.filter(esModulo) as ModuloId[];
    const { roles, sinTabla } = await leerRoles();
    if (sinTabla) throw new Error("Falta la tabla de roles: corre sql/plataforma_roles.sql en Supabase → SQL Editor.");
    if (!entrada.id && roles.some((r) => r.id === id)) throw new Error(`Ya existe un rol «${id}».`);

    const admin = createAdminClient();
    const { error } = await admin.from("plataforma_rol").upsert({ id, nombre, modulos, es_admin: entrada.es_admin, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);

    const rol = { id, nombre, modulos, es_admin: entrada.es_admin };
    const usuarios = (await listarUsuarios()).filter((u) => (u.app_metadata as MetaAcceso)?.acceso === true && (u.app_metadata as MetaAcceso)?.rol === id);
    for (const u of usuarios) {
      const { error: e } = await admin.auth.admin.updateUserById(u.id, { app_metadata: metaDeRol(rol) });
      if (e) throw new Error(`Rol guardado, pero falló al actualizar a ${u.email}: ${e.message}`);
    }
    revalidatePath(RUTA);
    return { ok: true, mensaje: `Rol ${nombre} guardado${usuarios.length ? ` (${usuarios.length} usuario${usuarios.length === 1 ? "" : "s"} actualizado${usuarios.length === 1 ? "" : "s"})` : ""}.` };
  } catch (e) {
    return fallo(e);
  }
}

export async function eliminarRol(id: string): Promise<Resultado> {
  try {
    await requireAdminPlataforma();
    if (id === "admin") throw new Error("El rol Administrador no se puede eliminar.");
    const usan = (await listarUsuarios()).filter((u) => (u.app_metadata as MetaAcceso)?.acceso === true && (u.app_metadata as MetaAcceso)?.rol === id);
    if (usan.length) throw new Error(`Lo tienen ${usan.length} usuario(s): cámbiales el rol antes de eliminarlo.`);
    const { error } = await createAdminClient().from("plataforma_rol").delete().eq("id", id);
    if (error) throw new Error(error.message);
    revalidatePath(RUTA);
    return { ok: true, mensaje: "Rol eliminado." };
  } catch (e) {
    return fallo(e);
  }
}
