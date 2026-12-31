import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ESTADOS_REINTENTO_AUTOMATICO, ETAPAS, PASOS, contactoPrevio, esLeadBloqueadoPorOracle, etapaDe, infoFicha, nombreFormulario, origenSolicitud, resumenEvento, textoOrigen, tipoAccionDePayload, formularioDePayload } from "./eloqua-oracle";

describe("ETAPAS: la vista principal del lienzo", () => {
  it("son 5", () => assert.equal(ETAPAS.length, 5));
  it("cubren todos los pasos, sin repetir ninguno", () => {
    const enEtapas = ETAPAS.flatMap((e) => e.pasos);
    assert.equal(new Set(enEtapas).size, enEtapas.length, "hay un paso repetido");
    assert.deepEqual([...enEtapas].sort(), PASOS.map((p) => p.id).sort());
  });
  it("etapaDe ubica cada paso en la suya", () => {
    assert.equal(etapaDe("VALIDAR_TELEFONO"), "ENTRADA");
    assert.equal(etapaDe("NOTIFICAR_RUC"), "IDENTIDAD");
    assert.equal(etapaDe("UNIFICAR_CONTACTOS"), "CONTACTO");
    assert.equal(etapaDe("REGLA_RULETA"), "LEAD");
    assert.equal(etapaDe("FINALIZAR"), "INFOBIP_CIERRE");
  });
});

describe("tarjeta de la ficha en el lienzo", () => {
  it("resume un evento en una línea: paso, resultado, duración y el porqué", () => {
    assert.equal(resumenEvento({ paso: "VALIDAR_TELEFONO", resultado: "OK", duracion_ms: 17200, detalle: { valido: true } }), "Validar teléfono · OK · 17.2 s · válido");
    assert.match(resumenEvento({ paso: "VALIDAR_DNI", resultado: "ERROR", duracion_ms: 5300, detalle: { motivo: "No se pudo leer el padrón" } }), /Validar DNI · ERROR · 5.3 s · No se pudo leer el padrón/);
    assert.ok(resumenEvento({ paso: "CREAR_LEAD", resultado: "ERROR", duracion_ms: null, detalle: { error: "x".repeat(200) } }).length <= 90);
  });
  it("datos básicos de la fila: nombre, programas y nota, desde los campos sueltos o el payload", () => {
    const base = { id: 1, dni: "73040421", estado: "PENDIENTE" as const, paso_actual: null, error_paso: null, error_motivo: null, recibido_at: "2026-12-03T14:00:00Z" };
    assert.deepEqual(infoFicha({ ...base, nombre: "Andre", apellido: "Zambrano  Cueva", programa: "111::222", observacion: " Caso 01 " }), { nombre: "Andre Zambrano Cueva", correo: "", programa: "111, 222", recibido: base.recibido_at, observacion: "Caso 01", origen: "Más info · Sin fuente" });
    assert.equal(infoFicha({ ...base, payload: { FirstName: "Sofía", LastName: "Demo" } }).nombre, "Sofía Demo");
    assert.equal(infoFicha({ ...base, correo: " a@b.pe " }).correo, "a@b.pe");
    assert.equal(infoFicha({ ...base, payload: { EmailAddress: "c@d.pe" } }).correo, "c@d.pe");
    assert.equal(infoFicha(base).nombre, "Sin nombre");
    assert.equal(infoFicha({ ...base, fuente: "WHATSAPP", detalle: "MÁS INFORMACIÓN ", formulario: null }).origen, "Más info · WHATSAPP / MÁS INFORMACIÓN");
    assert.equal(infoFicha({ ...base, payload: { EloquaFuente_c: "PAGINA_WEB", CTREloquaTipoDeFormulario_c: "ADMISION" } }).origen, "Admisión · PAGINA_WEB");
  });
});

