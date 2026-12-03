"use client";

import { useState, useTransition } from "react";
import { CODIGO_CRM_PRUEBA, etiquetaPaso, type PasoId } from "@/lib/eloqua-oracle";
import type { EntradaPaso, PasoContactoLead, ResultadoPaso } from "../_lib/contacto-lead";
import { probarPasoContactoLead } from "../actions";
import TablaCampos, { filasCampos } from "./TablaCampos";

type Campo = keyof EntradaPaso;

/** Tu contacto en Oracle (ANDRE CUEVA, 1099550). En CODIGO_CRM_PRUEBA tiene el lead abierto 2483652: Crear lead se detiene ahí. */
const DNI_PRUEBA = "73040421";

const CAMPOS: Record<Campo, { placeholder: string; mono?: boolean }> = {
  dni: { placeholder: "DNI", mono: true },
  nombres: { placeholder: "Nombres" },
  apellidos: { placeholder: "Apellido paterno" },
  correo: { placeholder: "Correo" },
  celular: { placeholder: "Celular", mono: true },
  codigoCrm: { placeholder: "Código CRM", mono: true },
  rdvPartyNumber: { placeholder: "RDV PartyNumber (vacío = regla de ventas)", mono: true },
  texto: { placeholder: "Texto de la actividad" },
  carteraJPKey: { placeholder: "Cartera - JP (la que devuelve la regla)" },
};

/**
 * Qué pide cada prueba y qué puede hacer: `escribe` = tiene botón Ejecutar. Sin él, ¿Existe lead? solo
 * lee y Crear contacto solo simula.
 */
const PRUEBAS: Record<PasoContactoLead, { campos: Campo[]; inicial: EntradaPaso; escribe: boolean; nota: string; aviso?: string }> = {
  UNIFICAR_CONTACTOS: {
    campos: ["dni"],
    inicial: { dni: DNI_PRUEBA },
    escribe: true,
    nota: "«Ver qué haría» solo lee Oracle: quién se queda y qué leads y actividades se le pasarían. Ejecutar solo si todos los duplicados son tuyos (tu celular o ninguno).",
    aviso: "Esto pasa los leads y actividades al contacto que se queda y ELIMINA en Oracle los contactos que queden vacíos. No se puede deshacer. ¿Continuar?",
  },
  CREAR_CONTACTO: {
    campos: ["dni", "nombres", "apellidos", "correo", "celular"],
    inicial: { dni: "" },
    escribe: false,
    nota: "Solo simula: muestra lo que se enviaría a Oracle. Si el DNI ya existe, avisa que este paso no correría.",
  },
  ACTUALIZAR_CONTACTO: {
    campos: ["dni", "correo"],
    inicial: { dni: DNI_PRUEBA, correo: "andre.zambrano@pucp.edu.pe" },
    escribe: true,
    nota: "Solo con tu contacto. Si el correo es el mismo, no escribe nada.",
    aviso: "Esto cambia tu contacto en Oracle. ¿Continuar?",
  },
  EXISTE_LEAD: {
    campos: ["dni", "codigoCrm"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA },
    escribe: false,
    nota: "Solo lee Oracle. Sirve con cualquier contacto.",
  },
  OBTENER_RDV: {
    campos: ["dni", "codigoCrm"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA },
    escribe: true,
    nota: "Solo con tu contacto. Calcula la regla de ventas con los datos reales: no escribe nada ni cuenta para la distribución.",
    aviso: "Esto calcula la regla de ventas con los datos reales, sin escribir nada. ¿Continuar?",
  },
  CREAR_LEAD: {
    campos: ["dni", "codigoCrm", "rdvPartyNumber"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA },
    escribe: true,
    nota: "Solo con tu contacto, y si no hay un lead abierto de ese programa. Sin RDV escrito, al ejecutar lo decide la regla de ventas.",
    aviso: "Esto crea un lead real en Oracle: se dispara la asignación y los correos, y el RDV lo verá en su bandeja. ¿Continuar?",
  },
  ACTUALIZAR_LEAD: {
    campos: ["dni", "codigoCrm"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA },
    escribe: true,
    nota: "Solo con tu contacto, sobre su lead abierto de ese programa. Escribe una observación de prueba y suma 1 al contador.",
    aviso: "Esto cambia el lead en Oracle. ¿Continuar?",
  },
  CREAR_ACTIVIDAD: {
    campos: ["dni", "codigoCrm", "texto"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA, texto: "Prueba desde la plataforma: actividad de vacaciones" },
    escribe: true,
    nota: "Solo con tu contacto, sobre su lead abierto de ese programa. Crea una tarea completada en el lead.",
    aviso: "Esto crea una actividad real en tu lead en Oracle, y no se borra sola. ¿Continuar?",
  },
  PRIORIDAD: {
    campos: ["dni", "codigoCrm", "carteraJPKey"],
    inicial: { dni: DNI_PRUEBA, codigoCrm: CODIGO_CRM_PRUEBA },
    escribe: true,
    nota: "Solo con tu contacto, sobre su lead abierto de ese programa. Usa como vendedor al dueño del lead.",
    aviso: "Esto agrega una fila real a la tabla de prioridad que usa la regla de ventas, y no se borra sola. ¿Continuar?",
  },
};

