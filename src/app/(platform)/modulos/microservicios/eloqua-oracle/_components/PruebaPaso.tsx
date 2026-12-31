"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { CODIGO_CRM_PRUEBA, etiquetaPaso, type PasoId } from "@/lib/eloqua-oracle";
import type { EventoPaso } from "@/lib/identidad/pasos";
import type { CampoPrueba, EntradaPrueba } from "@/lib/identidad/unitarios";
import { probarPaso } from "../actions";
import { TONO, decision } from "../probar/ProbarIdentidad";
import { esPasoContactoLead } from "./PruebaContactoLead";

const RAMA_DNI: PasoId[] = ["VALIDAR_DNI", "DNI_EXTRANJERO_ORACLE", "BUSCAR_DNI_POR_NOMBRE", "CONFIRMAR_DNI_ORACLE", "REVISAR_CON_IA", "DECIDIR_CON_IA", "NOTIFICAR_DNI"];
const RAMA_RUC: PasoId[] = ["TIENE_RUC", "VALIDAR_RUC", "NOTIFICAR_RUC"];
const RAMA_CONTACTO: PasoId[] = ["CONTACTO_VALIDO", "SIN_CONTACTO_VALIDO"];

export type Rama = "CORREO" | "TELEFONO" | "CONTACTO" | "DNI" | "RUC";

/** A qué rama de validación pertenece un paso del lienzo (null = ninguna). */
export function ramaIdentidad(paso: PasoId): Rama | null {
  if (paso === "VALIDAR_CORREO") return "CORREO";
  if (paso === "VALIDAR_TELEFONO") return "TELEFONO";
  return RAMA_CONTACTO.includes(paso) ? "CONTACTO" : RAMA_DNI.includes(paso) ? "DNI" : RAMA_RUC.includes(paso) ? "RUC" : null;
}

type Campo = { k: CampoPrueba; placeholder: string; mono?: boolean } | { k: CampoPrueba; marca: string };

const DNI: Campo = { k: "dni", placeholder: "DNI", mono: true };
const NOMBRE: Campo = { k: "nombre", placeholder: "Nombres y apellidos" };
const RUC: Campo = { k: "ruc", placeholder: "RUC", mono: true };
const PROGRAMA: Campo = { k: "programa", placeholder: "Código CRM (varios con ::)", mono: true };
const MARCAS: Campo[] = [
  { k: "correoValido", marca: "correo_valido = true" },
  { k: "telefonoValido", marca: "telefono_valido = true" },
];
const SOLO_LEE = "Solo lee: no guarda nada.";
const SIN_LLAMADAS = "No consulta ni envía nada: solo aplica la regla.";

/** Lo que pide la prueba unitaria de cada nodo y qué tan real es. */
const PRUEBAS: Partial<Record<PasoId, { campos: Campo[]; aviso: string }>> = {
  VALIDAR: { campos: [DNI, PROGRAMA], aviso: "Consulta los códigos en el catálogo de Oracle. No guarda nada ni crea el clon." },
  CODIGO_CRM_INACTIVO: { campos: [PROGRAMA], aviso: "Consulta los códigos en el catálogo de Oracle y dice cuáles caerían aquí. No guarda nada." },
  VALIDAR_CORREO: {
    campos: [{ k: "correo", placeholder: "Correo" }, { k: "nombre", placeholder: "Nombre (va en el mensaje)" }],
    aviso: "Es real: envía un correo de confirmación a esta dirección y espera el rebote unos segundos.",
  },
  VALIDAR_TELEFONO: {
    campos: [{ k: "celular", placeholder: "Celular", mono: true }, { k: "nombre", placeholder: "Nombre (va en el mensaje)" }],
    aviso: "Es real: envía un WhatsApp a este número. Válido solo si WhatsApp confirma la entrega.",
  },
  CONTACTO_VALIDO: { campos: MARCAS, aviso: SIN_LLAMADAS },
  SIN_CONTACTO_VALIDO: { campos: MARCAS, aviso: SIN_LLAMADAS },
  VALIDAR_DNI: { campos: [DNI, NOMBRE], aviso: `Padrón de SUNAT y API externa. ${SOLO_LEE}` },
  DNI_EXTRANJERO_ORACLE: { campos: [{ k: "dni", placeholder: "Documento", mono: true }], aviso: SIN_LLAMADAS },
  BUSCAR_DNI_POR_NOMBRE: { campos: [NOMBRE], aviso: `Busca en el padrón de SUNAT. ${SOLO_LEE}` },
  REVISAR_CON_IA: {
    campos: [DNI, NOMBRE, { k: "correo", placeholder: "Correo" }],
    aviso: `Valida el DNI, busca los candidatos por nombre y consulta a la IA (OpenAI, tiene costo por uso). ${SOLO_LEE}`,
  },
  DECIDIR_CON_IA: {
    campos: [DNI, NOMBRE, { k: "correo", placeholder: "Correo" }],
    aviso: `Valida el DNI, busca los candidatos por nombre y consulta a las dos IA (OpenAI, tiene costo por uso). ${SOLO_LEE}`,
  },
  CONFIRMAR_DNI_ORACLE: {
    campos: [DNI, NOMBRE, { k: "umbral", placeholder: "Umbral % solo para esta prueba (vacío = el configurado)" }],
    aviso: `Primero busca los candidatos por nombre y luego confirma en Oracle. ${SOLO_LEE}`,
  },
  TIENE_RUC: { campos: [{ k: "ruc", placeholder: "RUC (vacío = no tiene)", mono: true }], aviso: SIN_LLAMADAS },
  VALIDAR_RUC: { campos: [RUC], aviso: `Solo si existe: dígito verificador y padrón de SUNAT (los que no empiezan con 20 siguen sin validar). ${SOLO_LEE}` },
  BUSCAR_CONTACTO: { campos: [DNI], aviso: `Busca en el objeto Contact de Oracle. ${SOLO_LEE}` },
};

