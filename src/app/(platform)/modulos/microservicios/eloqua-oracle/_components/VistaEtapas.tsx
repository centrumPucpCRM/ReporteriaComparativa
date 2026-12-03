"use client";

import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ETAPAS, etiquetaPaso, type EtapaId, type PasoId } from "@/lib/eloqua-oracle";
import type { Ficha, VistaNodo } from "./Canvas";

type Tono = "rojo" | "azul" | "gris" | "ambar" | "verde";
const CHIP: Record<Tono, string> = {
  rojo: "bg-red-600 text-white",
  azul: "bg-sky-600 text-white",
  gris: "bg-gray-700 text-white",
  ambar: "bg-amber-500 text-white",
  verde: "bg-emerald-600 text-white",
};
const NOMBRE_INSIGNIA: Record<string, string> = { azul: "en curso", rojo: "con error", ambar: "esperando", gris: "salieron" };

type EstadoEtapa = "ERROR" | "ACTUAL" | "OK" | "PENDIENTE" | "OMITIDO" | "NEUTRO";
const ESTILO_ETAPA: Record<EstadoEtapa, { borde: string; circulo: string; texto: string }> = {
  ERROR: { borde: "border-red-300 ring-2 ring-red-100", circulo: "bg-red-500", texto: "Con error" },
  ACTUAL: { borde: "border-sky-300 ring-2 ring-sky-100", circulo: "bg-sky-500", texto: "En curso" },
  OK: { borde: "border-emerald-300", circulo: "bg-emerald-500", texto: "OK" },
  PENDIENTE: { borde: "border-violet-200", circulo: "bg-violet-300", texto: "Pendiente" },
  OMITIDO: { borde: "border-gray-200 opacity-70", circulo: "bg-gray-300", texto: "No aplica" },
  NEUTRO: { borde: "border-violet-200", circulo: "bg-violet-500", texto: "" },
};

/** Enter o espacio equivalen al clic, solo cuando el foco está en el propio contenedor (no en una ficha de adentro). */
const alTeclado = (accion: () => void) => (ev: ReactKeyboardEvent<HTMLDivElement>) => {
  if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
    ev.preventDefault();
    accion();
  }
};

/** Estado de una etapa a partir de sus pasos: error > en curso > OK > pendiente > no aplica. */
function estadoEtapa(pasos: PasoId[], nodos: Record<PasoId, VistaNodo>, modo: "cola" | "solicitud"): EstadoEtapa {
  const est = pasos.map((p) => nodos[p]);
  if (est.some((n) => n.estado === "ERROR")) return "ERROR";
  if (est.some((n) => n.estado === "ACTUAL")) return "ACTUAL";
  if (modo === "cola") return "NEUTRO";
  if (est.some((n) => n.estado === "OK")) return "OK";
  // Una rama no tomada (tenue) no cuenta como pendiente.
  if (est.some((n) => n.estado === "PENDIENTE" && !n.tenue)) return "PENDIENTE";
  return "OMITIDO";
}

/** Insignias sumadas de los pasos de la etapa (cola): cuántas en curso, con error, esperando, salieron. */
function sumaInsignias(pasos: PasoId[], nodos: Record<PasoId, VistaNodo>): { tono: string; n: number }[] {
  const suma = new Map<string, number>();
  for (const p of pasos) for (const i of nodos[p].insignias ?? []) suma.set(i.tono, (suma.get(i.tono) ?? 0) + (Number(i.texto) || 0));
  return [...suma].filter(([, n]) => n > 0).map(([tono, n]) => ({ tono, n }));
}

/**
 * Vista principal del lienzo: 5 etapas en vez de los 52 pasos. Cada una muestra su estado, cuántas solicitudes hay
 * en ella y las fichas; al hacer clic se abre su detalle (`onAbrir`), que dibuja el lienzo de siempre recortado.
 */
