import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ROLES_INICIALES, destinoDeRuta, estadoAcceso, idDeRol, listaAdmins, metaDeRol, puedeVerRuta, rutaInterna } from "./accesos";

const admins = ["jefe@pucp.edu.pe"];
const ejecutivo = metaDeRol(ROLES_INICIALES.find((r) => r.id === "ejecutivo")!);

describe("accesos", () => {
  it("un correo de Google que nadie dio de alta no entra", () => {
    const e = estadoAcceso("cualquiera@gmail.com", { provider: "google", providers: ["google"] }, admins);
    assert.equal(e.acceso, false);
    assert.equal(puedeVerRuta(e, "/modulos"), false);
  });

  it("acceso retirado no entra aunque sea cuenta de contraseña", () => {
    assert.equal(estadoAcceso("x@pucp.edu.pe", { provider: "email", acceso: false }, admins).acceso, false);
  });

  it("cuentas de contraseña de antes del SSO siguen viendo todo, salvo la pantalla de accesos", () => {
    const e = estadoAcceso("viejo@pucp.edu.pe", { provider: "email", providers: ["email"] }, admins);
    assert.equal(e.tipo, "heredado");
    assert.equal(puedeVerRuta(e, "/modulos/reporteria"), true);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios/eloqua-oracle/procesados"), true);
    assert.equal(puedeVerRuta(e, "/modulos/accesos"), false);
  });

  it("los admins de arranque entran con todo (sin importar mayúsculas)", () => {
    const e = estadoAcceso("Jefe@PUCP.edu.pe", { provider: "google" }, admins);
    assert.equal(e.admin, true);
    assert.equal(puedeVerRuta(e, "/modulos/accesos"), true);
    assert.deepEqual(listaAdmins(""), ["andre.zambrano@pucp.edu.pe"]);
    assert.deepEqual(listaAdmins(" A@b.pe , c@d.pe "), ["a@b.pe", "c@d.pe"]);
  });

  it("el ejecutivo ve solo Links personalizados", () => {
    const e = estadoAcceso("ejec@pucp.edu.pe", { provider: "google", ...ejecutivo }, admins);
    assert.equal(puedeVerRuta(e, "/modulos"), true);
    assert.equal(puedeVerRuta(e, "/modulos/links-personalizados"), true);
    assert.equal(puedeVerRuta(e, "/modulos/reporteria"), false);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios"), false);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios/eloqua-oracle"), false);
    assert.equal(puedeVerRuta(e, "/modulos/accesos"), false);
  });

  it("el hub de microservicios se abre si el rol ve al menos uno", () => {
    const e = estadoAcceso("x@pucp.edu.pe", { acceso: true, rol: "ops", modulos: ["infobip-ext"] }, admins);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios"), true);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios/infobip-ext/broadcast"), true);
    assert.equal(puedeVerRuta(e, "/modulos/microservicios/eloqua-webhooks"), false);
  });

  it("rol admin ve todo y la pantalla de accesos; módulos desconocidos se ignoran", () => {
    const e = estadoAcceso("a@pucp.edu.pe", metaDeRol(ROLES_INICIALES[0]), admins);
    assert.equal(e.admin, true);
    assert.equal(puedeVerRuta(e, "/modulos/accesos"), true);
    const raro = estadoAcceso("b@pucp.edu.pe", { acceso: true, modulos: ["no-existe", "reporteria"] }, admins);
    assert.deepEqual(raro.modulos, ["reporteria"]);
  });

  it("rutas: prefijo exacto, no por parecido", () => {
    assert.deepEqual(destinoDeRuta("/modulos/reporteria-x"), { tipo: "libre" });
    assert.deepEqual(destinoDeRuta("/modulos/links-personalizados"), { tipo: "modulo", id: "links-personalizados" });
    assert.equal(idDeRol("Jefe de Producto (Grado)"), "jefe-de-producto-grado");
    assert.equal(rutaInterna("//evil.com"), "/modulos");
    assert.equal(rutaInterna("https://evil.com"), "/modulos");
    assert.equal(rutaInterna("/modulos/links-personalizados"), "/modulos/links-personalizados");
  });
});
