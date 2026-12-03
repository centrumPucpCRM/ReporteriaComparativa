import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, gunzipSync } from "node:zlib";
import { comprimir, inicioDeflate, leerTramo, TRAMOS, type Catalogo } from "./padron-tramos";
import { porcentaje, type SincronizacionPadron } from "./padron-sync";

/** Un zip de una sola entrada deflate, como el de SUNAT. */
function zipDe(texto: string): Buffer {
  const datos = deflateRawSync(Buffer.from(texto, "latin1"));
  const nombre = Buffer.from("padron_reducido_ruc.txt");
  const cab = Buffer.alloc(30);
  cab.writeUInt32LE(0x04034b50, 0);
  cab.writeUInt16LE(8, 8);
  cab.writeUInt16LE(nombre.length, 26);
  cab.writeUInt16LE(0, 28);
  return Buffer.concat([cab, nombre, datos]);
}

const PADRON = [
  "RUC|NOMBRE O RAZÓN SOCIAL|ESTADO DEL CONTRIBUYENTE|CONDICIÓN DE DOMICILIO",
  "10730404214|ZAMBRANO CUEVA ANDRE|ACTIVO|HABIDO",
  "10458796321|RAMIREZ SOTO LUCIA|BAJA DE OFICIO|NO HALLADO",
  "20141878477|MINERA ANDINA S.A.C.|ACTIVO|HABIDO",
  "20512345678|PERU MINING SOCIEDAD ANONIMA|SUSPENSION TEMPORAL|HABIDO",
  "10123456789|PIñA QUISPE JUAN|ACTIVO|-",
  "ROTO|SIN RUC|ACTIVO|HABIDO",
].join("\r\n");

async function* trozos(b: Buffer, tam = 7) {
  for (let i = 0; i < b.length; i += tam) yield b.subarray(i, i + tam);
}

describe("padrón por tramos", () => {
  it("lee la cabecera del zip y rechaza otro formato", () => {
    assert.equal(inicioDeflate(zipDe("x")), 30 + "padron_reducido_ruc.txt".length);
    assert.throws(() => inicioDeflate(Buffer.alloc(40)), /no es un \.zip válido/);
  });

  it("los 16 tramos juntos dan exactamente lo mismo que leerlo de una vez, con el mismo catálogo", async () => {
    const zip = zipDe(PADRON);
    const catTodo: Catalogo = { estados: ["ACTIVO"], condiciones: [] };
    const todo = await leerTramo(trozos(zip), 0, catTodo, undefined, 1);

    const cat: Catalogo = { estados: ["ACTIVO"], condiciones: [] };
    const juntos = new Map<string, string[]>();
    const suma = { dni: 0, ruc: 0, nombres: 0, empresas: 0 };
    for (let t = 0; t < TRAMOS; t++) {
      const r = await leerTramo(trozos(zip, 5), t, cat);
      for (const [k, v] of r.archivos) {
        assert.ok(!juntos.has(k), `el archivo ${k} cayó en dos tramos`);
        juntos.set(k, v);
      }
      for (const k of Object.keys(suma) as (keyof typeof suma)[]) suma[k] += r.conteos[k];
      assert.equal(r.conteos.lineas, 7);
      assert.equal(r.conteos.malFormadas, 0); // «ROTO|…» no tiene el «|» en la posición 11: se salta, como en el script
    }
    assert.deepEqual([...juntos.keys()].sort(), [...todo.archivos.keys()].sort());
    assert.deepEqual(suma, { dni: todo.conteos.dni, ruc: todo.conteos.ruc, nombres: todo.conteos.nombres, empresas: todo.conteos.empresas });
    assert.equal(todo.conteos.dni, 3);
    assert.equal(todo.conteos.ruc, 2);
    // El catálogo solo crece al final: ACTIVO conserva su índice 0.
    assert.equal(cat.estados[0], "ACTIVO");
    assert.deepEqual([...cat.estados].sort(), [...catTodo.estados].sort());
    const linea = juntos.get("dni/421")!.find((l) => l.startsWith("73040421|"))!;
    const [, nombre, iE, iC] = linea.split("|");
    assert.equal(nombre, "ZAMBRANO CUEVA ANDRE");
    assert.equal(cat.estados[Number(iE)], "ACTIVO");
    assert.equal(cat.condiciones[Number(iC)], "HABIDO");
    // «-» es vacío (índice -1) y la ñ minúscula de SUNAT se pasa a mayúscula.
    assert.ok(juntos.get("dni/678")!.some((l) => l === "12345678|PIÑA QUISPE JUAN|0|-1"));
  });

  it("comprime ordenado y sin repetidos", () => {
    assert.equal(gunzipSync(comprimir(["b", "a", "b"])).toString(), "a\nb\n");
  });

  it("porcentaje de la barra", () => {
    const base = { estado: "EN_CURSO", totalTramos: 16, tramosHechos: [0, 1, 2, 3], actual: { tramo: 4, fase: "LEYENDO", hechos: 50, total: 100 } } as unknown as SincronizacionPadron;
    assert.equal(porcentaje(base), Math.floor(((4 + 0.375) / 16) * 100));
    assert.equal(porcentaje({ ...base, actual: { tramo: 4, fase: "SUBIENDO", hechos: 0, total: 10 } }), Math.floor(((4 + 0.75) / 16) * 100));
    assert.equal(porcentaje({ ...base, estado: "COMPLETADO" }), 100);
    assert.ok(porcentaje({ ...base, tramosHechos: Array.from({ length: 16 }, (_, i) => i), actual: null }) <= 99);
  });
});
