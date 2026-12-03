"use client";

import { FORMULARIOS, ORDEN_FORMULARIOS, type FormularioId } from "@/lib/eloqua-oracle-formularios";

const ENTRADA =
  "w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-xs text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100";

/** Las 5 pestañas de «+ Probar un caso»: el formulario simple y los 4 de Eloqua. */
export function PestanasFormulario({ valor, onCambio }: { valor: FormularioId; onCambio: (id: FormularioId) => void }) {
  return (
    <div role="tablist" aria-label="Formulario de prueba" className="flex flex-wrap gap-1">
      {ORDEN_FORMULARIOS.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={valor === id}
          onClick={() => onCambio(id)}
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${valor === id ? "border-violet-600 bg-violet-600 text-white" : "border-violet-200 bg-white text-violet-800 hover:bg-violet-50"}`}
        >
          {FORMULARIOS[id].titulo}
        </button>
      ))}
    </div>
  );
}

/** Los campos del formulario elegido, con sus listas y su * de obligatorio, como en Eloqua. */
export function CamposFormulario({ id, valores, onCambio }: { id: FormularioId; valores: Record<string, string>; onCambio: (campo: string, valor: string) => void }) {
  const f = FORMULARIOS[id];
  return (
    <div className="space-y-2">
      {f.url && (
        <p className="text-[11px] text-gray-500">
          Mismos campos que{" "}
          <a href={f.url} target="_blank" rel="noreferrer" className="font-semibold text-violet-700 hover:underline">
            {f.url.replace("https://", "")}
          </a>{" "}
          · tipo de formulario {f.tipo}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {f.campos.map((c) => {
          const v = valores[c.id] ?? "";
          const etiqueta = (
            <span className="font-semibold text-gray-700">
              {c.etiqueta}
              {c.obligatorio && <span className="text-red-600"> *</span>}
            </span>
          );
          if (c.control === "casilla") {
            return (
              <label key={c.id} className="flex items-start gap-2 text-gray-700 sm:col-span-2">
                <input type="checkbox" className="mt-0.5" checked={v === "true"} onChange={(e) => onCambio(c.id, e.target.checked ? "true" : "")} />
                {etiqueta}
              </label>
            );
          }
          return (
            <label key={c.id} className={`space-y-0.5 ${c.ancho || c.control === "area" ? "sm:col-span-2" : ""}`}>
              {etiqueta}
              {c.control === "lista" ? (
                <select className={ENTRADA} value={v} onChange={(e) => onCambio(c.id, e.target.value)}>
                  <option value="">-- Seleccione --</option>
                  {c.opciones?.map((o, i) => (
                    <option key={`${o.valor}-${i}`} value={o.valor}>
                      {o.etiqueta}
                    </option>
                  ))}
                </select>
              ) : c.control === "area" ? (
                <textarea className={ENTRADA} rows={2} value={v} onChange={(e) => onCambio(c.id, e.target.value)} />
              ) : (
                <input className={ENTRADA} value={v} onChange={(e) => onCambio(c.id, e.target.value)} placeholder={c.ayuda ?? ""} />
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}
