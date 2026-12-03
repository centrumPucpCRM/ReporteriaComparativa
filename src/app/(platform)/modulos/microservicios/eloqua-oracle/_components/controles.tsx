"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AMBIENTES, type Ambiente } from "@/lib/eloqua-oracle";
import { cambiarAmbiente, guardarUmbralDni } from "../actions";

type Resultado = { ok: true; mensaje: string } | { ok: false; error: string };

export function AmbienteSelector({ actual }: { actual: Ambiente }) {
  const router = useRouter();
  const [pendiente, startTransition] = useTransition();
  return (
    <div className="inline-flex items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Ambiente</span>
      <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5">
        {AMBIENTES.map((a) => (
          <button
            key={a.id}
            disabled={pendiente}
            onClick={() =>
              startTransition(async () => {
                await cambiarAmbiente(a.id);
                router.refresh();
              })
            }
            className={`rounded-md px-3 py-1 text-sm font-semibold transition-colors disabled:opacity-60 ${
              actual === a.id
                ? a.id === "prod"
                  ? "bg-violet-600 text-white"
                  : a.id === "test"
                    ? "bg-amber-500 text-white"
                    : "bg-gray-700 text-white"
                : "text-gray-600 hover:bg-gray-100"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function IrADemo() {
  const router = useRouter();
  const [pendiente, startTransition] = useTransition();
  return (
    <button
      disabled={pendiente}
      onClick={() =>
        startTransition(async () => {
          await cambiarAmbiente("demo");
          router.refresh();
        })
      }
      className="shrink-0 rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-900 disabled:opacity-60"
    >
      {pendiente ? "Cambiando…" : "Ver en Demo"}
    </button>
  );
}

/** Botón que ejecuta una server action (ya enlazada con sus argumentos) y muestra el resultado. */
export function BotonAccion({
  accion,
  label,
  confirmar,
  variante = "primario",
}: {
  accion: () => Promise<Resultado>;
  label: string;
  confirmar?: string;
  variante?: "primario" | "secundario" | "peligro";
}) {
  const router = useRouter();
  const [pendiente, startTransition] = useTransition();
  const [msg, setMsg] = useState<Resultado | null>(null);
  const estilos = {
    primario: "bg-violet-600 text-white hover:bg-violet-700",
    secundario: "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50",
    peligro: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  };
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        disabled={pendiente}
        onClick={() => {
          if (confirmar && !window.confirm(confirmar)) return;
          startTransition(async () => {
            const r = await accion();
            setMsg(r);
            if (r.ok) router.refresh();
          });
        }}
        className={`rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-60 ${estilos[variante]}`}
      >
        {pendiente ? "Procesando…" : label}
      </button>
      {msg && <span className={`text-xs ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.ok ? msg.mensaje : msg.error}</span>}
    </span>
  );
}

/**
 * Umbral de "¿Alguno ≥X% en Oracle?" (CONFIRMAR_DNI_ORACLE). Vacío o borrado = 80% por defecto.
 * Cada evento guarda el umbral con el que se aceptó.
 */
export function UmbralDni({ actual }: { actual: number | null }) {
  const router = useRouter();
  const [pendiente, startTransition] = useTransition();
  const [valor, setValor] = useState(actual == null ? "" : String(Math.round(actual * 1000) / 10));
  const [msg, setMsg] = useState<Resultado | null>(null);
  return (
    <form
      className="space-y-1.5 rounded-lg border border-violet-200 bg-violet-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const r = await guardarUmbralDni(valor);
          setMsg(r);
          if (r.ok) router.refresh();
        });
      }}
    >
      <label className="block text-xs font-semibold text-violet-900">Umbral de aceptación por nombre</label>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          max={100}
          step="any"
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          placeholder="75"
          className="w-20 rounded-md border border-gray-300 bg-white px-2 py-1 text-sm"
        />
        <span className="text-sm text-gray-600">%</span>
        <button
          type="submit"
          disabled={pendiente}
          className="rounded-lg bg-violet-600 px-3 py-1 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
        >
          {pendiente ? "Guardando…" : "Guardar"}
        </button>
      </div>
      <p className="text-[11px] text-gray-500">
        {actual == null ? "Sin configurar: se usa 80%." : `Configurado: ${Math.round(actual * 1000) / 10}%.`} Vacío = 80%. Cada validación guarda el umbral con el que se aceptó.
      </p>
      {msg && <p className={`text-xs ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.ok ? msg.mensaje : msg.error}</p>}
    </form>
  );
}
