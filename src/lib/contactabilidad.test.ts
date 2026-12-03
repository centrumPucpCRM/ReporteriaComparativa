import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PUNTAJE_MAXIMO, PUNTAJE_MINIMO, calcularContactabilidad, nivelDe, type LeadContactabilidad, type OportunidadContactabilidad } from "./contactabilidad";

const lead = (c: Partial<LeadContactabilidad> = {}): LeadContactabilidad => ({ numero: "1", estado: "UNQUALIFIED", rank: "COOL", motivoBaja: "", grado: "GR1", ...c });
const opty = (c: Partial<OportunidadContactabilidad> = {}): OportunidadContactabilidad => ({ numero: "1", estado: "OPEN", etapa: "1 - Interés", motivo: "", grado: "GR1", ...c });
const vez = (n: number, f: () => LeadContactabilidad) => Array.from({ length: n }, f);

describe("puntaje de contactabilidad", () => {
  it("sin historial: teléfono 65 + correo 35 = 100 (media)", () => {
    const c = calcularContactabilidad({ telefonoValido: true, correoValido: true, leads: [], oportunidades: [] });
    assert.equal(c.puntaje, 100);
    assert.equal(c.nivel, "MEDIA");
  });

  it("teléfono y correo cuentan una sola vez y solo si son válidos", () => {
    assert.equal(calcularContactabilidad({ telefonoValido: false, correoValido: true, leads: [], oportunidades: [] }).puntaje, 35);
    assert.equal(calcularContactabilidad({ telefonoValido: null, correoValido: null, leads: [], oportunidades: [] }).puntaje, 0);
  });

  it("leads: convertidos +10 c/u, baja próxima convocatoria +10 una vez, otras bajas −5 c/u, no grado +5 c/u", () => {
    const leads = [
      lead({ estado: "CONVERTED" }),
      lead({ estado: "CONVERTED" }),
      lead({ estado: "RETIRED", motivoBaja: "PROX_CONVOCATORIA" }),
      lead({ estado: "RETIRED", motivoBaja: "PROX_CONVOCATORIA" }),
      lead({ estado: "RETIRED", motivoBaja: "NO_CONTACTABLE" }),
      lead({ estado: "RETIRED", motivoBaja: "NO_INTERESADO", grado: "GR2", rank: "WARM" }),
      // COOL no cuenta como no grado
      lead({ estado: "RETIRED", motivoBaja: "PROX_CONVOCATORIA", grado: "GR2", rank: "COOL" }),
    ];
    const c = calcularContactabilidad({ telefonoValido: false, correoValido: false, leads, oportunidades: [] });
    // 20 + 10 − 10 + 5
    assert.equal(c.puntaje, 25);
    assert.deepEqual(
      c.desglose.map((d) => [d.concepto, d.veces, d.puntos]),
      [
        ["Leads convertidos a oportunidad", 2, 20],
        ["Dado de baja por próxima convocatoria", 3, 10],
        ["Dado de baja por otro motivo", 2, -10],
        ["Leads no grado WARM o HOT", 1, 5],
      ],
    );
  });

  it("calificados: HOT +5 c/u, WARM −5 c/u, COOL no cuenta; sin calificar no cuenta", () => {
    const leads = [lead({ estado: "QUALIFIED", rank: "HOT" }), lead({ estado: "QUALIFIED", rank: "WARM" }), lead({ estado: "QUALIFIED", rank: "COOL" }), lead({ estado: "UNQUALIFIED", rank: "HOT" })];
    assert.equal(calcularContactabilidad({ telefonoValido: false, correoValido: false, leads, oportunidades: [] }).puntaje, 0);
  });

  it("oportunidades de grado: ganada −5, perdida por próxima convocatoria +5, otra −5 (una vez cada una); no grado +5 c/u", () => {
    const oportunidades = [
      opty({ estado: "WON" }),
      opty({ estado: "WON" }),
      opty({ estado: "LOST", motivo: "CTR_TRASLADO_PROG_CC" }),
      opty({ estado: "LOST", motivo: "CTR_TEMA_PERSONAL" }),
      opty({ estado: "OPEN" }),
      opty({ grado: "GR2" }),
      opty({ grado: "GR2", estado: "WON" }),
    ];
    // −5 + 5 − 5 + 10
    assert.equal(calcularContactabilidad({ telefonoValido: false, correoValido: false, leads: [], oportunidades }).puntaje, 5);
  });

  it("solo mira los últimos 10 leads y las últimas 10 oportunidades", () => {
    const c = calcularContactabilidad({ telefonoValido: false, correoValido: false, leads: vez(15, () => lead({ estado: "CONVERTED" })), oportunidades: [] });
    assert.equal(c.puntaje, 100);
    assert.equal(c.tabla.totalLeads, 10);
  });

  it("máximo alcanzable 300 y mínimo −60", () => {
    const maximo = calcularContactabilidad({
      telefonoValido: true,
      correoValido: true,
      leads: [...vez(9, () => lead({ estado: "CONVERTED", grado: "GR2", rank: "HOT" })), lead({ estado: "RETIRED", motivoBaja: "PROX_CONVOCATORIA", grado: "GR2", rank: "HOT" })],
      oportunidades: [opty({ estado: "LOST", motivo: "CTR_TRASLADO_PROG_CC" }), ...Array.from({ length: 9 }, () => opty({ grado: "GR2" }))],
    });
    // Con los 10 leads además calificados y HOT no se puede: un lead tiene un solo estado. Este es el máximo alcanzable.
    assert.equal(maximo.puntaje, PUNTAJE_MAXIMO);
    const minimo = calcularContactabilidad({
      telefonoValido: false,
      correoValido: false,
      leads: vez(10, () => lead({ estado: "RETIRED", motivoBaja: "NO_CONTACTABLE" })),
      oportunidades: [opty({ estado: "WON" }), opty({ estado: "OPEN" })],
    });
    assert.equal(minimo.puntaje, PUNTAJE_MINIMO);
  });

  it("niveles (22/11/2026): alta desde 120, media desde 30, baja debajo", () => {
    assert.equal(nivelDe(120), "ALTA");
    assert.equal(nivelDe(119), "MEDIA");
    assert.equal(nivelDe(30), "MEDIA");
    assert.equal(nivelDe(29), "BAJA");
    assert.equal(nivelDe(-20), "BAJA");
  });

  it("la tabla cuenta por etapa, en orden, con totales", () => {
    const c = calcularContactabilidad({
      telefonoValido: true,
      correoValido: true,
      leads: [lead({ estado: "RETIRED", motivoBaja: "NO_CONTACTABLE" }), lead({ estado: "CONVERTED" }), lead({ estado: "RETIRED", motivoBaja: "X" }), lead({ estado: "UNQUALIFIED" })],
      oportunidades: [opty({ etapa: "1 - Interés" }), opty({ etapa: "4 - Cerrada/Ganada", estado: "WON" }), opty({ etapa: "1 - Interés" })],
    });
    assert.deepEqual(c.tabla.leads, [
      { etapa: "Sin calificar", cantidad: 1 },
      { etapa: "Convertido a oportunidad", cantidad: 1 },
      { etapa: "Dado de baja", cantidad: 2 },
    ]);
    assert.deepEqual(c.tabla.oportunidades, [
      { etapa: "1 - Interés", cantidad: 2 },
      { etapa: "4 - Cerrada/Ganada", cantidad: 1 },
    ]);
    assert.equal(c.tabla.totalLeads, 4);
    assert.equal(c.tabla.totalOportunidades, 3);
  });
});
