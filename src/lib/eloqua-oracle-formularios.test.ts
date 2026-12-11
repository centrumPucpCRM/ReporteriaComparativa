import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CAMPOS_CONTACTO_EXTRA, FORMULARIOS, ORDEN_FORMULARIOS, faltantes, fechaIso, partirNombreCompleto, payloadDeFormulario } from "./eloqua-oracle-formularios";

const EXTRA = { programa: "300000112825118", celularPorDefecto: "51925934629" };
const LLAVES_CONTACTO = new Set(CAMPOS_CONTACTO_EXTRA.map((c) => c.llave));

describe("fechaIso", () => {
  it("convierte MM/DD/YYYY (como el formulario) a YYYY-MM-DD", () => assert.equal(fechaIso("02/24/2000"), "2000-02-24"));
  it("acepta YYYY-MM-DD", () => assert.equal(fechaIso("1999-12-31"), "1999-12-31"));
  it("rechaza fechas imposibles", () => {
    assert.equal(fechaIso("02/30/2000"), "");
    assert.equal(fechaIso("13/01/2000"), "");
    assert.equal(fechaIso("ayer"), "");
  });
});

describe("partirNombreCompleto", () => {
  it("las dos últimas palabras son apellidos", () => assert.deepEqual(partirNombreCompleto("Andre Pedro Zambrano Cueva"), { nombres: "Andre Pedro", apellidos: "Zambrano Cueva" }));
  it("un nombre de dos palabras deja el primero como nombre", () => assert.deepEqual(partirNombreCompleto("Andre Zambrano"), { nombres: "Andre", apellidos: "Zambrano" }));
});

