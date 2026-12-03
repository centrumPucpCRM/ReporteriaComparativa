import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ETAPAS, etiquetaPaso, type EtapaId, type PasoId } from "@/lib/eloqua-oracle";
import { ALTO_CHIP, ANCHO_ETAPA, D, DISPOSICION_H, R, anchoLineaH, anchoTerminalH, lineasNodoH, type DisposicionH, type EtiquetaH } from "./disposicionH";

const etapas: EtapaId[] = ["ENTRADA", "IDENTIDAD", "CONTACTO", "LEAD", "INFOBIP_CIERRE"];
/** Las que caben en una sola fila; las otras van en serpentina. */
const deUnaFila: EtapaId[] = ["ENTRADA", "IDENTIDAD", "CONTACTO"];

type Punto = [number, number];
type Tramo = { de: Punto; a: Punto; id: string };
type Caja = { x0: number; y0: number; x1: number; y1: number; que: string; dueno?: string };

const alturaLetra = 11;
/** Lo que la cola escribe bajo el nombre: cualquier nodo puede tener errores; los que esperan al cliente son los de salida, con el nombre al costado. */
const subDe = (p: { etiqueta: string }) => (p.etiqueta === "der" ? "2 esperando al cliente" : "3 con error");

const recorridos = (d: DisposicionH) => [...d.aristas.map((a) => ({ id: a.id, puntos: a.puntos, de: a.de as PasoId | null, a: a.a as PasoId | null })), ...d.enlaces.map((e) => ({ id: e.id, puntos: e.puntos, de: e.nodo as PasoId | null, a: e.nodo as PasoId | null }))];

function tramos(d: DisposicionH): Tramo[] {
  return recorridos(d).flatMap((r) => r.puntos.slice(1).map((p, i) => ({ de: r.puntos[i], a: p, id: r.id })));
}

const tocaCaja = (t: Tramo, c: Caja, holgura = 0) => {
  // Solo tramos horizontales o verticales.
  const x0 = Math.min(t.de[0], t.a[0]);
  const x1 = Math.max(t.de[0], t.a[0]);
  const y0 = Math.min(t.de[1], t.a[1]);
  const y1 = Math.max(t.de[1], t.a[1]);
  return x1 > c.x0 - holgura && x0 < c.x1 + holgura && y1 > c.y0 - holgura && y0 < c.y1 + holgura;
};

const seSolapan = (a: Caja, b: Caja, holgura = 0) => a.x0 < b.x1 + holgura && b.x0 < a.x1 + holgura && a.y0 < b.y1 + holgura && b.y0 < a.y1 + holgura;

const cajaNodo = (p: { x: number; y: number; decision?: boolean }, que: string): Caja => {
  const r = p.decision ? D : R;
  return { x0: p.x - r, y0: p.y - r, x1: p.x + r, y1: p.y + r, que };
};

function cajasTexto(d: DisposicionH): Caja[] {
  return (Object.entries(d.pos) as [PasoId, NonNullable<DisposicionH["pos"][PasoId]>][]).flatMap(([paso, p]) =>
    lineasNodoH(paso, p, d, etiquetaPaso(paso), subDe(p)).map((l) => {
      const w = anchoLineaH(l);
      return { x0: l.ancla === "start" ? l.x : l.x - w / 2, x1: l.ancla === "start" ? l.x + w : l.x + w / 2, y0: l.y - alturaLetra, y1: l.y + 3, que: `texto de ${paso}: «${l.t}»`, dueno: paso };
    }),
  );
}

function cajaEtiqueta(e: EtiquetaH, de: string): Caja {
  const w = e.texto.length * 11.5 * 0.54;
  const ancla = e.ancla ?? "middle";
  return { x0: ancla === "start" ? e.x : ancla === "end" ? e.x - w : e.x - w / 2, x1: ancla === "start" ? e.x + w : ancla === "end" ? e.x : e.x + w / 2, y0: e.y - alturaLetra, y1: e.y + 3, que: `etiqueta «${e.texto}» de ${de}` };
}

const etiquetas = (d: DisposicionH): Caja[] => [
  ...d.aristas.flatMap((a) => (a.etiqueta ? [cajaEtiqueta(a.etiqueta, a.id)] : [])),
  ...d.enlaces.flatMap((e) => (e.etiqueta ? [cajaEtiqueta(e.etiqueta, e.id)] : [])),
  ...(d.cajas ?? []).map((c) => cajaEtiqueta({ texto: c.titulo, x: c.tituloEn[0], y: c.tituloEn[1], ancla: "end" }, "su recuadro")),
];

