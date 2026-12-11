import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PASO_AVISO,
  PASO_REANUDAR,
  aplicarCorreccion,
  basePublica,
  camposCorreccion,
  codigoValido,
  correoCorreccion,
  enlaceCorreccion,
  intentosDe,
  motivoDePaso,
  nuevoCodigo,
  porqueCliente,
  validarCorreccion,
  type CorreccionAbierta,
} from "./eloqua-oracle-correccion";

const payloadBase = () => ({
  dni: "73040421",
  FirstName: "Andres",
  LastName: "Zambranos Jeronimo",
  EmailAddress: "cliente@ejemplo.com",
  ruc: "20999999999",
  CTRSalesPrograma_c: "300000112518130",
  _identidad: { dni: "73040421", nombre_oficial: "ZAMBRANO CUEVA ANDRE", dni_validado: true },
});

describe("enlace de corrección", () => {
  it("el código es aleatorio y no se puede adivinar (24 caracteres)", () => {
    const a = nuevoCodigo();
    const b = nuevoCodigo();
    assert.equal(a.length, 24);
    assert.notEqual(a, b);
    assert.ok(codigoValido(a));
    assert.ok(!codigoValido("123"));
    assert.ok(!codigoValido("../../etc/passwd/aaaaaaaaa"));
  });
  it("la base sale de APP_URL, luego del dominio de Vercel y si no, localhost", () => {
    assert.equal(basePublica({ APP_URL: "https://crm.centrum.pe/" }), "https://crm.centrum.pe");
    assert.equal(basePublica({ VERCEL_PROJECT_PRODUCTION_URL: "app.vercel.app" }), "https://app.vercel.app");
    assert.equal(basePublica({}), "http://localhost:3000");
    assert.equal(enlaceCorreccion("abc", "https://x.pe"), "https://x.pe/correccion/abc");
  });
  it("cada motivo tiene su paso de aviso, y la corrección siempre retoma desde Validar DNI", () => {
    assert.equal(PASO_AVISO.DNI, "NOTIFICAR_DNI");
    assert.equal(PASO_AVISO.RUC, "NOTIFICAR_RUC");
    assert.equal(motivoDePaso("NOTIFICAR_RUC"), "RUC");
    assert.equal(motivoDePaso("NOTIFICAR_DNI"), "DNI");
    assert.equal(PASO_REANUDAR, "VALIDAR_DNI");
  });
});

describe("qué se le pide al cliente", () => {
  it("si falló el DNI: DNI, nombres y apellidos, con lo que escribió antes", () => {
    const c = camposCorreccion("DNI", payloadBase());
    assert.deepEqual(c.map((x) => x.llave), ["dni", "FirstName", "LastName"]);
    assert.deepEqual(c.map((x) => x.valor), ["73040421", "Andres", "Zambranos Jeronimo"]);
  });
  it("si falló el RUC: solo el RUC, en la llave que usó Eloqua", () => {
    assert.deepEqual(camposCorreccion("RUC", payloadBase()).map((x) => [x.llave, x.valor]), [["ruc", "20999999999"]]);
    // Llave del contrato desde el 10/12/2026: CTRRUC_c (la corrección se guarda en la misma llave que llegó).
    const conLlaveNueva = { ...payloadBase(), ruc: undefined, CTRRUC_c: "20111111111" };
    assert.deepEqual(camposCorreccion("RUC", conLlaveNueva).map((x) => [x.llave, x.valor]), [["CTRRUC_c", "20111111111"]]);
    assert.deepEqual(camposCorreccion("RUC", { CTRRUC_c: "20155945860" }).map((x) => x.llave), ["CTRRUC_c"]);
  });
});

describe("el porqué que lee el cliente", () => {
  it("nombre que no coincide: dice lo que escribió, nunca el nombre oficial del DNI", () => {
    const t = porqueCliente("DNI", { dni: "73040421", valido: false, dni_existe: true, nombre_registrado: "Andres Zambranos", nombre_oficial: "ZAMBRANO CUEVA ANDRE" });
    assert.match(t, /Andres Zambranos/);
    assert.match(t, /73040421/);
    assert.doesNotMatch(t, /CUEVA/i);
  });
  it("DNI que no existe", () => {
    assert.match(porqueCliente("DNI", { dni: "12345678", valido: false, dni_existe: false }), /No encontramos el DNI 12345678/);
  });
  it("RUC que no existe y RUC mal formado", () => {
    assert.match(porqueCliente("RUC", { ruc: "20999999999", motivo: "El RUC 20999999999 no está en el padrón de SUNAT" }), /No encontramos el RUC 20999999999 en SUNAT/);
    assert.match(porqueCliente("RUC", { ruc: "20155945861", motivo: "RUC con formato o dígito verificador inválido" }), /no es un número de RUC válido/);
  });
});

