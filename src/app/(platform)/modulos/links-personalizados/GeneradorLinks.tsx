"use client";

import { useMemo, useState } from "react";
import { armarLink, type FilaLink, type TipoFormulario } from "@/lib/links-personalizados";

type Filtro = "jefe" | "cartera" | "tipo" | "programa" | "asesor";
const ETIQUETA: Record<Filtro, string> = { jefe: "Jefe de producto", cartera: "Cartera", tipo: "Tipo de programa", programa: "Programa", asesor: "Asesor" };
const MAX_FILAS = 300;
const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Filtros en cascada (cada lista muestra solo lo que queda con los demás filtros), tabla y copiar enlace. */
export default function GeneradorLinks({ filas, admin, correo }: { filas: FilaLink[]; admin: boolean; correo: string }) {
  const [sel, setSel] = useState<Record<Filtro, string>>({ jefe: "", cartera: "", tipo: "", programa: "", asesor: "" });
  const [buscar, setBuscar] = useState("");
  const [copiado, setCopiado] = useState<string | null>(null);
  const filtros: Filtro[] = admin ? ["jefe", "cartera", "tipo", "programa", "asesor"] : ["jefe", "cartera", "tipo", "programa"];

  const pasa = (f: FilaLink, salvo?: Filtro) => filtros.every((k) => k === salvo || !sel[k] || f[k] === sel[k]);
  const opciones = useMemo(
    () => Object.fromEntries(filtros.map((k) => [k, [...new Set(filas.filter((f) => pasa(f, k)).map((f) => f[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"))])) as Record<Filtro, string[]>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filas, sel, admin],
  );
  const visibles = useMemo(() => {
    const q = sinTildes(buscar.trim());
    return filas.filter((f) => pasa(f) && (!q || sinTildes(`${f.programa} ${f.codigo} ${f.asesor}`).includes(q)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filas, sel, buscar, admin]);

  const copiar = async (url: string, clave: string) => {
    await navigator.clipboard.writeText(url);
    setCopiado(clave);
    setTimeout(() => setCopiado((c) => (c === clave ? null : c)), 1500);
  };

  if (!filas.length) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        No hay programas asignados a <strong>{correo}</strong>. Los links salen del territorio de cada asesor en Oracle: el correo con que entras a la
        plataforma tiene que ser el mismo que tu correo de recurso en Oracle (V_Email). Si es otro, pide que lo corrijan o entra con ese correo.
      </div>
    );
  }

  const celda = (f: FilaLink, tipo: TipoFormulario, texto: string) => {
    const url = armarLink(tipo, f);
    const clave = `${tipo}-${f.codigo}-${f.partyId}`;
    return (
      <td className="px-3 py-2 whitespace-nowrap">
        <a href={url} target="_blank" rel="noreferrer" className="font-semibold text-violet-700 hover:underline">
          {texto}
        </a>
        <button type="button" onClick={() => copiar(url, clave)} className="ml-2 rounded border border-gray-300 px-1.5 py-0.5 text-xs text-gray-700 hover:bg-gray-50" title={url}>
          {copiado === clave ? "Copiado ✓" : "Copiar"}
        </button>
      </td>
    );
  };

  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
          <span>
            {admin ? "Administrador: ves los programas de todos los asesores." : <>Ves tus programas ({correo}).</>}
          </span>
          {Object.values(sel).some(Boolean) || buscar ? (
            <button type="button" onClick={() => (setSel({ jefe: "", cartera: "", tipo: "", programa: "", asesor: "" }), setBuscar(""))} className="font-semibold text-violet-700 hover:underline">
              Limpiar filtros
            </button>
          ) : null}
        </div>
        <div className={`grid gap-2 ${admin ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
          {filtros
            .filter((k) => k !== "programa")
            .map((k) => (
              <label key={k} className="text-xs font-medium text-gray-700">
                {ETIQUETA[k]}
                <select value={sel[k]} onChange={(e) => setSel({ ...sel, [k]: e.target.value })} className="mt-0.5 w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900">
                  <option value="">Todos</option>
                  {opciones[k].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
          <label className="text-xs font-medium text-gray-700">
            Programa
            <select value={sel.programa} onChange={(e) => setSel({ ...sel, programa: e.target.value })} className="mt-0.5 w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900">
              <option value="">Todos</option>
              {opciones.programa.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-gray-700">
            Buscar
            <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Programa, código CRM o asesor" className="mt-0.5 w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-gray-900" />
          </label>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-violet-700 text-left text-white">
            <tr>
              <th className="px-3 py-2 font-medium">Programa</th>
              <th className="px-3 py-2 font-medium">Asesor</th>
              <th className="px-3 py-2 font-medium">Admisión</th>
              <th className="px-3 py-2 font-medium">Más información</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {visibles.slice(0, MAX_FILAS).map((f) => (
              <tr key={`${f.codigo}-${f.partyId}`} className="hover:bg-violet-50/50">
                <td className="px-3 py-2">
                  <div className="text-gray-900">{f.programa}</div>
                  <div className="text-xs text-gray-500">
                    {f.codigo} · {f.tipo || "—"} · {f.grado === "GR2" ? "Educación Ejecutiva" : "Grado"}
                  </div>
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-gray-800">{f.asesor}</td>
                {celda(f, "admision", "Admisión")}
                {celda(f, "info", "Más info")}
              </tr>
            ))}
            {!visibles.length && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-gray-500">
                  Ningún programa coincide con los filtros.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">
        {visibles.length > MAX_FILAS ? `Se muestran ${MAX_FILAS} de ${visibles.length}: usa los filtros para acotar.` : `${visibles.length} enlaces.`} Solo programas Activos.
      </p>
    </div>
  );
}
