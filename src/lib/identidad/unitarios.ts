/**
 * Prueba unitaria de cada nodo del lienzo Eloqua → Oracle (server-only): corre solo ese paso con lo
 * que se escriba en su pop-up y devuelve sus eventos. No toca la cola. Solo leen, salvo Validar correo
 * y Validar teléfono, que envían un correo y un WhatsApp reales a lo escrito. Si el paso necesita el
 * resultado del anterior (los ¿Alguno ≥X% en Oracle?), también lo corre y su evento va primero.
 */
import { type PasoId } from "@/lib/eloqua-oracle";
import {
  buscarContacto,
  pasoBuscarDni,
  pasoConfirmarDni,
  pasoDecidirConIa,
  pasoRevisarConIa,
  pasoDecisionContacto,
  pasoDocumentoExtranjero,
  pasoTieneRuc,
  pasoValidarDni,
  pasoValidarRuc,
  validarCorreo,
  validarEntrada,
  validarTelefono,
  type EventoPaso,
} from "./pasos";

export type CampoPrueba = "dni" | "nombre" | "ruc" | "empresa" | "correo" | "celular" | "programa" | "umbral" | "correoValido" | "telefonoValido";
export type EntradaPrueba = Partial<Record<CampoPrueba, string>>;

/** "80" o "80%" → 0.8. Vacío = usa el configurado; fuera de 1–100 es un error de la prueba. */
function umbralEscrito(texto: string | undefined, configurado: number | null): number | null {
  const t = (texto ?? "").trim().replace(",", ".").replace("%", "");
  if (!t) return configurado;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 1 || n > 100) throw new Error("El umbral debe ser un porcentaje entre 1 y 100");
  return n / 100;
}

/** Corre un solo paso. Lanza si falta un dato o el paso no tiene prueba unitaria. */
export async function probarPasoUnitario(paso: PasoId, e: EntradaPrueba, umbralConfigurado: number | null): Promise<EventoPaso[]> {
  const eventos: EventoPaso[] = [];
  const campo = (k: CampoPrueba) => (e[k] ?? "").replace(/\s+/g, " ").trim();
  const obligatorio = (k: CampoPrueba, etiqueta: string) => {
    const v = campo(k);
    if (!v) throw new Error(`Falta ${etiqueta}`);
    return v;
  };
  const lead = () => ({ dni: "", nombre: campo("nombre"), ruc: "", empresa: "", correo: campo("correo"), celular: campo("celular") });

  switch (paso) {
    case "VALIDAR":
      return (await validarEntrada({ dni: campo("dni"), CTRSalesPrograma_c: campo("programa") })).eventos;

    case "CODIGO_CRM_INACTIVO": {
      // El DNI no influye en este nodo: solo importa qué códigos llegarían aquí.
      const r = await validarEntrada({ dni: "00000000", CTRSalesPrograma_c: obligatorio("programa", "el código CRM") });
      if (!r.salida.ok && r.salida.tipo !== "INACTIVO") return r.eventos;
      const validar = r.eventos[0].detalle;
      return [
        {
          paso: "CODIGO_CRM_INACTIVO",
          resultado: "OK",
          duracion_ms: r.eventos[0].duracion_ms,
          detalle: { programas_inactivos: validar.programas_inactivos, programas_activos: validar.programas_activos },
        },
      ];
    }

    case "VALIDAR_CORREO":
      obligatorio("correo", "el correo");
      return [(await validarCorreo(lead())).evento];

    case "VALIDAR_TELEFONO":
      obligatorio("celular", "el celular");
      return [(await validarTelefono(lead())).evento];

    case "CONTACTO_VALIDO":
    case "SIN_CONTACTO_VALIDO":
      pasoDecisionContacto(eventos, e.correoValido === "true", e.telefonoValido === "true");
      return eventos;

    case "VALIDAR_DNI":
      await pasoValidarDni(eventos, obligatorio("dni", "el DNI"), campo("nombre"));
      return eventos;

    case "DNI_EXTRANJERO_ORACLE":
      pasoDocumentoExtranjero(eventos, obligatorio("dni", "el documento"));
      return eventos;

    case "BUSCAR_DNI_POR_NOMBRE":
      await pasoBuscarDni(eventos, obligatorio("nombre", "el nombre"));
      return eventos;

    case "REVISAR_CON_IA":
    case "DECIDIR_CON_IA": {
      const lead = { dni: obligatorio("dni", "el DNI"), nombre: obligatorio("nombre", "el nombre"), correo: campo("correo"), ruc: "", empresa: "" };
      const v = await pasoValidarDni(eventos, lead.dni, lead.nombre);
      const b = v.ok ? await pasoBuscarDni(eventos, lead.nombre) : v;
      if (!v.ok || !b.ok || !b.valor) return eventos;
      const r = await pasoRevisarConIa(eventos, lead, eventos[0].detalle, b.valor);
      if (paso === "DECIDIR_CON_IA" && r.ok && r.valor) await pasoDecidirConIa(eventos, r.valor);
      return eventos;
    }

    case "CONFIRMAR_DNI_ORACLE": {
      const umbral = umbralEscrito(e.umbral, umbralConfigurado);
      const b = await pasoBuscarDni(eventos, obligatorio("nombre", "el nombre"));
      if (b.ok) await pasoConfirmarDni(eventos, campo("dni"), b.valor, umbral);
      return eventos;
    }

    case "TIENE_RUC":
      pasoTieneRuc(eventos, campo("ruc"));
      return eventos;

    case "VALIDAR_RUC":
      await pasoValidarRuc(eventos, obligatorio("ruc", "el RUC"));
      return eventos;

    case "BUSCAR_CONTACTO":
      return [(await buscarContacto(obligatorio("dni", "el DNI"))).evento];

    default:
      throw new Error("Este paso todavía no tiene prueba unitaria");
  }
}
