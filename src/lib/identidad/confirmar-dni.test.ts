import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dniParecido, pasoConfirmarDni, type EventoPaso } from "./pasos";

type Args = Parameters<typeof pasoConfirmarDni>;
// Personas ficticias.
const cand = (documento: string, nombre: string, similitud = 1) => ({ documento, nombre, similitud, peorPalabra: similitud }) as Args[2][number];
const enOracle = (async (dni: string) => [{ partyNumber: `P${dni}`, noContactar: false }]) as unknown as Args[4];

async function correr(escrito: string, cands: Args[2], contactos = enOracle) {
  const eventos: EventoPaso[] = [];
  const r = await pasoConfirmarDni(eventos, escrito, cands, null, contactos);
  return { dni: r.ok ? r.valor?.cand.documento : undefined, detalle: eventos[0].detalle };
}

describe("dniParecido: error de tipeo", () => {
  it("hasta 2 dígitos cambiados, vecinos invertidos o uno corrido", () => {
    for (const [a, b] of [["70010001", "70010002"], ["70010001", "70910002"], ["70012345", "70013245"], ["70008924", "70089249"], ["7001234", "07001234"]]) assert.equal(dniParecido(a, b), true, `${a} ${b}`);
  });
  it("otro DNI, relleno o vacío no", () => {
    for (const [a, b] of [["70010001", "47318900"], ["11111111", "01130899"], ["70010001", "70922002"], ["", "70010001"]]) assert.equal(dniParecido(a, b), false, `${a} ${b}`);
  });
});

describe("¿Alguno ≥80% en Oracle?: el nombre solo no basta", () => {
  it("un homónimo que está en Oracle con otro DNI no se elige: pasa a la IA", async () => {
    const x = await correr("70010001", [cand("40555666", "LAZARTE QUISPE PAUL")]);
    assert.equal(x.dni, undefined);
    assert.equal(x.detalle.ninguno_con_dni_parecido, true);
  });
  it("con el DNI casi igual se elige, aunque no sea el primero de la lista", async () => {
    const x = await correr("70010001", [cand("40555666", "LAZARTE QUISPE PAUL"), cand("70010002", "LAZARTE RIOS PAUL")]);
    assert.equal(x.dni, "70010002");
  });
  it("DNI casi igual pero nombre distinto, o fuera de Oracle: no", async () => {
    assert.equal((await correr("70010001", [cand("70010002", "OTRO NOMBRE", 0.5)])).dni, undefined);
    assert.equal((await correr("70010001", [cand("70010002", "LAZARTE RIOS PAUL")], (async () => []) as unknown as Args[4])).dni, undefined);
  });
});
