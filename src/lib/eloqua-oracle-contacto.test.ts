import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FECHA_NACIMIENTO_POR_DEFECTO,
  MARCAS_VALIDACION,
  marcasDe,
  NOTA_SOAP,
  camposCrearContacto,
  escribirConRespaldo,
  companiaDelContacto,
  culpable,
  datosContactoDeSolicitud,
  escribirCambios,
  personaNueva,
  planActualizarContacto,
  resumenCampos,
  rucDelContacto,
  traducirErrorOracle,
  valorDeCampo,
  type Cambio,
  type DatosContacto,
} from "./eloqua-oracle-contacto";
import { CAMPOS_CONTACTO_EXTRA, FORMULARIOS, payloadDeFormulario } from "./eloqua-oracle-formularios";
import type { ContactoDetalle } from "./oracle-crm";

const EXTRA = { programa: "300000112825118", celularPorDefecto: "51925934629" };
const campo = (llave: string) => CAMPOS_CONTACTO_EXTRA.find((c) => c.llave === llave)!;

function contacto(parcial: Partial<ContactoDetalle> = {}, actuales: Record<string, unknown> = {}): ContactoDetalle {
  return {
    partyId: "1",
    partyNumber: "1099550",
    nombres: "Zambrano Cueva Andre",
    apellidoPaterno: "",
    apellidoMaterno: "",
    documento: "73040421",
    correo: "andre.zambrano.cueva@gmail.com",
    celular: "51925934629",
    noEmail: false,
    noLlamar: false,
    noContactar: false,
    bloqueado: false,
    controlEloqua: false,
    actuales,
    cuentaPartyNumber: "",
    cuentaNombre: "",
    ...parcial,
  };
}

function datos(parcial: Partial<DatosContacto> = {}): DatosContacto {
  return {
    dni: "73040421",
    nombres: "Zambrano Cueva Andre",
    apellidoPaterno: " ",
    apellidoMaterno: "",
    identidadValidada: true,
    correo: "andre.zambrano.cueva@gmail.com",
    correoValido: true,
    celular: "51925934629",
    telefonoValido: true,
    extras: {},
    ...parcial,
  };
}

describe("valorDeCampo", () => {
  it("booleanos desde varias formas", () => {
    const c = campo("PersonDEO_CTREresEgresadoPUCP_c");
    assert.equal(valorDeCampo(c, true), true);
    assert.equal(valorDeCampo(c, "Y"), true);
    assert.equal(valorDeCampo(c, "false"), false);
    assert.equal(valorDeCampo(c, "quizás"), undefined);
  });
  it("enteros y fechas", () => {
    assert.equal(valorDeCampo(campo("PersonDEO_CTRAniosdeexperiencia_c"), "7"), 7);
    assert.equal(valorDeCampo(campo("DateOfBirth"), "02/24/2000"), "2000-02-24");
    assert.equal(valorDeCampo(campo("DateOfBirth"), "31/31/2000"), undefined);
  });
  it("vacío = no vino", () => assert.equal(valorDeCampo(campo("JobTitle"), ""), undefined));
  it("sin reemplazar o armado sin datos = no vino (no pisa el valor de Oracle)", () => {
    const anioMes = campo("PersonDEO_CTRAnioMesquefinalizoEstuSupe_c");
    assert.equal(valorDeCampo(anioMes, " /"), undefined);
    assert.equal(valorDeCampo(anioMes, "@{C_AD___ANo1}@ /@{C_AD___Mes1}@"), undefined);
    assert.equal(valorDeCampo(anioMes, "2019 /@{C_AD___Mes1}@"), undefined);
    assert.equal(valorDeCampo(anioMes, "2019/08"), "2019/08");
    assert.equal(valorDeCampo(campo("JobTitle"), "@{C_Title}@"), undefined);
  });
});

