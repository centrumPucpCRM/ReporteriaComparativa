import type { ReactNode } from "react";
import ModuleShell from "@/components/ModuleShell";

const icon = (d: string) => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={d} />
  </svg>
);

const ICON_ACCESOS = icon("M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z");

/** Solo admins (lo controla el middleware): quién entra con Google, con qué rol y qué módulos ve cada rol. */
export default function AccesosLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleShell
      info={{ title: "Accesos", subtitle: "Usuarios y roles", icon: ICON_ACCESOS, iconBg: "bg-slate-100 text-slate-700" }}
      sections={[{ label: "PRINCIPAL", views: [{ label: "Usuarios y roles", href: "/modulos/accesos", icon: ICON_ACCESOS }] }]}
    >
      {children}
    </ModuleShell>
  );
}
