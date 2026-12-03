/**
 * Accesos a la plataforma (SSO con Google + roles, 03/12/2026). Lógica pura: la usan el middleware (edge), el callback
 * del login, los menús y la pantalla de admin `/modulos/accesos`.
 *
 * - Solo entran los correos que un admin dio de alta: `app_metadata.acceso === true`.
 * - El rol define los módulos que ve. Se copia al usuario (`app_metadata.rol/modulos/admin`) para que el middleware no
 *   tenga que leer la base en cada pedido; al cambiar los módulos de un rol se reescriben sus usuarios.
 * - Cuentas de usuario y contraseña creadas antes del SSO (sin `acceso` en app_metadata): siguen con acceso total hasta
 *   que un admin les asigne un rol o les quite el acceso.
 * - `PLATAFORMA_ADMINS` (env, correos separados por coma): admins de arranque, siempre entran con todo.
 */

export type ModuloId = "reporteria" | "links-personalizados" | "eloqua-oracle" | "eloqua-webhooks" | "infobip-ext" | "sistema-vacaciones";

export const MODULOS: readonly { id: ModuloId; nombre: string; ruta: string }[] = [
  { id: "reporteria", nombre: "Reportería", ruta: "/modulos/reporteria" },
  { id: "links-personalizados", nombre: "Links personalizados", ruta: "/modulos/links-personalizados" },
  { id: "eloqua-oracle", nombre: "Eloqua → Oracle", ruta: "/modulos/microservicios/eloqua-oracle" },
  { id: "eloqua-webhooks", nombre: "Eloqua Webhooks", ruta: "/modulos/microservicios/eloqua-webhooks" },
  { id: "infobip-ext", nombre: "Infobip Ext", ruta: "/modulos/microservicios/infobip-ext" },
  { id: "sistema-vacaciones", nombre: "Sistema de Vacaciones", ruta: "/modulos/microservicios/sistema-vacaciones" },
];

export const TODOS_LOS_MODULOS: ModuloId[] = MODULOS.map((m) => m.id);
export const MICROSERVICIOS: ModuloId[] = ["eloqua-oracle", "eloqua-webhooks", "infobip-ext", "sistema-vacaciones"];
export const RUTA_ACCESOS = "/modulos/accesos";
export const ADMINS_ARRANQUE = ["andre.zambrano@pucp.edu.pe"];

export interface Rol {
  id: string;
  nombre: string;
  modulos: ModuloId[];
  es_admin: boolean;
}

/** Roles con que arranca (los mismos que siembra `sql/plataforma_roles.sql`); se usan si la tabla aún no existe. */
export const ROLES_INICIALES: Rol[] = [
  { id: "admin", nombre: "Administrador", modulos: [...TODOS_LOS_MODULOS], es_admin: true },
  { id: "ejecutivo", nombre: "Ejecutivo", modulos: ["links-personalizados"], es_admin: false },
];

/** Lo que guarda Supabase en `app_metadata` (más `provider`/`providers`, que pone Supabase). */
export interface MetaAcceso {
  acceso?: boolean;
  rol?: string;
  modulos?: string[];
  admin?: boolean;
  provider?: string;
  providers?: string[];
}

export type TipoAcceso = "arranque" | "rol" | "heredado" | "sin_acceso";

export interface EstadoAcceso {
  acceso: boolean;
  admin: boolean;
  modulos: ModuloId[];
  tipo: TipoAcceso;
  rol: string | null;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function listaAdmins(env: string | undefined): string[] {
  const lista = (env ?? "").split(",").map(norm).filter(Boolean);
  return lista.length ? lista : ADMINS_ARRANQUE;
}

export function esModulo(id: string): id is ModuloId {
  return (TODOS_LOS_MODULOS as string[]).includes(id);
}

export function estadoAcceso(email: string | null | undefined, meta: MetaAcceso | null | undefined, admins: string[]): EstadoAcceso {
  const m = meta ?? {};
  if (email && admins.map(norm).includes(norm(email))) {
    return { acceso: true, admin: true, modulos: [...TODOS_LOS_MODULOS], tipo: "arranque", rol: m.rol ?? "admin" };
  }
  if (m.acceso === true) {
    const admin = m.admin === true;
    return { acceso: true, admin, modulos: admin ? [...TODOS_LOS_MODULOS] : (m.modulos ?? []).filter(esModulo), tipo: "rol", rol: m.rol ?? null };
  }
  // Cuenta de usuario y contraseña de antes del SSO, que nadie tocó todavía: entra como antes (todo, sin la pantalla de accesos).
  if (m.acceso === undefined && m.provider === "email") {
    return { acceso: true, admin: false, modulos: [...TODOS_LOS_MODULOS], tipo: "heredado", rol: null };
  }
  return { acceso: false, admin: false, modulos: [], tipo: "sin_acceso", rol: m.rol ?? null };
}

/** Qué protege una ruta: un módulo, la pantalla de accesos, un hub (abierto si ve algo de adentro) o nada. */
export type Destino = { tipo: "modulo"; id: ModuloId } | { tipo: "accesos" } | { tipo: "hub"; modulos: ModuloId[] } | { tipo: "libre" };

const bajo = (ruta: string, prefijo: string) => ruta === prefijo || ruta.startsWith(`${prefijo}/`);

export function destinoDeRuta(ruta: string): Destino {
  if (bajo(ruta, RUTA_ACCESOS)) return { tipo: "accesos" };
  // El prefijo más largo gana.
  const m = [...MODULOS].sort((a, b) => b.ruta.length - a.ruta.length).find((x) => bajo(ruta, x.ruta));
  if (m) return { tipo: "modulo", id: m.id };
  if (bajo(ruta, "/modulos/microservicios")) return { tipo: "hub", modulos: MICROSERVICIOS };
  return { tipo: "libre" };
}

export function puedeVerRuta(estado: EstadoAcceso, ruta: string): boolean {
  if (!estado.acceso) return false;
  const d = destinoDeRuta(ruta);
  if (d.tipo === "accesos") return estado.admin;
  if (d.tipo === "modulo") return estado.modulos.includes(d.id);
  if (d.tipo === "hub") return d.modulos.some((id) => estado.modulos.includes(id));
  return true;
}

/** `app_metadata` que se le escribe a un usuario con ese rol. */
export function metaDeRol(rol: Rol): Required<Pick<MetaAcceso, "acceso" | "rol" | "modulos" | "admin">> {
  return { acceso: true, rol: rol.id, modulos: rol.es_admin ? [...TODOS_LOS_MODULOS] : rol.modulos.filter(esModulo), admin: rol.es_admin };
}

/** Slug de rol a partir del nombre: «Jefe de Producto» → «jefe-de-producto». */
export function idDeRol(nombre: string): string {
  return nombre
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function correoValido(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** Ruta interna segura para `?next=` (evita redirigir a otro sitio). */
export function rutaInterna(next: string | null | undefined, porDefecto = "/modulos"): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : porDefecto;
}

/** Mensajes de `/login?error=`. */
export const ERRORES_LOGIN: Record<string, string> = {
  sin_cuenta: "Tu cuenta de Google no tiene acceso a la plataforma. Pide acceso al administrador.",
  sin_acceso: "Tu acceso a la plataforma fue retirado. Si es un error, habla con el administrador.",
  bloqueada: "Tu cuenta está bloqueada. Habla con el administrador.",
  cancelado: "Cancelaste el inicio de sesión con Google.",
  auth_callback_error: "No se pudo iniciar sesión con Google. Inténtalo de nuevo.",
  invalid_invite: "El enlace no es válido o ya venció.",
};