describe("datosContactoDeSolicitud", () => {
  it("RUC: llega en CTRRUC_c y ruc (Eloqua manda los dos) y se guarda también en el contacto (PersonDEO_CTRRUC_c)", () => {
    const d = datosContactoDeSolicitud({ ruc: "20155945860 ", CTRRUC_c: "20155945860 " }, "73040421", null, null);
    assert.equal(d.extras?.PersonDEO_CTRRUC_c, "20155945860");
    assert.equal(planActualizarContacto(contacto(), d).campos.PersonDEO_CTRRUC_c, "20155945860");
    // Solo la llave nueva, o solo la anterior: igual.
    assert.equal(rucDelContacto({ CTRRUC_c: "10730404211" }), "10730404211");
    assert.equal(rucDelContacto({ ruc: "20155945860" }), "20155945860");
    // El validado por la identidad manda; un campo de Eloqua sin reemplazar o incompleto no se escribe.
    assert.equal(rucDelContacto({ CTRRUC_c: "20 155 945 860", _identidad: { ruc: "20155945860", ruc_validado: true } }), "20155945860");
    assert.equal(rucDelContacto({ ruc: "@{C_AD_RUC_NIT}@", CTRRUC_c: "@{C_AD_RUC_NIT}@" }), "");
    assert.equal(rucDelContacto({ CTRRUC_c: "2015594" }), "");
    assert.equal(datosContactoDeSolicitud({ PersonDEO_CTRRUC_c: "basura" }, "73040421", null, null).extras?.PersonDEO_CTRRUC_c, undefined);
  });
  it("Compañía = «Empresa - RUC»: razón social de SUNAT si el RUC se validó; si no, lo escrito sin el RUC pegado", () => {
    const validado = { _identidad: { ruc: "20414766308", ruc_validado: true, razon_social: "SODEXO PERU S.A.C." } };
    // Casos reales de Prod (17/12/2026).
    assert.equal(companiaDelContacto({ empresa: "Sodexo - 20414766308", CTRRUC_c: "20414766308 ", ...validado }), "SODEXO PERU S.A.C. - 20414766308");
    assert.equal(companiaDelContacto({ empresa: "Sodexo - 20414766308", CTRRUC_c: "20414766308 " }), "Sodexo - 20414766308");
    assert.equal(companiaDelContacto({ empresa: "flexo Navarrete", CTRRUC_c: "20609717697 " }), "flexo Navarrete - 20609717697");
    assert.equal(companiaDelContacto({ empresa: "SOLER PALAU PERU/20566343631", CTRRUC_c: " " }), "SOLER PALAU PERU - 20566343631");
    assert.equal(companiaDelContacto({ empresa: "INTERBANK/", CTRRUC_c: " " }), "INTERBANK");
    assert.equal(companiaDelContacto({ empresa: "Petroperu S.A. ", CTRRUC_c: " " }), "Petroperu S.A.");
    // La razón social oficial solo si es del mismo RUC.
    assert.equal(companiaDelContacto({ empresa: "PUCP", CTRRUC_c: "20155945860", _identidad: { ruc: "20155945860", ruc_validado: true, razon_social: "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU" } }), "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU - 20155945860");
    // Sin nombre, o sin reemplazar por Eloqua: no se escribe (no borra lo que haya).
    assert.equal(companiaDelContacto({ empresa: "@{C_Company}@", CTRRUC_c: "@{C_AD___RUC___NIT_de_la_Empresa1}@ " }), "");
    assert.equal(companiaDelContacto({ CTRRUC_c: "20155945860" }), "");
    assert.equal(companiaDelContacto({ empresa: "20155945860" }), "");
    // 80 caracteres como máximo: se recorta el nombre, nunca el RUC.
    const largo = companiaDelContacto({ empresa: "A".repeat(120), CTRRUC_c: "20155945860" });
    assert.equal(largo.length, 80);
    assert.ok(largo.endsWith(" - 20155945860"));
    // Va al contacto y al plan de actualización.
    const d = datosContactoDeSolicitud({ empresa: "BCP - 20100047218", CTRRUC_c: "20100047218 " }, "73040421", null, null);
    assert.equal(d.extras?.PersonDEO_CTRCompania_c, "BCP - 20100047218");
    assert.equal(planActualizarContacto(contacto(), d).campos.PersonDEO_CTRCompania_c, "BCP - 20100047218");
    assert.equal(datosContactoDeSolicitud({}, "73040421", null, null).extras?.PersonDEO_CTRCompania_c, undefined);
  });
  it("al crear, el tipo queda fijo en Cliente potencial (ZCA_PROSPECT); al actualizar no se toca", () => {
    const d = datosContactoDeSolicitud({}, "73040421", null, null);
    assert.equal(planActualizarContacto(contacto({}, { Type: null }), d, { creando: true }).campos.Type, "ZCA_PROSPECT");
    const yaPuesto = planActualizarContacto(contacto({}, { Type: "ZCA_PROSPECT" }), d, { creando: true });
    assert.equal(yaPuesto.campos.Type, undefined);
    assert.ok(yaPuesto.filas.some((f) => f.etiqueta === "Tipo" && f.resultado === "sin cambio"));
    assert.equal(planActualizarContacto(contacto({}, { Type: "ZCA_CUSTOMER" }), d).campos.Type, undefined);
  });
  it("identidad de la API de RENIEC: nombres y apellidos separados, cada uno en su campo", () => {
    const p = { _identidad: { dni: "73040421", nombres: "André", apellido_paterno: "Zambrano", apellido_materno: "Cueva", dni_validado: true, nombre_validado: true } };
    const d = datosContactoDeSolicitud(p, "73040421", true, true);
    assert.deepEqual([d.nombres, d.apellidoPaterno, d.apellidoMaterno], ["André", "Zambrano", "Cueva"]);
    const persona = personaNueva(d);
    assert.deepEqual([persona.nombres, persona.apellidoPaterno, persona.apellidoMaterno], ["André", "Zambrano", "Cueva"]);
  });
  it("con identidad del padrón (nombre junto): todo el nombre en Nombres y un espacio en Apellido paterno", () => {
    const p = { ...payloadDeFormulario("MASINFO_EE", FORMULARIOS.MASINFO_EE.prueba, EXTRA), _identidad: { dni: "73040421", nombres: "Zambrano Cueva André", dni_validado: true, nombre_validado: true } };
    const d = datosContactoDeSolicitud(p, "73040421", true, true);
    assert.equal(d.nombres, "Zambrano Cueva André");
    assert.equal(d.apellidoPaterno, " ");
    assert.equal(d.apellidoMaterno, "");
    assert.equal(d.identidadValidada, true);
    assert.equal(d.extras?.Country, "PE");
    assert.deepEqual(d.noEscritas, ["CTRCanalDeAtencion"]);
  });
  it("sin identidad: el nombre y los apellidos que escribió la persona", () => {
    const p = payloadDeFormulario("ADMISION_EE", FORMULARIOS.ADMISION_EE.prueba, EXTRA);
    const d = datosContactoDeSolicitud(p, "73040421", true, true);
    assert.equal(d.nombres, "Andre");
    assert.equal(d.apellidoPaterno, "Zambrano");
    assert.equal(d.apellidoMaterno, "Cueva");
    assert.equal(d.fechaNacimiento, "2000-02-24");
    assert.equal(d.tipoDocumento, "DNI");
    assert.equal(d.ruc, undefined, "el RUC solo cuenta si la identidad lo validó");
    assert.equal(d.empresa, "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU");
  });
  it("RUC validado por la identidad → ruc y razón social para la cuenta", () => {
    const p = { ...payloadDeFormulario("ADMISION_EE", FORMULARIOS.ADMISION_EE.prueba, EXTRA), _identidad: { ruc: "20155945860", razon_social: "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU", ruc_validado: true } };
    const d = datosContactoDeSolicitud(p, "73040421", true, true);
    assert.equal(d.ruc, "20155945860");
    assert.equal(d.razonSocial, "PONTIFICIA UNIVERSIDAD CATOLICA DEL PERU");
  });
});

