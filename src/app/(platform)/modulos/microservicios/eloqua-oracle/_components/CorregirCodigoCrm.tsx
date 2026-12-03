"use client";

import { useState, useTransition } from "react";
import { corregirCodigoCrm } from "../actions";

/**
 * Dentro del panel del nodo «Código CRM inactivo» del lienzo: poner el código correcto de una solicitud. Se valida en
 * Oracle en el momento (que exista y esté Activo) y, si pasa, la solicitud retoma el flujo desde Validar.
 */
export default function CorregirCodigoCrm({ id }: { id: number }) {
  const [codigo, setCodigo] = useState("");
  const [r, setR] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ocupado, empezar] = useTransition();

  return (
    <form
      className="mt-1.5 space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        empezar(async () => {
          const res = await corregirCodigoCrm(id, codigo);
          setR(res.ok ? { ok: true, texto: res.mensaje } : { ok: false, texto: res.error });
          // Sin router.refresh(): la acción ya revalida la página, y esperar otra recarga completa del dashboard dejaba
          // el botón en «Validando…» mucho rato cuando Supabase va lento.
          if (res.ok) setCodigo("");
        });
      }}
    >
      <div className="flex gap-1.5">
        <input
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          inputMode="numeric"
          placeholder="Código CRM correcto"
          className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1 font-mono text-xs text-gray-900 focus:border-violet-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={ocupado || !codigo.trim()}
          className="shrink-0 rounded-md bg-violet-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
        >
          {ocupado ? "Validando…" : "Validar y retomar"}
        </button>
      </div>
      {r && <p className={`rounded px-2 py-1 text-xs ${r.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{r.texto}</p>}
    </form>
  );
}
