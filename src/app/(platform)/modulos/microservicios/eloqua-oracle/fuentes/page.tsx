import { Encabezado } from "../_components/ui";
import { fuentesDisponibles } from "../padron/actions";
import ProbarFuentes from "./ProbarFuentes";

export const dynamic = "force-dynamic";
// eldni.com y la API pueden tardar; la descarga de SUNAT solo pide cabeceras.
export const maxDuration = 60;

export default async function FuentesPage() {
  const fuentes = await fuentesDisponibles();
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <Encabezado
        titulo="Fuentes de DNI y RUC"
        descripcion="Elige qué fuentes probar y busca un DNI o un RUC en cada una por separado, desde el servidor donde corre la plataforma (en Vercel, lo que de verdad funciona en producción). No guarda nada."
      />
      <ProbarFuentes fuentes={fuentes} />
    </div>
  );
}
