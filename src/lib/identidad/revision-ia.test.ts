import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { interpretarRespuesta, revisarConIa, type EntradaRevision } from "./revision-ia";

// Personas ficticias.
const entrada: EntradaRevision = {
  escrito: { nombre: "Pepe Lazarte", dni: "70010001", correo: "jose.lazarteq@correo.pe" },
  titular_del_dni_escrito: { dni: "70010001", nombre: "LAZARTE QUINTEROS JOSE MIGUEL" },
  candidatos_por_nombre: [{ dni: "70020001", nombre: "LAZARTE PEPE JUAN" }],
  contactos_oracle: [],
};
const respuesta = (o: object) => JSON.stringify({ indicios: ["DNI", "CORREO"], motivo: "ok", decision: "SEGURO", dni: "70010001", ...o });
const api = (contenido: string, status = 200) =>
  (async () => new Response(JSON.stringify({ choices: [{ message: { content: contenido } }], usage: { prompt_tokens: 700, completion_tokens: 100 } }), { status })) as unknown as typeof fetch;

describe("evaluación con IA", () => {
  it("acepta el DNI escrito o el de un candidato", () => {
    assert.equal(interpretarRespuesta(entrada, respuesta({})).dni, "70010001");
    assert.equal(interpretarRespuesta(entrada, respuesta({ decision: "PROBABLE", dni: "70020001" })).decision, "PROBABLE");
  });
  it("descarta un DNI inventado o vacío", () => {
    for (const dni of ["99999999", null]) {
      const r = interpretarRespuesta(entrada, respuesta({ dni }));
      assert.equal(r.decision, "NO_SE_SABE");
      assert.equal(r.dni, null);
    }
  });
  it("NO_SE_SABE nunca lleva DNI", () => {
    assert.equal(interpretarRespuesta(entrada, respuesta({ decision: "NO_SE_SABE" })).dni, null);
  });
  it("devuelve la decisión con el nombre oficial y los tokens", async () => {
    const r = (await revisarConIa(entrada, api(respuesta({})))) as { decision?: string; nombre?: string; tokens?: object };
    assert.equal(r.decision, "SEGURO");
    assert.equal(r.nombre, "LAZARTE QUINTEROS JOSE MIGUEL");
    assert.deepEqual(r.tokens, { entrada: 700, salida: 100 });
  });
  it("un error de OpenAI deja su código, no el mensaje", async () => {
    const sinSaldo = (async () => new Response(JSON.stringify({ error: { code: "credit_balance_exhausted", message: "clave sk-xxx" } }), { status: 429 })) as unknown as typeof fetch;
    assert.equal((await revisarConIa(entrada, sinSaldo)).error, "OpenAI respondió 429 (credit_balance_exhausted)");
  });
  it("nunca lanza: un fallo queda en error y sin decisión", async () => {
    const caida = (async () => { throw new Error("sin red"); }) as unknown as typeof fetch;
    for (const pedir of [caida, api("esto no es json"), api("{}"), api("", 429)]) {
      const r = await revisarConIa(entrada, pedir) as { error?: string; decision?: string };
      assert.ok(r.error);
      assert.equal(r.decision, undefined);
    }
  });
});
