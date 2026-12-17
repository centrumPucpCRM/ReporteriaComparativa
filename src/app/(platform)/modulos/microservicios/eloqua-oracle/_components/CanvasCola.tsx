"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CODIGO_CRM_PRUEBA, DESCRIPCION_PASO, ESTADO_ESTILO, PASOS, PASOS_CONSTRUIDOS, PASOS_INSTANTANEOS, etiquetaPaso, formatoFecha, type Ambiente, type Cola, type EstadoSolicitud, type EtapaId, type InfoFicha, type PasoId, type TiemposReales } from "@/lib/eloqua-oracle";
import { ejecutarDesde, encolarCasoPrueba, procesarCola, reintentarPaso, ultimosPasosFicha, type CasoCola } from "../actions";
import {
  NO_CONSTRUIDO_MS,
  RELOJ_MS,
  agregarCaso,
  avanzar,
  bloqueadas,
  casoPropio,
  colaSimulada,
  conteo,
  datosSolicitud,
  duracionPaso,
  etapasPorCorrer,
  iniciarSimulacion,
  leerMensajes,
  recibirMensaje,
  segundos,
  type Caso,
  type DatoSolicitud,
  type EtapaReal,
  type FilaSimulada,
  type FuenteTiempo,
  type LeadReal,
  type MensajeReal,
  type PrevioEscritura,
  type Simulacion,
} from "../_lib/emulacion";
import Canvas, { recorteDeEtapa, type Ficha, type Seleccion, type VistaNodo } from "./Canvas";
import VistaEtapas, { DetalleEtapa } from "./VistaEtapas";
import { useFichasVivas, type FichaViva } from "./fichasVivas";
import { CamposFormulario, PestanasFormulario } from "./FormularioPrueba";
import { FORMULARIOS, ORDEN_FORMULARIOS, faltantes, payloadDeFormulario, type FormularioId } from "@/lib/eloqua-oracle-formularios";
import { BotonAccion, UmbralDni } from "./controles";
import PruebaContactoLead, { esPasoContactoLead } from "./PruebaContactoLead";
import PruebaInfobip from "./PruebaInfobip";
import CorregirCodigoCrm from "./CorregirCodigoCrm";
import ArchivarSolicitud from "./ArchivarSolicitud";
import PruebaPaso, { ramaIdentidad } from "./PruebaPaso";

const BASE = "/modulos/microservicios/eloqua-oracle";

/**
 * El flujo completo con lo que hay en cada paso ahora: en curso (azul) y detenidas con error (rojo).
 * "Emular prueba" reemplaza la cola real por solicitudes de prueba que avanzan en tiempo real (_lib/emulacion).
 */