describe("payloadDeFormulario: las 5 pestañas", () => {
  for (const id of ORDEN_FORMULARIOS) {
    it(`${id}: con los datos de prueba no falta nada y trae dni, programa, tipo de formulario y _formulario`, () => {
      const f = FORMULARIOS[id];
      assert.deepEqual(faltantes(id, f.prueba), []);
      const p = payloadDeFormulario(id, f.prueba, EXTRA);
      assert.equal(p.dni, "73040421");
      assert.equal(p.CTRSalesPrograma_c, EXTRA.programa);
      assert.equal(p.CTREloquaTipoDeFormulario_c, f.tipo);
      assert.equal(p._formulario, id);
      assert.equal(p.MobileNumber, EXTRA.celularPorDefecto, "celular vacío → el de prueba");
      // Ninguna llave vacía: solo van las que traen valor.
      for (const [k, v] of Object.entries(p)) assert.ok(v !== "" && v != null, `${id}: ${k} vacío`);
    });
  }

  it("SIMPLE: parte el nombre completo y manda RUC/empresa solo si vienen", () => {
    const p = payloadDeFormulario("SIMPLE", { dni: "73040421", nombre: "Andre Zambrano Cueva", ruc: "20155945860", empresa: "PUCP" }, EXTRA);
    assert.equal(p.FirstName, "Andre");
    assert.equal(p.LastName, "Zambrano Cueva");
    assert.equal(p.CTRRUC_c, "20155945860");
    assert.equal(p.empresa, "PUCP");
    assert.equal(p.CTREloquaTipoDeFormulario_c, "MASINFO");
  });

  it("MASINFO_EE: país, canal y comentarios; casillas como booleanos", () => {
    const p = payloadDeFormulario("MASINFO_EE", FORMULARIOS.MASINFO_EE.prueba, EXTRA);
    assert.equal(p.Country, "PE");
    assert.equal(p.CTRCanalDeAtencion, "WHATSAPP");
    assert.equal(p.CTRObservacion_c, "Prueba Más info EE");
    assert.equal(p.PersonDEO_CTRTipodedocumento_c, "DNI");
    assert.equal(p.PersonDEO_CTRAutorizoDatosPersonFinesM_c, true);
    assert.equal(p.PersonDEO_CTRAutorizoEnvInfProgAca_c, true);
    assert.equal(p.DateOfBirth, undefined, "Más info no trae fecha de nacimiento");
  });

  it("MASINFO_GRADO: grado y años de experiencia como número", () => {
    const p = payloadDeFormulario("MASINFO_GRADO", FORMULARIOS.MASINFO_GRADO.prueba, EXTRA);
    assert.equal(p.PersonDEO_CTRGradoacademico_c, "Bachiller");
    assert.equal(p.PersonDEO_CTRAniosdeexperiencia_c, 3);
    assert.equal(p.Country, undefined);
  });

  it("ADMISION_EE: todo lo de admisión con fecha en YYYY-MM-DD, RUC y casillas", () => {
    const p = payloadDeFormulario("ADMISION_EE", FORMULARIOS.ADMISION_EE.prueba, EXTRA);
    assert.equal(p.CTREloquaTipoDeFormulario_c, "ADMISION");
    assert.equal(p.SalutoryIntroduction, "MR.");
    assert.equal(p.PersonDEO_CTRApellidoMaterno_c, "Cueva");
    assert.equal(p.DateOfBirth, "2000-02-24");
    assert.equal(p.Province, "Lima");
    assert.equal(p.City, "San Miguel");
    assert.equal(p.AddressLine1, "Av. Universitaria 1801");
    assert.equal(p.CTRRUC_c, "20155945860");
    assert.equal(p.empresa, "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU");
    assert.equal(p.PersonDEO_CTRAniosdeexperiencia_c, 3);
    assert.equal(p.PersonDEO_CTRExalumno_c, true);
    assert.equal(p.PersonDEO_CTREresEgresadoPUCP_c, true);
    assert.equal(p.PersonDEO_CTRCorreoEloqua_c, undefined, "solo Admisión Grado trae correo secundario");
  });

  it("ADMISION_GRADO: además año/mes como AAAA/MM, salario, moneda y correo secundario", () => {
    const p = payloadDeFormulario("ADMISION_GRADO", FORMULARIOS.ADMISION_GRADO.prueba, EXTRA);
    assert.equal(p.PersonDEO_CTRAnioMesquefinalizoEstuSupe_c, "2022/03");
    assert.equal(p.PersonDEO_CTRSalarioMedioAnualWeb_c, 45000);
    assert.equal(p.CTRMonedaSalario, "PEN");
    assert.equal(p.PersonDEO_CTRCorreoEloqua_c, "andre.zambrano@pucp.edu.pe");
    assert.equal(p.HomePhoneNumber, "014526000");
  });

  it("las casillas sin marcar van como false", () => {
    const v = { ...FORMULARIOS.ADMISION_EE.prueba, aDEgresadoPUCP1: "", aceptaEnvioInfo1: "" };
    const p = payloadDeFormulario("ADMISION_EE", v, EXTRA);
    assert.equal(p.PersonDEO_CTREresEgresadoPUCP_c, false);
    assert.equal(p.PersonDEO_CTRAutorizoEnvInfProgAca_c, false);
  });

  it("toda llave de contacto que arma un formulario está en el contrato (CAMPOS_CONTACTO_EXTRA)", () => {
    const fuera = new Set<string>();
    const base = new Set(["dni", "FirstName", "LastName", "EmailAddress", "MobileNumber", "CTRRUC_c", "empresa", "CTRSalesPrograma_c", "CTREloquaTipoDeFormulario_c", "CTRObservacion_c", "CTRTipoDeAccion_c", "CTREloquaRDV_c", "_formulario", "PersonDEO_CTRApellidoMaterno_c", "CTRMonedaSalario", "CTRCanalDeAtencion"]);
    for (const id of ORDEN_FORMULARIOS) for (const k of Object.keys(payloadDeFormulario(id, FORMULARIOS[id].prueba, EXTRA))) if (!LLAVES_CONTACTO.has(k) && !base.has(k)) fuera.add(k);
    assert.deepEqual([...fuera], []);
  });
});

describe("faltantes", () => {
  it("avisa los obligatorios vacíos (no el celular: va el de prueba)", () => {
    const v = { ...FORMULARIOS.ADMISION_EE.prueba, fechadecumpleaNos1: "", company: "" };
    assert.deepEqual(faltantes("ADMISION_EE", v), ["Fecha de nacimiento", "Empresa"]);
  });
});
