import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, gunzipSync } from "node:zlib";
import { comprimir, inicioDeflate, juntar, repartir, TRAMOS, type Catalogo } from "./padron-tramos";
import { detenida, porcentaje, sinRelevo, type SincronizacionPadron } from "./padron-sync";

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

  /** Las dos etapas: repartir cada cubeta y juntar cada tramo. Devuelve archivo → líneas y lo que sumó. */
  async function porEtapas(zip: Buffer, total: number, cat: Catalogo) {
    const archivos = new Map<string, string[]>();
    const porTramo = new Map<number, string[]>();
    const suma = { lineas: 0, dni: 0, ruc: 0, nombres: 0, empresas: 0 };
    for (let b = 0; b < total; b++) {
      const r = await repartir(trozos(zip, 5), b, cat, undefined, total);
      for (const [k, v] of r.finales) {
        assert.ok(!archivos.has(k), `el archivo ${k} salió de dos cubetas`);
        assert.equal(Number(k.split("/")[1]) % total, b, `${k} no es de la cubeta ${b}`);
        archivos.set(k, v);
      }
      for (const [t, v] of r.intermedios) porTramo.set(t, [...(porTramo.get(t) ?? []), ...v]);
      suma.lineas = r.conteos.lineas;
      for (const k of ["dni", "ruc", "nombres", "empresas"] as const) suma[k] += r.conteos[k];
    }
    for (const [t, lineas] of porTramo) {
      for (const [k, v] of juntar(lineas)) {
        assert.equal(Number(k.split("/")[1]) % total, t, `${k} no es del tramo ${t}`);
        assert.ok(!archivos.has(k), `el archivo ${k} salió de dos tramos`);
        archivos.set(k, v);
      }
    }
    return { archivos, suma };
  }

  it("las dos etapas en 16 partes dan exactamente lo mismo que en una sola, con el mismo catálogo", async () => {
    const zip = zipDe(PADRON);
    const catUna: Catalogo = { estados: ["ACTIVO"], condiciones: [] };
    const una = await porEtapas(zip, 1, catUna);
    const cat: Catalogo = { estados: ["ACTIVO"], condiciones: [] };
    const dieciseis = await porEtapas(zip, TRAMOS, cat);

    // Los índices de estado y condición dependen del orden en que aparecen; se comparan ya traducidos.
    const normal = (m: Map<string, string[]>, c: Catalogo) =>
      [...m.entries()]
        .map(([k, v]) => {
          const lineas = v.map((l) => {
            if (!k.startsWith("dni/") && !k.startsWith("ruc/")) return l;
            const [doc, nom, iE, iC] = l.split("|");
            return `${doc}|${nom}|${c.estados[Number(iE)] ?? ""}|${c.condiciones[Number(iC)] ?? ""}`;
          });
          return [k, lineas.sort()] as const;
        })
        .sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(normal(dieciseis.archivos, cat), normal(una.archivos, catUna));
    assert.deepEqual(dieciseis.suma, una.suma);
    assert.equal(una.suma.lineas, 7);
    assert.equal(una.suma.dni, 3);
    assert.equal(una.suma.ruc, 2);
    assert.ok(una.suma.nombres >= 3 && una.suma.empresas >= 2);
    // El catálogo solo crece al final: ACTIVO conserva su índice 0.
    assert.equal(cat.estados[0], "ACTIVO");
    assert.deepEqual([...cat.estados].sort(), [...catUna.estados].sort());
    const linea = dieciseis.archivos.get("dni/421")!.find((l) => l.startsWith("73040421|"))!;
    const [, nombre, iE, iC] = linea.split("|");
    assert.equal(nombre, "ZAMBRANO CUEVA ANDRE");
    assert.equal(cat.estados[Number(iE)], "ACTIVO");
    assert.equal(cat.condiciones[Number(iC)], "HABIDO");
    // «-» es vacío (índice -1) y la ñ minúscula de SUNAT se pasa a mayúscula.
    assert.ok(dieciseis.archivos.get("dni/678")!.includes("12345678|PIÑA QUISPE JUAN|0|-1"));
    // Los índices de nombres llevan «dni|nombre» y están en su archivo de nombres/.
    assert.ok([...dieciseis.archivos].some(([k, v]) => k.startsWith("nombres/") && v.includes("73040421|ZAMBRANO CUEVA ANDRE")));
    assert.ok([...dieciseis.archivos].some(([k, v]) => k.startsWith("empresas/") && v.includes("20141878477|MINERA ANDINA S.A.C.")));
  });

  it("comprime ordenado y sin repetidos", () => {
    assert.equal(gunzipSync(comprimir(["b", "a", "b"])).toString(), "a\nb\n");
  });

  it("relevo: entre pasos se empuja al minuto y se da por detenida a los 2; con un paso corriendo, a los 10", () => {
    const t = Date.parse("2026-12-03T13:24:00Z");
    const hace = (s: number) => new Date(t - s * 1000).toISOString();
    const entre = { estado: "EN_CURSO", actual: null, actualizadoEn: hace(30) } as unknown as SincronizacionPadron;
    assert.equal(sinRelevo(entre, t), false);
    assert.equal(sinRelevo({ ...entre, actualizadoEn: hace(61) }, t), true);
    assert.equal(detenida({ ...entre, actualizadoEn: hace(61) }, t), false);
    assert.equal(detenida({ ...entre, actualizadoEn: hace(121) }, t), true);
    const corriendo = { ...entre, actual: { etapa: "REPARTIR", tramo: 1, fase: "LEYENDO", hechos: 1, total: 2 }, actualizadoEn: hace(300) } as SincronizacionPadron;
    assert.equal(sinRelevo(corriendo, t), false);
    assert.equal(detenida(corriendo, t), false);
    assert.equal(detenida({ ...corriendo, actualizadoEn: hace(601) }, t), true);
    assert.equal(sinRelevo({ ...entre, estado: "PAUSADO", actualizadoEn: hace(999) }, t), false);
  });

  it("porcentaje de la barra", () => {
    const base = { estado: "EN_CURSO", totalTramos: 16, repartidos: [0, 1, 2, 3], juntados: [], actual: { etapa: "REPARTIR", tramo: 4, fase: "LEYENDO", hechos: 50, total: 100 } } as unknown as SincronizacionPadron;
    assert.equal(porcentaje(base), Math.floor(((4 + 0.3) / 32) * 100));
    assert.equal(porcentaje({ ...base, actual: { etapa: "REPARTIR", tramo: 4, fase: "SUBIENDO", hechos: 0, total: 10 } }), Math.floor(((4 + 0.6) / 32) * 100));
    assert.equal(porcentaje({ ...base, estado: "COMPLETADO" }), 100);
    const todos = Array.from({ length: 16 }, (_, i) => i);
    assert.ok(porcentaje({ ...base, repartidos: todos, juntados: todos, actual: null }) <= 99);
  });
});