export default function CanvasCola({ cola: real, umbralDni, tiempos, ambiente }: { cola: Cola; umbralDni: number | null; tiempos: TiemposReales; ambiente: Ambiente }) {
  const router = useRouter();
  const vivas = useFichasVivas(ambiente);
  const [sim, setSim] = useState<Simulacion | null>(null);
  /** Solicitud de prueba elegida (clic en su ficha o en la lista): muestra su historial completo. */
  const [fichaSel, setFichaSel] = useState<number | null>(null);
  const [corriendo, setCorriendo] = useState(false);
  const activa = corriendo && !!sim && !sim.terminado;
  useEffect(() => {
    if (!activa) return;
    const t = setInterval(() => setSim((s) => s && avanzar(s)), RELOJ_MS);
    return () => clearInterval(t);
  }, [activa]);

  // Cada etapa real se pide cuando su ficha llega a ella, una sola vez.
  const pedidas = useRef(new Set<string>());
  const enCurso = useRef(new Set<AbortController>());
  useEffect(() => {
    if (!sim) return;
    for (const { caso, etapa, previo } of etapasPorCorrer(sim)) {
      const clave = `${sim.sesion}:${caso.id}:${etapa}`;
      if (pedidas.current.has(clave)) continue;
      pedidas.current.add(clave);
      const sesion = sim.sesion;
      const control = new AbortController();
      enCurso.current.add(control);
      const limiteMs = etapa === "ESCRITURA" ? LIMITE_ESCRITURA_MS : LIMITE_ETAPA_MS;
      const limite = setTimeout(() => control.abort(new Error(`Sin respuesta en ${limiteMs / 1000} s`)), limiteMs);
      correrEtapa(caso, etapa, previo, control.signal, (m) => setSim((x) => x && recibirMensaje(x, sesion, caso.id, m))).finally(() => {
        clearTimeout(limite);
        enCurso.current.delete(control);
      });
    }
  }, [sim]);
  const cancelarEtapas = () => {
    enCurso.current.forEach((c) => c.abort());
    enCurso.current.clear();
  };
  const simulado = sim !== null;
  const cola = sim ? colaSimulada(sim) : real;
  const aviso = sim?.casos.some((c) => c.lead?.ejecutarReal) ? "datos de prueba, solo escribe el caso marcado para ejecutar de verdad" : "datos de prueba, no se guarda nada";

  const etiquetaDni = `¿Alguno ≥${Math.round((umbralDni ?? 0.8) * 100)}% en Oracle?`;
  const conteoVivo = sim ? null : contarConVivas(cola, vivas);
  const nodos = Object.fromEntries(
    PASOS.map(({ id }) => {
      const c = conteoVivo ? { ...cola.porPaso[id], ...conteoVivo.get(id) } : cola.porPaso[id];
      const insignias: NonNullable<VistaNodo["insignias"]> = [];
      if (c?.enCurso) insignias.push({ texto: String(c.enCurso), tono: "azul" });
      if (c?.errores) insignias.push({ texto: String(c.errores), tono: "rojo" });
      if (c?.enEspera) insignias.push({ texto: String(c.enEspera), tono: "ambar" });
      if (c?.fuera) insignias.push({ texto: String(c.fuera), tono: "gris" });
      const sub = [
        c?.enCurso ? `${c.enCurso} en curso` : "",
        c?.errores ? `${c.errores} con error` : "",
        c?.enEspera ? `${c.enEspera} ${id === "CODIGO_CRM_INACTIVO" ? "esperando el código correcto" : "esperando al cliente"}` : "",
        c?.fuera ? `${c.fuera} salieron hoy` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const etiqueta = id === "CONFIRMAR_DNI_ORACLE" ? etiquetaDni : undefined;
      return [id, { estado: c?.errores ? "ERROR" : c?.enCurso ? "ACTUAL" : "NEUTRO", sub: sub || undefined, insignias, etiqueta } satisfies VistaNodo];
    }),
  ) as Record<PasoId, VistaNodo>;

  // El detalle del paso es un pop-up: solo se abre al hacer clic en un paso.
  const [seleccion, setSeleccion] = useState<Seleccion | null>(null);
  /** Archivadas a mano de un paso (solo de la cola real): no se dibujan, se listan en su panel para desarchivarlas. */
  const archivadasDel = (paso: string) => (real.archivadas ?? []).filter((a) => a.paso === paso);

  let contenido;
  if (seleccion === "ENTRADA") {
    contenido = (
      <>
        <h4 className="font-bold text-gray-900">En cola</h4>
        <p className="text-sm text-gray-600">
          Recibidas de Eloqua que esperan su turno. Se procesan de la más antigua a la más nueva, nunca dos del mismo DNI a la vez.
        </p>
        {!simulado && cola.pendientes > 0 && <BotonAccion accion={procesarCola} label="▶ Procesar ahora" />}
        <div className="rounded-lg bg-gray-50 p-2 text-center">
          <div className="text-xl font-bold text-gray-900">{cola.pendientes}</div>
          <div className="text-[11px] text-gray-500">pendientes</div>
        </div>
        {cola.enCola.length ? (
          <ul className="divide-y divide-gray-100 text-sm">
            {cola.enCola.map((s) => (
              <li key={s.id} className="flex items-baseline justify-between gap-2 py-1.5">
                <Ref id={s.id} dni={s.dni} simulado={simulado} />
                <span className="text-[11px] text-gray-400">{formatoFecha(s.recibido_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-gray-400">No hay nada esperando.</p>
        )}
      </>
    );
  } else if (seleccion) {
    const c = cola.porPaso[seleccion];
    const rama = ramaIdentidad(seleccion);
    // Rama RUC → Validar RUC (el DNI ya pasó) · rama de contacto → Validar correo · cualquier otra → Validar DNI.
    const destino =
      rama === "RUC" ? "VALIDAR_RUC" : rama === "TELEFONO" ? "VALIDAR_TELEFONO" : rama === "CORREO" || rama === "CONTACTO" ? "VALIDAR_CORREO" : "VALIDAR_DNI";
    contenido = (
      <>
        <h4 className="font-bold text-gray-900">{seleccion === "CONFIRMAR_DNI_ORACLE" ? etiquetaDni : etiquetaPaso(seleccion)}</h4>
        <p className="text-sm text-gray-600">{DESCRIPCION_PASO[seleccion]}</p>
        {seleccion === "CONFIRMAR_DNI_ORACLE" && <UmbralDni actual={umbralDni} />}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-sky-50 p-2 text-center">
            <div className="text-xl font-bold text-sky-800">{c?.enCurso ?? 0}</div>
            <div className="text-[11px] text-sky-700">en curso</div>
          </div>
          <div className="rounded-lg bg-red-50 p-2 text-center">
            <div className="text-xl font-bold text-red-700">{c?.errores ?? 0}</div>
            <div className="text-[11px] text-red-700">con error</div>
          </div>
          <div className="rounded-lg bg-amber-50 p-2 text-center">
            <div className="text-xl font-bold text-amber-800">{c?.enEspera ?? 0}</div>
            <div className="text-[11px] text-amber-700">{seleccion === "CODIGO_CRM_INACTIVO" ? "esperan el código" : "esperan al cliente"}</div>
          </div>
        </div>
        {c?.muestras.length ? (
          <ul className="divide-y divide-gray-100 text-sm">
            {c.muestras.map((m) => (
              <li key={m.id} className="py-1.5">
                <Ref id={m.id} dni={m.dni} simulado={simulado} />
                {m.estado === "EN_PROCESO" && <span className="ml-2 rounded bg-sky-100 px-1.5 text-[10px] font-semibold text-sky-800">en curso</span>}
                {m.estado === "SIN_CONTACTO" && <span className="ml-2 rounded bg-rose-100 px-1.5 text-[10px] font-semibold text-rose-800">fuera de la cola</span>}
                {m.estado === "EN_ESPERA" && <span className="ml-2 rounded bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800">en espera</span>}
                {m.estado === "CODIGO_INACTIVO" && <span className="ml-2 rounded bg-orange-100 px-1.5 text-[10px] font-semibold text-orange-800">código inactivo</span>}
                {m.info && (
                  <>
                    <div className="truncate text-xs text-gray-700">
                      {m.info.nombre}
                      {m.info.correo && <span className="text-gray-500"> · {m.info.correo}</span>}
                    </div>
                    {m.info.programa && <div className="text-xs text-gray-500">Programa: {m.info.programa}</div>}
                  </>
                )}
                {m.motivo && <div className="line-clamp-2 text-xs text-gray-500">{m.motivo}</div>}
                {!simulado && m.estado === "CODIGO_INACTIVO" && (
                  <>
                    <CorregirCodigoCrm key={`codigo-${m.id}`} id={m.id} />
                    <div className="mt-1">
                      <ArchivarSolicitud id={m.id} dni={m.dni} nombre={m.info.nombre} archivar />
                    </div>
                  </>
                )}
                {!simulado && m.estado !== "CODIGO_INACTIVO" && m.estado !== "EN_PROCESO" && (
                  <div className="mt-1">
                    <BotonAccion
                      accion={() => ejecutarDesde(m.id, destino)}
                      label={`▶ Pasar a ${etiquetaPaso(destino)}`}
                      variante="secundario"
                      confirmar={`¿Mover la solicitud #${m.id} a «${etiquetaPaso(destino)}» y ejecutarla desde ahí?`}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {c?.fuera && !simulado ? (
          <p className="text-xs text-rose-800">
            {c.fuera} salieron de la cola hoy por no tener correo ni teléfono válidos.{" "}
            <Link href={`${BASE}/sin-contacto`} className="font-semibold text-violet-700 hover:underline">
              Ver lista →
            </Link>
          </p>
        ) : null}
        {seleccion === "CODIGO_CRM_INACTIVO" && c?.enEspera && !simulado ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <BotonAccion
              accion={() => reintentarPaso(seleccion)}
              label={`↻ Reintentar las ${c.enEspera}`}
              confirmar={`¿Volver a validar las ${c.enEspera} solicitudes con código CRM inactivo? Pasan las que ya tengan su programa Activo en Oracle.`}
            />
          </div>
        ) : null}
        {c?.errores && simulado ? null : c?.errores ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <BotonAccion
              accion={() => reintentarPaso(seleccion)}
              label={`↻ Reintentar las ${c.errores}`}
              confirmar={`¿Volver a encolar las ${c.errores} solicitudes detenidas en "${etiquetaPaso(seleccion)}"?`}
            />
            <Link href={`${BASE}/errores?paso=${seleccion}`} className="text-sm font-semibold text-violet-700 hover:underline">
              Ver lista →
            </Link>
          </div>
        ) : c?.fuera || c?.enCurso ? null : (
          <p className="text-xs text-gray-400">Nada detenido en este paso.</p>
        )}
        {!simulado && (seleccion === "CODIGO_CRM_INACTIVO" || archivadasDel(seleccion).length > 0) && (
          <details className="rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5 text-sm" open={false}>
            <summary className="cursor-pointer text-xs font-semibold text-gray-700">🗄 Archivadas ({archivadasDel(seleccion).length})</summary>
            {archivadasDel(seleccion).length ? (
              <ul className="mt-1 divide-y divide-gray-200">
                {archivadasDel(seleccion).map((a) => (
                  <li key={a.id} className="py-1.5">
                    <Ref id={a.id} dni={a.dni} simulado={false} />
                    <div className="truncate text-xs text-gray-700">{a.info.nombre}</div>
                    {a.info.programa && <div className="text-xs text-gray-500">Programa: {a.info.programa}</div>}
                    <div className="text-[11px] text-gray-400">
                      Archivada{a.en ? ` el ${formatoFecha(a.en)}` : ""}
                      {a.por ? ` por ${a.por}` : ""}
                    </div>
                    <div className="mt-1">
                      <ArchivarSolicitud id={a.id} dni={a.dni} nombre={a.info.nombre} archivar={false} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-gray-400">No hay archivadas en este paso.</p>
            )}
          </details>
        )}
        {!simulado && <PruebaPaso key={`paso-${seleccion}`} paso={seleccion} />}
        {seleccion.startsWith("INFOBIP_") && !simulado && <PruebaInfobip />}
        {esPasoContactoLead(seleccion) && !simulado && <PruebaContactoLead key={`contacto-${seleccion}`} paso={seleccion} />}
      </>
    );
  } else {
    contenido = <p className="text-sm text-gray-500">Haz clic en un paso para ver qué solicitudes están ahí y reintentarlas o pasarlas a Validar DNI / RUC, o en la entrada para ver la cola. En los pasos de correo / teléfono, DNI y RUC puedes probar un caso ahí mismo.</p>;
  }

  const empezar = (casos?: Caso[]) => {
    cancelarEtapas();
    setSim(avanzar(iniciarSimulacion(tiempos, casos)));
    setCorriendo(true);
  };

  /** Caso propio: se suma a la emulación en curso o, si no hay, corre solo. */
  const probarPropio = (lead: LeadReal) => {
    if (sim && !sim.terminado) {
      const c = casoPropio(sim, lead);
      setSim((x) => x && agregarCaso(x, c));
    } else {
      empezar([casoPropio(null, lead)]);
    }
  };
  const [formulario, setFormulario] = useState(false);
  /** Etapa abierta en grande (null dentro = lienzo completo); sin nada, se ve la vista por etapas. */
  const [detalle, setDetalle] = useState<{ etapa: EtapaId | null } | null>(null);
  // Tarjeta de la ficha: sus últimos pasos se piden al pasar el mouse (y se reusan 15 s).
  const [pasosFicha, setPasosFicha] = useState<Map<number, { lineas: string[]; en: number }>>(new Map());
  const alSobreFicha = (id: number) => {
    if (sim) return;
    const ya = pasosFicha.get(id);
    if (ya && Date.now() - ya.en < 15_000) return;
    setPasosFicha((m) => new Map(m).set(id, { lineas: ya?.lineas ?? ["Cargando sus últimos pasos…"], en: Date.now() }));
    void ultimosPasosFicha(id)
      .then((lineas) => setPasosFicha((m) => new Map(m).set(id, { lineas, en: Date.now() })))
      .catch(() => setPasosFicha((m) => new Map(m).set(id, { lineas: ["No se pudieron leer sus pasos."], en: 0 })));
  };
  const fichasLienzo = (sim ? fichasSimuladas(sim) : conVivas(fichasReales(cola), vivas)).map((f) => {
    const p = pasosFicha.get(f.id);
    return p && f.info ? { ...f, info: { ...f.info, lineas: [...f.info.lineas, ...p.lineas] } } : f;
  });
  // Reales: el clic abre la solicitud (su flujo guardado); emuladas: su historial al lado.
  const onFicha = sim ? setFichaSel : (id: number | null) => void (id !== null && router.push(`${BASE}/solicitud/${id}`));
  const detalleFicha = (() => {
    const f = sim?.filas.find((x) => x.id === fichaSel);
    const c = sim?.casos.find((x) => x.id === fichaSel);
    return f && c ? <HistorialFicha fila={f} datos={datosSolicitud(c)} onCerrar={() => setFichaSel(null)} /> : null;
  })();
  const entrada = cola.pendientes ? `Eloqua · ${cola.pendientes} en cola` : "Eloqua · cola vacía";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {!sim || sim.terminado ? (
          <button onClick={() => empezar()} className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-900">
            {sim ? "↺ Reiniciar" : "▶ Emular prueba"}
          </button>
        ) : (
          <button
            onClick={() => setCorriendo((x) => !x)}
            className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-900"
          >
            {corriendo ? "⏸ Pausar" : "▶ Continuar"}
          </button>
        )}
        <button
          onClick={() => setFormulario((x) => !x)}
          className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${formulario ? "border-violet-400 bg-violet-50 text-violet-800" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"}`}
        >
          + Probar un caso
        </button>
        {sim && (
          <button
            onClick={() => {
              cancelarEtapas();
              setSim(null);
              setCorriendo(false);
            }}
            className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            ■ Volver a la cola real
          </button>
        )}
        <button
          onClick={() => setDetalle({ etapa: null })}
          className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          title="Los 52 pasos en un solo lienzo"
        >
          Ver lienzo completo
        </button>
        <span className="text-xs text-gray-500">
          {!sim
            ? "Recorre el lienzo con casos de prueba: la rama de identidad corre de verdad (padrón y Oracle, sin guardar); el resto se emula, salvo en un caso propio marcado para ejecutar de verdad."
            : sim.terminado
              ? `Emulación terminada · ${aviso}`
              : `Emulación · ${segundos(sim.ms)} · ${corriendo ? "en tiempo real" : "en pausa"} · ${aviso}`}
        </span>
      </div>
      {formulario &&
        (ambiente === "test" ? (
          <FormularioCola
            onGuardado={() => {
              cancelarEtapas();
              setSim(null);
              setCorriendo(false);
            }}
          />
        ) : (
          <FormularioCaso onProbar={probarPropio} />
        ))}
      {sim && <PanelEmulacion sim={sim} elegida={fichaSel} onElegir={setFichaSel} />}
      {/* Vista principal: las 5 etapas. El detalle de cada una (el lienzo de siempre, recortado) se abre en grande. */}
      <VistaEtapas
        nodos={nodos}
        fichas={fichasLienzo}
        entrada={entrada}
        modo="cola"
        fichaSel={fichaSel}
        onFicha={onFicha}
        alSobreFicha={alSobreFicha}
        onAbrir={(etapa, conEntrada) => {
          setSeleccion(conEntrada ? "ENTRADA" : null);
          setDetalle({ etapa });
        }}
      />
      {!detalle && detalleFicha}
      {detalle && (
        <DetalleEtapa
          etapa={detalle.etapa}
          onCambiar={(etapa) => {
            setSeleccion(null);
            setDetalle({ etapa });
          }}
          onCerrar={() => {
            setSeleccion(null);
            setDetalle(null);
          }}
        >
          <Canvas
            nodos={nodos}
            seleccion={seleccion}
            onSeleccion={setSeleccion}
            todasActivas
            columnas={detalle.etapa ? 1 : 3}
            comprimible={!detalle.etapa}
            recorte={detalle.etapa ? recorteDeEtapa(detalle.etapa) : undefined}
            panelComo={detalle.etapa ? "lateral" : "popup"}
            fichas={fichasLienzo}
            transicionMs={600}
            fichaSel={fichaSel}
            onFicha={onFicha}
            alSobreFicha={alSobreFicha}
            detalleFicha={detalleFicha}
            panel={<div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">{contenido}</div>}
            entrada={entrada}
          />
        </DetalleEtapa>
      )}
    </div>
  );
}

/** Si una etapa real no termina en este tiempo, la ficha se detiene con error en vez de quedar pegada. */
const LIMITE_ETAPA_MS = 90_000;
/** La escritura espera a la regla de ventas (hasta 240 s con su reintento) y a InfobipExt (hasta 180 s). */
const LIMITE_ESCRITURA_MS = 480_000;

/**
 * Corre de verdad una etapa de un caso (sin guardar, salvo ESCRITURA) y entrega cada paso apenas llega. Por la ruta y
 * no por server action: así corren en paralelo y la respuesta llega de a poco. Nunca lanza: cualquier
 * falla llega como mensaje final.
 */
async function correrEtapa(c: Caso, etapa: EtapaReal, previo: PrevioEscritura | null, signal: AbortSignal, alMensaje: (m: MensajeReal) => void) {
  const l = c.lead!;
  const lead = {
    dni: l.dni,
    nombre: l.nombre,
    programa: l.programa ?? "",
    ruc: l.ruc ?? "",
    empresa: l.empresa ?? "",
    correo: l.correo ?? "",
    celular: l.celular ?? "",
  };
  try {
    const resp = await fetch("/api/eloqua-oracle/emulacion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lead, etapa, previo }),
      signal,
    });
    if (!resp.ok) {
      const json = await resp.json().catch(() => ({}));
      throw new Error(String(json.error ?? `HTTP ${resp.status}`));
    }
    await leerMensajes(resp, alMensaje);
  } catch (e) {
    const causa = signal.aborted ? signal.reason : e;
    alMensaje({ tipo: "final", res: { ok: false, error: causa instanceof Error ? causa.message : String(causa) } });
  }
}

const TONO_FICHA: Partial<Record<string, Ficha["tono"]>> = { EN_PROCESO: "azul", ERROR: "rojo", EN_ESPERA: "ambar", SIN_CONTACTO: "gris", OK: "verde" };

const IDS_PASO = new Set<string>(PASOS.map((p) => p.id));

/**
 * Las solicitudes reales como fichas: las pendientes en la entrada (🔒 si su DNI ya está en proceso) y el
 * resto en su paso. Solo las que trae la cola (hasta 10 por paso y 10 en espera).
 */
function fichasReales(cola: Cola): Ficha[] {
  const enProceso = new Set<string>();
  const fichas: Ficha[] = [];
  for (const [paso, p] of Object.entries(cola.porPaso)) {
    if (!IDS_PASO.has(paso)) continue;
    for (const m of p.muestras) {
      if (m.estado === "EN_PROCESO") enProceso.add(m.dni);
      const info = tarjetaFicha(m.id, m.dni, m.info, `${ESTADO_ESTILO[m.estado as EstadoSolicitud]?.label ?? m.estado} · ${etiquetaPaso(paso as PasoId)}`, m.motivo);
      fichas.push({ id: m.id, texto: String(m.id), en: paso as PasoId, tono: TONO_FICHA[m.estado] ?? "gris", info });
    }
  }
  for (const s of cola.enCola) {
    const bloqueada = enProceso.has(s.dni);
    const info = tarjetaFicha(s.id, s.dni, s.info, bloqueada ? "En cola · espera a otra solicitud del mismo DNI" : "En cola", null);
    fichas.push({ id: s.id, texto: bloqueada ? `🔒${s.id}` : String(s.id), en: "ENTRADA", tono: bloqueada ? "ambar" : "gris", info });
  }
  return fichas;
}

/** Lo que dice la tarjeta al pasar el mouse por una ficha: quién es, qué programa, dónde está y por qué. */
function tarjetaFicha(id: number, dni: string, i: InfoFicha, estado: string, motivo: string | null): NonNullable<Ficha["info"]> {
  const recorta = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  return {
    titulo: `#${id} · ${recorta(i.nombre, 34)}`,
    lineas: [
      `DNI ${dni || "—"}${i.correo ? ` · ${recorta(i.correo, 40)}` : ""}`,
      ...(i.programa ? [`Programa: ${recorta(i.programa, 70)}`] : []),
      ...(i.origen ? [`Origen: ${recorta(i.origen, 70)}`] : []),
      estado,
      ...(motivo ? [recorta(motivo.replace(/\s+/g, " "), 60)] : []),
      ...(i.observacion ? [recorta(i.observacion, 60)] : []),
      `Recibida ${formatoFecha(i.recibido)}`,
    ],
  };
}

const ESTADO_CONTEO: Partial<Record<string, "enCurso" | "errores" | "enEspera" | "fuera">> = { EN_PROCESO: "enCurso", ERROR: "errores", EN_ESPERA: "enEspera", SIN_CONTACTO: "fuera" };

/**
 * Los números de cada nodo, alineados con las fichas en vivo: la que se está moviendo deja de contar donde
 * la vio la última lectura de la cola y cuenta donde va ahora. Así el número y la ficha cambian a la vez.
 */
function contarConVivas(cola: Cola, vivas: Map<number, FichaViva>): Map<string, { enCurso: number; errores: number; enEspera: number; fuera: number }> {
  const conteo = new Map<string, { enCurso: number; errores: number; enEspera: number; fuera: number }>();
  if (!vivas.size) return conteo;
  const de = (paso: string) => {
    let c = conteo.get(paso);
    if (!c) {
      const p = cola.porPaso[paso as PasoId];
      c = { enCurso: p?.enCurso ?? 0, errores: p?.errores ?? 0, enEspera: p?.enEspera ?? 0, fuera: p?.fuera ?? 0 };
      conteo.set(paso, c);
    }
    return c;
  };
  for (const [paso, p] of Object.entries(cola.porPaso)) {
    for (const m of p.muestras) {
      const campo = ESTADO_CONTEO[m.estado];
      if (campo && vivas.has(m.id)) de(paso)[campo] = Math.max(0, de(paso)[campo] - 1);
    }
  }
  for (const v of vivas.values()) {
    const campo = ESTADO_CONTEO[v.estado];
    if (campo) de(v.paso)[campo]++;
  }
  return conteo;
}

/**
 * Las que se están moviendo en vivo mandan sobre lo leído de la cola (que llega con unos segundos de
 * retraso): misma ficha, en el nodo por el que va su recorrido. Al terminar OK se desvanece, como en la demo.
 */
function conVivas(fichas: Ficha[], vivas: Map<number, FichaViva>): Ficha[] {
  if (!vivas.size) return fichas;
  // La tarjeta (quién es) sale de la cola leída; la posición, del recorrido en vivo.
  const info = new Map(fichas.map((f) => [f.id, f.info]));
  return [
    ...fichas.filter((f) => !vivas.has(f.id)),
    ...[...vivas].map(([id, v]): Ficha => ({ id, texto: String(id), en: v.paso, tono: TONO_FICHA[v.estado] ?? "azul", oculta: v.estado === "OK", info: info.get(id) })),
  ];
}

/** Cada solicitud de prueba como ficha: en la entrada mientras espera (🔒 si su DNI está en proceso), si no en su paso. */
function fichasSimuladas(sim: Simulacion): Ficha[] {
  const espera = new Set(bloqueadas(sim).map((b) => b.id));
  return sim.filas.map((f) =>
    f.estado === "PENDIENTE"
      ? { id: f.id, texto: espera.has(f.id) ? `🔒${f.id}` : String(f.id), en: "ENTRADA", tono: espera.has(f.id) ? "ambar" : "gris" }
      : { id: f.id, texto: String(f.id), en: f.camino[f.i], tono: TONO_FICHA[f.estado] ?? "gris", oculta: f.estado === "OK" },
  );
}

function Ref({ id, dni, simulado }: { id: number; dni: string; simulado: boolean }) {
  const texto = `#${id} · DNI ${dni}`;
  if (simulado) return <span className="font-mono text-xs font-semibold text-gray-700">{texto}</span>;
  return (
    <Link href={`${BASE}/solicitud/${id}`} className="font-mono text-xs font-semibold text-violet-700 hover:underline">
      {texto}
    </Link>
  );
}

const TONO_LOG = { azul: "text-sky-700", rojo: "text-red-700", ambar: "text-amber-700", verde: "text-emerald-700", gris: "text-gray-500" };
const CONTADORES = [
  { estado: "PENDIENTE", label: "En cola", clase: "bg-gray-100 text-gray-700" },
  { estado: "EN_PROCESO", label: "En curso", clase: "bg-sky-100 text-sky-800" },
  { estado: "OK", label: "OK", clase: "bg-emerald-100 text-emerald-800" },
  { estado: "ERROR", label: "Con error", clase: "bg-red-100 text-red-700" },
  { estado: "EN_ESPERA", label: "Esperan al cliente", clase: "bg-amber-100 text-amber-800" },
  { estado: "SIN_CONTACTO", label: "Salieron", clase: "bg-rose-100 text-rose-800" },
] as const;

const COLOR_FUENTE: Record<FuenteTiempo, string> = {
  real: "text-emerald-700",
  instantaneo: "text-emerald-700",
  sin_medicion: "text-gray-400",
  no_construido: "text-gray-400",
  esperando: "text-violet-700",
};

const CAMPO =
  "w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100";

/**
 * Un caso escrito a mano, con lo mínimo para recorrer todo el flujo: DNI, nombre completo y código CRM
 * del programa (CTRSalesPrograma_c, lo que exige Validar). RUC y
 * razón social solo si el formulario de Eloqua pide RUC. Correo y celular solo si se quieren probar de
 * verdad (envía el correo y el WhatsApp de confirmación); si no, se emulan como válidos. «Ejecutar de
 * verdad» sigue con contacto, lead e InfobipExt reales, solo con el contacto de prueba.
 */
function FormularioCola({ onGuardado }: { onGuardado: () => void }) {
  const router = useRouter();
  const [formulario, setFormulario] = useState<FormularioId>("SIMPLE");
  // Cada pestaña guarda lo suyo, precargado con los datos de prueba.
  const [valores, setValores] = useState<Record<FormularioId, Record<string, string>>>(() =>
    Object.fromEntries(ORDEN_FORMULARIOS.map((id) => [id, { ...FORMULARIOS[id].prueba }])) as Record<FormularioId, Record<string, string>>,
  );
  const [f, setF] = useState({ programa: CODIGO_CRM_PRUEBA, tipoAccion: "TR_MARKETING", rdvLink: "" });
  const [estado, setEstado] = useState<{ error?: string; ok?: string; enviando?: boolean }>({});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    const falta = faltantes(formulario, valores[formulario]);
    if (falta.length) return setEstado({ error: `Faltan campos obligatorios: ${falta.join(", ")}` });
    if (!f.programa.trim()) return setEstado({ error: "Falta el código CRM del programa." });
    const v = valores[formulario];
    if (formulario === "SIMPLE" && v.empresa?.trim() && !v.ruc?.trim()) return setEstado({ error: "La razón social solo se usa con RUC." });
    if (f.tipoAccion === "TR_VENTAS" && !f.rdvLink.trim()) return setEstado({ error: "TR Ventas necesita el asesor del link." });
    if (!window.confirm(`Se guarda en la cola de Test (formulario ${FORMULARIOS[formulario].titulo}) y corre el flujo real: escribe de verdad en Oracle y envía el WhatsApp de prueba. ¿Continuar?`)) return;
    setEstado({ enviando: true });
    const caso: CasoCola = { formulario, valores: v, programa: f.programa.trim(), tipoAccion: f.tipoAccion || undefined, rdvLink: f.rdvLink.trim() || undefined };
    const r = await encolarCasoPrueba(caso);
    if (!r.ok) return setEstado({ error: r.error });
    setEstado({ ok: r.mensaje });
    onGuardado();
    router.refresh();
  };
  const campo = (k: keyof typeof f, etiqueta: string, ayuda: string, ancho = "") => (
    <label className={`space-y-0.5 ${ancho}`}>
      <span className="font-semibold text-gray-700">{etiqueta}</span>
      <input className={CAMPO} value={f[k]} onChange={set(k)} placeholder={ayuda} />
    </label>
  );
  return (
    <form onSubmit={enviar} className="space-y-2 rounded-2xl border border-violet-200 bg-violet-50/40 p-3 text-xs">
      <div className="font-semibold text-gray-800">Probar un caso · se guarda en la cola de Test</div>
      <PestanasFormulario
        valor={formulario}
        onCambio={(id) => {
          setFormulario(id);
          setEstado({});
        }}
      />
      <CamposFormulario id={formulario} valores={valores[formulario]} onCambio={(campo, valor) => setValores((x) => ({ ...x, [formulario]: { ...x[formulario], [campo]: valor } }))} />
      <div className="grid gap-2 border-t border-violet-100 pt-2 sm:grid-cols-2 lg:grid-cols-4">
        {campo("programa", "Código CRM del programa *", "Código CRM (varios con ::)")}
        <label className="space-y-0.5">
          <span className="font-semibold text-gray-700">Tipo de acción</span>
          <select className={CAMPO} value={f.tipoAccion} onChange={set("tipoAccion")}>
            <option value="TR_MARKETING">TR Marketing (link genérico)</option>
            <option value="TR_VENTAS">TR Ventas (link de un asesor)</option>
          </select>
        </label>
        {campo("rdvLink", "Asesor del link", f.tipoAccion === "TR_VENTAS" ? "PartyId, el número de vendedor= del link" : "solo para TR Ventas")}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={estado.enviando} className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
          {estado.enviando ? "Guardando…" : "▶ Guardar y procesar"}
        </button>
        <span className="text-gray-500">Corre todo de verdad y queda guardado: puedes recargar la página. Por ahora solo procesa casos con tu celular de prueba.</span>
        {estado.error && <span className="font-semibold text-red-700">{estado.error}</span>}
        {estado.ok && <span className="font-semibold text-emerald-700">{estado.ok}</span>}
      </div>
    </form>
  );
}

function FormularioCaso({ onProbar }: { onProbar: (lead: LeadReal) => void }) {
  const [f, setF] = useState({ dni: "", nombre: "", programa: CODIGO_CRM_PRUEBA, ruc: "", empresa: "", correo: "", celular: "", probarContacto: false, ejecutarReal: false });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((x) => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  // Pestañas: «Simple» usa los campos de abajo; los 4 de Eloqua arman lo mismo desde su formulario.
  const [formulario, setFormulario] = useState<FormularioId>("SIMPLE");
  const [valores, setValores] = useState<Record<FormularioId, Record<string, string>>>(() =>
    Object.fromEntries(ORDEN_FORMULARIOS.map((id) => [id, { ...FORMULARIOS[id].prueba }])) as Record<FormularioId, Record<string, string>>,
  );
  const enviar = (e: React.FormEvent) => {
    e.preventDefault();
    if (formulario !== "SIMPLE") {
      const falta = faltantes(formulario, valores[formulario]);
      if (falta.length) return setError(`Faltan campos obligatorios: ${falta.join(", ")}`);
      if (!f.programa.trim()) return setError("Falta el código CRM del programa.");
      const p = payloadDeFormulario(formulario, valores[formulario], { programa: f.programa.trim(), celularPorDefecto: "" });
      const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
      setError(null);
      return onProbar({
        dni: s("dni"),
        nombre: [s("FirstName"), s("LastName"), s("PersonDEO_CTRApellidoMaterno_c")].filter(Boolean).join(" "),
        programa: f.programa.trim(),
        ruc: s("ruc") || undefined,
        empresa: s("empresa") || undefined,
        correo: f.probarContacto ? s("EmailAddress") || undefined : undefined,
        celular: f.probarContacto ? s("MobileNumber") || undefined : undefined,
        probarContacto: f.probarContacto,
        ejecutarReal: f.ejecutarReal,
      });
    }
    if (!f.dni.trim() || !f.nombre.trim() || !f.programa.trim()) return setError("Faltan el DNI, el nombre completo o el código CRM del programa.");
    if (f.probarContacto && !f.correo.trim() && !f.celular.trim()) return setError("Para probar el contacto escribe el correo o el celular.");
    if (f.empresa.trim() && !f.ruc.trim()) return setError("La razón social solo se usa con RUC.");
    setError(null);
    onProbar({
      dni: f.dni.trim(),
      nombre: f.nombre.trim(),
      programa: f.programa.trim(),
      ruc: f.ruc.trim() || undefined,
      empresa: f.empresa.trim() || undefined,
      correo: f.correo.trim() || undefined,
      celular: f.celular.trim() || undefined,
      probarContacto: f.probarContacto,
      ejecutarReal: f.ejecutarReal,
    });
  };
  return (
    <form onSubmit={enviar} className="space-y-2 rounded-2xl border border-violet-200 bg-violet-50/40 p-3 text-xs">
      <div className="font-semibold text-gray-800">Probar un caso</div>
      <PestanasFormulario valor={formulario} onCambio={setFormulario} />
      {formulario !== "SIMPLE" && (
        <CamposFormulario id={formulario} valores={valores[formulario]} onCambio={(campo, valor) => setValores((x) => ({ ...x, [formulario]: { ...x[formulario], [campo]: valor } }))} />
      )}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {formulario === "SIMPLE" && (
          <>
            <label className="space-y-0.5">
              <span className="font-semibold text-gray-700">DNI o documento *</span>
              <input className={CAMPO} value={f.dni} onChange={set("dni")} placeholder="73040421" />
            </label>
            <label className="space-y-0.5 lg:col-span-2">
              <span className="font-semibold text-gray-700">Nombres y apellidos *</span>
              <input className={CAMPO} value={f.nombre} onChange={set("nombre")} placeholder="Andre Zambrano Cueva" />
            </label>
          </>
        )}
        <label className="space-y-0.5">
          <span className="font-semibold text-gray-700">Código CRM del programa *</span>
          <input className={CAMPO} value={f.programa} onChange={set("programa")} placeholder="Código CRM (varios con ::)" />
        </label>
        {formulario === "SIMPLE" && (
          <>
            <label className="space-y-0.5">
              <span className="text-gray-600">RUC (si el formulario lo pide)</span>
              <input className={CAMPO} value={f.ruc} onChange={set("ruc")} placeholder="opcional" />
            </label>
            <label className="space-y-0.5">
              <span className="text-gray-600">Razón social</span>
              <input className={CAMPO} value={f.empresa} onChange={set("empresa")} placeholder="opcional" />
            </label>
            <label className="space-y-0.5">
              <span className="text-gray-600">Correo</span>
              <input className={CAMPO} value={f.correo} onChange={set("correo")} placeholder="opcional" disabled={!f.probarContacto} />
            </label>
            <label className="space-y-0.5">
              <span className="text-gray-600">Celular</span>
              <input className={CAMPO} value={f.celular} onChange={set("celular")} placeholder="opcional" disabled={!f.probarContacto} />
            </label>
          </>
        )}
      </div>
      <label className="flex items-center gap-2 text-gray-700">
        <input type="checkbox" checked={f.probarContacto} onChange={set("probarContacto")} />
        Probar correo y teléfono de verdad (envía un correo y un WhatsApp de confirmación). Si no, se emulan como válidos.
      </label>
      <label className="flex items-start gap-2 text-gray-700">
        <input type="checkbox" className="mt-0.5" checked={f.ejecutarReal} onChange={set("ejecutarReal")} />
        <span>
          Ejecutar de verdad contacto, lead e InfobipExt, solo con tu contacto. Actualiza tu contacto (también el nombre, si la identidad lo validó), usa tu lead abierto de ese programa o pide el RDV a la regla de ventas y crea uno, y te envía el WhatsApp. Reiniciar o cancelar no detiene lo que ya empezó.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-700">
          ▶ Probar en el lienzo
        </button>
        <span className="text-gray-500">
          Validar (DNI + programa), DNI, nombre y RUC corren de verdad contra el padrón y Oracle, sin guardar nada.{" "}
          {f.ejecutarReal ? "Después, contacto, lead, actividad, prioridad e InfobipExt escriben de verdad; Notificar se emula." : "Lo demás (contacto, lead, Infobip) se emula."}
        </span>
        {error && <span className="font-semibold text-red-700">{error}</span>}
      </div>
    </form>
  );
}

/** De dónde sale el tiempo de cada paso: real (mediana medida) o 1.5 s si aún no está construido. */
function TiemposUsados({ tiempos }: { tiempos: TiemposReales }) {
  const medidos = PASOS_CONSTRUIDOS.filter((p) => !PASOS_INSTANTANEOS.includes(p));
  const texto = (p: PasoId) => {
    const ok = duracionPaso(p, false, tiempos);
    const inv = tiempos[`${p}:invalido`];
    if (ok.fuente !== "real") return "sin mediciones";
    return `${segundos(ok.ms)}${inv ? ` · inválido ${segundos(inv.ms)}` : ""} (n=${(tiempos[p]?.n ?? 0) + (inv?.n ?? 0)})`;
  };
  return (
    <details className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs">
      <summary className="cursor-pointer font-semibold text-gray-700">
        Tiempos: construidos = tiempo real medido · no construidos = {segundos(NO_CONSTRUIDO_MS)}
      </summary>
      <ul className="mt-1 grid gap-x-4 sm:grid-cols-2">
        {medidos.map((p) => (
          <li key={p} className="flex justify-between gap-2">
            <span className="text-gray-600">{etiquetaPaso(p)}</span>
            <span className={duracionPaso(p, false, tiempos).fuente === "real" ? "text-emerald-700" : "text-gray-400"}>{texto(p)}</span>
          </li>
        ))}
        <li className="text-gray-500 sm:col-span-2">Decisiones (¿correo o teléfono válido?, ¿tiene RUC?): 0 ms reales, se muestran 0.3 s. Construidos sin mediciones: {segundos(NO_CONSTRUIDO_MS)}.</li>
      </ul>
    </details>
  );
}

const ICONO: Partial<Record<string, string>> = { EN_PROCESO: "▶", ERROR: "✗", EN_ESPERA: "⏸", SIN_CONTACTO: "↩" };

/** Contadores, las solicitudes de prueba con su paso actual y lo que va pasando. */
function PanelEmulacion({ sim, elegida, onElegir }: { sim: Simulacion; elegida: number | null; onElegir: (id: number | null) => void }) {
  const n = conteo(sim);
  const espera = new Map(bloqueadas(sim).map((b) => [b.id, b.por]));
  return (
    <div className="grid gap-3 rounded-2xl border border-dashed border-gray-300 bg-gray-50 p-3 lg:grid-cols-2">
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {CONTADORES.map((c) => (
            <span key={c.estado} className={`rounded-md px-2 py-0.5 text-xs font-semibold ${c.clase}`}>
              {c.label}: {n[c.estado] ?? 0}
            </span>
          ))}
        </div>
        <ul className="max-h-60 divide-y divide-gray-200 overflow-y-auto text-xs">
          {sim.filas.map((f) => (
            <li
              key={f.id}
              onClick={() => onElegir(elegida === f.id ? null : f.id)}
              className={`flex cursor-pointer items-baseline gap-2 rounded px-1 py-1 hover:bg-white ${elegida === f.id ? "bg-violet-50 ring-1 ring-violet-300" : ""}`}
            >
              <span className="shrink-0 font-mono font-semibold text-gray-700">#{f.id}</span>
              <span className="min-w-0 flex-1 text-gray-600">
                {f.descripcion}
                {f.resultado && <span className="block text-[11px] text-violet-800">↳ real: {f.resultado}</span>}
              </span>
              <span className="shrink-0 text-right font-semibold text-gray-700">
                {f.estado === "PENDIENTE"
                  ? espera.has(f.id)
                    ? `🔒 espera a #${espera.get(f.id)}`
                    : "en cola"
                  : f.estado === "OK"
                    ? "✓ OK"
                    : `${ICONO[f.estado] ?? ""} ${etiquetaPaso(f.camino[f.i])}`}
                {f.estado === "EN_PROCESO" && (
                  <span className={`ml-1 font-normal ${COLOR_FUENTE[f.fuente]}`}>
                    {f.abierto ? `${segundos(sim.ms - f.desde)} · en curso…` : `${segundos(f.dur - Math.max(0, f.restante))} / ${segundos(f.dur)}`}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-2">
        <TiemposUsados tiempos={sim.tiempos} />
        <ul className="max-h-60 space-y-0.5 overflow-y-auto text-xs">
        {sim.log.map((l, i) => (
          <li key={sim.log.length - i} className={TONO_LOG[l.tono]}>
            <span className="mr-1.5 inline-block w-12 text-right font-mono text-gray-400">{segundos(l.ms)}</span>
            {l.texto}
          </li>
        ))}
        </ul>
      </div>
    </div>
  );
}

const ETIQUETA_FUENTE: Record<FuenteTiempo, string> = {
  real: "real",
  instantaneo: "instantáneo",
  sin_medicion: "sin medición",
  no_construido: "emulado",
  esperando: "en curso…",
};

const ESTADO_FICHA: Record<string, string> = {
  PENDIENTE: "bg-gray-100 text-gray-700",
  EN_PROCESO: "bg-sky-100 text-sky-800",
  OK: "bg-emerald-100 text-emerald-800",
  ERROR: "bg-red-100 text-red-700",
  EN_ESPERA: "bg-amber-100 text-amber-800",
  SIN_CONTACTO: "bg-rose-100 text-rose-800",
};

/**
 * Todo lo que le pasó a una solicitud de prueba: llegada, cada paso con su tiempo (real medido o
 * emulado) y, en los pasos reales, el detalle que devolvió el servicio (candidatos, %, party de Oracle…).
 */
function HistorialFicha({ fila: f, datos, onCerrar }: { fila: FilaSimulada; datos: DatoSolicitud[]; onCerrar: () => void }) {
  return (
    <div className="flex max-h-[460px] flex-col rounded-xl border border-violet-300 bg-white text-xs shadow-lg">
      <div className="flex items-start justify-between gap-2 border-b border-gray-100 px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-sm font-bold text-gray-900">#{f.id}</span>
            <span className="font-mono text-gray-500">DNI {f.dni}</span>
            <span className={`rounded px-1.5 text-[10px] font-semibold ${ESTADO_FICHA[f.estado] ?? ""}`}>{f.estado}</span>
          </div>
          <div className="text-gray-600">{f.descripcion}</div>
          {f.resultado && <div className="text-violet-800">↳ real: {f.resultado}</div>}
          <details className="mt-1" open>
            <summary className="cursor-pointer font-semibold text-gray-700">Datos de la solicitud</summary>
            <table className="mt-0.5 w-full">
              <tbody>
                {datos.map((d) => (
                  <tr key={d.llave} className="align-top">
                    <td className="whitespace-nowrap pr-2 font-mono text-[10.5px] text-gray-500">{d.llave}</td>
                    <td className="break-all font-mono text-[11px] text-gray-900">{d.valor}</td>
                    <td className={`pl-1 text-right text-[10px] ${d.uso === "real" ? "text-emerald-700" : "text-gray-400"}`}>{d.uso}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
        <button onClick={onCerrar} aria-label="Cerrar" className="shrink-0 rounded px-1.5 text-base leading-none text-gray-400 hover:bg-gray-100 hover:text-gray-700">
          ×
        </button>
      </div>
      <ol className="flex-1 space-y-1 overflow-y-auto px-3 py-2">
        {f.historial.map((h, i) => (
          <li key={i} className={TONO_LOG[h.tono]}>
            <span className="mr-1.5 inline-block w-11 text-right font-mono text-gray-400">{segundos(h.ms)}</span>
            <span className={h.paso ? "font-semibold" : ""}>{h.texto}</span>
            {h.paso && h.fuente && (
              <span className={`ml-1 ${COLOR_FUENTE[h.fuente]}`}>
                · {ETIQUETA_FUENTE[h.fuente]}
                {h.dur !== undefined && Number.isFinite(h.dur) ? ` ${segundos(h.dur)}` : ""}
                {h.resultado && h.resultado !== "OK" ? ` · ${h.resultado}` : ""}
              </span>
            )}
            {h.detalle && Object.keys(h.detalle).length > 0 && (
              <details className="ml-12 mt-0.5">
                <summary className="cursor-pointer text-[11px] text-gray-500">detalle del evento</summary>
                <pre className="mt-0.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-50 p-1.5 text-[10.5px] text-gray-700">
                  {JSON.stringify(h.detalle, null, 2)}
                </pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
