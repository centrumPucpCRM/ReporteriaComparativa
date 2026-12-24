import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calcularContactabilidad } from "./contactabilidad";
import { MOTIVOS_BAJA, tipoAccionLegible, correoAsesor, enlaceConversacionInfobip, enlaceLeadCrm, etiquetasCanales, etiquetasInfo, fichaCliente, frasesResumen, mesDelPrograma, motivoSinChat, nombreCliente, nombreCorto, origenDe, tresLineas, type AvisoAsesor } from "./eloqua-oracle-aviso-asesor";

const aviso = (cambios: Partial<AvisoAsesor> = {}): AvisoAsesor => ({
  asesor: { nombre: "MARIA LOPEZ RAMOS", correo: "maria@pucp.edu.pe" },
  accion: "CREADO",
  via: "RULETA",
  programa: { codigo: "300000112518130", nombre: "Edex Estrategia 2026-1 - Abril - Comunicación Interna" },
  leadNumber: "2486899",
  cliente: { nombre: "ZAMBRANO CUEVA ANDRE", dni: "73040421", correo: "andre@ejemplo.com", celular: "51925934629", empresa: "", ruc: "" },
  origen: { fuente: "PAUTA", detalle: "TikTok" },
  formulario: "MASINFO",
  contacto: { telefonoValido: true, correoValido: true, identidadValidada: true, conversacionInfobip: "conv-123" },
  ...cambios,
});

