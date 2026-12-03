import { Encabezado } from "../_components/ui";
import ProbarFuentes from "./ProbarFuentes";

export const dynamic = "force-dynamic";
// eldni.com y la API pueden tardar; la descarga de SUNAT solo pide cabeceras.
export const maxDuration = 60;

export default function FuentesPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <Encabezado
        titulo="Fuentes de DNI y RUC"
        descripcion="Busca un DNI o un RUC en cada fuente por separado, desde el servidor donde corre la plataforma (en Vercel, lo que de verdad funciona en producción). No guarda nada."
      />
      <ProbarFuentes />
    </div>
  );
}