describe("planActualizarContacto", () => {
  it("lo más reciente gana y solo se envía lo que cambió", () => {
    const c = contacto({}, { PersonDEO_CTRGradoacademico_c: "Bachiller", JobTitle: "Asistente", Country: "PE" });
    const p = planActualizarContacto(c, datos({ extras: { PersonDEO_CTRGradoacademico_c: "Magister", JobTitle: "Asistente", Country: "PE" } }));
    assert.deepEqual(p.campos, { PersonDEO_CTRGradoacademico_c: "Magister" });
    assert.ok(p.filas.some((f) => f.etiqueta === "Cargo" && f.resultado === "sin cambio"));
  });
  it("un campo que no vino no borra lo que hay en Oracle", () => {
    const c = contacto({}, { JobTitle: "Gerente" });
    const p = planActualizarContacto(c, datos({ extras: {} }));
    assert.equal(p.campos.JobTitle, undefined);
  });
  it("la fecha real reemplaza a 2000-01-01", () => {
    const c = contacto({}, { DateOfBirth: FECHA_NACIMIENTO_POR_DEFECTO });
    const p = planActualizarContacto(c, datos({ extras: { DateOfBirth: "2000-02-24" } }));
    assert.equal(p.campos.DateOfBirth, "2000-02-24");
  });
  it("sin cambios no envía nada", () => {
    const p = planActualizarContacto(contacto(), datos());
    assert.deepEqual(p.campos, {});
    assert.equal(p.cambios.length, 0);
  });
  it("identidad: Apellido paterno pasa a un espacio; un espacio cuenta igual que vacío", () => {
    const conApellido = planActualizarContacto(contacto({ apellidoPaterno: "Zambrano" }), datos());
    assert.equal(conApellido.campos.LastName, " ");
    const yaVacio = planActualizarContacto(contacto({ apellidoPaterno: "" }), datos());
    assert.equal(yaVacio.campos.LastName, undefined);
  });
  it("datos bloqueados: DNI y nombre no se tocan", () => {
    const p = planActualizarContacto(contacto({ bloqueado: true, nombres: "Otro" }), datos());
    assert.equal(p.campos.FirstName, undefined);
    assert.ok(p.filas.some((f) => f.resultado === "no enviado" && /bloqueados/.test(f.motivo ?? "")));
  });
  it("correo inválido no pisa el de Oracle y queda el motivo", () => {
    const p = planActualizarContacto(contacto(), datos({ correo: "malo@gmial.con", correoValido: false }));
    assert.equal(p.campos.EmailAddress, undefined);
    assert.ok(p.filas.some((f) => f.etiqueta === "Correo" && f.resultado === "no enviado"));
  });
  it("valor fuera de la lista de Oracle: no se envía y dice cuál y por qué", () => {
    const listas = new Map([["PersonDEO_LOVVA_For_CTRGradoacademico_c", new Set(["Bachiller", "Magister"])]]);
    const p = planActualizarContacto(contacto(), datos({ extras: { PersonDEO_CTRGradoacademico_c: "Licenciatura X" } }), { listas });
    assert.equal(p.campos.PersonDEO_CTRGradoacademico_c, undefined);
    const f = p.filas.find((x) => x.etiqueta === "Grado académico")!;
    assert.equal(f.resultado, "no enviado");
    assert.match(f.motivo!, /no está en la lista de Oracle/);
  });
  it("cuenta del RUC: cambia si es otra y es esencial", () => {
    const cuenta = { partyId: "9", partyNumber: "172742", nombre: "PUCP", ruc: "20155945860" };
    const p = planActualizarContacto(contacto({ cuentaPartyNumber: "193777" }), datos(), { cuenta });
    const c = p.cambios.find((x) => x.etiqueta === "Cuenta (empresa del RUC)")!;
    assert.deepEqual(c.campos, { AccountPartyNumber: "172742" });
    assert.equal(c.esencial, true);
    const igual = planActualizarContacto(contacto({ cuentaPartyNumber: "172742" }), datos(), { cuenta });
    assert.equal(igual.campos.AccountPartyNumber, undefined);
  });
  it("al crear: sin identidad, sin repetir tipo de documento ni fecha", () => {
    const p = planActualizarContacto(contacto({ correo: "", celular: "" }), datos({ extras: { DateOfBirth: "2000-02-24", PersonDEO_CTRTipodedocumento_c: "DNI" } }), { creando: true });
    assert.equal(p.campos.FirstName, undefined);
    assert.equal(p.campos.DateOfBirth, undefined);
    assert.equal(p.campos.PersonDEO_CTRTipodedocumento_c, undefined);
    assert.equal(p.campos.EmailAddress, "andre.zambrano.cueva@gmail.com");
  });
  it("sin dirección en Oracle: país, ciudad y distrito no se envían y dicen por qué (Oracle da 500)", () => {
    const p = planActualizarContacto(contacto({}, { Country: null }), datos({ extras: { Country: "PE", Province: "Lima", City: "San Miguel", JobTitle: "Analista" } }));
    assert.deepEqual(p.campos, { JobTitle: "Analista" });
    assert.equal(p.filas.filter((f) => /no tiene dirección/.test(f.motivo ?? "")).length, 3);
  });
  it("con dirección: el país sí se actualiza", () => {
    const p = planActualizarContacto(contacto({}, { Country: "PE" }), datos({ extras: { Country: "CL" } }));
    assert.equal(p.campos.Country, "CL");
  });
  it("lo que llega sin campo en Oracle (moneda, canal) queda anotado", () => {
    const p = planActualizarContacto(contacto(), datos({ noEscritas: ["CTRMonedaSalario", "CTRCanalDeAtencion"] }));
    assert.equal(p.filas.filter((f) => f.resultado === "no enviado").length, 2);
  });
  it("dirección: Address1 (llave anterior) o AddressLine1 van a AddressLine1, solo si el contacto tiene dirección", () => {
    for (const llave of ["Address1", "AddressLine1"]) {
      const d = datosContactoDeSolicitud({ [llave]: " Av. Universitaria 1801 " }, "73040421", null, null);
      assert.equal(d.extras?.AddressLine1, "Av. Universitaria 1801");
      assert.deepEqual(d.noEscritas, []);
      assert.equal(planActualizarContacto(contacto({}, { Country: "PE" }), d).campos.AddressLine1, "Av. Universitaria 1801");
      const sin = planActualizarContacto(contacto(), d);
      assert.equal(sin.campos.AddressLine1, undefined);
      assert.match(sin.filas.find((f) => f.etiqueta === "Dirección")?.motivo ?? "", /no tiene dirección/);
    }
  });
});

