"use client";

import { useMemo, useState, useTransition } from "react";
import type { ModuloId, Rol, TipoAcceso } from "@/lib/accesos";
import { asignarRol, darAcceso, eliminarRol, guardarRol, quitarAcceso, type Resultado } from "./actions";

export interface UsuarioFila {
  id: string;
  email: string;
  entraCon: string[];
  tipo: TipoAcceso;
  rol: string | null;
  ultimoIngreso: string | null;
  yo: boolean;
}

const ESTADO: Record<TipoAcceso, { texto: string; clase: string }> = {
  rol: { texto: "Activo", clase: "bg-emerald-50 text-emerald-700" },
  arranque: { texto: "Admin de arranque", clase: "bg-violet-50 text-violet-700" },
  heredado: { texto: "Cuenta antigua: ve todo", clase: "bg-amber-50 text-amber-800" },
  sin_acceso: { texto: "Sin acceso", clase: "bg-gray-100 text-gray-500" },
};
const PROVEEDOR: Record<string, string> = { google: "Google", email: "Contraseña" };
const fecha = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short", timeZone: "America/Lima" }) : "Nunca");
const input = "rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900";

export default function PanelAccesos({
  usuarios,
  roles,
  modulos,
  rolesEditables,
}: {
  usuarios: UsuarioFila[];
  roles: Rol[];
  modulos: { id: ModuloId; nombre: string }[];
  rolesEditables: boolean;
}) {
  const [pendiente, empezar] = useTransition();
  const [aviso, setAviso] = useState<Resultado | null>(null);
  const [correo, setCorreo] = useState("");
  const [rolNuevo, setRolNuevo] = useState(roles.find((r) => !r.es_admin)?.id ?? roles[0]?.id ?? "");
  const [buscar, setBuscar] = useState("");
  const [verSinAcceso, setVerSinAcceso] = useState(false);

  const correr = (accion: () => Promise<Resultado>, alTerminar?: () => void) =>
    empezar(async () => {
      const r = await accion();
      setAviso(r);
      if (r.ok) alTerminar?.();
    });

  const nombreRol = (id: string | null) => roles.find((r) => r.id === id)?.nombre ?? id ?? "—";
  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return usuarios.filter((u) => (verSinAcceso || u.tipo !== "sin_acceso") && (!q || u.email.toLowerCase().includes(q)));
  }, [usuarios, buscar, verSinAcceso]);
  const sinAcceso = usuarios.filter((u) => u.tipo === "sin_acceso").length;

  return (
    <div className="space-y-6">
      {aviso && (
        <div className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm ${aviso.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"}`}>
          <span>{aviso.ok ? aviso.mensaje : aviso.error}</span>
          <button type="button" onClick={() => setAviso(null)} className="text-xs opacity-60 hover:opacity-100">
            Cerrar
          </button>
        </div>
      )}

      <section className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <h3 className="text-lg font-bold text-gray-900">Usuarios</h3>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            correr(() => darAcceso(correo, rolNuevo), () => setCorreo(""));
          }}
        >
          <label className="min-w-64 flex-1 text-xs font-medium text-gray-700">
            Correo (el de Google con que entrará)
            <input type="email" required value={correo} onChange={(e) => setCorreo(e.target.value)} placeholder="nombre@pucp.edu.pe" className={`mt-0.5 w-full ${input}`} />
          </label>
          <label className="text-xs font-medium text-gray-700">
            Rol
            <select value={rolNuevo} onChange={(e) => setRolNuevo(e.target.value)} className={`mt-0.5 block ${input}`}>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nombre}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={pendiente} className="rounded-lg bg-violet-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-violet-800 disabled:opacity-50">
            Dar acceso
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar correo" className={`w-64 ${input}`} />
          {sinAcceso > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-gray-600">
              <input type="checkbox" checked={verSinAcceso} onChange={(e) => setVerSinAcceso(e.target.checked)} />
              Mostrar los {sinAcceso} sin acceso
            </label>
          )}
        </div>

        <div className="overflow-x-auto rounded-xl border border-gray-200">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">Correo</th>
                <th className="px-3 py-2">Entra con</th>
                <th className="px-3 py-2">Rol</th>
                <th className="px-3 py-2">Estado</th>
                <th className="px-3 py-2">Último ingreso</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {visibles.map((u) => (
                <tr key={u.id}>
                  <td className="px-3 py-2 text-gray-900">
                    {u.email}
                    {u.yo && <span className="ml-1.5 text-xs text-gray-400">(tú)</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-600">{u.entraCon.map((p) => PROVEEDOR[p] ?? p).join(", ") || "—"}</td>
                  <td className="px-3 py-2">
                    <select
                      value={u.tipo === "rol" && u.rol ? u.rol : ""}
                      disabled={pendiente}
                      onChange={(e) => e.target.value && correr(() => asignarRol(u.id, e.target.value))}
                      className={input}
                      title={u.tipo === "sin_acceso" ? "Elegir un rol le devuelve el acceso" : undefined}
                    >
                      <option value="">{u.tipo === "rol" ? nombreRol(u.rol) : u.tipo === "arranque" ? "Administrador" : "Elegir rol…"}</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.nombre}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${ESTADO[u.tipo].clase}`}>{ESTADO[u.tipo].texto}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-600">{fecha(u.ultimoIngreso)}</td>
                  <td className="px-3 py-2 text-right">
                    {u.tipo !== "sin_acceso" && u.tipo !== "arranque" && !u.yo && (
                      <button
                        type="button"
                        disabled={pendiente}
                        onClick={() => confirm(`¿Quitar el acceso a ${u.email}?`) && correr(() => quitarAcceso(u.id))}
                        className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-50"
                      >
                        Quitar acceso
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!visibles.length && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                    Ningún usuario coincide.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-gray-500">
          «Cuenta antigua»: usuario y contraseña de antes del SSO; ve todo hasta que le asignes un rol. Para devolver el acceso a alguien, elígele un rol.
        </p>
      </section>

      <section className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <h3 className="text-lg font-bold text-gray-900">Roles y módulos</h3>
        <div className="grid gap-3 md:grid-cols-2">
          {roles.map((r) => (
            <EditorRol key={r.id} rol={r} modulos={modulos} editable={rolesEditables} pendiente={pendiente} correr={correr} />
          ))}
          {rolesEditables && <EditorRol modulos={modulos} editable pendiente={pendiente} correr={correr} />}
        </div>
      </section>
    </div>
  );
}

function EditorRol({
  rol,
  modulos,
  editable,
  pendiente,
  correr,
}: {
  rol?: Rol;
  modulos: { id: ModuloId; nombre: string }[];
  editable: boolean;
  pendiente: boolean;
  correr: (accion: () => Promise<Resultado>, alTerminar?: () => void) => void;
}) {
  const [nombre, setNombre] = useState(rol?.nombre ?? "");
  const [sel, setSel] = useState<ModuloId[]>(rol?.modulos ?? []);
  const [esAdmin, setEsAdmin] = useState(rol?.es_admin ?? false);
  const nuevo = !rol;
  const cambiado = nuevo ? !!nombre.trim() : nombre !== rol.nombre || esAdmin !== rol.es_admin || [...sel].sort().join() !== [...rol.modulos].sort().join();

  return (
    <div className={`space-y-2 rounded-xl border p-3 ${nuevo ? "border-dashed border-gray-300" : "border-gray-200"}`}>
      <div className="flex items-center justify-between gap-2">
        <input
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          disabled={!editable}
          placeholder="Nombre del rol nuevo"
          className={`flex-1 font-semibold ${input}`}
        />
        {rol && <span className="text-xs text-gray-400">{rol.id}</span>}
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-800">
        <input type="checkbox" checked={esAdmin} disabled={!editable || rol?.id === "admin"} onChange={(e) => setEsAdmin(e.target.checked)} />
        Administrador (ve todo y gestiona los accesos)
      </label>
      <div className={`grid grid-cols-2 gap-1 ${esAdmin ? "opacity-40" : ""}`}>
        {modulos.map((m) => (
          <label key={m.id} className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              disabled={!editable || esAdmin}
              checked={esAdmin || sel.includes(m.id)}
              onChange={(e) => setSel(e.target.checked ? [...sel, m.id] : sel.filter((x) => x !== m.id))}
            />
            {m.nombre}
          </label>
        ))}
      </div>
      {editable && (
        <div className="flex items-center justify-end gap-3 pt-1">
          {rol && rol.id !== "admin" && (
            <button
              type="button"
              disabled={pendiente}
              onClick={() => confirm(`¿Eliminar el rol ${rol.nombre}?`) && correr(() => eliminarRol(rol.id))}
              className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-50"
            >
              Eliminar
            </button>
          )}
          <button
            type="button"
            disabled={pendiente || !cambiado}
            onClick={() =>
              correr(
                () => guardarRol({ id: rol?.id, nombre, modulos: sel, es_admin: esAdmin }),
                nuevo ? () => (setNombre(""), setSel([]), setEsAdmin(false)) : undefined,
              )
            }
            className="rounded-lg bg-violet-700 px-3 py-1 text-sm font-semibold text-white hover:bg-violet-800 disabled:opacity-40"
          >
            {nuevo ? "Crear rol" : "Guardar"}
          </button>
        </div>
      )}
    </div>
  );
}
