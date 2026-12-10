import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InfobipResponse } from "./infobip";
import { CierreInfobip, ErrorCierre, idSolicitud, telefono, validarSolicitud, type Llamar, type Solicitud } from "./infobip-cierre";

const CENTRUM = "51987000111";
const CLIENTE = "51999888777";
const MID = "ABGGFlA5Fpa3AgnsR1ZyU2dV";
const PERMITIDOS = new Set([CENTRUM]);
const base = { telefono_cliente: "+51 999 888 777", numero_centrum: CENTRUM, id_mensaje_entrante: MID, accion: "no_interesado" };
const sol = (dry_run = true): Solicitud => ({ telefono_cliente: CLIENTE, numero_centrum: CENTRUM, id_mensaje_entrante: MID, accion: "no_interesado", dry_run });

const codigo = async (f: () => unknown, esperado: string) =>
  assert.rejects(async () => f(), (e: unknown) => e instanceof ErrorCierre && e.codigo === esperado);

describe("validarSolicitud", () => {
  it("normaliza teléfonos y deja dry_run en true por defecto", () => {
    const s = validarSolicitud(base, PERMITIDOS);
    assert.equal(s.telefono_cliente, CLIENTE);
    assert.equal(s.dry_run, true);
  });
  it("rechaza campos de más, acción distinta, id raro, dry_run en texto y números no permitidos", async () => {
    await codigo(() => validarSolicitud({ ...base, extra: 1 }, PERMITIDOS), "INVALID_BODY");
    await codigo(() => validarSolicitud([base], PERMITIDOS), "INVALID_BODY");
    await codigo(() => validarSolicitud({ ...base, accion: "otra" }, PERMITIDOS), "INVALID_ACTION");
    await codigo(() => validarSolicitud({ ...base, id_mensaje_entrante: "a b" }, PERMITIDOS), "INVALID_MESSAGE_ID");
    await codigo(() => validarSolicitud({ ...base, dry_run: "false" }, PERMITIDOS), "INVALID_DRY_RUN");
    await codigo(() => validarSolicitud({ ...base, numero_centrum: "51900000000" }, PERMITIDOS), "SENDER_NOT_ALLOWED");
    await codigo(() => validarSolicitud({ ...base, telefono_cliente: "0123" }, PERMITIDOS), "INVALID_PHONE");
  });
  it("teléfono: quita +, espacios, guiones y paréntesis", () => assert.equal(telefono("+51 (999) 888-777"), CLIENTE));
});

describe("idSolicitud", () => {
  it("es el mismo sha256 que el servicio AWS (json.dumps con sort_keys)", () => {
    // python: hashlib.sha256(json.dumps(d, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    assert.equal(idSolicitud(sol()), "ede73786b463e42bcfe7a6e9c7f77acfa5dc5feb4866a40763a93d684d171bbd");
  });
  it("prueba y cierre real del mismo mensaje son solicitudes distintas", () => assert.notEqual(idSolicitud(sol(true)), idSolicitud(sol(false))));
});

// ---------- Infobip simulado ----------
type Conv = { id: string; status: string; mensajes: { id: string; from: string; to: string; channel?: string; direction?: string; conversationId?: string }[] };

function simulado(convs: Conv[], opciones: { patchFalla?: number; authError?: boolean; notaFalla?: number } = {}) {
  const llamadas: string[] = [];
  const llamar = (async (method: string, path: string, body?: unknown): Promise<InfobipResponse<unknown>> => {
    llamadas.push(`${method} ${path}`);
    const ok = (data: unknown) => ({ ok: true, status: 200, data, error: "" });
    if (opciones.authError) return { ok: false, status: 401, data: null, error: "401" };
    const [ruta, qs] = path.split("?");
    const p = new URLSearchParams(qs ?? "");
    if (ruta === "/ccaas/1/conversations") return ok({ conversations: convs.map((c) => ({ id: c.id })), pagination: { totalItems: convs.length } });
    const notas = ruta.match(/^\/ccaas\/1\/conversations\/([^/]+)\/notes$/);
    if (notas && method === "POST") {
      if (opciones.notaFalla) return { ok: false, status: opciones.notaFalla, data: null, error: String(opciones.notaFalla) };
      return ok({ id: "nota-1", conversationId: notas[1], content: (body as { content: string }).content });
    }
    const m = ruta.match(/^\/ccaas\/1\/conversations\/([^/]+)(\/messages)?$/);
    const c = convs.find((x) => x.id === m?.[1]);
    if (!c) return { ok: false, status: 404, data: null, error: "404" };
    const msgs = c.mensajes.map((x) => ({ channel: "WHATSAPP", direction: "INBOUND", conversationId: c.id, ...x }));
    if (m?.[2]) {
      if (p.get("messageIds")) return ok({ messages: msgs.filter((x) => x.id === p.get("messageIds")) });
      return ok({ messages: msgs.slice(-1) }); // el más reciente
    }
    if (method === "PATCH") {
      if (opciones.patchFalla) return { ok: false, status: opciones.patchFalla, data: null, error: String(opciones.patchFalla) };
      c.status = (body as { status: string }).status;
    }
    return ok({ id: c.id, status: c.status });
  }) as Llamar;
  return { llamar, llamadas };
}

