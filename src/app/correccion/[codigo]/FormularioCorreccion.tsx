"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { CampoCorreccion } from "@/lib/eloqua-oracle-correccion";
import { enviarCorreccion } from "./actions";

const input =
  "mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100 aria-[invalid=true]:border-red-400";

/** Solo los campos que fallaron, con lo que la persona escribió antes, y el porqué arriba. */
export default function FormularioCorreccion({ codigo, porque, campos, quedan }: { codigo: string; porque: string; campos: CampoCorreccion[]; quedan: number }) {
  const router = useRouter();
  const [valores, setValores] = useState<Record<string, string>>(Object.fromEntries(campos.map((c) => [c.llave, c.valor])));
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [motivo, setMotivo] = useState(porque);
  const [restantes, setRestantes] = useState(quedan);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [enviando, startTransition] = useTransition();

  const enviar = (ev: FormEvent) => {
    ev.preventDefault();
    setAviso(null);
    startTransition(async () => {
      const r = await enviarCorreccion(codigo, valores);
      if (r.ok) {
        setAviso({ tono: "ok", texto: r.mensaje });
        return;
      }
      if (r.siguiente) {
        // El DNI ya pasó y ahora falta el RUC: su propio enlace.
        router.replace(`/correccion/${r.siguiente}`);
        return;
      }
      setErrores(r.errores ?? {});
      if (r.porque) {
        setMotivo(r.porque);
        setRestantes((n) => Math.max(0, n - 1));
      }
      if (r.mensaje) setAviso({ tono: "error", texto: r.mensaje });
      else if (r.porque) setAviso({ tono: "error", texto: "Todavía no coincide. Revisa el motivo de arriba y vuelve a intentarlo." });
    });
  };

  if (aviso?.tono === "ok") {
    return <p className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{aviso.texto}</p>;
  }

  return (
    <form onSubmit={enviar} className="mt-5 space-y-4" noValidate>
      <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span className="font-semibold">Por qué te lo pedimos: </span>
        {motivo}
      </p>
      {campos.map((c) => (
        <label key={c.llave} className="block text-sm font-medium text-gray-800">
          {c.etiqueta}
          <input
            name={c.llave}
            value={valores[c.llave] ?? ""}
            onChange={(e) => setValores((v) => ({ ...v, [c.llave]: e.target.value }))}
            inputMode={c.modo}
            autoComplete="off"
            aria-invalid={!!errores[c.llave]}
            className={input}
          />
          <span className={`mt-1 block text-xs ${errores[c.llave] ? "text-red-600" : "text-gray-500"}`}>{errores[c.llave] ?? c.ayuda}</span>
        </label>
      ))}
      {aviso && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{aviso.texto}</p>}
      <button
        type="submit"
        disabled={enviando}
        className="w-full rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-wait disabled:opacity-60"
      >
        {enviando ? "Validando tus datos…" : "Enviar y continuar"}
      </button>
      <p className="text-center text-xs text-gray-400">Tu solicitud continúa desde donde se quedó. Te quedan {restantes} intento{restantes === 1 ? "" : "s"}.</p>
    </form>
  );
}