describe("escribirCambios: aísla lo que Oracle rechace", () => {
  const cambios: Cambio[] = [
    { campos: { JobTitle: "Analista" }, etiqueta: "Cargo", mostrar: "Analista" },
    { campos: { DateOfBirth: "2000-13-45" }, etiqueta: "Fecha de nacimiento", mostrar: "2000-13-45" },
    { campos: { PersonDEO_CTRIndustria_c: "Educación" }, etiqueta: "Industria", mostrar: "Educación" },
    { campos: { Country: "PE" }, etiqueta: "País de residencia", mostrar: "PE" },
  ];

  it("todo bien: una sola llamada", async () => {
    let llamadas = 0;
    const filas = await escribirCambios(cambios, async () => {
      llamadas++;
    });
    assert.equal(llamadas, 1);
    assert.ok(filas.every((f) => f.resultado === "escrito"));
  });

  it("un campo malo: se guardan los demás y el malo dice por qué", async () => {
    const escritos: string[] = [];
    const filas = await escribirCambios(cambios, async (campos) => {
      if ("DateOfBirth" in campos) throw new Error("Oracle CRM respondió 400: Provide a valid value for DateOfBirth.");
      escritos.push(...Object.keys(campos));
    });
    assert.deepEqual(escritos.sort(), ["Country", "JobTitle", "PersonDEO_CTRIndustria_c"]);
    const mala = filas.find((f) => f.etiqueta === "Fecha de nacimiento")!;
    assert.equal(mala.resultado, "falló");
    assert.match(mala.motivo!, /no aceptó el valor de «Fecha de nacimiento»/);
    assert.match(mala.original!, /DateOfBirth/);
    assert.equal(filas.filter((f) => f.resultado === "escrito").length, 3);
    assert.match(resumenCampos(filas)!, /1 de 4 campo\(s\) no se guardaron: Fecha de nacimiento/);
  });

  it("falla esencial queda marcada", async () => {
    const filas = await escribirCambios([{ campos: { AccountPartyNumber: "1" }, etiqueta: "Cuenta (empresa del RUC)", mostrar: "1", esencial: true }], async () => {
      throw new Error("Oracle CRM respondió 400: algo");
    });
    assert.equal(filas[0].resultado, "falló");
    assert.equal(filas[0].esencial, true);
  });

  it("sin cambios no llama a Oracle", async () => {
    let llamadas = 0;
    assert.deepEqual(await escribirCambios([], async () => void llamadas++), []);
    assert.equal(llamadas, 0);
  });
});

