import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pasoDecidirConIa, type EventoPaso, type FuentesDecision } from "./pasos";
import { decidirConIa, type EntradaRevision, type RespuestaIa } from "./revision-ia";

// Personas ficticias.
const entrada: EntradaRevision = {
  escrito: { nombre: "Pepe Lazarte", dni: "70010001", correo: "jose.lazarteq@correo.pe" },
  titular_del_dni_escrito: { dni: "70010001", nombre: "LAZARTE QUINTEROS JOSE MIGUEL" },
  candidatos_por_nombre: [{ dni: "70020001", nombre: "LAZARTE PEPE JUAN" }],
  contactos_oracle: [{ dni: "70010002", nombre: "Pepe Lazarte", coincide_en: ["correo"] }],
};
const ev = (o: Partial<RespuestaIa>): RespuestaIa => ({ decision: "SEGURO", dni: "70010001", indicios: ["DNI", "CORREO"], motivo: "ok", ...o });
const medida = { modelo: "x", ms: 1, a_favor: [], en_contra: [], motivo: "segunda" };
const candidato = { documento: "70020001", nombre: "LAZARTE PEPE JUAN", similitud: 0.9, peorPalabra: 0.9 } as never;

async function correr(revision: RespuestaIa | null, f: Partial<FuentesDecision> = {}, regla: never | null = null) {
  const eventos: EventoPaso[] = [];
  let segundas = 0;
  const decidir = (async (...a: Parameters<typeof decidirConIa>) => { segundas++; return f.decidir ? f.decidir(...a) : { ...medida, decision: "NO_PASA", dni: null }; }) as typeof decidirConIa;
  const r = await pasoDecidirConIa(eventos, revision && { entrada, evaluacion: revision }, regla, { titular: async () => null, contactos: async () => [], ...f, decidir });
  return { r, valor: r.ok ? r.valor : undefined, segundas, evento: eventos[0] };
}
const pasa = (dni: string) => (async () => ({ ...medida, decision: "PASA", dni })) as unknown as typeof decidirConIa;

describe("Decisión IA: qué pasa con cada evaluación", () => {
  it("SEGURO con el DNI escrito: sigue sin segunda revisión", async () => {
    const x = await correr(ev({}));
    assert.equal(x.valor?.dni, "70010001");
    assert.equal(x.valor?.nombre, "LAZARTE QUINTEROS JOSE MIGUEL");
    assert.equal(x.segundas, 0);
  });
  it("NO_SE_SABE: se notifica, sin gastar la segunda", async () => {
    const x = await correr(ev({ decision: "NO_SE_SABE", dni: null }));
    assert.equal(x.valor, null);
    assert.equal(x.segundas, 0);
  });
  it("PROBABLE: decide la segunda", async () => {
    assert.equal((await correr(ev({ decision: "PROBABLE" }), { decidir: pasa("70010001") })).valor?.dni, "70010001");
    const no = await correr(ev({ decision: "PROBABLE" }));
    assert.equal(no.valor, null);
    assert.equal(no.segundas, 1);
  });
  it("si la segunda no responde, no pasa", async () => {
    const x = await correr(ev({ decision: "PROBABLE" }), { decidir: (async () => ({ modelo: "x", ms: 1, error: "sin red" })) as unknown as typeof decidirConIa });
    assert.equal(x.valor, null);
    assert.equal(x.evento.resultado, "OK");
  });
  it("SEGURO con un DNI que solo está en Oracle: pasa si el nombre oficial coincide", async () => {
    const x = await correr(ev({ dni: "70010002" }), { titular: async () => "LAZARTE RIOS PEPE" });
    assert.equal(x.valor?.nombre, "LAZARTE RIOS PEPE");
    assert.equal(x.segundas, 0);
  });
  it("…si el nombre oficial es de otro, lo revisa la segunda", async () => {
    const x = await correr(ev({ dni: "70010002" }), { titular: async () => "MAMANI CONDORI ELSA" });
    assert.equal(x.valor, null);
    assert.equal(x.segundas, 1);
  });
  it("sin nombre oficial nunca pasa, aunque la segunda diga que sí", async () => {
    assert.equal((await correr(ev({ dni: "70010002" }), { decidir: pasa("70010002") })).valor, null);
  });
  it("no usa el DNI de quien pidió no ser contactado", async () => {
    assert.equal((await correr(ev({ dni: "70020001" }), { contactos: async () => [{ noContactar: true }] })).valor, null);
    assert.equal((await correr(ev({ dni: "70020001" }), { contactos: async () => [{ noContactar: true }, { noContactar: false }] })).valor?.dni, "70020001");
  });
  it("sin evaluación vale la regla anterior", async () => {
    const x = await correr(null, {}, candidato as never);
    assert.equal(x.valor?.dni, "70020001");
    assert.equal(x.evento.resultado, "OMITIDO");
    assert.equal((await correr(null)).valor, null);
  });
  it("si Oracle falla es un error que se reintenta, no un rechazo", async () => {
    const x = await correr(ev({ dni: "70020001" }), { contactos: async () => { throw new Error("Oracle caído"); } });
    assert.equal(x.r.ok, false);
  });
});

describe("decidirConIa", () => {
  const api = (o: object, status = 200) => (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }] }), { status })) as unknown as typeof fetch;
  const ok = { a_favor: [], en_contra: [], motivo: "m", decision: "PASA", dni: "70010001" };
  it("lee PASA y NO_PASA", async () => {
    assert.equal((await decidirConIa(entrada, ev({}), null, api(ok)) as { dni?: string }).dni, "70010001");
    assert.equal((await decidirConIa(entrada, ev({}), null, api({ ...ok, decision: "NO_PASA" })) as { dni?: string | null }).dni, null);
  });
  it("un DNI inventado queda en NO_PASA", async () => {
    assert.equal((await decidirConIa(entrada, ev({}), null, api({ ...ok, dni: "99999999" })) as { decision?: string }).decision, "NO_PASA");
  });
  it("reintenta una vez si se cortó, y no insiste si no hay saldo", async () => {
    let n = 0;
    const corta = (async (...a: Parameters<typeof fetch>) => { if (++n === 1) throw new Error("timeout"); return api(ok)(...a); }) as unknown as typeof fetch;
    assert.equal((await decidirConIa(entrada, ev({}), null, corta) as { decision?: string }).decision, "PASA");
    let m = 0;
    const sinSaldo = (async () => { m++; return new Response("{}", { status: 429 }); }) as unknown as typeof fetch;
    assert.ok((await decidirConIa(entrada, ev({}), null, sinSaldo)).error);
    assert.equal(m, 1);
  });
  it("nunca lanza", async () => {
    for (const p of [api({}), api(ok, 500)]) assert.ok((await decidirConIa(entrada, ev({}), null, p)).error);
  });
});
