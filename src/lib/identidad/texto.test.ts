import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compararNombre, pasaNombre, partidoParaGuardar, reglaNombre, veredictoNombre } from "./texto";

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

describe("partidoParaGuardar", () => {
  it("con la API de RENIEC: nombres y apellidos separados, con mayúscula inicial y las tildes que escribió la persona", () => {
    const separado = { nombres: "ANDRE", apellidoPaterno: "ZAMBRANO", apellidoMaterno: "CUEVA" };
    assert.deepEqual(partidoParaGuardar("ZAMBRANO CUEVA ANDRE", "André Zambrano Cueva", separado), { nombres: "André", apellidoPaterno: "Zambrano", apellidoMaterno: "Cueva" });
  });
  it("apellido compuesto y un solo apellido: tal como los separa RENIEC", () => {
    const p = partidoParaGuardar("DE LA CRUZ ROSA MARIA", "Rosa Maria De la Cruz", { nombres: "ROSA MARIA", apellidoPaterno: "DE LA CRUZ", apellidoMaterno: "" });
    assert.deepEqual(p, { nombres: "Rosa Maria", apellidoPaterno: "De la Cruz", apellidoMaterno: "" });
  });
  it("con el padrón (nombre junto) o sin apellido: todo en nombres, como antes", () => {
    assert.deepEqual(partidoParaGuardar("ZAMBRANO CUEVA ANDRE", "Andre Zambrano"), { nombres: "Zambrano Cueva Andre", apellidoPaterno: "", apellidoMaterno: "" });
    assert.deepEqual(partidoParaGuardar("ZAMBRANO CUEVA ANDRE", "Andre", { nombres: "ANDRE", apellidoPaterno: "", apellidoMaterno: "" }).apellidoPaterno, "");
  });
});

describe("palabras repetidas en el nombre", () => {
  const oficial = "TELLO PAQUILLO DIANA CAROLAY";
  it("la repetida cuenta una sola vez, también con letras decorativas", () => {
    for (const n of ["𝒟iana 𝒯ello Tello", "Diana Diana Tello", "Diana Tello Tello"]) assert.deepEqual(compararNombre(n, oficial), { puntaje: 1, peorPalabra: 1 });
  });
  it("el sonido no resta: ANGIE y ANGUIE se comparan también por sus letras", () => {
    const anguie = "AQUINO DE LA CRUZ MARICELA ANGUIE";
    assert.equal(pasaNombre(compararNombre("Maricela Angie", anguie)), true);
    assert.equal(pasaNombre(compararNombre("Marisela Angela", anguie)), false);
  });
  it("otra persona con el apellido repetido sigue sin pasar", () => {
    assert.equal(pasaNombre(compararNombre("Rosa Tello Tello", oficial)), false);
    assert.equal(pasaNombre(compararNombre("Diana Quispe Quispe", oficial)), false);
  });
});