const cliente = (llamar: Llamar) => new CierreInfobip(llamar, { limite: Date.now() + 60_000 });
const delCliente = (extra: Partial<Conv["mensajes"][0]> = {}) => ({ id: MID, from: CLIENTE, to: CENTRUM, ...extra });

describe("resolver: ubica la conversación del mensaje exacto", () => {
  it("la encuentra entre varias", async () => {
    const { llamar } = simulado([
      { id: "c1", status: "OPEN", mensajes: [{ id: "otro", from: CLIENTE, to: CENTRUM }] },
      { id: "c2", status: "OPEN", mensajes: [delCliente()] },
    ]);
    assert.equal(await cliente(llamar).resolver(sol(), new Date()), "c2");
  });
  it("si no está, MESSAGE_NOT_FOUND reintentable (nunca cierra la primera del listado)", async () => {
    const { llamar } = simulado([{ id: "c1", status: "OPEN", mensajes: [] }]);
    await assert.rejects(cliente(llamar).resolver(sol(), new Date()), (e: ErrorCierre) => e.codigo === "MESSAGE_NOT_FOUND" && e.reintentable);
  });
  it("el mensaje existe pero es de otro número: MESSAGE_IDENTITY_MISMATCH", async () => {
    const { llamar } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente({ from: "51911111111" })] }]);
    await codigo(() => cliente(llamar).resolver(sol(), new Date()), "MESSAGE_IDENTITY_MISMATCH");
  });
  it("401 de Infobip: INFOBIP_AUTH_ERROR, no reintentable", async () => {
    const { llamar } = simulado([], { authError: true });
    await assert.rejects(cliente(llamar).resolver(sol(), new Date()), (e: ErrorCierre) => e.codigo === "INFOBIP_AUTH_ERROR" && !e.reintentable);
  });
  it("respeta el límite de candidatos", async () => {
    const convs = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, status: "OPEN", mensajes: [] }));
    const { llamar } = simulado(convs);
    await codigo(() => new CierreInfobip(llamar, { limite: Date.now() + 60_000, maxCandidatos: 10 }).resolver(sol(), new Date()), "SEARCH_CANDIDATE_LIMIT");
  });
  it("con el límite, igual revisa los candidatos anteriores y encuentra el mensaje", async () => {
    const convs = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, status: "OPEN", mensajes: i === 7 ? [delCliente()] : [] }));
    const { llamar } = simulado(convs);
    assert.equal(await new CierreInfobip(llamar, { limite: Date.now() + 60_000, maxCandidatos: 10 }).resolver(sol(), new Date()), "c7");
  });
  it("sin tiempo: SEARCH_TIME_LIMIT", async () => {
    const { llamar } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }]);
    await codigo(() => new CierreInfobip(llamar, { limite: Date.now() - 1 }).resolver(sol(), new Date()), "SEARCH_TIME_LIMIT");
  });
});