export function esPasoContactoLead(paso: PasoId): paso is PasoContactoLead {
  return paso in PRUEBAS;
}

const input =
  "w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100";

/** Prueba unitaria de un paso de contacto o lead, con su código real. */
export default function PruebaContactoLead({ paso }: { paso: PasoContactoLead }) {
  const prueba = PRUEBAS[paso];
  const [f, setF] = useState<EntradaPaso>(prueba.inicial);
  const [pendiente, startTransition] = useTransition();
  const [r, setR] = useState<ResultadoPaso | null>(null);
  const [error, setError] = useState<string | null>(null);

  const correr = (ejecutar: boolean) => {
    if (ejecutar && !window.confirm(prueba.aviso ?? "¿Continuar?")) return;
    startTransition(async () => {
      setError(null);
      const res = await probarPasoContactoLead(paso, f, ejecutar);
      if (res.ok) setR(res.r);
      else {
        setR(null);
        setError(res.error);
      }
    });
  };

  return (
    <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/50 p-3">
      <div className="text-xs font-semibold text-violet-900">Probar {etiquetaPaso(paso)}</div>
      {prueba.campos.map((c) => (
        <input
          key={c}
          value={f[c] ?? ""}
          onChange={(e) => setF((x) => ({ ...x, [c]: e.target.value }))}
          placeholder={CAMPOS[c].placeholder}
          className={`${input} ${CAMPOS[c].mono ? "font-mono" : ""}`}
        />
      ))}
      <p className="text-[10px] leading-snug text-violet-800">{prueba.nota}</p>
      <div className={prueba.escribe ? "grid grid-cols-2 gap-2" : ""}>
        <button
          type="button"
          disabled={pendiente}
          onClick={() => correr(false)}
          className="w-full rounded-md border border-violet-300 bg-white px-2 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-50 disabled:opacity-60"
        >
          {pendiente ? "Consultando…" : paso === "EXISTE_LEAD" ? "▶ Probar" : "Ver qué haría"}
        </button>
        {prueba.escribe && (
          <button
            type="button"
            disabled={pendiente}
            onClick={() => correr(true)}
            className="rounded-md bg-violet-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
          >
            ▶ Ejecutar
          </button>
        )}
      </div>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {r && (
        <div className="space-y-1.5 border-t border-violet-100 pt-2">
          <p className={`text-xs font-bold ${r.detenido || r.evento?.resultado === "ERROR" ? "text-red-700" : "text-emerald-700"}`}>
            {r.detenido ?? (r.ejecutado ? (paso === "OBTENER_RDV" ? "Listo: la regla calculó la asesora, no se escribió nada" : paso === "PRIORIDAD" ? "Listo: se agregó a la tabla de prioridad" : "Listo: se escribió en Oracle") : paso === "EXISTE_LEAD" ? "Consulta hecha: no se escribió nada" : "Simulación: no se escribió nada")}
          </p>
          {r.leadNumber && <p className="text-[11px] text-gray-600">LeadNumber {r.leadNumber}: se puede usar en «Probar InfobipExt».</p>}
          {r.evento && (
            <>
              <TablaCampos filas={filasCampos(r.evento.detalle)} observaciones={typeof r.evento.detalle.observaciones === "string" ? r.evento.detalle.observaciones : undefined} />
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-white p-1 font-mono text-[10px] text-gray-600">{JSON.stringify(r.evento.detalle, null, 1)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
