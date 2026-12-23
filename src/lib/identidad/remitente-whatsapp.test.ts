import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { remitenteDePrograma } from "./remitente-whatsapp";

const FIJO = "51993240119";

describe("remitenteDePrograma: Validar teléfono sale del número del asesor", () => {
  it("usa el número de la cartera del primer programa", async () => {
    const r = await remitenteDePrograma(" 300000149219620 ", FIJO, async () => "LIMA_GRADO");
    assert.deepEqual(r, { numero: "51914158946", cartera: "LIMA_GRADO", codigo: "300000149219620" });
    assert.equal((await remitenteDePrograma("300000149081331::300000149049116", FIJO, async (c) => (c === "300000149081331" ? "EE_TEC_INN_AGL" : "ME"))).numero, "51993459699");
  });
  it("sin programa, sin cartera, cartera sin número u Oracle caído: el número fijo, con el motivo", async () => {
    assert.equal((await remitenteDePrograma("", FIJO, async () => "ME")).numero, FIJO);
    assert.equal((await remitenteDePrograma("@{C_AD___Sales_programa1}@", FIJO, async () => "ME")).numero, FIJO);
    assert.match((await remitenteDePrograma("300000149219620", FIJO, async () => null)).motivo ?? "", /no tiene cartera/);
    assert.match((await remitenteDePrograma("300000149219620", FIJO, async () => "NUEVA")).motivo ?? "", /NUEVA no tiene número/);
    const caido = await remitenteDePrograma("300000149219620", FIJO, async () => { throw new Error("timeout"); });
    assert.equal(caido.numero, FIJO);
    assert.match(caido.motivo ?? "", /timeout/);
  });
});
