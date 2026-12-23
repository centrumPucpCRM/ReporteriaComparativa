import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { camposLeadDePayload, leadQueSeActualiza } from "./eloqua-oracle-lead";
import type { LeadResumen } from "./oracle-crm";

const lead = (leadNumber: string, estado: string): LeadResumen => ({ leadId: `L${leadNumber}`, leadNumber, estado, ownerId: "1", ownerPartyNumber: "1", conteoEloqua: 0, creado: "" });

describe("leadQueSeActualiza: Oracle no deja crear otro lead del programa", () => {
  it("prefiere el vigente, luego el dado de baja y al final el convertido (más recientes primero)", () => {
    assert.equal(leadQueSeActualiza([lead("3", "CONVERTED"), lead("2", "RETIRED"), lead("1", "QUALIFIED")])?.leadNumber, "1");
    assert.equal(leadQueSeActualiza([lead("3", "CONVERTED"), lead("2", "RETIRED"), lead("1", "RETIRED")])?.leadNumber, "2");
    assert.equal(leadQueSeActualiza([]), undefined);
  });
  it("un lead CONVERTED solo (#143, #154) se actualiza en vez de intentar crear otro", () => {
    assert.equal(leadQueSeActualiza([lead("2502979", "CONVERTED")])?.leadNumber, "2502979");
    assert.equal(leadQueSeActualiza([lead("9", "CONVERTED"), lead("8", "CONVERTED")])?.leadNumber, "9");
  });
});

describe("camposLeadDePayload: formulario del lead", () => {
  it("sin tipo y con Detalle ADMISIÓN, el lead es ADMISION (al crear y al actualizar)", () => {
    const p = { CTREloquaTipoDeFormulario_c: "", EloquaDetalle_c: "ADMISIÓN" };
    assert.equal(camposLeadDePayload(p, true).CTREloquaOPFormulario_c, "ADMISION");
    assert.equal(camposLeadDePayload(p, false).CTREloquaOPFormulario_c, "ADMISION");
  });
  it("sin tipo y sin Detalle de admisión: MASINFO al crear y no se toca al actualizar", () => {
    const p = { EloquaDetalle_c: "MÁS INFORMACIÓN" };
    assert.equal(camposLeadDePayload(p, true).CTREloquaOPFormulario_c, "MASINFO");
    assert.equal(camposLeadDePayload(p, false).CTREloquaOPFormulario_c, undefined);
    assert.equal(camposLeadDePayload({ CTREloquaTipoDeFormulario_c: "admision" }, false).CTREloquaOPFormulario_c, "ADMISION");
  });
});

describe("camposLeadDePayload: lo que Eloqua no reemplazó no llega a Oracle", () => {
  it("un «@{C_Campo1}@» cuenta como vacío (nombre de campo mal escrito en el webhook)", () => {
    const c = camposLeadDePayload({ EloquaUTMCampaignName_c: "@{C_UTM_Campaign_Nam1}@", EloquaUTMCampaignSource_c: "AGENCIA FAN", EloquaFuente_c: "FACEBOOK" }, false);
    assert.equal(c.CTRUTMCampaignName_c, undefined);
    assert.equal(c.CTRUTMCampaignSource_c, "AGENCIA FAN");
    assert.equal(c.CTRFuente_c, "FACEBOOK");
  });
});
