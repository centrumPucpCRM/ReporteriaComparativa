/**
 * Cierre de conversaciones Infobip por mensaje entrante exacto (botón «no_interesado» en Moments).
 *
 * Port de Infobip_Servicio_Cierre_AWS (src/logic.py, 10/12/2026): misma validación y mismas reglas de
 * seguridad. Nunca cierra por aproximación: busca el mensaje exacto en las conversaciones actualizadas
 * en la última hora, verifica cliente, número CENTRUM, canal y dirección, comprueba que el cliente no
 * escribió después, deja una nota interna con el instante de cierre y recién entonces hace PATCH
 * {status: "CLOSED"}. Con dry_run (por defecto) solo dice qué conversación cerraría (sin nota).
 *
 * Sin I/O propio: recibe la función que llama a Infobip, así se prueba con respuestas simuladas.
 */
import { createHash } from "node:crypto";
import type { InfobipResponse } from "@/lib/infobip";

export type Llamar = <T>(method: "GET" | "PATCH" | "POST", path: string, body?: unknown) => Promise<InfobipResponse<T>>;

export type Solicitud = {
  telefono_cliente: string;
  numero_centrum: string;
  id_mensaje_entrante: string;
  accion: "no_interesado";
  dry_run: boolean;
};

export type EstadoCierre = "PENDING" | "PROCESSING" | "RETRYING" | "PREVIEW" | "CLOSED" | "ALREADY_CLOSED" | "REVIEW_REQUIRED" | "FAILED";
export const TERMINALES: EstadoCierre[] = ["PREVIEW", "CLOSED", "ALREADY_CLOSED", "REVIEW_REQUIRED", "FAILED"];

/** Errores que no se reintentan y quedan para revisión humana (no son fallas técnicas). */
export const A_REVISION = new Set([
  "MESSAGE_NOT_FOUND", "MESSAGE_IDENTITY_MISMATCH", "AMBIGUOUS_MESSAGE", "NEWER_CUSTOMER_MESSAGE",
  "SEARCH_TIME_LIMIT", "SEARCH_CANDIDATE_LIMIT", "REQUEST_EXPIRED",
]);

export type ResultadoCierre = {
  status: "PREVIEW" | "CLOSED" | "ALREADY_CLOSED";
  conversationId: string;
  changed: boolean | null;
  currentStatus?: string;
  /** Instante en que se confirmó el cierre (solo CLOSED). */
  cerradoEn?: Date;
};

/**
 * Nota interna que se deja en la conversación justo antes del PATCH (Infobip no dice si acepta notas en
 * conversaciones cerradas). Si falla no frena el cierre. `yaCreada` evita repetirla en un reintento.
 */
export type OpcionesNota = {
  texto: (instante: Date) => string;
  yaCreada?: boolean;
  alTerminar?: (r: { notaId: string | null; error?: string; texto: string }) => Promise<void>;
};

export class ErrorCierre extends Error {
  constructor(public codigo: string, public reintentable = false, public statusInfobip?: number) {
    super(codigo);
  }
}

export function telefono(v: unknown): string {
  if (typeof v !== "string") throw new ErrorCierre("INVALID_PHONE");
  const t = v.replace(/[\s()+.-]/g, "");
  if (!/^[1-9][0-9]{6,14}$/.test(t)) throw new ErrorCierre("INVALID_PHONE");
  return t;
}

const CAMPOS = new Set(["telefono_cliente", "numero_centrum", "id_mensaje_entrante", "accion", "dry_run"]);

/** Valida el body. `numerosCentrum` = números permitidos (los NI de la tabla colas), ya normalizados. */
export function validarSolicitud(data: unknown, numerosCentrum: Set<string>): Solicitud {
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((k) => !CAMPOS.has(k))) {
    throw new ErrorCierre("INVALID_BODY");
  }
  const d = data as Record<string, unknown>;
  if (d.accion !== "no_interesado") throw new ErrorCierre("INVALID_ACTION");
  const mid = d.id_mensaje_entrante;
  if (typeof mid !== "string" || !/^[A-Za-z0-9_.:@=-]{1,255}$/.test(mid)) throw new ErrorCierre("INVALID_MESSAGE_ID");
  const dry = d.dry_run ?? true;
  if (typeof dry !== "boolean") throw new ErrorCierre("INVALID_DRY_RUN");
  const s: Solicitud = {
    telefono_cliente: telefono(d.telefono_cliente),
    numero_centrum: telefono(d.numero_centrum),
    id_mensaje_entrante: mid,
    accion: "no_interesado",
    dry_run: dry,
  };
  if (!numerosCentrum.has(s.numero_centrum)) throw new ErrorCierre("SENDER_NOT_ALLOWED");
  return s;
}

