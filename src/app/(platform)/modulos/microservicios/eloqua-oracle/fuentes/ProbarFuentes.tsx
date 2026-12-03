"use client";

import { useState, useTransition } from "react";
import { probarFuentes, type Fuente, type ResultadoFuentes } from "../padron/actions";

const MARCA = {
  ENCONTRADO: { texto: "✓ Funciona", clase: "bg-green-100 text-green-800" },
  NO_ENCONTRADO: { texto: "✓ Responde · no lo tiene", clase: "bg-sky-100 text-sky-800" },
  ERROR: { texto: "✗ No funciona", clase: "bg-red-100 text-red-800" },
  NO_CONFIGURADA: { texto: "— Sin probar", clase: "bg-gray-100 text-gray-600" },
} as const;

export default function ProbarFuentes({ fuentes }: { fuentes: Fuente[] }) {
  const [documento, setDocumento] = useState("");
  // Por defecto, las que no gastan cuota.
  const [elegidas, setElegidas] = useState<Set<string>>(() => new Set(fuentes.filter((f) => !f.pago && f.id !== "API").map((f) => f.id)));
  const [r, setR] = useState<ResultadoFuentes | null>(null);
  const [ocupado, empezar] = useTransition();

  const esRuc = documento.replace(/\D/g, "").length === 11;
  const aplica = (f: Fuente) => f.id !== "API" && !(esRuc && f.acepta === "DNI");
  const marcadas = fuentes.filter((f) => elegidas.has(f.id) && aplica(f));
  const necesitaDocumento = marcadas.some((f) => f.acepta !== "NINGUNO");

  const alternar = (id: string) =>
    setElegidas((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const probar = (ids: string[]) =>
    empezar(async () => {
      setR(await probarFuentes(documento, ids));
    });

  const pagas = marcadas.filter((f) => f.pago).length;

  return (
    <div className="space-y-5">
      <form
        className="space-y-4 rounded-xl border border-gray-200 bg-white p-5"
        onSubmit={(e) => {
          e.preventDefault();
          probar(marcadas.map((f) => f.id));
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-gray-700">DNI (8 dígitos) o RUC (11 dígitos)</span>
          <input
            value={documento}
            onChange={(e) => setDocumento(e.target.value)}
            inputMode="numeric"
            placeholder="73040421 o 20141878477"
            className="w-64 rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-violet-500 focus:outline-none"
          />
        </label>

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-gray-700">Fuentes a probar</span>
            <span className="flex gap-3 text-xs">
              <button type="button" className="text-violet-700 hover:underline" onClick={() => setElegidas(new Set(fuentes.filter((f) => f.id !== "API").map((f) => f.id)))}>
                Marcar todas
              </button>
              <button type="button" className="text-violet-700 hover:underline" onClick={() => setElegidas(new Set())}>
                Ninguna
              </button>
            </span>
          </div>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {fuentes.map((f) => {
              const vale = aplica(f);
              return (
                <li key={f.id} className={`flex items-start gap-3 px-4 py-3 ${vale ? "" : "opacity-50"}`}>
                  <input
                    id={`fuente-${f.id}`}
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-violet-600"
                    checked={vale && elegidas.has(f.id)}
                    disabled={!vale}
                    onChange={() => alternar(f.id)}
                  />
                  <label htmlFor={`fuente-${f.id}`} className="flex-1 text-sm">
                    <span className="font-medium text-gray-900">{f.nombre}</span>
                    {f.pago && f.id !== "API" && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">gasta cuota</span>}
                    {f.acepta === "DNI" && <span className="ml-2 text-xs text-gray-500">solo DNI</span>}
                    <span className="block text-xs text-gray-500">{f.detalle}</span>
                  </label>
                  {vale && (
                    <button
                      type="button"
                      disabled={ocupado || (f.acepta !== "NINGUNO" && !documento.trim())}
                      onClick={() => probar([f.id])}
                      className="shrink-0 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                    >
                      Probar solo esta
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={ocupado || !marcadas.length || (necesitaDocumento && !documento.trim())}
            className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
          >
            {ocupado ? "Probando…" : `Probar ${marcadas.length} ${marcadas.length === 1 ? "fuente marcada" : "fuentes marcadas"}`}
          </button>
          {pagas > 0 && <span className="text-xs text-amber-800">Gasta {pagas} {pagas === 1 ? "consulta" : "consultas"} de la API de pago.</span>}
        </div>
      </form>

      {r?.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{r.error}</p>}

      {r && !r.error && (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <div className="border-b border-gray-100 px-5 py-3 text-sm text-gray-600">
            {r.tipo} <b className="text-gray-900">{r.documento || "—"}</b> · el flujo usa primero el padrón; si no está, la caché y luego la API (o eldni.com si no hay API).
          </div>
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-5 py-2">Fuente</th>
                <th className="px-3 py-2">Resultado</th>
                <th className="px-3 py-2">Nombre</th>
                <th className="px-3 py-2 text-right">Tiempo</th>
              </tr>
            </thead>
            <tbody>
              {r.pruebas.map((p) => (
                <tr key={p.fuente} className="border-t border-gray-100 align-top">
                  <td className="px-5 py-3">
                    <div className="font-medium text-gray-900">{p.fuente}</div>
                    <div className="mt-0.5 text-xs text-gray-500">{p.detalle}</div>
                  </td>
                  <td className="px-3 py-3">
                    <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${MARCA[p.resultado].clase}`}>{MARCA[p.resultado].texto}</span>
                  </td>
                  <td className="px-3 py-3 text-gray-800">{p.nombre ?? "—"}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-gray-600">{p.resultado === "NO_CONFIGURADA" ? "—" : `${p.ms} ms`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
