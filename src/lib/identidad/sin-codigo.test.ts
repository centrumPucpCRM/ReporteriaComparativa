import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validarEntrada } from "./pasos";

describe("solicitud sin código CRM (va al desatorador, no a ERROR)", () => {
  it("Validar la deja en «Código CRM inactivo» esperando el código correcto", async () => {
    // Sin código no se consulta el catálogo de Oracle: la prueba no usa red.
    for (const programa of [undefined, "", "  ", " :: "]) {
      const { eventos, salida } = await validarEntrada({ dni: "73040421", FirstName: "Andre", ...(programa === undefined ? {} : { CTRSalesPrograma_c: programa }) });
      assert.equal(salida.ok, false);
      assert.equal(!salida.ok && salida.tipo, "INACTIVO");
      assert.deepEqual(eventos.map((e) => [e.paso, e.resultado]), [["VALIDAR", "OK"], ["CODIGO_CRM_INACTIVO", "OK"]]);
      assert.match(String(eventos[1].detalle.motivo), /no trae código CRM/);
    }
  });
});
