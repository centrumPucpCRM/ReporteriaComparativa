import type { ReactNode } from "react";
import ModuleShell from "@/components/ModuleShell";
import { leerAmbiente } from "./_lib/repo";
import { AmbienteSelector } from "./_components/controles";

const BASE = "/modulos/microservicios/eloqua-oracle";

const icon = (d: string) => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={d} />
  </svg>
);

const ICON_MODULO = icon("M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4");
const ICON_OK = icon("M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z");
const ICON_RESUMEN = icon("M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z");

const ICON_CONTRATO =icon("M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z");

const AVISO_AMBIENTE = {
  prod: null,
  test: "Ambiente de pruebas: la cola es aparte, pero Oracle es uno solo. Lo que se cree aquí es real.",
  demo: "Datos de ejemplo para recorrer el módulo. No son reales y las acciones no guardan nada.",
} as const;

export default async function EloquaOracleLayout({ children }: { children: ReactNode }) {
  const ambiente = await leerAmbiente();
  const aviso = AVISO_AMBIENTE[ambiente];
  return (
    <ModuleShell
      info={{
        title: "Eloqua → Oracle",
        subtitle: "Cola de leads de Eloqua",
        icon: ICON_MODULO,
        iconBg: "bg-violet-50 text-violet-600",
      }}
      back={{ href: "/modulos/microservicios", label: "Microservicios" }}
      sections={[
        {
          // Solo estas tres (pedido del usuario, 03/12/2026): lo demás se gestiona desde el dashboard. Las otras vistas
          // siguen existiendo por URL. No agregar vistas nuevas al menú. «Links personalizados» es un módulo aparte.
          label: "PRINCIPAL",
          views: [
            { label: "Resumen", href: BASE, icon: ICON_RESUMEN },
            { label: "Procesados", href: `${BASE}/procesados`, icon: ICON_OK },
            { label: "Contrato Eloqua", href: `${BASE}/contrato`, icon: ICON_CONTRATO },
          ],
        },
      ]}
    >
      <div className="border-b border-gray-200 bg-white px-4 py-2">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <span className={`text-xs ${ambiente === "prod" ? "text-gray-400" : "font-semibold text-amber-700"}`}>
            {aviso ?? "Producción"}
          </span>
          <AmbienteSelector actual={ambiente} />
        </div>
      </div>
      {children}
    </ModuleShell>
  );
}
