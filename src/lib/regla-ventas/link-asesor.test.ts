import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decidirVendedora, resolverLink, type EntradaDecision, type Territorio } from "./decidir";

const vendedor = (n: string, ruleta = true): Territorio => ({
  codigo: "300000112840464",
  territorio: "T",
  programa: "Maestría de prueba",
  partyId: `3000000${n}`,
  vendedor: n,
  nombreVendedor: `Asesora ${n}`,
  email: `${n}@x.pe`,
  ruleta,
  peso: 1,
  esfuerzo: 0,
});
const territorios = [vendedor("267445", false), vendedor("66028"), vendedor("66030")];
const base: EntradaDecision = {
  codigoCrm: "300000112840464",
  programa: { cartera: "ME", jp: "PC", grado: "GR1" },
  territorios,
  carteras: [],
  prioridades: [],
  historial: [],
  tipoAccion: "TR_VENTAS",
  vacaciones: new Set(),
  controlEvento: true,
  azar: () => 0,
};

describe("regla de ventas · link personalizado de un asesor (TR Ventas)", () => {
  it("el link llega con el PartyId o el PartyNumber del asesor", () => {
    assert.equal(resolverLink(territorios, "3000000267445"), "267445");
    assert.equal(resolverLink(territorios, "267445"), "267445");
    assert.equal(resolverLink(territorios, "rebeca@x.pe"), null); // un correo no lo identifica
  });

  it("contacto sin historial: se asigna al asesor del link, aunque no esté en ruleta", () => {
    const d = decidirVendedora({ ...base, rdvLink: "267445" });
    assert.equal(d.ok, true);
    assert.equal(d.ok && d.via, "LINK");
    assert.equal(d.ok && d.rdv, "267445");
  });

  it("si el contacto ya tiene un lead con un asesor disponible, gana el historial sobre el link", () => {
    const historial = [{ leadId: "L1", creado: new Date().toISOString(), dueno: "66028", cartera: "ME", jp: "PC" }];
    const d = decidirVendedora({ ...base, rdvLink: "267445", historial });
    assert.equal(d.ok && d.via, "HISTORIAL");
    assert.equal(d.ok && d.rdv, "66028");
  });

  it("asesor del link de vacaciones: va a la ruleta", () => {
    const d = decidirVendedora({ ...base, rdvLink: "267445", vacaciones: new Set(["267445"]) });
    assert.equal(d.ok && d.via, "RULETA");
    assert.notEqual(d.ok && d.rdv, "267445");
  });
});
