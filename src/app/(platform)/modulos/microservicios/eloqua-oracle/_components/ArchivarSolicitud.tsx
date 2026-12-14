"use client";

import { useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { archivarSolicitud } from "../actions";

/**
 * Archivar o desarchivar una solicitud desde el panel del nodo, siempre con una ventana de confirmación antes (para que
 * un clic por error no la saque del lienzo). Archivar no cambia su estado: solo deja de verse en el lienzo.
 */
export default function ArchivarSolicitud({ id, dni, nombre, archivar }: { id: number; dni: string; nombre: string; archivar: boolean }) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, empezar] = useTransition();

  const confirmar = () =>
    empezar(async () => {
      const r = await archivarSolicitud(id, archivar);
      if (!r.ok) return setError(r.error);
      setAbierto(false);
      router.refresh();
    });

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setAbierto(true);
        }}
        className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
          archivar ? "border-gray-300 bg-white text-gray-600 hover:bg-gray-50" : "border-violet-300 bg-white text-violet-700 hover:bg-violet-50"
        }`}
      >
        {archivar ? "🗄 Archivar" : "↩ Desarchivar"}
      </button>
      {abierto &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4"
            onClick={() => !ocupado && setAbierto(false)}
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
              <h4 className="text-base font-bold text-gray-900">{archivar ? `¿Archivar la solicitud #${id}?` : `¿Desarchivar la solicitud #${id}?`}</h4>
              <p className="text-sm text-gray-700">
                <span className="font-semibold">{nombre}</span> · DNI {dni || "—"}
              </p>
              <p className="text-sm text-gray-600">
                {archivar
                  ? "Deja de verse en el lienzo y no entra en «Reintentar». No se borra ni cambia de estado: la encuentras en «Archivadas» de este mismo paso y en Procesados."
                  : "Vuelve a verse en el lienzo, en su paso, y entra otra vez en «Reintentar»."}
              </p>
              {error && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-800">{error}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={ocupado}
                  onClick={() => setAbierto(false)}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={ocupado}
                  onClick={confirmar}
                  className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
                >
                  {ocupado ? "Guardando…" : archivar ? "Sí, archivar" : "Sí, desarchivar"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