describe("escribirConRespaldo: REST y, si falla, SOAP para los campos de la persona", () => {
  const rest500 = async () => {
    throw new Error("Oracle CRM respondió 500: ");
  };
  it("REST bien: no toca SOAP y no deja nota", async () => {
    let soap = 0;
    const nota = await escribirConRespaldo("1", "9", { JobTitle: "x" }, async () => {}, async () => void soap++);
    assert.equal(nota, undefined);
    assert.equal(soap, 0);
  });
  it("REST 500 en campos propios: reintenta por SOAP y lo anota", async () => {
    let enviados: Record<string, unknown> = {};
    const nota = await escribirConRespaldo("1", "9", { PersonDEO_CTRGradoacademico_c: "Bachiller", PersonDEO_CTRExalumno_c: true }, rest500, async (_id, c) => void (enviados = c));
    assert.equal(nota, NOTA_SOAP);
    assert.deepEqual(enviados, { PersonDEO_CTRGradoacademico_c: "Bachiller", PersonDEO_CTRExalumno_c: true });
  });
  it("REST falla con campos que no son de la persona: no intenta SOAP y propaga el error", async () => {
    let soap = 0;
    await assert.rejects(escribirConRespaldo("1", "9", { EmailAddress: "a@b.c", PersonDEO_CTRGradoacademico_c: "X" }, rest500, async () => void soap++), /500/);
    assert.equal(soap, 0);
  });
  it("si el SOAP también falla, el error que sale es el del SOAP (explica mejor)", async () => {
    await assert.rejects(
      escribirConRespaldo("1", "9", { PersonDEO_CTRGradoacademico_c: "X" }, rest500, async () => {
        throw new Error("Oracle CRM respondió 500 (SOAP): el valor X no es válido");
      }),
      /SOAP\): el valor X no es válido/,
    );
  });
  it("con escribirCambios: los campos propios se guardan por SOAP y el resto por REST", async () => {
    const restEscritos: string[] = [];
    const soapEscritos: string[] = [];
    const filas = await escribirCambios(
      [
        { campos: { JobTitle: "Analista" }, etiqueta: "Cargo", mostrar: "Analista" },
        { campos: { PersonDEO_CTRGradoacademico_c: "Bachiller" }, etiqueta: "Grado académico", mostrar: "Bachiller" },
        { campos: { PersonDEO_CTRExalumno_c: true }, etiqueta: "¿Estudió en PUCP o CENTRUM?", mostrar: "sí" },
      ],
      (campos) =>
        escribirConRespaldo(
          "1",
          "9",
          campos,
          async (_n, c) => {
            if (Object.keys(c).some((k) => k.startsWith("PersonDEO_"))) throw new Error("Oracle CRM respondió 500: ");
            restEscritos.push(...Object.keys(c));
          },
          async (_id, c) => void soapEscritos.push(...Object.keys(c)),
        ),
    );
    assert.ok(filas.every((f) => f.resultado === "escrito"));
    assert.deepEqual(restEscritos, ["JobTitle"]);
    assert.deepEqual(soapEscritos.sort(), ["PersonDEO_CTRExalumno_c", "PersonDEO_CTRGradoacademico_c"]);
    assert.equal(filas.find((f) => f.etiqueta === "Grado académico")!.motivo, NOTA_SOAP);
  });
});

