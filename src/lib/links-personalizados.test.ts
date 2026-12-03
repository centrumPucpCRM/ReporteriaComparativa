import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { armarLink, esAdminLinks, filasLinks, filasVisibles } from "./links-personalizados";
import { resolverLink, type Territorio } from "./regla-ventas/decidir";

const fila = (o: Record<string, unknown> = {}) => ({
  P_CTRJefeDeProducto_c: "LA",
  P_CTRCartera_c: "ME",
  P_CTRTipoPrograma_cMeaning: "MAESTRIA",
  P_ProductGroupName: "Maestría en Finanzas & Riesgo",
  P_CTRNumProducto_c: "300000112828994",
  P_CTRGrado_c: "GR1",
  P_CTREstado_c: "Activo",
  V_ResourceName: "Rebeca Hidalgo",
  V_PartyId: "300000026979342",
  V_ResourceNumber: "267445",
  V_Email: "RHidalgo@pucp.edu.pe",
  ...o,
});

describe("links personalizados", () => {
  it("arma el link igual que el Apps Script (GR1 → formularios de Grado)", () => {
    const [f] = filasLinks([fila()]);
    assert.equal(
      armarLink("admision", f),
      "https://info.centrum.pucp.edu.pe/AD-GradoGeneral?programa=300000112828994&vendedor=300000026979342&nom_prog=Maestr%C3%ADa%20en%20Finanzas%20%26%20Riesgo",
    );
    assert.match(armarLink("info", f), /^https:\/\/info\.centrum\.pucp\.edu\.pe\/MasInfo-GradoGeneral\?/);
  });

  it("GR2 usa los formularios de Educación Ejecutiva; sin grado, los de Grado", () => {
    const [ee] = filasLinks([fila({ P_CTRGrado_c: "GR2" })]);
    assert.match(armarLink("admision", ee), /AD-EEGeneral\?/);
    assert.match(armarLink("info", ee), /MasInfo-EEGeneral\?/);
    const [sin] = filasLinks([fila({ P_CTRGrado_c: "" })]);
    assert.match(armarLink("info", sin), /MasInfo-GradoGeneral\?/);
  });

  it("solo programas Activos, sin filas repetidas ni sin código o asesor", () => {
    const filas = filasLinks([fila(), fila(), fila({ P_CTREstado_c: "Planificado", P_CTRNumProducto_c: "1" }), fila({ V_PartyId: "" }), fila({ P_CTRNumProducto_c: "" })]);
    assert.equal(filas.length, 1);
  });

  it("cada asesor ve solo lo suyo (sin importar mayúsculas); un admin ve todo", () => {
    const filas = filasLinks([fila(), fila({ V_PartyId: "2", V_Email: "otra@pucp.edu.pe" })]);
    assert.equal(filasVisibles(filas, "rhidalgo@pucp.edu.pe", []).length, 1);
    assert.equal(filasVisibles(filas, "nadie@pucp.edu.pe", []).length, 0);
    assert.equal(filasVisibles(filas, "Andre.Zambrano@pucp.edu.pe").length, 2);
    assert.equal(esAdminLinks("andre.zambrano@pucp.edu.pe"), true);
  });

  it("el vendedor del link es el PartyId que la regla de ventas reconoce como asesor del link", () => {
    const [f] = filasLinks([fila()]);
    const vendedor = new URL(armarLink("info", f)).searchParams.get("vendedor");
    const territorio: Territorio = { codigo: f.codigo, territorio: "T", programa: f.programa, partyId: f.partyId, vendedor: "267445", nombreVendedor: f.asesor, email: f.correo, ruleta: false, peso: 1, esfuerzo: 0 };
    assert.equal(resolverLink([territorio], vendedor), "267445");
  });
});