describe("aviso al asesor (Notificar por correo)", () => {
  it("asunto del correo formal; cabecera con puntaje, título y frase; sin barra azul ni pie rojo; fondo gris", () => {
    const c = correoAsesor(aviso());
    assert.equal(c.asunto, "Solicitud de Información: 73040421 - Zambrano Cueva Andre (Pauta - TikTok)");
    assert.match(c.texto, /Andre Zambrano solicitó información\. Fácil de contactar\./);
    assert.match(c.texto, /\nHola, Maria:\n/);
    assert.match(correoAsesor(aviso({ accion: "ACTUALIZADO" })).texto, /Andre Zambrano volvió a pedir información/);
    assert.doesNotMatch(c.html, /#002f5f|#990000|ELOQUA - SOLICITUD DE CONTACTO/);
    assert.match(c.html, /<body style="margin:0;padding:0;background:#eef0f3">/);
    assert.match(c.html, /<meta charset="utf-8">/);
    assert.equal(correoAsesor(aviso({ origen: { fuente: "WHATSAPP", detalle: "" } })).asunto, "Solicitud de Información: 73040421 - Zambrano Cueva Andre (WhatsApp)");
    assert.equal(correoAsesor(aviso({ origen: { fuente: "", detalle: "" } })).asunto, "Solicitud de Información: 73040421 - Zambrano Cueva Andre");
    assert.equal(correoAsesor(aviso({ formulario: "ADMISION", origen: { fuente: "FACEBOOK", detalle: "FB LEAD ADS" } })).asunto, "Solicitud de Inscripción: 73040421 - Zambrano Cueva Andre (Facebook - Pauta digital)");
    // Link personalizado: el Detalle solo repite el formulario, así que va solo la fuente.
    assert.equal(correoAsesor(aviso({ formulario: "ADMISION", origen: { fuente: "WHATSAPP", detalle: "ADMISIÓN" } })).asunto, "Solicitud de Inscripción: 73040421 - Zambrano Cueva Andre (WhatsApp)");
    assert.equal(correoAsesor(aviso({ origen: { fuente: "EMAIL_DIRECTO", detalle: "MÁS INFORMACIÓN" } })).asunto, "Solicitud de Información: 73040421 - Zambrano Cueva Andre (Email directo)");
  });

  it("datos del cliente", () => {
    const c = correoAsesor(aviso());
    for (const t of ["Correo: andre@ejemplo.com", "Celular: +51 925934629", "DNI: 73040421", "Origen: PAUTA / TikTok"]) assert.ok(c.texto.includes(t), t);
    assert.match(c.html, /href="mailto:andre@ejemplo.com"/);
    assert.match(c.texto, /Es nuevo para ti \(por ruleta\): pidió información de Comunicación Interna \(abril\)\./);
  });

  it("resumen en palabras simples: celular, correo, DNI y plantilla de Infobip", () => {
    const f = frasesResumen(aviso());
    assert.match(f[0], /celular 51925934629 es válido: WhatsApp confirmó la entrega/);
    assert.match(f[1], /correo andre@ejemplo.com es válido/);
    assert.match(f[2], /DNI y su nombre se validaron/);
    assert.match(f[3], /Se le envió el saludo automático por WhatsApp desde Infobip \(conversación conv-123\)/);
  });

  it("lead que ya existía (y estaba dado de baja): no se envía plantilla y se dice", () => {
    const f = frasesResumen(aviso({ accion: "ACTUALIZADO", contacto: { telefonoValido: false, correoValido: false, identidadValidada: false, conversacionInfobip: "c9", dadoDeBaja: true } }));
    assert.match(f.join(" "), /no se pudo validar/);
    assert.match(f.join(" "), /no es válido/);
    assert.match(f.join(" "), /DNI no se validó/);
    assert.match(f.join(" "), /No se le envió la plantilla de WhatsApp porque ya tenía este lead registrado; su conversación en Infobip es c9/);
    assert.match(f.join(" "), /estaba dado de baja y se volvió a activar/);
  });

  it("con puntaje: título por nivel, contadores, oportunidades y por qué tiene ese puntaje", () => {
    const k = calcularContactabilidad({
      telefonoValido: true,
      correoValido: true,
      leads: [
        { numero: "1", estado: "RETIRED", rank: "HOT", motivoBaja: "NO_CONTACTABLE", grado: "GR2" },
        { numero: "2", estado: "CONVERTED", rank: "WARM", motivoBaja: "", grado: "GR2" },
      ],
      oportunidades: [{ numero: "9", estado: "OPEN", etapa: "1 - Interés", motivo: "", grado: "GR2" }],
    });
    const c = correoAsesor(aviso({ contactabilidad: k }));
    // 100 + 10 − 5 + 10 (2 leads no grado) + 5 (1 oportunidad no grado)
    assert.equal(k.puntaje, 120);
    // Umbrales del 22/11/2026: alta desde 120, media desde 30.
    assert.match(c.texto, /^120 · Muy buena oportunidad \(contactabilidad alta\)/);
    assert.doesNotMatch(c.texto + c.html, /escala/i);
    assert.match(c.texto, /2 solicitudes · 1 convertidas · 1 bajas/);
    assert.match(c.texto, /Su oportunidad está en etapa de interés\./);
    assert.match(c.texto, /POR QUÉ TIENE 120\n {2}\+100 celular y correo válidos\n {2}\+25 interés previo en programas\n {2}-5 1 baja por otro motivo/);
    assert.match(c.texto, /Ya pasó a oportunidad \*?\*?1 vez/);
    // El código de la conversación de Infobip va en amarillo.
    assert.match(c.html, /<span style="background:#fde047[^>]*>conv-123<\/span>/);
  });

  it("en 3 líneas: se enfría y qué preguntar, o celular no válido", () => {
    const k = calcularContactabilidad({ telefonoValido: true, correoValido: true, leads: Array.from({ length: 3 }, (_, i) => ({ numero: String(i), estado: "RETIRED", rank: "COOL", motivoBaja: "X", grado: "GR2" })), oportunidades: [] });
    const l = tresLineas(aviso({ accion: "ACTUALIZADO", contactabilidad: k, programa: { codigo: "1", nombre: "Edex Estrategia 2026-1 - Abril -Comunicación Interna III" } }));
    assert.deepEqual(l, ["Ya lo atiendes; vuelve por **Comunicación Interna** (abril).", "Le interesa este programa, pero **se ha enfriado en otras carteras 3 veces**.", "Pregúntale **qué lo frenó antes**, no le vuelvas a presentar el programa."]);
    const sinCel = tresLineas(aviso({ contactabilidad: k, contacto: { telefonoValido: false, correoValido: true, identidadValidada: true, conversacionInfobip: null } }));
    assert.match(sinCel[2], /escríbele por correo/);
    assert.match(correoAsesor(aviso({ contactabilidad: k })).html, /<b>se ha enfriado en otras carteras 3 veces<\/b>/);
  });

  it("lo que no vino no aparece (sin empresa, sin origen, sin nombre del asesor, sin puntaje)", () => {
    const c = correoAsesor(aviso({ asesor: { nombre: "", correo: "x@y.pe" }, origen: { fuente: "", detalle: "" }, contactabilidad: null }));
    assert.doesNotMatch(c.texto, /Empresa:|Origen:|POR QUÉ TIENE/);
    assert.match(c.texto, /\nHola:\n/);
    assert.match(c.html, /Sin puntaje/);
  });

  it("marcas ✓/✗ con el mismo texto (✓ lo tiene, ✗ no lo tiene) y etiquetas informativas", () => {
    assert.deepEqual(etiquetasCanales(aviso()).map((e) => `${e.ok ? "✓" : "✗"} ${e.texto}`), ["✓ Celular", "✓ Correo", "✓ DNI"]);
    const otro = aviso({ accion: "ACTUALIZADO", contacto: { telefonoValido: false, correoValido: null, identidadValidada: false, conversacionInfobip: "c9", dadoDeBaja: true } });
    assert.deepEqual(etiquetasCanales(otro).map((e) => `${e.ok ? "✓" : "✗"} ${e.texto}`), ["✗ Celular", "✗ Correo", "✗ DNI"]);
    assert.deepEqual(etiquetasInfo(otro), ["Ya tiene chat de WhatsApp", "Volvió a escribir", "Lead reactivado"]);
    assert.deepEqual(etiquetasInfo(aviso()), ["Saludo enviado por WhatsApp", "Lead nuevo"]);
  });

  it("nombre del cliente para el asesor: primer nombre y paterno; mes de la convocatoria", () => {
    assert.equal(nombreCliente("ZAMBRANO CUEVA ANDRE", true), "Andre Zambrano");
    assert.equal(nombreCliente("Andre Zambrano Cueva", false), "Andre Zambrano");
    assert.equal(mesDelPrograma("Edex Estrategia 2026-1 - Abril -Comunicación"), "abril");
    assert.equal(mesDelPrograma("MBA Gerencial"), "");
  });

  it("sin la tabla de últimos leads; botones Continuar su chat (azul) y Entrar al CRM (gris), sin Llamar", () => {
    const historialLeads = [{ numero: "2486899", estado: "RETIRED", rank: "COOL", motivoBaja: "", grado: "GR2", programa: "MBA", fecha: "2026-11-09T00:38:43+00:00" }];
    const k = calcularContactabilidad({ telefonoValido: true, correoValido: true, leads: historialLeads, oportunidades: [] });
    const c = correoAsesor(aviso({ leadNumber: "2486899", contactabilidad: k, historialLeads, enlaces: { infobip: "https://i/x", crm: "https://o/y" } }));
    assert.doesNotMatch(c.texto + c.html, /ÚLTIMOS 5 LEADS|CALIFICACIÓN/);
    assert.doesNotMatch(c.html, /Llamar|tel:/);
    assert.match(c.html, /href="https:\/\/i\/x"[^>]*>Continuar su chat<\/a>/);
    assert.match(c.html, /href="https:\/\/o\/y"[^>]*>Entrar al CRM<\/a>/);
    // Sin conversación: «Continuar su chat» sigue, apagado y sin enlace, con el motivo; sin enlace al CRM no hay botón.
    const sin = correoAsesor(aviso());
    assert.match(sin.html, /<div style="[^"]*color:#9ca3af[^"]*">Continuar su chat<div[^>]*>No se pudo crear la conversación en Infobip<\/div><\/div>/);
    assert.doesNotMatch(sin.html, /<a [^>]*>Continuar su chat/);
    assert.doesNotMatch(sin.html, /Entrar al CRM/);
    assert.match(sin.texto, /Continuar su chat: no disponible \(No se pudo crear la conversación en Infobip\)/);
  });

  it("ficha completa de lo que envió el cliente: en español, ordenada, sin llaves internas ni vacíos", () => {
    const payload = { CTRSalesPrograma_c: "300000112518130", dni: "73040421", FirstName: "Andre", _identidad: { x: 1 }, vacio: "", DateOfBirth: "1990-01-02", PersonDEO_CTRExalumno_c: true, OtroCampo: "x" };
    assert.deepEqual(fichaCliente(payload), [
      ["Nombres", "Andre"],
      ["Nro. de documento", "73040421"],
      ["Fecha de nacimiento", "1990-01-02"],
      ["¿Estudió en PUCP o CENTRUM?", "Sí"],
      ["Programa", "300000112518130"],
      ["OtroCampo", "x"],
    ]);
    const c = correoAsesor(aviso({ payload }));
    assert.match(c.html, /FICHA COMPLETA · LO QUE ENVIÓ EL CLIENTE/);
    assert.match(c.texto, /FICHA COMPLETA \(LO QUE ENVIÓ EL CLIENTE\)\n {2}Nombres: Andre/);
    assert.doesNotMatch(correoAsesor(aviso()).html, /FICHA COMPLETA/);
  });

  it("sin chat porque InfobipExt falló: motivo en palabras del asesor, aviso ámbar y botón apagado", () => {
    assert.equal(motivoSinChat("INFOBIP_PERSONA", "PERMANENTE"), "su celular no sirve para WhatsApp");
    assert.equal(motivoSinChat("INFOBIP_PERSONA", "TEMPORAL"), "Infobip no encontró ni pudo crear su ficha de cliente");
    assert.match(motivoSinChat("INFOBIP_CONVERSACION", "PERMANENTE"), /no pudo abrir el chat a tu nombre/);
    assert.equal(motivoSinChat("INFOBIP_LLAMADA", "VALIDACION"), "faltaban datos para abrir el chat");
    assert.equal(motivoSinChat("INFOBIP_LLAMADA", "TEMPORAL"), "Infobip no respondió");
    const contacto = { telefonoValido: false, correoValido: true, identidadValidada: true, conversacionInfobip: null, sinConversacion: "su celular no sirve para WhatsApp" };
    const c = correoAsesor(aviso({ contacto }));
    assert.match(c.html, /⚠ No se le pudo escribir por WhatsApp: su celular no sirve para WhatsApp. Escríbele por correo./);
    assert.match(c.texto, /⚠ No se le pudo escribir por WhatsApp: su celular no sirve para WhatsApp/);
    assert.doesNotMatch(c.html, /<a [^>]*>Continuar su chat/);
    assert.doesNotMatch(correoAsesor(aviso({ contacto: { ...contacto, conversacionInfobip: "x", sinConversacion: null } })).html, /No se le pudo escribir/);
  });

  it("ficha: «Programa» con el nombre y el código CRM entre paréntesis; la conversación no va en la ficha", () => {
    const payload = { CTRSalesPrograma_c: "111::222", FirstName: "Andre", CTRObservacion_c: "hola" };
    assert.deepEqual(fichaCliente(payload, { programas: { "111": "MBA Gerencial" } }), [
      ["Nombres", "Andre"],
      ["Programa", "MBA Gerencial (111)\n222"],
      ["Comentarios", "hola"],
    ]);
    assert.deepEqual(fichaCliente(payload)[1], ["Programa", "111\n222"]);
    const c = correoAsesor(aviso({ payload: { CTRSalesPrograma_c: "300000112518130" }, programa: { codigo: "300000112518130", nombre: "Programa X" }, contacto: { telefonoValido: true, correoValido: true, identidadValidada: true, conversacionInfobip: "abc-123" } }));
    assert.match(c.html, /Programa X \(300000112518130\)/);
    assert.match(c.texto, /Programa: Programa X \(300000112518130\)/);
    assert.doesNotMatch(c.texto + c.html, /Conversación Infobip/);
  });

  it("motivos de baja para marcar en el CRM (solo visuales, sin enlace), encima de la ficha", () => {
    const c = correoAsesor(aviso({ payload: { dni: "1" }, enlaces: { crm: "https://o/y" } }));
    assert.match(c.html, /Si esta vez no avanza, marca en el CRM su motivo de baja\./);
    // Los motivos son solo visuales: ninguno es un enlace.
    for (const m of MOTIVOS_BAJA) assert.doesNotMatch(c.html, new RegExp(`<a [^>]*>${m}</a>`));
    for (const m of MOTIVOS_BAJA) assert.match(c.html, new RegExp(`<span [^>]*>${m}</span>`));
    const [m, f] = ["Si esta vez no avanza", "FICHA COMPLETA"].map((t) => c.html.indexOf(t));
    assert.ok(m > 0 && m < f, "orden: motivos, ficha");
  });

  it("nombre corto del programa", () => {
    assert.equal(nombreCorto("Edex Estrategia 2026-1 - Abril -Comunicación Interna, Endomarketing y Reputación Laboral III"), "Comunicación Interna, Endomarketing y Reputación Laboral");
    assert.equal(nombreCorto("Diplomatura de Estudio en Gestión de Proyectos Mineros I 2026 - SEC"), "Gestión de Proyectos Mineros");
    assert.equal(nombreCorto("Programa de Certificación en Women Development XXIII 2026 - LID"), "Women Development");
    assert.equal(nombreCorto("Curso de Especialización para Analista en Gestión del Talento Humano XXIII 2026 - LID"), "Analista en Gestión del Talento Humano");
    assert.equal(nombreCorto("MBA Gerencial"), "MBA Gerencial");
  });

  it("enlaces: deep link del lead en Oracle y conversación en Infobip (plantillas configurables)", () => {
    assert.equal(enlaceLeadCrm({ host: "https://x.oraclecloud.com/", leadId: "300000148876622", leadNumber: "2486899" }), "https://x.oraclecloud.com/crmUI/faces/FuseOverview");
    assert.equal(enlaceLeadCrm({ host: "https://x.oraclecloud.com", leadId: "", leadNumber: "" }), "https://x.oraclecloud.com/crmUI/faces/FuseOverview");
    assert.equal(enlaceLeadCrm({ host: "h", leadId: "", leadNumber: "1", plantilla: "h/leads/{leadNumber}" }), "h/leads/1");
    assert.equal(enlaceLeadCrm({ host: "h", leadId: "", leadNumber: "1", plantilla: "h/lead?id={leadId}" }), null);
    assert.equal(enlaceConversacionInfobip("abc"), "https://portal-ny2.infobip.com/conversations/my-work/abc");
    assert.equal(enlaceConversacionInfobip(null), null);
  });

  it("con empresa y RUC los junta en una línea", () => {
    assert.match(correoAsesor(aviso({ cliente: { ...aviso().cliente, empresa: "PUCP", ruc: "20155945860" } })).texto, /Empresa: PUCP · RUC 20155945860/);
  });

  it("escapa el HTML", () => {
    assert.match(correoAsesor(aviso({ cliente: { ...aviso().cliente, nombre: "<script>x</script>" } })).html, /&lt;script&gt;/i);
  });

  it("el origen sale de las llaves de Eloqua (o de los UTM si no vienen)", () => {
    assert.deepEqual(origenDe({ EloquaFuente_c: "PAUTA", EloquaDetalle_c: "Instagram" }), { fuente: "PAUTA", detalle: "Instagram" });
    assert.deepEqual(origenDe({ utm_source: "facebook", utm_medium: "cpc" }), { fuente: "facebook", detalle: "cpc" });
    assert.deepEqual(origenDe({}), { fuente: "", detalle: "" });
  });
});

describe("tipo de acción en la ficha", () => {
  it("marketing y comercial en palabras; otro valor tal cual", () => {
    assert.equal(tipoAccionLegible("TR_MARKETING"), "Esfuerzo Marketing");
    assert.equal(tipoAccionLegible("TR_VENTAS"), "Esfuerzo Comercial");
    assert.equal(tipoAccionLegible("tr_comercial"), "Esfuerzo Comercial");
    assert.equal(tipoAccionLegible("OTRO_X"), "OTRO_X");
    assert.deepEqual(fichaCliente({ CTRTipoDeAccion_c: "TR_MARKETING" }), [["Tipo de acción", "Esfuerzo Marketing"]]);
  });
});