describe("origenSolicitud: de dónde viene la solicitud", () => {
  it("lee Fuente, Detalle, formulario y campaña; sin formulario es MASINFO", () => {
    assert.deepEqual(origenSolicitud({ EloquaFuente_c: " WHATSAPP", EloquaDetalle_c: "MÁS INFORMACIÓN ", EloquaUTMCampaignName_c: "MBA 26-3" }), {
      fuente: "WHATSAPP",
      detalle: "MÁS INFORMACIÓN",
      formulario: "MASINFO",
      campana: "MBA 26-3",
    });
    assert.equal(origenSolicitud({ CTREloquaTipoDeFormulario_c: "admision" }).formulario, "ADMISION");
  });
  it("trata como vacío lo que Eloqua no reemplazó (@{…}@)", () => {
    const o = origenSolicitud({ EloquaFuente_c: "@{C_Sales_cloud_fuente1}@", EloquaDetalle_c: "@{C_Sales___Cloud___Detalle1}@ ", CTREloquaTipoDeFormulario_c: "@{C_Tipo_de_Formulario1}@" });
    assert.deepEqual(o, { fuente: "", detalle: "", formulario: "MASINFO", campana: "" });
    assert.equal(textoOrigen(o), "Sin fuente");
  });
  it("sin tipo de formulario, el Detalle dice si es admisión (webhooks de admisión, 23/12/2026)", () => {
    assert.equal(formularioDePayload({ CTREloquaTipoDeFormulario_c: "", EloquaDetalle_c: "ADMISIÓN" }), "ADMISION");
    assert.equal(formularioDePayload({ EloquaDetalle_c: "MÁS INFORMACIÓN " }), "MASINFO");
    assert.equal(formularioDePayload({ CTREloquaTipoDeFormulario_c: "MASINFO", EloquaDetalle_c: "ADMISIÓN" }), "MASINFO");
    assert.equal(formularioDePayload({ CTREloquaTipoDeFormulario_c: "@{C_Tipo1}@", EloquaDetalle_c: "Admision" }), "ADMISION");
    assert.equal(formularioDePayload({ EloquaDetalle_c: "IN LEAD ADS" }), "MASINFO");
    assert.equal(infoFicha({ id: 1, dni: "12345678", estado: "ERROR", paso_actual: null, error_paso: null, error_motivo: null, recibido_at: "2026-12-20T14:41:00Z", fuente: "EMAIL_DIRECTO", detalle: "ADMISIÓN", formulario: "" }).origen, "Admisión · EMAIL_DIRECTO / ADMISIÓN");
  });
  it("arma el texto y el nombre del formulario", () => {
    assert.equal(textoOrigen({ fuente: "PAUTA", detalle: "" }), "PAUTA");
    assert.equal(nombreFormulario("ADMISION"), "Admisión");
    assert.equal(nombreFormulario("OTRO"), "OTRO");
  });
});

describe("tipoAccionDePayload: un solo JSON con y sin link de asesor", () => {
  it("usa CTRTipoDeAccion_c si viene; si no, TR_VENTAS cuando trae asesor del link", () => {
    assert.equal(tipoAccionDePayload({ CTRTipoDeAccion_c: "TR_MARKETING", CTREloquaRDV_c: "300000026979342" }), "TR_MARKETING");
    assert.equal(tipoAccionDePayload({ CTRTipoDeAccion_c: "", CTREloquaRDV_c: "300000026979342" }), "TR_VENTAS");
    assert.equal(tipoAccionDePayload({ CTREloquaRDV_c: "  " }), "");
    assert.equal(tipoAccionDePayload({}), "");
  });
});

describe("reintento automático", () => {
  it("nunca toma lo que espera al cliente ni lo que ya terminó", () => {
    for (const e of ["EN_ESPERA", "SIN_CONTACTO", "DESCARTADO", "OK"] as const) assert.ok(!ESTADOS_REINTENTO_AUTOMATICO.includes(e), e);
    assert.ok(ESTADOS_REINTENTO_AUTOMATICO.includes("ERROR"));
  });
  it("no vuelve a escribirle al cliente por lo ya validado; lo que dio falso sí se repite", () => {
    assert.deepEqual(contactoPrevio({ correo_valido: true, telefono_valido: true }), { correoPrevio: true, telefonoPrevio: true });
    assert.deepEqual(contactoPrevio({ correo_valido: false, telefono_valido: true }), { telefonoPrevio: true });
    assert.deepEqual(contactoPrevio({ correo_valido: null }), {});
  });
});

describe("unificar duplicados: leads antiguos que Oracle no deja mover", () => {
  it("solo ese rechazo de Oracle deja seguir; lo demás sigue siendo error", () => {
    assert.equal(esLeadBloqueadoPorOracle("Oracle CRM respondió 400: La actividad seleccionada no corresponde con el Estado Calificada"), true);
    assert.equal(esLeadBloqueadoPorOracle("Oracle CRM respondió 400: El postulante ya está registrado al programa elegido"), false);
    assert.equal(esLeadBloqueadoPorOracle("Oracle CRM respondió 503: Service Unavailable"), false);
    assert.equal(esLeadBloqueadoPorOracle("Oracle CRM respondió 500: La actividad seleccionada no corresponde con el Estado Calificada"), false);
    assert.equal(esLeadBloqueadoPorOracle("The operation was aborted due to timeout"), false);
  });
});
