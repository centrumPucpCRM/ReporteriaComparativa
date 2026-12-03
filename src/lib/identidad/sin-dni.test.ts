import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pasoDocumentoExtranjero, pasoValidarDni, type EventoPaso } from "./pasos";
import { porqueCliente } from "../eloqua-oracle-correccion";

describe("solicitud sin DNI (no se pierde el lead)", () => {
  it("Validar DNI no falla: marca que falta y sigue a la búsqueda por nombre", async () => {
    const eventos: EventoPaso[] = [];
    const r = await pasoValidarDni(eventos, "  ", "Andre Zambrano Cueva");
    assert.equal(r.ok, true);
    assert.equal(r.valor, null);
    assert.equal(eventos[0].paso, "VALIDAR_DNI");
    assert.equal(eventos[0].detalle.falta_dni, true);
  });

  it("sin documento no cuenta como extranjero: se busca por su nombre", () => {
    const eventos: EventoPaso[] = [];
    assert.equal(pasoDocumentoExtranjero(eventos, "").peruano, true);
    assert.equal(eventos[0].detalle.extranjero, false);
    assert.equal(eventos[0].detalle.sin_documento, true);
    // Un carné de extranjería sí sigue saltándose la regla.
    assert.equal(pasoDocumentoExtranjero([], "001234567").peruano, false);
  });

  it("el correo de corrección le pide el DNI en palabras del cliente", () => {
    assert.match(porqueCliente("DNI", { falta_dni: true }), /No registraste tu número de DNI/);
    assert.match(porqueCliente("DNI", { dni: "99999991", dni_existe: false }), /No encontramos el DNI 99999991/);
  });
});
