import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PREFIJO_RUC_VALIDADO, pasoValidarRuc, type EventoPaso } from "./pasos";

describe("VALIDAR_RUC: solo si existe", () => {
  it("el prefijo que se valida es el 20 (empresas peruanas)", () => assert.equal(PREFIJO_RUC_VALIDADO, "20"));

  it("un RUC que no empieza con 20 sigue igual, sin validar ni tocar la cuenta", async () => {
    for (const ruc of ["10456789012", "15123456789", "123456789", "99999999999"]) {
      const eventos: EventoPaso[] = [];
      const r = await pasoValidarRuc(eventos, ruc);
      assert.ok(r.ok);
      assert.deepEqual(r.ok && r.valor, { tipo: "OMITIDO", ruc });
      assert.equal(eventos[0].resultado, "OK");
      assert.equal(eventos[0].detalle.valido, true);
      assert.equal(eventos[0].detalle.validado, false);
    }
  });

  it("un 20… con dígito verificador malo no existe y no consulta el padrón", async () => {
    const eventos: EventoPaso[] = [];
    const r = await pasoValidarRuc(eventos, "20155945861"); // el de la PUCP es …860
    assert.ok(r.ok);
    assert.equal(r.ok && r.valor, null);
    assert.equal(eventos[0].detalle.valido, false);
    assert.equal(eventos[0].detalle.ruc_existe, false);
  });

  it("acepta espacios y guiones al decidir el prefijo", async () => {
    const r = await pasoValidarRuc([], " 10-4567 8901 2");
    assert.ok(r.ok && r.valor?.tipo === "OMITIDO");
  });
});