export default function VistaEtapas({
  nodos,
  fichas,
  entrada,
  modo,
  onAbrir,
  onFicha,
  alSobreFicha,
  fichaSel,
  avisos,
}: {
  nodos: Record<PasoId, VistaNodo>;
  fichas: Ficha[];
  entrada: string;
  modo: "cola" | "solicitud";
  onAbrir: (etapa: EtapaId, entrada?: boolean) => void;
  onFicha?: (id: number | null) => void;
  /** Al pasar el mouse por una ficha (para cargar sus últimos pasos en la tarjeta). */
  alSobreFicha?: (id: number) => void;
  fichaSel?: number | null;
  /** Texto destacado en una etapa (p. ej. «En espera del cliente»). */
  avisos?: Partial<Record<EtapaId, string>>;
}) {
  const chip = (f: Ficha) => (
    <button
      key={f.id}
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onFicha?.(fichaSel === f.id ? null : f.id);
      }}
      title={f.info ? [f.info.titulo, ...f.info.lineas].join("\n") : `#${f.id}`}
      onMouseEnter={() => alSobreFicha?.(f.id)}
      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold transition ${CHIP[f.tono]} ${f.oculta ? "opacity-40" : ""} ${fichaSel === f.id ? "ring-2 ring-violet-400" : ""}`}
    >
      {f.texto}
    </button>
  );
  const enEntrada = fichas.filter((f) => f.en === "ENTRADA");

  return (
    <div className="space-y-3 rounded-2xl border border-gray-200 bg-white bg-[radial-gradient(circle,#e5e7eb_1px,transparent_1px)] p-4 [background-size:18px_18px]">
      {/* div con role=button: adentro van las fichas, que son botones, y un <button> no puede contener otro. */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => onAbrir("ENTRADA", true)}
        onKeyDown={alTeclado(() => onAbrir("ENTRADA", true))}
        className="mx-auto flex w-fit cursor-pointer flex-wrap items-center justify-center gap-2 rounded-full border-2 border-violet-200 bg-white px-4 py-1.5 text-sm font-semibold text-violet-800 hover:border-violet-400"
      >
        {entrada}
        {enEntrada.length > 0 && <span className="flex flex-wrap gap-1">{enEntrada.map(chip)}</span>}
      </div>
      <div className="grid gap-3 md:grid-cols-5">
        {ETAPAS.map((e, i) => {
          const estado = estadoEtapa(e.pasos, nodos, modo);
          const estilo = ESTILO_ETAPA[estado];
          const aqui = fichas.filter((f) => f.en !== "ENTRADA" && e.pasos.includes(f.en as PasoId));
          const insignias = modo === "cola" ? sumaInsignias(e.pasos, nodos) : [];
          const conError = modo === "solicitud" ? e.pasos.find((p) => nodos[p].estado === "ERROR") : undefined;
          const enCurso = modo === "solicitud" ? e.pasos.find((p) => nodos[p].estado === "ACTUAL") : undefined;
          const hechos = modo === "solicitud" ? e.pasos.filter((p) => nodos[p].estado === "OK").length : 0;
          return (
            <div key={e.id} className="relative">
              {i > 0 && <div aria-hidden className="absolute -left-3 top-9 hidden text-lg text-gray-300 md:block">›</div>}
              <div
                role="button"
                tabIndex={0}
                onClick={() => onAbrir(e.id)}
                onKeyDown={alTeclado(() => onAbrir(e.id))}
                className={`flex h-full w-full cursor-pointer flex-col gap-2 rounded-2xl border-2 bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${estilo.borde}`}
              >
                <div className="flex items-center gap-2">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ${estilo.circulo}`}>{i + 1}</span>
                  <div className="min-w-0">
                    <div className="font-bold leading-tight text-gray-900">{e.titulo}</div>
                    {estilo.texto && <div className="text-[11px] font-semibold text-gray-500">{estilo.texto}</div>}
                  </div>
                </div>
                <p className="text-xs leading-snug text-gray-500">{e.descripcion}</p>
                {insignias.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {insignias.map((x) => (
                      <span key={x.tono} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${CHIP[x.tono as Tono] ?? CHIP.gris}`}>
                        {x.n} {NOMBRE_INSIGNIA[x.tono] ?? ""}
                      </span>
                    ))}
                  </div>
                )}
                {modo === "solicitud" && (
                  <div className="text-[11px] text-gray-600">
                    {conError ? (
                      <span className="font-semibold text-red-700">Falló en «{etiquetaPaso(conError)}»</span>
                    ) : enCurso ? (
                      <span className="font-semibold text-sky-700">En «{etiquetaPaso(enCurso)}»</span>
                    ) : hechos ? (
                      `${hechos} paso(s) hechos`
                    ) : estado === "PENDIENTE" ? (
                      "Todavía no llega aquí"
                    ) : (
                      "Sin pasos en esta etapa"
                    )}
                  </div>
                )}
                {avisos?.[e.id] && <div className="rounded-md bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800">{avisos[e.id]}</div>}
                {aqui.length > 0 && <div className="flex flex-wrap gap-1">{aqui.map(chip)}</div>}
                <span className="mt-auto text-[11px] font-semibold text-violet-700">Ver detalle ›</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Pop-up grande con el detalle de una etapa (o el lienzo completo). Esc o la × lo cierran. */
export function DetalleEtapa({
  etapa,
  onCambiar,
  onCerrar,
  children,
}: {
  /** null = lienzo completo. */
  etapa: EtapaId | null;
  onCambiar: (e: EtapaId | null) => void;
  onCerrar: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const tecla = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape") onCerrar();
    };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [onCerrar]);
  const actual = ETAPAS.find((e) => e.id === etapa);
  return (
    <div role="dialog" aria-modal="true" aria-label={actual ? `Detalle: ${actual.titulo}` : "Lienzo completo"} className="fixed inset-0 z-50 flex items-start justify-center bg-gray-900/40 p-2" onClick={onCerrar}>
      <div className="flex max-h-full w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-3 py-1.5">
          <span className="mr-2 font-bold text-gray-900">{actual ? actual.titulo : "Lienzo completo"}</span>
          {ETAPAS.map((e, i) => (
            <button
              key={e.id}
              type="button"
              onClick={() => onCambiar(e.id)}
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${e.id === etapa ? "bg-violet-600 text-white" : "bg-violet-50 text-violet-800 hover:bg-violet-100"}`}
            >
              {i + 1}. {e.titulo}
            </button>
          ))}
          <button type="button" onClick={() => onCambiar(null)} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${etapa === null ? "bg-gray-700 text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200"}`}>
            Todo
          </button>
          <button type="button" onClick={onCerrar} aria-label="Cerrar" className="ml-auto rounded px-2 text-xl leading-none text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            ×
          </button>
        </div>
        <div className="overflow-y-auto p-1.5">{children}</div>
      </div>
    </div>
  );
}
