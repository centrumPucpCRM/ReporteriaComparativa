import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validarTelefono } from "./pasos";

const lead = (celular: string) => ({ dni: "73040421", nombre: "Andre Zambrano Cueva", ruc: "", empresa: "", correo: "", celular });

describe("Validar teléfono en Test con un celular ficticio", () => {
  it("no le escribe a nadie y lo da por inválido", async () => {
    const r = await validarTelefono(lead("51999888777"), "51925934629");
    assert.equal(r.valido, false);
    assert.equal(r.messageId, null);
    assert.equal(r.evento.detalle.ficticio, true);
    assert.match(String(r.evento.detalle.motivo), /ficticio/);
  });
  it("también sin el 51 (se compara por los últimos 9 dígitos)", async () => {
    assert.equal((await validarTelefono(lead("999888777"), "51925934629")).evento.detalle.ficticio, true);
  });
});
