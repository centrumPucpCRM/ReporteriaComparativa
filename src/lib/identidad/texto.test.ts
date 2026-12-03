import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compararNombre, pasaNombre, reglaNombre, veredictoNombre } from "./texto";

const pct = (x: number) => Math.round(x * 100);

describe("regla de nombres (variante E)", () => {
  it("mismas palabras aunque cambie el orden: 100%", () => {
    const c = compararNombre("Andre Zambrano Cueva", "ZAMBRANO CUEVA ANDRE");
    assert.equal(pct(c.puntaje), 100);
    assert.equal(veredictoNombre(c), "sí");
  });
  it("Cueva Zumaran no pasa: total 89% pero «Zambrano» vs «Zumaran» 67%", () => {
    const c = compararNombre("Andre Zambrano Cueva", "CUEVA ZUMARAN MIGUEL ANDRE");
    assert.equal(pct(c.puntaje), 89);
    assert.equal(pct(c.peorPalabra), 67);
    assert.equal(pasaNombre(c), false);
    assert.equal(veredictoNombre(c), "no: una palabra 67% < 80%");
  });
  it("Cuba Zambrano Andrea pasa las dos reglas (93% / 89%): el caso débil anotado", () => {
    const c = compararNombre("Andre Zambrano Cueva", "CUBA ZAMBRANO ANDREA");
    assert.equal(pct(c.puntaje), 93);
    assert.equal(pct(c.peorPalabra), 89);
    assert.equal(pasaNombre(c), true);
  });
  it("sonido: G suave = J (Geronimo / Jeronimo)", () => {
    const c = compararNombre("maría elva Cueva Geronimo", "CUEVA JERONIMO MARIA ELVA");
    assert.equal(pct(c.puntaje), 100);
  });
  it("el veredicto dice qué regla falló", () => {
    assert.equal(veredictoNombre({ puntaje: 0.7, peorPalabra: 0.9 }), "no: total 70% < 80%");
    assert.equal(veredictoNombre({ puntaje: 0.7, peorPalabra: 0.5 }), "no: total 70% < 80% y una palabra 50% < 80%");
    assert.equal(veredictoNombre({ puntaje: 0.85, peorPalabra: 0.9 }, 0.9), "no: total 85% < 90%");
  });
  it("la regla en palabras usa el umbral", () => assert.match(reglaNombre(0.85), /total ≥ 85%/));
});
