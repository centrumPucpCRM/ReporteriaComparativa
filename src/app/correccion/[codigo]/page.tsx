import type { Metadata } from "next";
import { verCorreccion } from "@/app/(platform)/modulos/microservicios/eloqua-oracle/_lib/correccion";
import FormularioCorreccion from "./FormularioCorreccion";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Corrige tus datos · CENTRUM PUCP", robots: { index: false, follow: false } };

/** Página pública del enlace que recibe el cliente: pide solo lo que no se pudo validar y le dice por qué. */
export default async function CorreccionPage({ params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params;
  const vista = await verCorreccion(codigo).catch(() => ({ estado: "ERROR" as const }));

  return (
    <main className="flex min-h-screen items-start justify-center bg-violet-50 px-4 py-10 sm:items-center">
      <div className="w-full max-w-md rounded-2xl border border-violet-100 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-bold uppercase tracking-wide text-violet-700">CENTRUM PUCP</p>
        {vista.estado === "ABIERTA" ? (
          <>
            <h1 className="mt-1 text-xl font-bold text-gray-900">{vista.nombre ? `${vista.nombre.split(" ")[0]}, revisa tus datos` : "Revisa tus datos"}</h1>
            <p className="mt-2 text-sm text-gray-600">
              Para continuar con tu solicitud necesitamos validar {vista.motivo === "DNI" ? "tu DNI y tu nombre" : "el RUC de tu empresa"}.
            </p>
            <FormularioCorreccion codigo={codigo} porque={vista.porque} campos={vista.campos} quedan={vista.quedan} />
          </>
        ) : (
          <>
            <h1 className="mt-1 text-xl font-bold text-gray-900">{vista.estado === "CERRADA" ? "Todo en orden" : "Enlace no válido"}</h1>
            <p className="mt-2 text-sm text-gray-600">
              {vista.estado === "CERRADA"
                ? vista.mensaje
                : vista.estado === "ERROR"
                  ? "No pudimos abrir tu solicitud en este momento. Inténtalo de nuevo en unos minutos."
                  : "Este enlace no existe o está incompleto. Revisa que lo hayas copiado completo desde el correo."}
            </p>
          </>
        )}
      </div>
    </main>
  );
}
