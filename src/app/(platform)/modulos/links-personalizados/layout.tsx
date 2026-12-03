import type { ReactNode } from "react";
import ModuleShell from "@/components/ModuleShell";

const icon = (d: string) => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={d} />
  </svg>
);

const ICON_LINK = icon("M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1");

/** Módulo propio (fuera de Eloqua → Oracle, pedido del usuario 03/12/2026) para que lo usen las ejecutivas de ventas. */
export default function LinksPersonalizadosLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleShell
      info={{ title: "Links personalizados", subtitle: "Formularios por asesor", icon: ICON_LINK, iconBg: "bg-violet-50 text-violet-600" }}
      sections={[{ label: "PRINCIPAL", views: [{ label: "Mis links", href: "/modulos/links-personalizados", icon: ICON_LINK }] }]}
    >
      {children}
    </ModuleShell>
  );
}