describe("traducirErrorOracle", () => {
  const casos: [string, RegExp][] = [
    ["Oracle CRM respondió 400: El número de documento 73040421 ya está en uso", /ya lo tiene otro contacto/],
    ["JBO-...valDNI_ErrorMsg: El número de documento debe ser de formato numérico.", /solo puede tener números/],
    ["Oracle CRM respondió 400: Provide a valid value for DateOfBirth.", /no aceptó el valor de DateOfBirth/],
    ["Se necesita el atributo DateOfBirth en PersonDEO", /exige un dato que no vino: DateOfBirth/],
    ["Oracle CRM respondió 401: Unauthorized", /credenciales o permisos/],
    ["Oracle CRM respondió 404: ", /no encontró el registro/],
    ["Oracle CRM respondió 503: Service Unavailable", /no respondió a tiempo/],
    ["The operation was aborted due to timeout", /no respondió a tiempo/],
    ["Oracle CRM respondió 400: SincronizarInfobip ... RestConnectionException, msg=JBO-57001", /servicio que usa por dentro falló/],
    ["Oracle CRM respondió 500: ", /error interno \(500\) sin dar el motivo/],
    ["algo raro", /Oracle rechazó el cambio/],
  ];
  for (const [msg, esperado] of casos) it(msg.slice(0, 60), () => assert.match(traducirErrorOracle(msg).motivo, esperado));
  it("conserva el original", () => assert.equal(traducirErrorOracle("algo raro").original, "algo raro"));
  it("usa la etiqueta del campo si la hay", () => assert.match(traducirErrorOracle("Provide a valid value for X", "Cargo").motivo, /«Cargo»/));
  it("500 sin texto al escribir un campo = Oracle rechazó ese valor (no un problema temporal)", () =>
    assert.match(traducirErrorOracle("Oracle CRM respondió 500: ", "País de residencia").motivo, /rechazó el valor de «País de residencia» sin dar el motivo/));
});

