"use client";

import { useEffect, useRef, useState } from "react";
import { PASOS, type Ambiente, type PasoId } from "@/lib/eloqua-oracle";
import { escucharAvance } from "./avance";

/** Cuánto se queda la ficha en cada nodo antes de pasar al siguiente (la transición del lienzo dura 600 ms). */
const PASO_MS = 700;
/** Cuánto se sigue mostrando una ficha que terminó, antes de dejar que la cola leída mande. */
const FINAL_MS = 8000;
const FINALES = new Set(["OK", "ERROR", "PARCIAL", "EN_ESPERA", "SIN_CONTACTO", "CODIGO_INACTIVO", "DESCARTADO"]);
const IDS_PASO = new Set<string>(PASOS.map((p) => p.id));

export interface FichaViva {
  paso: PasoId;
  /** EN_PROCESO mientras le queden nodos por recorrer; luego el estado que avisó el servidor. */
  estado: string;
}

interface Pista {
  /** Nodos avisados que la ficha aún no recorre. */
  porRecorrer: PasoId[];
  /** Nodos ya avisados en este intento/programa: un aviso repetido (inicio y fin del mismo paso) no la hace volver. */
  vistos: Set<string>;
  actual: PasoId | null;
  estado: string;
  terminoEn: number | null;
}

/**
 * Las solicitudes reales recorriendo el lienzo nodo por nodo, como en la demo: con los avisos en vivo del
 * procesador (Supabase Realtime) cada ficha arma su camino y avanza de a un nodo, incluso por los pasos
 * instantáneos (regla de ventas) que entre dos lecturas de la cola no se verían.
 */
export function useFichasVivas(ambiente: Ambiente): Map<number, FichaViva> {
  const pistas = useRef(new Map<number, Pista>());
  const [vivas, setVivas] = useState<Map<number, FichaViva>>(new Map());
  const firma = useRef("");

  useEffect(() => {
    if (ambiente === "demo") return;
    return escucharAvance(ambiente, (m) => {
      let p = pistas.current.get(m.id);
      const pasoValido = !!m.paso && IDS_PASO.has(m.paso) && m.resultado !== "OMITIDO";
      if (!p) {
        // Sin saber dónde está, no se dibuja: la cola leída la ubicará.
        if (!pasoValido && !m.reinicio) return;
        p = { porRecorrer: [], vistos: new Set(), actual: null, estado: "EN_PROCESO", terminoEn: null };
        pistas.current.set(m.id, p);
      }
      if (m.reinicio || m.programa) p.vistos.clear();
      if (m.estado) p.estado = m.estado;
      if (pasoValido && !p.vistos.has(m.paso!)) {
        p.vistos.add(m.paso!);
        p.porRecorrer.push(m.paso as PasoId);
      }
    });
  }, [ambiente]);

  useEffect(() => {
    if (ambiente === "demo") return;
    const t = setInterval(() => {
      const ahora = Date.now();
      for (const [id, p] of pistas.current) {
        if (p.porRecorrer.length) {
          p.actual = p.porRecorrer.shift()!;
          p.terminoEn = null;
        } else if (FINALES.has(p.estado)) {
          p.terminoEn ??= ahora;
          if (ahora - p.terminoEn > FINAL_MS) pistas.current.delete(id);
        }
      }
      const nuevas = new Map<number, FichaViva>();
      for (const [id, p] of pistas.current) {
        if (p.actual) nuevas.set(id, { paso: p.actual, estado: p.porRecorrer.length ? "EN_PROCESO" : p.estado });
      }
      const f = [...nuevas].map(([id, v]) => `${id}:${v.paso}:${v.estado}`).join("|");
      if (f !== firma.current) {
        firma.current = f;
        setVivas(nuevas);
      }
    }, PASO_MS);
    return () => clearInterval(t);
  }, [ambiente]);

  return vivas;
}
