"use client";

import { useState, useTransition } from "react";
import { probarFuentes, type ResultadoFuentes } from "../padron/actions";

const MARCA = {
  ENCONTRADO: { texto: "✓ Funciona", clase: "bg-green-100 text-green-800" },
  NO_ENCONTRADO: { texto: "✓ Responde · no lo tiene", clase: "bg-sky-100 text-sky-800" },
  ERROR: { texto: "✗ No funciona", clase: "bg-red-100 text-red-800" },
  NO_CONFIGURADA: { texto: "— Sin probar", clase: "bg-gray-100 text-gray-600" },
} as const;

export default function ProbarFuentes() {
  const [documento, setDocumento] = useState("");
  const [conApi, setConApi] = useState(false);
  const [r, setR] = useState<ResultadoFuentes | null>(null);
  const [ocupado, empezar] = useTransition();

  const probar = () =>
    empezar(async () => {
      setR(await probarFuentes(documento, conApi));
    });

  return (
    <div className="space-y-5">
      <form
        className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-5"
        onSubmit={(e) => {
          e.preventDefault();
          probar();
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
        <label className="flex items-center gap-2 pb-2 text-sm text-gray-700">
          <input type="checkbox" checked={conApi} onChange={(e) => setConApi(e.target.checked)} className="h-4 w-4" />
          Probar también la API de pago (gasta 1 consulta por token)
        </label>
        <button type="submit" disabled={ocupado || !documento.trim()} className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
          {ocupado ? "Probando…" : "Probar todas las fuentes"}
        </button>
      </form>

      {r?.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{r.error}</p>}

      {r && !r.error && (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <div className="border-b border-gray-100 px-5 py-3 text-sm text-gray-600">
            {r.tipo} <b className="text-gray-900">{r.documento}</b> · el flujo usa primero el padrón; si no está, la caché y luego la API (o eldni.com si no hay API).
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
