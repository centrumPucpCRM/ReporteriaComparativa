"use client";

import { useEffect, useState, useTransition } from "react";
import { detalleAvance, detenida, porcentaje, sinRelevo, type SincronizacionPadron } from "@/lib/identidad/padron-sync";
import { actualizarPadron, cambiarCronDiario, cancelarPadron, empujarPadron, leerPanelPadron, pausarPadron, reanudarPadron, type PanelPadron as Panel } from "./actions";

const fecha = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", dateStyle: "medium", timeStyle: "short" }) : "—");
const miles = (n: number | undefined) => (n == null ? "—" : n.toLocaleString("es-PE"));
const duracion = (desde: string, hasta: string | null) => {
  const s = Math.max(0, Math.round(((hasta ? new Date(hasta).getTime() : Date.now()) - new Date(desde).getTime()) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

const ESTILO: Record<string, { texto: string; clase: string; barra: string }> = {
  EN_CURSO: { texto: "Actualizando", clase: "bg-blue-100 text-blue-800", barra: "bg-blue-600" },
  PAUSANDO: { texto: "Pausando al terminar el paso en curso", clase: "bg-amber-100 text-amber-800", barra: "bg-amber-500" },
  DETENIDA: { texto: "Detenida: pulsa Continuar", clase: "bg-amber-100 text-amber-800", barra: "bg-amber-500" },
  PAUSADO: { texto: "En pausa", clase: "bg-amber-100 text-amber-800", barra: "bg-amber-500" },
  COMPLETADO: { texto: "Completada", clase: "bg-green-100 text-green-800", barra: "bg-green-600" },
  ERROR: { texto: "Con error", clase: "bg-red-100 text-red-800", barra: "bg-red-500" },
  CANCELADO: { texto: "Cancelada", clase: "bg-gray-200 text-gray-700", barra: "bg-gray-400" },
};

function estadoVisible(s: SincronizacionPadron) {
  if (s.estado === "EN_CURSO" && detenida(s)) return "DETENIDA";
  if (s.estado === "EN_CURSO" && s.pausaSolicitada) return "PAUSANDO";
  return s.estado;
}

export default function PanelPadron({ inicial }: { inicial: Panel }) {
  const [panel, setPanel] = useState(inicial);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, empezar] = useTransition();
  const s = panel.sincronizacion;
  const activa = s?.estado === "EN_CURSO";

  // Mientras corre, relee cada 3 s; si no, cada 30 s (por si la lanzó el cron). Si ve que el relevo entre pasos
  // falló (en curso, sin paso corriendo hace más de un minuto), lanza el siguiente paso desde aquí.
  useEffect(() => {
    let empujadoEn = 0;
    const id = setInterval(async () => {
      const p = await leerPanelPadron().catch(() => null);
      if (!p) return;
      setPanel(p);
      if (p.sincronizacion && sinRelevo(p.sincronizacion) && Date.now() - empujadoEn > 60_000) {
        empujadoEn = Date.now();
        await empujarPadron().catch(() => null);
      }
    }, activa ? 3_000 : 30_000);
    return () => clearInterval(id);
  }, [activa]);

  const accion = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, confirmar?: string) => {
    if (confirmar && !window.confirm(confirmar)) return;
    setError(null);
    empezar(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      setPanel(await leerPanelPadron());
    });
  };

  const visible = s ? estadoVisible(s) : null;
  const estilo = visible ? ESTILO[visible] : null;
  const pct = s ? porcentaje(s) : 0;
  const boton = "rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50";

  return (
    <div className="space-y-6">
      {/* Padrón cargado */}
      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Padrón cargado</h3>
        {panel.manifest ? (
          <div className="mt-3 grid gap-4 sm:grid-cols-4">
            <Dato titulo="Publicado por SUNAT" valor={fecha(panel.manifest.fecha_fuente)} />
            <Dato titulo="Cargado en la plataforma" valor={fecha(panel.manifest.generado_en)} />
            <Dato titulo="Personas (DNI)" valor={miles(panel.manifest.conteos?.dni)} />
            <Dato titulo="Empresas y otros (RUC)" valor={miles(panel.manifest.conteos?.ruc)} />
          </div>
        ) : (
          <p className="mt-2 text-sm text-red-700">No hay padrón cargado: la validación de DNI y RUC no funciona hasta que se cargue uno.</p>
        )}
      </section>

      {/* Actualización */}
      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Actualización</h3>
          <div className="flex flex-wrap gap-2">
            {(!s || ["COMPLETADO", "CANCELADO", "ERROR"].includes(s.estado)) && (
              <button className={`${boton} bg-violet-600 text-white hover:bg-violet-700`} disabled={ocupado} onClick={() => accion(actualizarPadron)}>
                Actualizar padrón ahora
              </button>
            )}
            {visible === "EN_CURSO" && (
              <button className={`${boton} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50`} disabled={ocupado} onClick={() => accion(pausarPadron)}>
                Pausar
              </button>
            )}
            {(visible === "PAUSADO" || visible === "ERROR" || visible === "DETENIDA") && (
              <button className={`${boton} bg-violet-600 text-white hover:bg-violet-700`} disabled={ocupado} onClick={() => accion(reanudarPadron)}>
                {visible === "PAUSADO" ? "Reanudar" : visible === "ERROR" ? "Reintentar desde donde quedó" : "Continuar"}
              </button>
            )}
            {s && ["EN_CURSO", "PAUSADO", "ERROR"].includes(s.estado) && (
              <button
                className={`${boton} border border-red-200 bg-white text-red-700 hover:bg-red-50`}
                disabled={ocupado}
                onClick={() => accion(cancelarPadron, "¿Cancelar la actualización? Lo que ya se subió se queda (es válido); el padrón sigue funcionando.")}
              >
                Cancelar
              </button>
            )}
          </div>
        </div>

        {/* Sincronización diaria (flag del cron) */}
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 accent-violet-600"
            checked={panel.config.cronDiario}
            disabled={ocupado}
            onChange={(e) => {
              const activo = e.target.checked;
              accion(
                () => cambiarCronDiario(activo),
                activo ? undefined : "¿Desactivar la sincronización diaria? El padrón solo se actualizará cuando pulses el botón.",
              );
            }}
          />
          <span className="text-sm">
            <span className="font-semibold text-gray-900">Sincronizar cada día a las 5:00</span>
            <span className="block text-gray-600">
              {panel.config.cronDiario
                ? "Activado: cada mañana revisa si SUNAT publicó un padrón nuevo y, si lo hay, lo carga solo."
                : "Desactivado: el cron no hace nada; el padrón solo se actualiza con el botón «Actualizar padrón ahora»."}
              {panel.config.cambiadoPor && ` Último cambio: ${panel.config.cambiadoPor}, ${fecha(panel.config.cambiadoEn)}.`}
            </span>
          </span>
        </label>

        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

        {!s ? (
          <p className="mt-3 text-sm text-gray-600">Todavía no se ha actualizado desde aquí.</p>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${estilo?.clase}`}>{estilo?.texto}</span>
              <span className="text-gray-600">
                {s.origen === "cron" ? "La lanzó el cron diario" : `La lanzó ${s.solicitadoPor ?? "un usuario"}`} · empezó {fecha(s.iniciadoEn)} · {duracion(s.iniciadoEn, s.terminadoEn ?? (activa ? null : s.actualizadoEn))}
              </span>
            </div>

            {/* Barra */}
            <div>
              <div className="h-4 w-full overflow-hidden rounded-full bg-gray-100">
                <div className={`h-full rounded-full transition-all duration-700 ${estilo?.barra}`} style={{ width: `${pct}%` }} />
              </div>
              <div className="mt-1.5 flex flex-wrap justify-between gap-2 text-sm">
                <span className="text-gray-700">{detalleAvance(s)}</span>
                <span className="font-semibold text-gray-900">{pct} %</span>
              </div>
            </div>

            {/* Pasos de las dos etapas */}
            {(
              [
                ["Etapa 1 · DNI y RUC", "REPARTIR", s.repartidos],
                ["Etapa 2 · índices de nombres y empresas", "JUNTAR", s.juntados],
              ] as const
            ).map(([titulo, etapa, hechos]) => (
              <div key={etapa}>
                <div className="mb-1 text-xs font-medium text-gray-500">{titulo}</div>
                <div className="flex flex-wrap gap-1.5">
                  {Array.from({ length: s.totalTramos }, (_, i) => {
                    const hecho = hechos.includes(i);
                    const actual = activa && s.actual?.etapa === etapa && s.actual.tramo === i && !hecho;
                    return (
                      <span
                        key={i}
                        title={`${titulo}, parte ${i + 1}`}
                        className={`flex h-7 w-7 items-center justify-center rounded-md text-xs font-semibold ${hecho ? "bg-green-600 text-white" : actual ? "animate-pulse bg-blue-600 text-white" : "bg-gray-100 text-gray-500"}`}
                      >
                        {i + 1}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}

            {s.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{s.error}</p>}
            {s.relevo && s.estado === "EN_CURSO" && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                El paso siguiente no arrancó solo ({fecha(s.relevo.en)}): {s.relevo.detalle}. Con esta página abierta se reintenta cada minuto.
              </p>
            )}

            <p className="text-xs text-gray-500">
              Versión de SUNAT que se está cargando: {fecha(s.fechaFuente)}. Son {2 * s.totalTramos} pasos cortos (menos de 5 min cada uno, el tope de
              Vercel). Mientras avanza, la validación sigue funcionando: cada archivo se reemplaza entero y la fecha del padrón cambia recién al terminar.
              {s.bitacora.length > 0 && ` Cada paso está tardando unos ${Math.round(s.bitacora.reduce((a, b) => a + b.segundos, 0) / s.bitacora.length)} s.`}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function Dato({ titulo, valor }: { titulo: string; valor: string }) {
  return (
    <div>
      <div className="text-xs text-gray-500">{titulo}</div>
      <div className="mt-0.5 font-semibold text-gray-900">{valor}</div>
    </div>
  );
}
