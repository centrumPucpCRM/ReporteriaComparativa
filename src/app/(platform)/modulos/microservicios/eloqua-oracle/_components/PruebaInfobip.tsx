"use client";

import { useState, useTransition } from "react";
import { etiquetaPaso } from "@/lib/eloqua-oracle";
import type { PruebaInfobip as Resultado } from "../_lib/infobip";
import { probarInfobip } from "../actions";

const input =
  "w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100";

/** Texto corto de cada evento: el motivo del error o lo más útil del detalle. */
function nota(detalle: Record<string, unknown>): string {
  if (typeof detalle.motivo === "string") return detalle.motivo;
  if (detalle.conversation_id) return `conversación ${String(detalle.conversation_id).slice(0, 8)}… · ${detalle.estado ?? ""}`;
  if (detalle.CTRIdConversacionInfobip_c && detalle.confirmado) return "vinculado en Oracle ✓";
  if (detalle.comentario) return String(detalle.comentario);
  if (detalle.confirmado === false) return "sin confirmar (InfobipExt no lo informa)";
  return "";
}

/** Corre el flujo de venta activa del InfobipExt desplegado para un lead cuyo contacto tiene tu celular. */
export default function PruebaInfobip() {
  // Lead más reciente del contacto de prueba (ANDRE CUEVA, 1099550).
  const [leadNumber, setLeadNumber] = useState("2442658");
  const [pendiente, startTransition] = useTransition();
  const [r, setR] = useState<Resultado | null>(null);
  const [error, setError] = useState<string | null>(null);

  const probar = () =>
    startTransition(async () => {
      setError(null);
      const res = await probarInfobip(leadNumber);
      if (res.ok) setR(res.r);
      else {
        setR(null);
        setError(res.error);
      }
    });

  return (
    <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/50 p-3">
      <div className="text-xs font-semibold text-violet-900">Probar InfobipExt (venta activa real)</div>
      <input value={leadNumber} onChange={(e) => setLeadNumber(e.target.value)} placeholder="LeadNumber" className={`${input} font-mono`} />
      <p className="text-[10px] leading-snug text-violet-800">
        Solo con un lead cuyo contacto tenga tu celular en Oracle: te llega el WhatsApp a ti. Es real: crea o reasigna la conversación al dueño del lead, la vincula al lead y escribe en la reportería.
      </p>
      <button
        type="button"
        disabled={pendiente || !leadNumber.trim()}
        onClick={probar}
        className="w-full rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
      >
        {pendiente ? "Llamando a InfobipExt…" : "▶ Ejecutar venta activa"}
      </button>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {r && (
        <div className="space-y-1.5 border-t border-violet-100 pt-2">
          <p className={`text-xs font-bold ${r.ok ? "text-emerald-700" : "text-red-700"}`}>
            {r.ok ? `OK · conversación ${r.conversationId ?? "—"}` : `Se detuvo en ${etiquetaPaso(r.pasoError)} (${r.errorTipo})`}
          </p>
          <p className="text-[10px] text-gray-500">
            Lead {r.leadNumber} · programa {r.codigoCrm} · RDV {r.rdvPartyNumber} · a {r.telefono}
          </p>
          <ol className="space-y-1">
            {r.eventos.map((e, i) => (
              <li key={`${e.paso}-${i}`} className="text-[11px] leading-snug">
                <span className={`font-semibold ${e.resultado === "ERROR" ? "text-red-700" : "text-gray-800"}`}>
                  {e.resultado === "ERROR" ? "✗" : e.detalle.confirmado === false ? "?" : "✓"} {etiquetaPaso(e.paso)}
                </span>
                {nota(e.detalle) && <span className="text-gray-500"> · {nota(e.detalle)}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
