import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cuentaMasAntigua, leerRespuestaSoap, nombreSoapDePersona, sobreActualizarPersona, sobreCrearPersona } from "./oracle-crm";

describe("sobreCrearPersona", () => {
  const xml = sobreCrearPersona({ nombres: "Aleman de Banda Victoria", apellidoPaterno: " ", documento: "24571411", tipoDocumento: "DNI", fechaNacimiento: "2000-01-01" });
  it("lleva nombre, documento, tipo, fecha y el uso CONTACT", () => {
    assert.match(xml, /<per:PersonFirstName>Aleman de Banda Victoria<\/per:PersonFirstName>/);
    assert.match(xml, /<per:PersonLastName> <\/per:PersonLastName>/);
    assert.match(xml, /<per:CTRNrodedocumento_c>24571411<\/per:CTRNrodedocumento_c>/);
    assert.match(xml, /<per:CTRTipodedocumento_c>DNI<\/per:CTRTipodedocumento_c>/);
    assert.match(xml, /<per:DateOfBirth>2000-01-01<\/per:DateOfBirth>/);
    assert.match(xml, /<par:PartyUsageCode>CONTACT<\/par:PartyUsageCode>/);
    assert.match(xml, /<typ:createPerson>/);
  });
  it("sin apellido materno no manda el campo", () => assert.doesNotMatch(xml, /CTRApellidoMaterno_c/));
  it("escapa caracteres de XML", () => assert.match(sobreCrearPersona({ nombres: "Ana & <Bea>", apellidoPaterno: " ", documento: "1", fechaNacimiento: "2000-01-01" }), /Ana &amp; &lt;Bea&gt;/));
});

describe("leerRespuestaSoap", () => {
  it("persona creada", () => {
    const r = leerRespuestaSoap(`<env:Envelope><env:Body><ns0:createPersonResponse><ns2:result><ns1:PartyId>300000148870997</ns1:PartyId><ns1:PartyNumber>1464874</ns1:PartyNumber><ns1:PersonProfile><ns1:PartyId>300000148870997</ns1:PartyId></ns1:PersonProfile></ns2:result></ns0:createPersonResponse></env:Body></env:Envelope>`);
    assert.deepEqual(r, { falla: null, partyId: "300000148870997", partyNumber: "1464874" });
  });
  it("falla de Oracle (respuesta real del 08/11/2026)", () => {
    const r = leerRespuestaSoap(
      `<env:Envelope><env:Body><env:Fault><faultcode>env:Server</faultcode><faultstring>JBO-27024: Fallo al validar una fila con la clave oracle.jbo.Key[300000148870961 ] en PersonDEO__DefCustomizer__JBO-27025: Fallo al validar el atributo CTRNrodedocumento_c con el valor 73040421El número de documento 73040421 ya está en uso</faultstring></env:Fault></env:Body></env:Envelope>`,
    );
    assert.match(r.falla!, /ya está en uso/);
  });
  it("decodifica entidades del mensaje", () => assert.equal(leerRespuestaSoap("<faultstring>a &lt; b &amp; c</faultstring>").falla, "a < b & c"));
});

describe("respaldo SOAP de updatePerson", () => {
  it("nombre SOAP: PersonDEO_X → X, fecha igual, el resto no se puede", () => {
    assert.equal(nombreSoapDePersona("PersonDEO_CTRGradoacademico_c"), "CTRGradoacademico_c");
    assert.equal(nombreSoapDePersona("DateOfBirth"), "DateOfBirth");
    assert.equal(nombreSoapDePersona("EmailAddress"), null);
  });
  it("sobre de updatePerson con PartyId, PersonProfileId, valores y nil", () => {
    const x = sobreActualizarPersona("300000093755848", { PersonDEO_CTRGradoacademico_c: "Bachiller", PersonDEO_CTRExalumno_c: true, PersonDEO_CTRAniosdeexperiencia_c: null });
    assert.match(x, /<typ:updatePerson>/);
    assert.match(x, /<per:PersonProfileId>300000093755848<\/per:PersonProfileId>/);
    assert.match(x, /<per:CTRGradoacademico_c>Bachiller<\/per:CTRGradoacademico_c>/);
    assert.match(x, /<per:CTRExalumno_c>true<\/per:CTRExalumno_c>/);
    assert.match(x, /<per:CTRAniosdeexperiencia_c xsi:nil="true"\/>/);
  });
  it("no deja mandar por SOAP un campo que no es de la persona", () => assert.throws(() => sobreActualizarPersona("1", { EmailAddress: "a@b.c" }), /no se puede escribir por SOAP/));
});

describe("cuentaMasAntigua", () => {
  it("de varias con el mismo RUC, la de PartyNumber menor (comparado como número, no como texto)", () => {
    const c = cuentaMasAntigua([
      { partyId: "1", partyNumber: "741008", nombre: "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU", ruc: "20155945860" },
      { partyId: "2", partyNumber: "172742", nombre: "PUCP - PONTIFICIA UNIVERSIDAD CATÓLICA DEL PERÚ", ruc: "20155945860" },
      { partyId: "3", partyNumber: "1464107", nombre: "Otra", ruc: "20155945860" },
    ]);
    assert.equal(c?.partyNumber, "172742");
  });
  it("sin cuentas, null", () => assert.equal(cuentaMasAntigua([]), null));
});
