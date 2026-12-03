"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { corregirCodigoCrm } from "../actions";

export interface FilaCodigoInactivo {
  id: number;
  recibido: string;
  dni: string;
  nombre: string;
  codigos: string;
  motivo: string;
  clonadaDe: number | null;
  correcciones: number;
}

/** Una solicitud en «Código CRM inactivo»: el motivo y un campo para poner el código correcto y retomar el flujo. */
export default function CorregirCodigo({ fila, base }: { fila: FilaCodigoInactivo; base: string }) {
  const [codigo, setCodigo] = useState("");
  const [resultado, setResultado] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ocupado, empezar] = useTransition();

  const enviar = () =>
    empezar(async () => {
      const r = await corregirCodigoCrm(fila.id, codigo);
      setResultado(r.ok ? { ok: true, texto: r.mensaje } : { ok: false, texto: r.error });
      if (r.ok) setCodigo("");
    });

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`${base}/solicitud/${fila.id}`} className="font-mono text-sm font-bold text-violet-700 hover:underline">
              #{fila.id}
            </Link>
            <span className="font-semibold text-gray-900">{fila.nombre}</span>
            <span className="text-sm text-gray-500">DNI {fila.dni || "—"}</span>
            {fila.clonadaDe && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">clon de #{fila.clonadaDe}</span>}
            {fila.correcciones > 0 && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">ya se corrigió {fila.correcciones} vez</span>}
          </div>
          <div className="mt-1 text-sm text-gray-700">
            Código recibido: <span className="font-mono">{fila.codigos || "—"}</span> · <span className="text-gray-500">{fila.recibido}</span>
          </div>
          <div className="mt-1 text-sm text-red-700">{fila.motivo}</div>
        </div>
      </div>

      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          enviar();
        }}
      >
        <input
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          inputMode="numeric"
          placeholder="Código CRM correcto (p. ej. 300000112824500)"
          className="w-80 rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm text-gray-900 focus:border-violet-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={ocupado || !codigo.trim()}
          className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
        >
          {ocupado ? "Validando en Oracle…" : "Validar y retomar"}
        </button>
        <span className="text-xs text-gray-500">Se comprueba en Oracle que exista y esté Activo; el flujo lo vuelve a validar al retomar.</span>
      </form>

      {resultado && (
        <p className={`mt-2 rounded-lg px-3 py-2 text-sm ${resultado.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{resultado.texto}</p>
      )}
    </div>
  );
}
