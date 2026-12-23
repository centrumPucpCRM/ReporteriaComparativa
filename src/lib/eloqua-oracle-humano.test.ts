import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detalleLegible, fuenteLegible } from "./eloqua-oracle-humano";

describe("Fuente y Detalle legibles", () => {
  it("fuente: mayúscula inicial, sin guiones bajos; tildes y marcas por tabla", () => {
    assert.equal(fuenteLegible("FACEBOOK"), "Facebook");
    assert.equal(fuenteLegible("EMAIL_DIRECTO"), "Email directo");
    assert.equal(fuenteLegible("PAGINA_WEB"), "Página web");
    assert.equal(fuenteLegible("LINKEDIN"), "LinkedIn");
    assert.equal(fuenteLegible(""), "");
  });
  it("detalle: LEAD ADS y LINK ADS = Pauta digital; el resto tal cual", () => {
    assert.equal(detalleLegible("FB LEAD ADS"), "Pauta digital");
    assert.equal(detalleLegible("FB LINK ADS"), "Pauta digital");
    assert.equal(detalleLegible("GO LINK ADS"), "Pauta digital");
    assert.equal(detalleLegible("EL COMERCIO"), "EL COMERCIO");
  });
});
