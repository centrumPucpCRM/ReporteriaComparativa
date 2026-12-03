/**
 * Links personalizados de los formularios de Eloqua (portado del «Generador de Links» de Google Apps Script, 03/12/2026).
 * Cada fila = un programa × un asesor de su territorio. El link lleva el código del programa y el PartyId del asesor:
 * el formulario los guarda en sus campos ocultos `programa` y `vendedor`, Eloqua los manda en el webhook como
 * CTRSalesPrograma_c y CTREloquaRDV_c (TR_VENTAS) y la regla de ventas reconoce al asesor por ese PartyId
 * (`resolverLink`). Puro: sin red ni imports de servidor, se usa también en el navegador.
 */

export type TipoFormulario = "admision" | "info";

/** Base del formulario según el grado del programa (P_CTRGrado_c): GR1 = grado, GR2 = educación ejecutiva. */
export const URL_FORMULARIOS: Record<"GR1" | "GR2", Record<TipoFormulario, string>> = {
  GR1: {
    admision: "https://info.centrum.pucp.edu.pe/AD-GradoGeneral",
    info: "https://info.centrum.pucp.edu.pe/MasInfo-GradoGeneral",
  },
  GR2: {
    admision: "https://info.centrum.pucp.edu.pe/AD-EEGeneral",
    info: "https://info.centrum.pucp.edu.pe/MasInfo-EEGeneral",
  },
};

export interface FilaLink {
  jefe: string;
  cartera: string;
  tipo: string;
  programa: string;
  codigo: string;
  grado: string;
  asesor: string;
  partyId: string;
  correo: string;
}

/**
 * Correos que ven todas las filas (los mismos ADMIN_EMAILS del Apps Script). El resto ve solo las suyas (V_Email).
 * `LINKS_ADMINS` (separados por coma) los reemplaza sin tocar el código.
 */
export const ADMINS_LINKS = [
  "luis.torres@pucp.edu.pe",
  "andre.zambrano@pucp.edu.pe",
  "isidoro.santivanez@pucp.edu.pe",
  "cesar.huasupoma@pucp.edu.pe",
  "a.crespo@pucp.pe",
  "ealvaradoa@pucp.edu.pe",
  "ngonzalesn@pucp.edu.pe",
  "pchaus@pucp.edu.pe",
  "ahoces@pucp.edu.pe",
  "romero.rosalynda@pucp.edu.pe",
  "bpaulino@pucp.edu.pe",
  "a20182645@pucp.edu.pe",
  "medwards@pucp.edu.pe",
  "cgrandez@pucp.edu.pe",
  "jhuamania@pucp.edu.pe",
  "ahuamanz@pucp.edu.pe",
  "inolasco@pucp.edu.pe",
  "cpalal@pucp.edu.pe",
  "rrossi@pucp.edu.pe",
  "jpgomezm@pucp.edu.pe",
  "esanchezq@pucp.edu.pe",
  "amador.rivera@pucp.edu.pe",
  "cynthia.donayre@pucp.edu.pe",
  "gporrasv@pucp.edu.pe",
  "milagros.palpa@pucp.pe",
  "afelixs@pucp.edu.pe",
  "guillermo.telles@pucp.edu.pe",
  "ohuamana@pucp.edu.pe",
  "fnsanchez@pucp.edu.pe",
  "hillary.amaroy@pucp.edu.pe",
  "ccervantesm@pucp.edu.pe",
];

const correo = (v: unknown) => String(v ?? "").trim().toLowerCase();
const texto = (v: unknown) => String(v ?? "").trim();

export function esAdminLinks(email: string, admins: string[] = ADMINS_LINKS): boolean {
  return admins.map(correo).includes(correo(email));
}

/** Filas de DetalleTerritorios → filas del generador: solo programas Activos y con código y asesor; sin repetidos. */
export function filasLinks(excel: Record<string, unknown>[]): FilaLink[] {
  const vistas = new Set<string>();
  const out: FilaLink[] = [];
  for (const f of excel) {
    if (texto(f.P_CTREstado_c) !== "Activo") continue;
    const codigo = texto(f.P_CTRNumProducto_c);
    const partyId = texto(f.V_PartyId);
    if (!codigo || !partyId || vistas.has(`${codigo}|${partyId}`)) continue;
    vistas.add(`${codigo}|${partyId}`);
    out.push({
      jefe: texto(f.P_CTRJefeDeProducto_c),
      cartera: texto(f.P_CTRCartera_c),
      tipo: texto(f.P_CTRTipoPrograma_cMeaning),
      programa: texto(f.P_ProductGroupName),
      codigo,
      grado: texto(f.P_CTRGrado_c),
      asesor: texto(f.V_ResourceName),
      partyId,
      correo: correo(f.V_Email),
    });
  }
  return out.sort((a, b) => a.programa.localeCompare(b.programa, "es") || a.asesor.localeCompare(b.asesor, "es"));
}

/** Lo que ve cada uno: un admin, todo; los demás, solo las filas con su correo. */
export function filasVisibles(filas: FilaLink[], email: string, admins: string[] = ADMINS_LINKS): FilaLink[] {
  return esAdminLinks(email, admins) ? filas : filas.filter((f) => f.correo === correo(email));
}

/** Mismo armado que el Apps Script: `?programa=<código>&vendedor=<PartyId>&nom_prog=<nombre>`. Sin grado = GR1. */
export function armarLink(tipo: TipoFormulario, f: Pick<FilaLink, "codigo" | "partyId" | "programa" | "grado">): string {
  const base = (URL_FORMULARIOS[f.grado as "GR1" | "GR2"] ?? URL_FORMULARIOS.GR1)[tipo];
  return `${base}?programa=${encodeURIComponent(f.codigo)}${f.partyId ? `&vendedor=${encodeURIComponent(f.partyId)}` : ""}&nom_prog=${encodeURIComponent(f.programa)}`;
}
