import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ETAPAS, PASOS, etapaDe } from "./eloqua-oracle";

describe("ETAPAS: la vista principal del lienzo", () => {
  it("son 5", () => assert.equal(ETAPAS.length, 5));
  it("cubren todos los pasos, sin repetir ninguno", () => {
    const enEtapas = ETAPAS.flatMap((e) => e.pasos);
    assert.equal(new Set(enEtapas).size, enEtapas.length, "hay un paso repetido");
    assert.deepEqual([...enEtapas].sort(), PASOS.map((p) => p.id).sort());
  });
  it("etapaDe ubica cada paso en la suya", () => {
    assert.equal(etapaDe("VALIDAR_TELEFONO"), "ENTRADA");
    assert.equal(etapaDe("NOTIFICAR_RUC"), "IDENTIDAD");
    assert.equal(etapaDe("UNIFICAR_CONTACTOS"), "CONTACTO");
    assert.equal(etapaDe("REGLA_RULETA"), "LEAD");
    assert.equal(etapaDe("FINALIZAR"), "INFOBIP_CIERRE");
  });
});