const input =
  "w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100";

/** Prueba unitaria del nodo seleccionado: corre solo ese paso con lo que se escriba. */
export default function PruebaPaso({ paso }: { paso: PasoId }) {
  const [f, setF] = useState<EntradaPrueba>({ correo: "andre.zambrano.cueva@gmail.com", celular: "991967975", programa: CODIGO_CRM_PRUEBA });
  const [pendiente, startTransition] = useTransition();
  const [eventos, setEventos] = useState<EventoPaso[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // El pop-up tiene su propio scroll: el resultado aparece debajo del botón y hay que traerlo a la vista.
  const salida = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (eventos || error) salida.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [eventos, error]);

  // Infobip y contacto/lead tienen su propia prueba en el pop-up.
  if (paso.startsWith("INFOBIP_") || esPasoContactoLead(paso)) return null;
  const prueba = PRUEBAS[paso];
  if (!prueba) {
    return (
      <p className="rounded-lg border border-dashed border-gray-300 p-3 text-xs text-gray-500">
        Sin prueba unitaria: este paso todavía no está construido.
      </p>
    );
  }

  const probar = () =>
    startTransition(async () => {
      setError(null);
      const res = await probarPaso(paso, f);
      if (res.ok) setEventos(res.eventos);
      else {
        setEventos(null);
        setError(res.error);
      }
    });

  return (
    <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/50 p-3">
      <div className="text-xs font-semibold text-violet-900">Probar este paso</div>
      {prueba.campos.map((c) =>
        "marca" in c ? (
          <label key={c.k} className="flex items-center gap-2 text-xs text-gray-800">
            <input
              type="checkbox"
              checked={f[c.k] === "true"}
              onChange={(e) => setF((x) => ({ ...x, [c.k]: String(e.target.checked) }))}
              className="accent-violet-600"
            />
            <span className="font-mono">{c.marca}</span>
          </label>
        ) : (
          <input
            key={c.k}
            value={f[c.k] ?? ""}
            onChange={(e) => setF((x) => ({ ...x, [c.k]: e.target.value }))}
            placeholder={c.placeholder}
            className={`${input} ${c.mono ? "font-mono" : ""}`}
          />
        ),
      )}
      <p className="text-[10px] leading-snug text-violet-800">{prueba.aviso}</p>
      <button
        type="button"
        disabled={pendiente}
        onClick={probar}
        className="w-full rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
      >
        {pendiente ? "Ejecutando…" : `▶ Probar ${etiquetaPaso(paso)}`}
      </button>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {eventos && (
        <ol className="space-y-1.5 border-t border-violet-100 pt-2">
          {eventos.map((e, i) => {
            const d = decision(e);
            return (
              <li key={`${e.paso}-${i}`} className="text-[11px] leading-snug">
                <span className="font-semibold text-gray-800">{etiquetaPaso(e.paso)}</span>
                <span className="text-gray-400"> · {e.duracion_ms} ms</span>
                {d && <div className={`font-semibold ${TONO[d.tono]}`}>{d.texto}</div>}
                <details className="mt-0.5">
                  <summary className="cursor-pointer text-[10px] font-semibold text-violet-700">Ver detalle</summary>
                  <pre className="mt-1 max-h-48 overflow-auto rounded bg-white p-2 text-[10px] text-gray-700">{JSON.stringify(e.detalle, null, 2)}</pre>
                </details>
              </li>
            );
          })}
        </ol>
      )}
      <div ref={salida} />
    </div>
  );
}