describe("verificarYCerrar", () => {
  it("dry_run: PREVIEW y no hace PATCH", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }]);
    const r = await cliente(llamar).verificarYCerrar("c1", sol(true));
    assert.deepEqual(r, { status: "PREVIEW", conversationId: "c1", changed: false, currentStatus: "OPEN" });
    assert.ok(!llamadas.some((l) => l.startsWith("PATCH")));
  });
  it("cierre real: PATCH y CLOSED", async () => {
    const convs = [{ id: "c1", status: "WAITING", mensajes: [delCliente()] }];
    const { llamar, llamadas } = simulado(convs);
    const r = await cliente(llamar).verificarYCerrar("c1", sol(false));
    const { cerradoEn, ...resto } = r;
    assert.ok(cerradoEn instanceof Date);
    assert.deepEqual(resto, { status: "CLOSED", conversationId: "c1", changed: true });
    assert.equal(convs[0].status, "CLOSED");
    assert.equal(llamadas.filter((l) => l.startsWith("PATCH")).length, 1);
  });
  it("ya cerrada: ALREADY_CLOSED sin PATCH", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "CLOSED", mensajes: [delCliente()] }]);
    assert.equal((await cliente(llamar).verificarYCerrar("c1", sol(false))).status, "ALREADY_CLOSED");
    assert.ok(!llamadas.some((l) => l.startsWith("PATCH")));
  });
  it("el cliente escribió después: NEWER_CUSTOMER_MESSAGE, no cierra", async () => {
    const convs = [{ id: "c1", status: "OPEN", mensajes: [delCliente(), { id: "nuevo", from: CLIENTE, to: CENTRUM }] }];
    const { llamar } = simulado(convs);
    await codigo(() => cliente(llamar).verificarYCerrar("c1", sol(false)), "NEWER_CUSTOMER_MESSAGE");
    assert.equal(convs[0].status, "OPEN");
  });
  it("PATCH da 500 pero otro proceso ya la cerró: CLOSED con changed null", async () => {
    const convs = [{ id: "c1", status: "OPEN", mensajes: [delCliente()] }];
    const { llamar } = simulado(convs, { patchFalla: 500 });
    const original = llamar;
    let patcheado = false;
    const llamarConCierreAjeno = (async (method: "GET" | "PATCH", path: string, body?: unknown) => {
      if (method === "PATCH" && !patcheado) {
        patcheado = true;
        convs[0].status = "CLOSED";
      }
      return original(method, path, body);
    }) as Llamar;
    const { cerradoEn, ...resto } = await cliente(llamarConCierreAjeno).verificarYCerrar("c1", sol(false));
    assert.ok(cerradoEn instanceof Date);
    assert.deepEqual(resto, { status: "CLOSED", conversationId: "c1", changed: null });
  });
  it("PATCH da 500 y sigue abierta: error reintentable", async () => {
    const { llamar } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }], { patchFalla: 500 });
    await assert.rejects(cliente(llamar).verificarYCerrar("c1", sol(false)), (e: ErrorCierre) => e.reintentable);
  });
  it("estado desconocido: UNSUPPORTED_CONVERSATION_STATUS", async () => {
    const { llamar } = simulado([{ id: "c1", status: "RARO", mensajes: [delCliente()] }]);
    await codigo(() => cliente(llamar).verificarYCerrar("c1", sol(false)), "UNSUPPORTED_CONVERSATION_STATUS");
  });
  it("id de conversación inválido no llega a Infobip", async () => {
    const { llamar, llamadas } = simulado([]);
    await codigo(() => cliente(llamar).verificarYCerrar("../x", sol()), "INVALID_CONVERSATION_ID");
    assert.equal(llamadas.length, 0);
  });
});

describe("nota con el instante de cierre", () => {
  const nota = (registro: unknown[], yaCreada = false) => ({
    texto: (t: Date) => `Instante de cierre: ${t.toISOString()}`,
    yaCreada,
    alTerminar: async (r: unknown) => void registro.push(r),
  });

  it("cierre real: deja la nota antes del PATCH y devuelve el instante de cierre", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }]);
    const registro: { notaId: string | null; texto: string }[] = [];
    const r = await cliente(llamar).verificarYCerrar("c1", sol(false), nota(registro));
    assert.equal(r.status, "CLOSED");
    assert.ok(r.cerradoEn instanceof Date);
    assert.equal(registro.length, 1);
    assert.equal(registro[0].notaId, "nota-1");
    assert.match(registro[0].texto, /^Instante de cierre: \d{4}-/);
    const iNota = llamadas.findIndex((l) => l.startsWith("POST /ccaas/1/conversations/c1/notes"));
    const iPatch = llamadas.findIndex((l) => l.startsWith("PATCH "));
    assert.ok(iNota >= 0 && iNota < iPatch);
  });

  it("dry_run no deja nota ni instante de cierre", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }]);
    const registro: unknown[] = [];
    const r = await cliente(llamar).verificarYCerrar("c1", sol(true), nota(registro));
    assert.equal(r.status, "PREVIEW");
    assert.equal(r.cerradoEn, undefined);
    assert.equal(registro.length, 0);
    assert.ok(!llamadas.some((l) => l.startsWith("POST ")));
  });

  it("si la nota falla, cierra igual y avisa el error", async () => {
    const { llamar } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }], { notaFalla: 400 });
    const registro: { notaId: string | null; error?: string }[] = [];
    const r = await cliente(llamar).verificarYCerrar("c1", sol(false), nota(registro));
    assert.equal(r.status, "CLOSED");
    assert.equal(registro[0].notaId, null);
    assert.equal(registro[0].error, "INFOBIP_HTTP_ERROR 400");
  });

  it("en un reintento no repite la nota", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "OPEN", mensajes: [delCliente()] }]);
    const r = await cliente(llamar).verificarYCerrar("c1", sol(false), nota([], true));
    assert.equal(r.status, "CLOSED");
    assert.ok(!llamadas.some((l) => l.startsWith("POST ")));
  });

  it("si ya estaba cerrada no deja nota", async () => {
    const { llamar, llamadas } = simulado([{ id: "c1", status: "CLOSED", mensajes: [delCliente()] }]);
    const r = await cliente(llamar).verificarYCerrar("c1", sol(false), nota([]));
    assert.equal(r.status, "ALREADY_CLOSED");
    assert.ok(!llamadas.some((l) => l.startsWith("POST ")));
  });
});