/** Los lados de los recuadros (regla de ventas, InfobipExt). */
const bordes = (d: DisposicionH): Tramo[] =>
  (d.cajas ?? []).flatMap((c) => c.puntos.map((p, i) => ({ de: p, a: c.puntos[(i + 1) % c.puntos.length], id: `borde de «${c.titulo}»` })));

const nodos = (d: DisposicionH): Caja[] => Object.entries(d.pos).map(([paso, p]) => cajaNodo(p!, `nodo ${paso}`));
const pastillas = (d: DisposicionH): Caja[] => d.terminales.map((t) => ({ x0: t.x - anchoTerminalH(t.texto) / 2, x1: t.x + anchoTerminalH(t.texto) / 2, y0: t.y - 13, y1: t.y + 13, que: `pastilla de ${t.de}` }));
const cajitas = (d: DisposicionH): Caja[] => d.chips.map((c) => ({ x0: c.x, x1: c.x + c.ancho, y0: c.y, y1: c.y + ALTO_CHIP, que: `cajita ${c.id}` }));

describe("etapas horizontales (las cinco; «Todo» sigue vertical)", () => {
  it("son las cinco etapas", () => assert.deepEqual(Object.keys(DISPOSICION_H).sort(), [...etapas].sort()));
  it("todas miden lo mismo de ancho: al cambiar de pestaña los nodos no cambian de tamaño", () => {
    for (const id of etapas) assert.equal(DISPOSICION_H[id]!.ancho, ANCHO_ETAPA, id);
  });

  for (const id of etapas) {
    const d = DISPOSICION_H[id]!;
    const pasos = ETAPAS.find((e) => e.id === id)!.pasos;

    it(`${id}: dibuja todos los pasos de la etapa y ninguno de otra`, () => {
      assert.deepEqual(Object.keys(d.pos).sort(), [...pasos].sort());
    });

    it(`${id}: toda arista une nodos de la etapa y todo terminal tiene su paso`, () => {
      for (const a of d.aristas) {
        assert.ok(d.pos[a.de], `${a.id}: nodo de origen ${a.de} fuera de la etapa`);
        for (const c of a.si ?? []) for (const n of c.nodos) assert.ok(d.pos[n], `${a.id}: condición con ${n} fuera de la etapa`);
        if (a.a === null) assert.ok(d.terminales.some((t) => t.de === a.de), `${a.id}: sin terminal`);
        else assert.ok(d.pos[a.a], `${a.id}: destino ${a.a} fuera de la etapa`);
      }
      for (const t of d.terminales) assert.ok(d.pos[t.de], `terminal de ${t.de}`);
      for (const e of d.enlaces) {
        assert.ok(d.pos[e.nodo], `enlace ${e.id}`);
        if (e.lado === "va") assert.ok(e.sigue && !d.pos[e.sigue], `${e.id}: tiene que decir a qué paso de otra etapa sale`);
      }
    });

    it(`${id}: nada se sale del lienzo`, () => {
      const dentro = (c: Caja) => c.x0 >= 0 && c.x1 <= d.ancho && c.y0 >= 0 && c.y1 <= d.alto;
      for (const r of recorridos(d)) for (const [x, y] of r.puntos) assert.ok(x >= 0 && x <= d.ancho && y >= 0 && y <= d.alto, `${r.id} sale del lienzo en ${x},${y}`);
      for (const c of [...nodos(d), ...pastillas(d), ...cajitas(d), ...cajasTexto(d), ...etiquetas(d)]) assert.ok(dentro(c), `${c.que} se sale del lienzo`);
    });

    it(`${id}: las líneas solo van en horizontal o vertical`, () => {
      for (const t of tramos(d)) assert.ok(t.de[0] === t.a[0] || t.de[1] === t.a[1], `${t.id} va en diagonal`);
    });

    it(`${id}: ninguna línea se cruza con otra (solo pueden juntarse)`, () => {
      const ts = tramos(d);
      for (const h of ts.filter((t) => t.de[1] === t.a[1])) {
        const [hx0, hx1] = [Math.min(h.de[0], h.a[0]), Math.max(h.de[0], h.a[0])];
        for (const v of ts.filter((t) => t.de[0] === t.a[0])) {
          const [vy0, vy1] = [Math.min(v.de[1], v.a[1]), Math.max(v.de[1], v.a[1])];
          const cruza = v.de[0] > hx0 && v.de[0] < hx1 && h.de[1] > vy0 && h.de[1] < vy1;
          assert.ok(!cruza, `${h.id} cruza a ${v.id} en ${v.de[0]},${h.de[1]}`);
        }
      }
    });

    it(`${id}: ninguna línea termina a mitad de otra: las que se juntan llegan al nodo`, () => {
      for (const a of d.aristas) {
        const fin = a.puntos[a.puntos.length - 1];
        if (a.a === null) {
          const t = d.terminales.find((x) => x.de === a.de)!;
          const w = anchoTerminalH(t.texto);
          assert.ok(Math.abs(fin[1] - (t.y - 13)) < 1 || Math.abs(fin[0] - (t.x + w / 2)) < 1 || Math.abs(fin[0] - (t.x - w / 2)) < 1, `${a.id} no llega a su pastilla`);
          continue;
        }
        const n = cajaNodo(d.pos[a.a]!, a.a);
        const llega = fin[0] >= n.x0 - 1 && fin[0] <= n.x1 + 1 && fin[1] >= n.y0 - 1 && fin[1] <= n.y1 + 1;
        assert.ok(llega, `${a.id} termina en ${fin}, lejos de ${a.a}`);
      }
    });

    it(`${id}: las líneas no atraviesan nodos, pastillas ni cajitas ajenas`, () => {
      const ajeno = (r: { de: PasoId | null; a: PasoId | null }, paso: string) => paso !== `nodo ${r.de}` && paso !== `nodo ${r.a}`;
      for (const r of recorridos(d)) {
        const propios = r.puntos.slice(1).map((p, i) => ({ de: r.puntos[i], a: p, id: r.id }));
        for (const c of nodos(d).filter((n) => ajeno(r, n.que))) for (const t of propios) assert.ok(!tocaCaja(t, c), `${r.id} atraviesa ${c.que}`);
        for (const c of pastillas(d)) if (c.que !== `pastilla de ${r.de}`) for (const t of propios) assert.ok(!tocaCaja(t, c), `${r.id} atraviesa ${c.que}`);
        for (const c of cajitas(d)) for (const t of propios) assert.ok(!tocaCaja(t, c), `${r.id} atraviesa ${c.que}`);
      }
    });

    it(`${id}: las líneas no pasan sobre ningún texto`, () => {
      for (const c of [...cajasTexto(d), ...etiquetas(d)]) for (const t of tramos(d)) assert.ok(!tocaCaja(t, c, 1), `${t.id} pasa sobre ${c.que}`);
    });

    it(`${id}: los textos no se pisan entre sí ni con nodos, pastillas o cajitas`, () => {
      const textos = [...cajasTexto(d), ...etiquetas(d)];
      textos.forEach((a, i) => {
        for (const b of textos.slice(i + 1)) if (!a.dueno || a.dueno !== b.dueno) assert.ok(!seSolapan(a, b), `${a.que} pisa ${b.que}`);
        for (const b of [...nodos(d), ...pastillas(d), ...cajitas(d)]) assert.ok(!seSolapan(a, b), `${a.que} pisa ${b.que}`);
      });
    });

    it(`${id}: el borde de los recuadros no corta ningún texto, nodo, pastilla ni cajita`, () => {
      for (const c of [...cajasTexto(d), ...etiquetas(d), ...nodos(d), ...pastillas(d), ...cajitas(d)]) for (const t of bordes(d)) assert.ok(!tocaCaja(t, c, 3), `${t.id} corta ${c.que}`);
    });

    it(`${id}: nodos, pastillas y cajitas no se pisan entre sí`, () => {
      const piezas = [...nodos(d), ...pastillas(d), ...cajitas(d)];
      piezas.forEach((a, i) => {
        for (const b of piezas.slice(i + 1)) assert.ok(!seSolapan(a, b, 8), `${a.que} pisa ${b.que}`);
      });
    });

    if (deUnaFila.includes(id)) {
      it(`${id}: va de izquierda a derecha`, () => {
        // Los pasos de la fila más poblada avanzan en el orden de la etapa.
        const ys = Object.values(d.pos).map((p) => p!.y);
        const cuantos = (y: number) => ys.filter((v) => v === y).length;
        const principal = [...ys].sort((a, b) => cuantos(b) - cuantos(a))[0];
        const xs = pasos.filter((p) => d.pos[p]!.y === principal).map((p) => d.pos[p]!.x);
        assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
      });
    }
  }

  it("las filas de nodos van a distancias iguales", () => {
    const iguales = (xs: number[], que: string) => {
      const saltos = xs.slice(1).map((x, i) => x - xs[i]);
      for (const s of saltos) assert.equal(s, saltos[0], `${que}: ${saltos.join(", ")}`);
    };
    const { ENTRADA, LEAD, INFOBIP_CIERRE } = DISPOSICION_H as Record<string, DisposicionH>;
    iguales((["VALIDAR", "VALIDAR_CORREO", "VALIDAR_TELEFONO", "CONTACTO_VALIDO"] as PasoId[]).map((p) => ENTRADA.pos[p]!.x), "Entrada");
    iguales((["REGLA_VENDEDORES", "REGLA_HISTORIAL", "REGLA_ES_CRUZADA", "REGLA_ES_CVC", "REGLA_CASTIGADOS", "REGLA_GR1", "REGLA_REORDENA"] as PasoId[]).map((p) => LEAD.pos[p]!.x), "Lead, fila 1");
    iguales((["REGLA_DUENO", "REGLA_ES_LINK", "REGLA_HAY_RULETA", "REGLA_RULETA", "CREAR_LEAD", "CREAR_ACTIVIDAD", "PRIORIDAD"] as PasoId[]).map((p) => LEAD.pos[p]!.x), "Lead, fila 2");
    iguales((["INFOBIP_LLAMADA", "INFOBIP_NUMERO", "INFOBIP_PERSONA", "INFOBIP_CONVERSACION", "INFOBIP_PLANTILLA"] as PasoId[]).map((p) => INFOBIP_CIERRE.pos[p]!.x), "Infobip, fila 1");
    iguales((["FINALIZAR", "NOTIFICAR_CORREO", "INFOBIP_ETIQUETAS", "INFOBIP_REPORTERIA", "INFOBIP_VINCULAR"] as PasoId[]).map((p) => INFOBIP_CIERRE.pos[p]!.x), "Infobip, fila 2");
  });

  it("en la serpentina no hay líneas de retorno: la fila 2 cae justo debajo de la fila 1", () => {
    const { LEAD, INFOBIP_CIERRE } = DISPOSICION_H as Record<string, DisposicionH>;
    assert.equal(LEAD.pos.REGLA_GR1!.x, LEAD.pos.REGLA_DUENO!.x);
    assert.equal(INFOBIP_CIERRE.pos.INFOBIP_PLANTILLA!.x, INFOBIP_CIERRE.pos.INFOBIP_VINCULAR!.x);
  });

  it("cada etapa avisa de dónde viene y a dónde va (salvo Entrada, que viene de Eloqua)", () => {
    assert.ok(DISPOSICION_H.ENTRADA!.entrada);
    assert.ok(DISPOSICION_H.ENTRADA!.chips.some((c) => c.titulo.startsWith("va a")));
    for (const id of ["IDENTIDAD", "CONTACTO", "LEAD", "INFOBIP_CIERRE"] as const) {
      const t = DISPOSICION_H[id]!.chips.map((c) => c.titulo);
      assert.ok(t.some((x) => x.startsWith("← viene de")), `${id} sin «viene de»`);
      // Infobip y cierre es el final del flujo: no sale a ninguna otra etapa.
      assert.equal(t.some((x) => x.startsWith("va a")), id !== "INFOBIP_CIERRE", `${id}: «va a»`);
    }
  });

  it("Identidad ya no tiene los pasos de búsqueda de RUC por nombre", () => {
    const pasos = Object.keys(DISPOSICION_H.IDENTIDAD!.pos);
    assert.ok(pasos.includes("VALIDAR_RUC") && pasos.includes("NOTIFICAR_RUC"));
    assert.ok(!pasos.some((p) => p.includes("BUSCAR_RUC") || p.includes("CONFIRMAR_RUC")));
  });
});
