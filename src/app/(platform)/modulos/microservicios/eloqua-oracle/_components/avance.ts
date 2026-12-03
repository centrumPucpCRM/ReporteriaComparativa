"use client";

import { canalAvance, type Ambiente, type AvisoAvance } from "@/lib/eloqua-oracle";
import { createClient } from "@/lib/supabase/client";

type Oyente = (m: AvisoAvance) => void;

/** Un solo canal por ambiente aunque lo escuchen varios componentes (el refresco y las fichas en vivo). */
const canales = new Map<string, { oyentes: Set<Oyente>; cerrar: () => void }>();

/** Escucha los avisos en vivo del procesador (_lib/aviso.ts). Devuelve la función para dejar de escuchar. */
export function escucharAvance(ambiente: Ambiente, oyente: Oyente): () => void {
  const nombre = canalAvance(ambiente);
  let c = canales.get(nombre);
  if (!c) {
    const sb = createClient();
    const oyentes = new Set<Oyente>();
    const canal = sb
      .channel(nombre)
      .on("broadcast", { event: "avance" }, ({ payload }) => oyentes.forEach((f) => f(payload as AvisoAvance)))
      .subscribe();
    c = { oyentes, cerrar: () => void sb.removeChannel(canal) };
    canales.set(nombre, c);
  }
  const actual = c;
  actual.oyentes.add(oyente);
  return () => {
    actual.oyentes.delete(oyente);
    if (!actual.oyentes.size) {
      actual.cerrar();
      canales.delete(nombre);
    }
  };
}
