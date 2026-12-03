"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { Ambiente } from "@/lib/eloqua-oracle";
import { escucharAvance } from "./avance";

/** Respaldo por si se pierde un aviso (conexión caída): mientras haya algo en curso, relee cada tanto. */
const RESPALDO_MS = 30_000;

/**
 * Vuelve a leer la página cuando el procesador avisa que algo cambió (Supabase Realtime), en vez de cada
 * 3 s. Con `id`, solo los avisos de esa solicitud. Varios avisos seguidos = una sola lectura cada `cadaMs`.
 */
export default function RefrescoCola({ ambiente, activo, id }: { ambiente: Ambiente; activo: boolean; id?: number }) {
  const router = useRouter();
  const cadaMs = id === undefined ? 2000 : 500;

  useEffect(() => {
    if (ambiente === "demo") return;
    let espera: ReturnType<typeof setTimeout> | null = null;
    const dejar = escucharAvance(ambiente, (m) => {
      if (id !== undefined && m.id !== id) return;
      if (espera) return;
      espera = setTimeout(() => {
        espera = null;
        router.refresh();
      }, cadaMs);
    });
    return () => {
      dejar();
      if (espera) clearTimeout(espera);
    };
  }, [ambiente, id, cadaMs, router]);

  useEffect(() => {
    if (!activo || ambiente === "demo") return;
    const t = setInterval(() => router.refresh(), RESPALDO_MS);
    return () => clearInterval(t);
  }, [activo, ambiente, router]);

  return null;
}