describe("culpable", () => {
  it("encuentra el campo que Oracle rechazó", () => {
    assert.equal(culpable("Fallo al validar el atributo CTRNrodedocumento_c con el valor 1 El número de documento 1 ya está en uso"), "N° de documento");
    assert.equal(culpable("Se necesita el atributo DateOfBirth"), "Fecha de nacimiento");
    assert.equal(culpable("algo sin campo"), "");
  });
});

describe("personaNueva / camposCrearContacto", () => {
  it("sin fecha → 2000-01-01; con identidad, apellido un espacio; tipo DNI por 8 dígitos", () => {
    const p = personaNueva(datos());
    assert.equal(p.fechaNacimiento, FECHA_NACIMIENTO_POR_DEFECTO);
    assert.equal(p.apellidoPaterno, " ");
    assert.equal(p.tipoDocumento, "DNI");
    assert.equal(p.documento, "73040421");
  });
  it("con la fecha y el tipo del formulario", () => {
    const p = personaNueva(datos({ fechaNacimiento: "2000-02-24", tipoDocumento: "CE", dni: "001234567", apellidoPaterno: "Zambrano", identidadValidada: false }));
    assert.equal(p.fechaNacimiento, "2000-02-24");
    assert.equal(p.tipoDocumento, "CE");
    assert.equal(p.apellidoPaterno, "Zambrano");
  });
  it("la simulación muestra la persona por SOAP y lo que va después por REST", () => {
    const c = camposCrearContacto(datos({ ruc: "20155945860", extras: { JobTitle: "Analista", DateOfBirth: "2000-02-24" } }));
    assert.ok(c["1_persona_por_SOAP_createPerson"]);
    const rest = c["2_luego_por_REST_PATCH"] as Record<string, unknown>;
    assert.equal(rest.JobTitle, "Analista");
    assert.equal(rest.DateOfBirth, undefined);
    assert.match(String(rest.AccountPartyNumber), /20155945860/);
  });
});

describe("marcas de validación", () => {
  const base = { dni: "73040421", nombres: "ANDRE", apellidoPaterno: " ", apellidoMaterno: "", identidadValidada: true, correo: "a@b.pe", correoValido: true, celular: "51925934629", telefonoValido: false };
  it("identidad validada: DNI y nombre en true; correo y teléfono con su resultado; con fecha", () => {
    const m = marcasDe(base, new Date("2026-12-03T16:00:00Z"));
    assert.deepEqual(m, {
      [MARCAS_VALIDACION.dni]: true,
      [MARCAS_VALIDACION.nombre]: true,
      [MARCAS_VALIDACION.correo]: true,
      [MARCAS_VALIDACION.telefono]: false,
      [MARCAS_VALIDACION.fecha]: "2026-12-03T16:00:00.000Z",
    });
  });
  it("sin identidad validada no apaga las marcas de una validación anterior; con RUC validado, lo marca", () => {
    const m = marcasDe({ ...base, identidadValidada: false, ruc: "20155945860" });
    assert.equal(MARCAS_VALIDACION.dni in m, false);
    assert.equal(m[MARCAS_VALIDACION.ruc], true);
  });
  it("sin nada que marcar, no manda nada (ni la fecha)", () => {
    assert.deepEqual(marcasDe({ ...base, identidadValidada: false, correoValido: null, telefonoValido: null }), {});
  });
});