describe("lo que envía el cliente", () => {
  const camposDni = camposCorreccion("DNI", payloadBase());
  it("limpia espacios y acepta un DNI que perdió el cero inicial", () => {
    const v = validarCorreccion("DNI", camposDni, { dni: " 3040421 ", FirstName: "  Andre ", LastName: "Zambrano   Cueva" });
    assert.deepEqual(v, { ok: true, limpios: { dni: "03040421", FirstName: "Andre", LastName: "Zambrano Cueva" } });
  });
  it("rechaza DNI con letras, vacíos y nombres con números", () => {
    const v = validarCorreccion("DNI", camposDni, { dni: "7304A421", FirstName: "", LastName: "Zambrano 2" });
    assert.equal(v.ok, false);
    if (!v.ok) assert.deepEqual(Object.keys(v.errores).sort(), ["FirstName", "LastName", "dni"]);
  });
  it("acepta tildes, ñ, apóstrofo y guion en los nombres", () => {
    const v = validarCorreccion("DNI", camposDni, { dni: "73040421", FirstName: "José María", LastName: "Peña O'Higgins-Núñez" });
    assert.ok(v.ok);
  });
  it("el RUC tiene 11 dígitos", () => {
    const camposRuc = camposCorreccion("RUC", payloadBase());
    assert.deepEqual(validarCorreccion("RUC", camposRuc, { ruc: "20 155 945 860" }), { ok: true, limpios: { ruc: "20155945860" } });
    assert.equal(validarCorreccion("RUC", camposRuc, { ruc: "2015594586" }).ok, false);
  });
});

describe("aplicar la corrección: la misma solicitud, sin borrar nada", () => {
  const abierta: CorreccionAbierta = { codigo: "c".repeat(24), motivo: "DNI", porque: "x", abierta_at: "2026-11-22T10:00:00.000Z" };
  it("reemplaza solo los campos corregidos y guarda el antes y el después", () => {
    const p = { ...payloadBase(), _correccion: abierta };
    const r = aplicarCorreccion(p, { dni: "73040421", FirstName: "Andre", LastName: "Zambrano Cueva" }, "2026-11-22T11:00:00.000Z");
    assert.equal(r.payload.FirstName, "Andre");
    assert.equal(r.payload.LastName, "Zambrano Cueva");
    assert.equal(r.payload.CTRSalesPrograma_c, "300000112518130");
    assert.equal(r.payload.EmailAddress, "cliente@ejemplo.com");
    // el DNI no cambió: no figura como cambio
    assert.deepEqual(r.cambios, [
      { campo: "FirstName", antes: "Andres", despues: "Andre" },
      { campo: "LastName", antes: "Zambranos Jeronimo", despues: "Zambrano Cueva" },
    ]);
    assert.equal((r.payload._correccion as CorreccionAbierta).aplicada_at, "2026-11-22T11:00:00.000Z");
  });
  it("no toca la identidad ya validada (si falló el RUC, el DNI validado sigue)", () => {
    const p = { ...payloadBase(), _correccion: { ...abierta, motivo: "RUC" as const } };
    const r = aplicarCorreccion(p, { ruc: "20155945860" });
    assert.deepEqual(r.payload._identidad, payloadBase()._identidad);
  });
  it("cada envío se suma al historial y se cuentan los intentos de ese enlace", () => {
    let p: Record<string, unknown> = { ...payloadBase(), _correccion: abierta };
    p = aplicarCorreccion(p, { FirstName: "Andre" }).payload;
    p = aplicarCorreccion(p, { FirstName: "André" }).payload;
    assert.equal((p._correcciones as unknown[]).length, 2);
    assert.equal(intentosDe(p, abierta.codigo), 2);
    assert.equal(intentosDe(p, "otro"), 0);
  });
  it("sin corrección abierta no aplica nada", () => {
    assert.throws(() => aplicarCorreccion(payloadBase(), { FirstName: "X" }));
  });
});

describe("el correo", () => {
  it("lleva el motivo, el botón con el enlace y escapa el HTML", () => {
    const c = correoCorreccion({ nombre: "ANDRES zambranos", motivo: "DNI", porque: "El nombre <b>no</b> coincide", enlace: "https://x.pe/correccion/abc", intento: 1 });
    assert.match(c.asunto, /tu DNI y tu nombre/);
    assert.doesNotMatch(c.asunto, /Recordatorio/);
    assert.match(c.texto, /Hola Andres,/);
    assert.match(c.texto, /https:\/\/x\.pe\/correccion\/abc/);
    assert.match(c.html, /href="https:\/\/x\.pe\/correccion\/abc"/);
    assert.match(c.html, /El nombre &lt;b&gt;no&lt;\/b&gt; coincide/);
  });
  it("el segundo aviso es un recordatorio; el de RUC habla de la empresa", () => {
    const c = correoCorreccion({ nombre: "", motivo: "RUC", porque: "x", enlace: "https://x.pe/c", intento: 2 });
    assert.match(c.asunto, /^Recordatorio: .*RUC de tu empresa/);
    assert.match(c.texto, /^Hola,/);
  });
});