/** Id estable de la solicitud: el mismo body da el mismo id (idempotencia). Igual al del servicio AWS. */
export function idSolicitud(s: Solicitud): string {
  const ordenado = {
    accion: s.accion, dry_run: s.dry_run, id_mensaje_entrante: s.id_mensaje_entrante,
    numero_centrum: s.numero_centrum, telefono_cliente: s.telefono_cliente,
  };
  return createHash("sha256").update(JSON.stringify(ordenado)).digest("hex");
}

type Mensaje = { id?: string; channel?: string; direction?: string; conversationId?: string; from?: string; to?: string };
type Conversacion = { id?: string; status?: string };

export class CierreInfobip {
  constructor(
    private llamar: Llamar,
    private opciones: { limite: number; minutosAtras?: number; maxCandidatos?: number; paralelo?: number },
  ) {}

  private async pedir<T>(method: "GET" | "PATCH" | "POST", path: string, params?: Record<string, string | number>, body?: unknown): Promise<T> {
    if (Date.now() > this.opciones.limite) throw new ErrorCierre("SEARCH_TIME_LIMIT");
    const qs = params ? "?" + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString() : "";
    const r = await this.llamar<T>(method, path + qs, body);
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) throw new ErrorCierre("INFOBIP_AUTH_ERROR", false, r.status);
      if (r.status === 0) throw new ErrorCierre("INFOBIP_NETWORK_ERROR", true);
      throw new ErrorCierre("INFOBIP_HTTP_ERROR", r.status === 429 || r.status >= 500, r.status);
    }
    if (!r.data || typeof r.data !== "object") throw new ErrorCierre("INFOBIP_INVALID_RESPONSE", true);
    return r.data;
  }

  static ruta(cid: unknown): string {
    if (typeof cid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(cid)) throw new ErrorCierre("INVALID_CONVERSATION_ID");
    return "/ccaas/1/conversations/" + encodeURIComponent(cid);
  }

  /** El mensaje exacto dentro de la conversación, o null. Si existe pero no es del cliente/número esperado, error. */
  async mensajeExacto(cid: string, s: Solicitud): Promise<Mensaje | null> {
    const r = await this.pedir<{ messages?: Mensaje[] }>("GET", CierreInfobip.ruta(cid) + "/messages", {
      messageIds: s.id_mensaje_entrante, channel: "WHATSAPP", direction: "INBOUND", limit: 2, page: 0,
    });
    if (!Array.isArray(r.messages)) throw new ErrorCierre("INFOBIP_INVALID_RESPONSE");
    const iguales = r.messages.filter((m) => m && typeof m === "object" && m.id === s.id_mensaje_entrante);
    for (const m of iguales) {
      let mismo = false;
      try {
        mismo = m.channel === "WHATSAPP" && m.direction === "INBOUND" && m.conversationId === cid
          && telefono(m.from) === s.telefono_cliente && telefono(m.to) === s.numero_centrum;
      } catch {
        mismo = false;
      }
      if (!mismo) throw new ErrorCierre("MESSAGE_IDENTITY_MISMATCH");
    }
    if (iguales.length > 1) throw new ErrorCierre("AMBIGUOUS_MESSAGE");
    return iguales[0] ?? null;
  }

  /** Busca la conversación del mensaje entre las actualizadas desde `minutosAtras` antes de la solicitud. */
  async resolver(s: Solicitud, solicitadoEn: Date): Promise<string> {
    const desde = new Date(solicitadoEn.getTime() - (this.opciones.minutosAtras ?? 60) * 60_000);
    const updatedAfter = desde.toISOString().replace(/\.\d{3}Z$/, ".000+0000");
    const max = this.opciones.maxCandidatos ?? 500;
    const paralelo = this.opciones.paralelo ?? 5;
    const vistos = new Set<string>();
    for (let page = 0; ; page++) {
      const r = await this.pedir<{ conversations?: Conversacion[]; pagination?: { totalItems?: number } }>(
        "GET", "/ccaas/1/conversations", { updatedAfter, limit: 100, page, orderBy: "id:asc" });
      if (!Array.isArray(r.conversations)) throw new ErrorCierre("INFOBIP_INVALID_RESPONSE");
      // Se revisa en tandas de `paralelo` a medida que se recorren: el límite corta después de revisar los anteriores.
      let tanda: string[] = [];
      const revisar = async () => {
        const hallados = await Promise.all(tanda.map((cid) => this.mensajeExacto(cid, s)));
        const k = hallados.findIndex(Boolean);
        const cid = k >= 0 ? tanda[k] : null;
        tanda = [];
        return cid;
      };
      for (const c of r.conversations) {
        const cid = c && typeof c === "object" ? c.id : undefined;
        if (typeof cid === "string" && vistos.has(cid)) continue;
        if (vistos.size >= max) {
          const hallada = await revisar();
          if (hallada) return hallada;
          throw new ErrorCierre("SEARCH_CANDIDATE_LIMIT");
        }
        CierreInfobip.ruta(cid);
        vistos.add(cid as string);
        tanda.push(cid as string);
        if (tanda.length >= paralelo) {
          const hallada = await revisar();
          if (hallada) return hallada;
        }
      }
      const hallada = await revisar();
      if (hallada) return hallada;
      const total = r.pagination?.totalItems;
      if (r.conversations.length < 100 || (typeof total === "number" && (page + 1) * 100 >= total)) break;
    }
    throw new ErrorCierre("MESSAGE_NOT_FOUND", true);
  }

  async verificarYCerrar(cid: string, s: Solicitud, nota?: OpcionesNota): Promise<ResultadoCierre> {
    // Se vuelve a comprobar el mensaje aunque el id venga de un intento anterior.
    if (!(await this.mensajeExacto(cid, s))) throw new ErrorCierre("MESSAGE_NOT_FOUND", true);
    const conv = await this.pedir<Conversacion>("GET", CierreInfobip.ruta(cid));
    if (conv.id !== cid) throw new ErrorCierre("CONVERSATION_IDENTITY_MISMATCH");
    const actual = conv.status ?? "";
    if (actual === "CLOSED") return { status: "ALREADY_CLOSED", conversationId: cid, changed: false };
    if (!["OPEN", "WAITING", "SOLVED"].includes(actual)) throw new ErrorCierre("UNSUPPORTED_CONVERSATION_STATUS");

    const ultimo = await this.pedir<{ messages?: Mensaje[] }>("GET", CierreInfobip.ruta(cid) + "/messages", {
      channel: "WHATSAPP", direction: "INBOUND", limit: 1, page: 0, orderBy: "createdAt:desc",
    });
    if (!Array.isArray(ultimo.messages) || !ultimo.messages.length) throw new ErrorCierre("INFOBIP_INVALID_RESPONSE");
    if (ultimo.messages[0]?.id !== s.id_mensaje_entrante) throw new ErrorCierre("NEWER_CUSTOMER_MESSAGE");

    if (s.dry_run) return { status: "PREVIEW", conversationId: cid, changed: false, currentStatus: actual };

    if (nota && !nota.yaCreada) {
      const texto = nota.texto(new Date()).slice(0, 4000);
      let notaId: string | null = null;
      let error: string | undefined;
      try {
        const n = await this.pedir<{ id?: string }>("POST", CierreInfobip.ruta(cid) + "/notes", undefined, { content: texto });
        notaId = typeof n.id === "string" ? n.id : "";
      } catch (e) {
        error = e instanceof ErrorCierre ? [e.codigo, e.statusInfobip].filter(Boolean).join(" ") : "ERROR";
      }
      await nota.alTerminar?.({ notaId, error, texto });
    }

    let cerrada: Conversacion | null = null;
    try {
      cerrada = await this.pedir<Conversacion>("PATCH", CierreInfobip.ruta(cid), undefined, { status: "CLOSED" });
    } catch (e) {
      // Otro proceso pudo cerrarla, o se perdió la respuesta: se confirma con un GET.
      if (!(e instanceof ErrorCierre) || !(e.reintentable || e.statusInfobip === 400 || e.codigo === "INFOBIP_INVALID_RESPONSE")) throw e;
      const check = await this.pedir<Conversacion>("GET", CierreInfobip.ruta(cid));
      if (check.id === cid && check.status === "CLOSED") return { status: "CLOSED", conversationId: cid, changed: null, cerradoEn: new Date() };
      throw e;
    }
    if (cerrada.id !== cid || cerrada.status !== "CLOSED") {
      const check = await this.pedir<Conversacion>("GET", CierreInfobip.ruta(cid));
      if (check.id !== cid || check.status !== "CLOSED") throw new ErrorCierre("CLOSE_NOT_CONFIRMED", true);
    }
    return { status: "CLOSED", conversationId: cid, changed: true, cerradoEn: new Date() };
  }
}
