import { Encabezado } from "../_components/ui";
import { leerPanelPadron } from "./actions";
import PanelPadron from "./PanelPadron";

export const dynamic = "force-dynamic";

export default async function PadronPage() {
  const inicial = await leerPanelPadron();
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <Encabezado
        titulo="Padrón de SUNAT"
        descripcion="La copia del padrón reducido del RUC con que se validan DNI y RUC. Se actualiza sola cada día a las 5:00 si SUNAT publicó uno nuevo; también puedes lanzarla aquí. Corre en el servidor por tramos: puedes cerrar la página."
      />
      <PanelPadron inicial={inicial} />
    </div>
  );
}
