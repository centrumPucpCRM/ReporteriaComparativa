/**
 * Cliente mínimo de la REST API de Oracle Sales Cloud (CRM), usado por Sistema de Vacaciones.
 *
 * Solo server-side: las credenciales (Basic auth) nunca deben llegar al browser, así que
 * este módulo se importa únicamente desde server actions / route handlers.
 *
 * Env (todas obligatorias): ORACLE_CRM_URL (host de la instancia, sin path),
 * ORACLE_CRM_USER y ORACLE_CRM_PASSWORD.
 */

import { CAMPOS_CONTACTO_EXTRA } from "@/lib/eloqua-oracle-formularios";
import type { LeadContactabilidad, OportunidadContactabilidad } from "@/lib/contactabilidad";

const API_PATH = "/crmRestApi/resources/11.13.18.05";
const CAMPOS_VENDEDOR = "PartyName,ResourcePartyId,ResourcePartyNumber,ResourceEmail,CTREnVacaciones_c";
const PAGINA = 500;

function readEnvValue(name: string): string {
  const raw = (process.env[name] || "").trim();
  const value = raw.startsWith(`${name}=`) ? raw.slice(name.length + 1).trim() : raw;
  return value.replace(/^['"]|['"]$/g, "");
}

/** Host de Oracle sin path (para los servicios SOAP). */
function raizOracle(): string {
  return readEnvValue("ORACLE_CRM_URL").replace(/\/+$/, "");
}

function config() {
  const baseUrl = readEnvValue("ORACLE_CRM_URL").replace(/\/+$/, "");
  const user = readEnvValue("ORACLE_CRM_USER");
  const password = readEnvValue("ORACLE_CRM_PASSWORD");
  if (!baseUrl || !user || !password) {
    throw new Error("Faltan ORACLE_CRM_URL, ORACLE_CRM_USER u ORACLE_CRM_PASSWORD en el entorno del servidor.");
  }
  return {
    baseUrl: `${baseUrl}${API_PATH}`,
    headers: {
      Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
  };
}

async function oracleFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, headers } = config();
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers, cache: "no-store" });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Oracle CRM respondió ${res.status}: ${text.slice(0, 300) || res.statusText}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

export type Vendedor = {
  nombre: string;
  partyId: string;
  partyNumber: string;
  correo: string;
  enVacaciones: boolean;
};

type ResourceUser = {
  PartyName?: string | null;
  ResourcePartyId?: number | string | null;
  ResourcePartyNumber?: string | null;
  ResourceEmail?: string | null;
  CTREnVacaciones_c?: boolean | null;
};

function aVendedor(r: ResourceUser): Vendedor {
  return {
    nombre: r.PartyName ?? "",
    partyId: r.ResourcePartyId != null ? String(r.ResourcePartyId) : "",
    partyNumber: r.ResourcePartyNumber ?? "",
    correo: r.ResourceEmail ?? "",
    enVacaciones: r.CTREnVacaciones_c === true,
  };
}

/** Vendedores activos (rol SALES_REPRESENTATIVE), recorriendo todas las páginas. */
export async function listarVendedores(): Promise<Vendedor[]> {
  const vendedores: Vendedor[] = [];
  for (let offset = 0; ; offset += PAGINA) {
    const params = new URLSearchParams({
      fields: CAMPOS_VENDEDOR,
      q: 'UserStatus="A";IndividualRoleCode="SALES_REPRESENTATIVE"',
      onlyData: "true",
      limit: String(PAGINA),
      offset: String(offset),
    });
    const page = await oracleFetch<{ items?: ResourceUser[]; hasMore?: boolean }>(`/resourceUsers?${params}`);
    vendedores.push(...(page.items ?? []).map(aVendedor));
    if (!page.hasMore) break;
  }
  return vendedores.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** Marca / desmarca a un vendedor como "en vacaciones" (CTREnVacaciones_c) y devuelve cómo quedó. */
export async function actualizarVacaciones(partyNumber: string, enVacaciones: boolean): Promise<Vendedor> {
  const params = new URLSearchParams({ fields: CAMPOS_VENDEDOR, onlyData: "true" });
  const r = await oracleFetch<ResourceUser>(`/resourceUsers/${encodeURIComponent(partyNumber)}?${params}`, {
    method: "PATCH",
    body: JSON.stringify({ CTREnVacaciones_c: enVacaciones }),
  });
  return aVendedor(r);
}

// ─── Contactos (Eloqua → Oracle: pasos de identidad) ────────────────────────

const CAMPOS_CONTACTO =
  "PartyId,PartyNumber,ContactName,PersonDEO_CTRNrodedocumento_c,PersonDEO_CTRTipodedocumento_c,PersonDEO_CTRRUC_c,DoNotContactFlag";

export type ContactoOracle = {
  partyId: string;
  partyNumber: string;
  nombre: string;
  documento: string;
  /** DNI, CE (carné de extranjería), PASs (pasaporte), CI… según Oracle. */
  tipoDocumento: string;
  ruc: string;
  /** Marcó que no desea ser contactado por ningún medio. */
  noContactar: boolean;
};

type ContactoCrudo = {
  PartyId?: number | string | null;
  PartyNumber?: string | null;
  ContactName?: string | null;
  PersonDEO_CTRNrodedocumento_c?: string | null;
  PersonDEO_CTRTipodedocumento_c?: string | null;
  PersonDEO_CTRRUC_c?: string | null;
  DoNotContactFlag?: boolean | null;
};

/** Desde este largo el documento se busca tolerando espacios alrededor (más corto, "contiene" traería demasiados). */
const LARGO_TOLERAR_ESPACIOS = 6;

/**
 * Contactos con un campo igual a alguno de los valores. Una consulta por valor: el `q` de esta
 * instancia no resuelve `IN (...)` ni `or` (devuelven 0 o solo el primero), verificado contra la API.
 *
 * `tolerarEspacios`: en Oracle hay documentos guardados con espacios ("73040421 "), que la igualdad
 * exacta no encuentra. Se pide a Oracle con LIKE '*valor*' (tarda lo mismo que '=') y aquí se deja
 * solo el que, sin espacios, es exactamente el valor: sigue siendo igualdad, nunca "contiene".
 */
async function contactosDonde(campo: string, valores: string[], tolerarEspacios = false): Promise<ContactoOracle[]> {
  const unicos = [...new Set(valores.map((v) => v.trim()).filter(Boolean))];
  const porId = new Map<string, ContactoOracle>();
  await Promise.all(
    unicos.map(async (v) => {
      const escapado = v.replace(/'/g, "''");
      const tolera = tolerarEspacios && v.length >= LARGO_TOLERAR_ESPACIOS && !/[*%]/.test(v);
      // Solo activos (PartyStatus = A; inactivo = I, p. ej. los que desactiva Unificar duplicados): explícito,
      // sin depender de lo que Oracle trae por defecto.
      const params = new URLSearchParams({
        fields: CAMPOS_CONTACTO,
        q: `${tolera ? `${campo} LIKE '*${escapado}*'` : `${campo}='${escapado}'`};PartyStatus='A'`,
        onlyData: "true",
        limit: tolera ? "50" : "20",
      });
      const page = await oracleFetch<{ items?: ContactoCrudo[] }>(`/contacts?${params}`);
      for (const c of page.items ?? []) {
        if (tolera && (c[campo as keyof ContactoCrudo] ?? "").toString().replace(/\s/g, "") !== v) continue;
        const partyId = c.PartyId != null ? String(c.PartyId) : "";
        porId.set(partyId, {
          partyId,
          partyNumber: c.PartyNumber ?? "",
          nombre: c.ContactName ?? "",
          documento: c.PersonDEO_CTRNrodedocumento_c ?? "",
          tipoDocumento: c.PersonDEO_CTRTipodedocumento_c ?? "",
          ruc: c.PersonDEO_CTRRUC_c ?? "",
          noContactar: c.DoNotContactFlag === true,
        });
      }
    }),
  );
  return [...porId.values()];
}

/**
 * Contactos cuyo N° de documento es exactamente alguna de las variantes (con y sin ceros a la izquierda),
 * aunque en Oracle tenga espacios alrededor ("73040421 ").
 */
export function contactosPorDocumento(variantes: string[]): Promise<ContactoOracle[]> {
  return contactosDonde("PersonDEO_CTRNrodedocumento_c", variantes, true);
}

/** Contactos con ese correo principal. */
export function contactosPorCorreo(correo: string): Promise<ContactoOracle[]> {
  return contactosDonde("EmailAddress", [correo]);
}

/** Contactos que tienen registrado ese RUC. */
export function contactosPorRuc(ruc: string): Promise<ContactoOracle[]> {
  return contactosDonde("PersonDEO_CTRRUC_c", [ruc]);
}

// ─── Catálogo de programas (Eloqua → Oracle: paso VALIDAR) ───────────────────

export type ProgramaCatalogo = {
  codigo: string;
  nombre: string;
  /** CTREstado_c: Activo · Planificado · Finalizado · Cancelado · null. Solo "Activo" es válido. */
  estado: string | null;
};

/**
 * Programas del catálogo (`catalogProductGroups`) por código CRM (ProductGroupId), igual que
 * InfobipExt. Una consulta por código (el `q` no resuelve IN ni or). null = el código no existe
 * (o no es numérico: ProductGroupId lo es y Oracle respondería 400).
 */
export async function programasPorCodigo(codigos: string[]): Promise<Map<string, ProgramaCatalogo | null>> {
  const out = new Map<string, ProgramaCatalogo | null>();
  await Promise.all(
    [...new Set(codigos)].map(async (codigo) => {
      if (!/^\d+$/.test(codigo)) {
        out.set(codigo, null);
        return;
      }
      const params = new URLSearchParams({
        fields: "ProductGroupId,ProductGroupName,CTREstado_c",
        q: `ProductGroupId=${codigo}`,
        onlyData: "true",
        limit: "1",
      });
      const page = await oracleFetch<{ items?: { ProductGroupName?: string | null; CTREstado_c?: string | null }[] }>(`/catalogProductGroups?${params}`);
      const it = page.items?.[0];
      out.set(codigo, it ? { codigo, nombre: it.ProductGroupName ?? "", estado: it.CTREstado_c ?? null } : null);
    }),
  );
  return out;
}

// ─── Lead (Eloqua → Oracle: paso Infobip) ────────────────────────────────────

/** Lo que InfobipExt /sales/active necesita de un lead ya creado. Ojo: leads/{id} resuelve el LeadId, no el LeadNumber. */
export type LeadInfobip = {
  leadId: string;
  leadNumber: string;
  contactoPartyId: string;
  contactoPartyNumber: string;
  rdvPartyId: string;
  rdvPartyNumber: string;
  codigoCrm: string;
  /** CTRIdConversacionInfobip_c: id de la conversación vinculada (null = sin vincular). */
  conversacionVinculada: string | null;
};

const texto = (v: unknown) => (v == null ? "" : String(v));

export async function leadPorNumero(leadNumber: string): Promise<LeadInfobip | null> {
  if (!/^\d+$/.test(leadNumber)) return null;
  const params = new URLSearchParams({
    fields: "LeadId,LeadNumber,CustomerId,AccountPartyNumber,OwnerId,OwnerPartyNumber,PrimaryProductGroupId,CTRIdConversacionInfobip_c",
    q: `LeadNumber=${leadNumber}`,
    onlyData: "true",
    limit: "1",
  });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/leads?${params}`);
  const it = page.items?.[0];
  if (!it) return null;
  return {
    leadId: texto(it.LeadId),
    leadNumber: texto(it.LeadNumber),
    contactoPartyId: texto(it.CustomerId),
    contactoPartyNumber: texto(it.AccountPartyNumber),
    rdvPartyId: texto(it.OwnerId),
    rdvPartyNumber: texto(it.OwnerPartyNumber),
    codigoCrm: texto(it.PrimaryProductGroupId),
    conversacionVinculada: it.CTRIdConversacionInfobip_c ? texto(it.CTRIdConversacionInfobip_c) : null,
  };
}

/** Documento y celular (con el 51 adelante, solo dígitos) de un contacto por PartyId. */
export async function contactoPorPartyId(partyId: string): Promise<{ documento: string; celular: string } | null> {
  if (!/^\d+$/.test(partyId)) return null;
  const params = new URLSearchParams({
    fields: "PersonDEO_CTRNrodedocumento_c,MobileNumber,RawMobileNumber",
    q: `PartyId=${partyId}`,
    onlyData: "true",
    limit: "1",
  });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/contacts?${params}`);
  const it = page.items?.[0];
  if (!it) return null;
  const crudo = texto(it.RawMobileNumber || it.MobileNumber).replace(/\D/g, "");
  return { documento: texto(it.PersonDEO_CTRNrodedocumento_c), celular: crudo.length === 9 ? `51${crudo}` : crudo };
}

// ─── Leads (Eloqua → Oracle: ¿Existe lead? · Crear lead · Actualizar lead) ───

export type LeadResumen = {
  leadId: string;
  leadNumber: string;
  estado: string;
  ownerId: string;
  ownerPartyNumber: string;
  /** CTREloquaConteoDeActualizacion_c: cuántas veces lo actualizó Eloqua. */
  conteoEloqua: number;
  creado: string;
};

/**
 * Leads del contacto (CustomerId) para un programa, del más nuevo al más antiguo. El programa se
 * filtra por CTRProductoAsociado_Id_c: PrimaryProductGroupId tiene el mismo valor pero Oracle no
 * deja consultarlo ("not queriable").
 */
export async function leadsDeContactoYPrograma(contactoPartyId: string, codigoCrm: string): Promise<LeadResumen[]> {
  if (!/^\d+$/.test(contactoPartyId) || !/^\d+$/.test(codigoCrm)) return [];
  const params = new URLSearchParams({
    fields: "LeadId,LeadNumber,StatusCode,OwnerId,OwnerPartyNumber,CTREloquaConteoDeActualizacion_c,CreationDate",
    q: `CustomerId=${contactoPartyId};CTRProductoAsociado_Id_c=${codigoCrm}`,
    orderBy: "CreationDate:desc",
    onlyData: "true",
    limit: "20",
  });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/leads?${params}`);
  return (page.items ?? []).map((it) => ({
    leadId: texto(it.LeadId),
    leadNumber: texto(it.LeadNumber),
    estado: texto(it.StatusCode),
    ownerId: texto(it.OwnerId),
    ownerPartyNumber: texto(it.OwnerPartyNumber),
    conteoEloqua: Number(it.CTREloquaConteoDeActualizacion_c) || 0,
    creado: texto(it.CreationDate),
  }));
}

/** Crea un lead (POST /leads) y devuelve su LeadId y LeadNumber. */
export async function crearLeadOracle(campos: Record<string, unknown>): Promise<{ leadId: string; leadNumber: string }> {
  const r = await oracleFetch<Record<string, unknown>>(`/leads?onlyData=true&fields=LeadId,LeadNumber`, {
    method: "POST",
    body: JSON.stringify(campos),
  });
  return { leadId: texto(r.LeadId), leadNumber: texto(r.LeadNumber) };
}

/** Datos del programa que usa la regla de ventas; null = el código no existe. */
export async function programaParaRegla(codigo: string): Promise<{ cartera: string; jp: string; grado: string } | null> {
  if (!/^\d+$/.test(codigo)) return null;
  const params = new URLSearchParams({ fields: "CTRCartera_c,CTRJefeDeProducto_c,CTRGrado_c", q: `ProductGroupId=${codigo}`, onlyData: "true", limit: "1" });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/catalogProductGroups?${params}`);
  const it = page.items?.[0];
  return it ? { cartera: texto(it.CTRCartera_c), jp: texto(it.CTRJefeDeProducto_c), grado: texto(it.CTRGrado_c) } : null;
}

/** Leads del contacto para la regla de ventas (todos sus programas), sin filtrar por fecha. */
export async function historialLeadsContacto(partyNumber: string): Promise<{ leadId: string; numero: string; nombrePrograma: string; creado: string; dueno: string; cartera: string; jp: string }[]> {
  if (!/^\d+$/.test(partyNumber)) return [];
  const params = new URLSearchParams({
    fields: "LeadId,LeadNumber,ProductGroupName,CreationDate,OwnerPartyNumber,CTRTipoDeCarteraLead_c,CTRJPLead_c",
    q: `AccountPartyNumber=${partyNumber}`,
    onlyData: "true",
    limit: "500",
  });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/leads?${params}`);
  return (page.items ?? []).map((it) => ({ leadId: texto(it.LeadId), numero: texto(it.LeadNumber), nombrePrograma: texto(it.ProductGroupName), creado: texto(it.CreationDate), dueno: texto(it.OwnerPartyNumber), cartera: texto(it.CTRTipoDeCarteraLead_c), jp: texto(it.CTRJPLead_c) }));
}

export async function controlEventoContacto(partyNumber: string): Promise<boolean | null> {
  const params = new URLSearchParams({ fields: "PartyNumber,PersonDEO_CTRControlEventoPV_c", onlyData: "true" });
  const r = await oracleFetch<{ PersonDEO_CTRControlEventoPV_c?: boolean | null }>(`/contacts/${encodeURIComponent(partyNumber)}?${params}`);
  return r.PersonDEO_CTRControlEventoPV_c ?? null;
}

/**
 * Marca el control de evento del contacto (si ya está en true, el llamador no la invoca: no hace falta). Si la bandera del trigger
 * ELOQUA_AntesDeActualizarContacto está activa se apaga aquí mismo, o el trigger crearía los leads otra vez.
 */
export async function activarControlEvento(partyNumber: string): Promise<void> {
  const params = new URLSearchParams({ fields: "PartyNumber,PersonDEO_CTREloquaControlDeActualizacion_c", onlyData: "true" });
  const r = await oracleFetch<{ PersonDEO_CTREloquaControlDeActualizacion_c?: boolean | null }>(`/contacts/${encodeURIComponent(partyNumber)}?${params}`);
  await actualizarContactoOracle(partyNumber, {
    PersonDEO_CTRControlEventoPV_c: true,
    ...(r.PersonDEO_CTREloquaControlDeActualizacion_c === true ? { PersonDEO_CTREloquaControlDeActualizacion_c: false } : {}),
  });
}

/** Crea una actividad (POST /activities). La creación dispara workflows en Oracle: puede tardar. */
export async function crearActividadOracle(campos: Record<string, unknown>): Promise<{ activityId: string; activityNumber: string }> {
  const r = await oracleFetch<Record<string, unknown>>(`/activities?onlyData=true&fields=ActivityId,ActivityNumber`, {
    method: "POST",
    body: JSON.stringify(campos),
    signal: AbortSignal.timeout(120_000),
  });
  return { activityId: texto(r.ActivityId), activityNumber: texto(r.ActivityNumber) };
}

/** Actualiza un lead por su LeadId (leads/{LeadId}; con el LeadNumber Oracle responde 404). */
export async function actualizarLeadOracle(leadId: string, campos: Record<string, unknown>): Promise<void> {
  // Ningún PATCH lleva `fields=`: con él Oracle responde 500 sin texto en /leads y /contacts (probado el 10/12/2026).
  await oracleFetch(`/leads/${encodeURIComponent(leadId)}?onlyData=true`, { method: "PATCH", body: JSON.stringify(campos) });
}

// ─── Contacto (Eloqua → Oracle: Crear contacto · Actualizar contacto) ────────

export type ContactoDetalle = {
  partyId: string;
  partyNumber: string;
  nombres: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  documento: string;
  correo: string;
  /** Con el 51 adelante, solo dígitos. */
  celular: string;
  noEmail: boolean;
  noLlamar: boolean;
  noContactar: boolean;
  /** CTRBloquearDatosPersonales_c: datos personales bloqueados, no se editan. */
  bloqueado: boolean;
  /** CTREloquaControlDeActualizacion_c: activa, el trigger de Oracle crea leads con cualquier cambio. */
  controlEloqua: boolean;
  /** Valores crudos de Oracle de todos los campos leídos (los de formulario incluidos), para comparar. */
  actuales: Record<string, unknown>;
  /** Cuenta (empresa) relacionada: PartyNumber y nombre; "" si no tiene. */
  cuentaPartyNumber: string;
  cuentaNombre: string;
};

const CAMPOS_CONTACTO_DETALLE = [
  "PartyId,PartyNumber,FirstName,LastName,PersonDEO_CTRApellidoMaterno_c,PersonDEO_CTRNrodedocumento_c,EmailAddress,MobileNumber,RawMobileNumber,DoNotEmailFlag,DoNotCallFlag,DoNotContactFlag,PersonDEO_CTRBloquearDatosPersonales_c,PersonDEO_CTREloquaControlDeActualizacion_c,AccountPartyNumber,AccountName",
  // Los campos de formulario que el servicio escribe: para comparar y solo enviar lo que cambió.
  ...CAMPOS_CONTACTO_EXTRA.map((c) => c.llave),
].join(",");

export async function contactoDetalle(partyNumber: string): Promise<ContactoDetalle> {
  const params = new URLSearchParams({ fields: CAMPOS_CONTACTO_DETALLE, onlyData: "true" });
  const c = await oracleFetch<Record<string, unknown>>(`/contacts/${encodeURIComponent(partyNumber)}?${params}`);
  const crudo = texto(c.RawMobileNumber || c.MobileNumber).replace(/\D/g, "");
  return {
    actuales: c,
    cuentaPartyNumber: texto(c.AccountPartyNumber),
    cuentaNombre: texto(c.AccountName),
    partyId: texto(c.PartyId),
    partyNumber: texto(c.PartyNumber),
    nombres: texto(c.FirstName),
    apellidoPaterno: texto(c.LastName),
    apellidoMaterno: texto(c.PersonDEO_CTRApellidoMaterno_c),
    documento: texto(c.PersonDEO_CTRNrodedocumento_c),
    correo: texto(c.EmailAddress),
    celular: crudo.length === 9 ? `51${crudo}` : crudo,
    noEmail: c.DoNotEmailFlag === true,
    noLlamar: c.DoNotCallFlag === true,
    noContactar: c.DoNotContactFlag === true,
    bloqueado: c.PersonDEO_CTRBloquearDatosPersonales_c === true,
    controlEloqua: c.PersonDEO_CTREloquaControlDeActualizacion_c === true,
  };
}

/** Crea un contacto (POST /contacts) y devuelve su PartyId y PartyNumber. */
export async function crearContactoOracle(campos: Record<string, unknown>): Promise<{ partyId: string; partyNumber: string }> {
  const r = await oracleFetch<Record<string, unknown>>(`/contacts?onlyData=true&fields=PartyId,PartyNumber`, {
    method: "POST",
    body: JSON.stringify(campos),
  });
  return { partyId: texto(r.PartyId), partyNumber: texto(r.PartyNumber) };
}

export async function actualizarContactoOracle(partyNumber: string, campos: Record<string, unknown>): Promise<void> {
  await oracleFetch(`/contacts/${encodeURIComponent(partyNumber)}?onlyData=true`, { method: "PATCH", body: JSON.stringify(campos) });
}

// ─── Unificar duplicados (Eloqua → Oracle: Unificar duplicados) ──────────────

/** Todas las páginas de una colección (el límite de Oracle por página es 500). */
async function todasLasPaginas(recurso: string, params: Record<string, string>): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += PAGINA) {
    const p = new URLSearchParams({ ...params, onlyData: "true", limit: String(PAGINA), offset: String(offset) });
    const page = await oracleFetch<{ items?: Record<string, unknown>[]; hasMore?: boolean }>(`/${recurso}?${p}`);
    items.push(...(page.items ?? []));
    if (!page.hasMore) return items;
  }
}

export type LeadDeContacto = { leadId: string; leadNumber: string; estado: string; programa: string; creado: string };

/** Todos los leads del contacto (CustomerId = su PartyId), de todos los programas y estados, del más nuevo al más antiguo. */
export async function leadsDeContacto(partyId: string): Promise<LeadDeContacto[]> {
  if (!/^\d+$/.test(partyId)) return [];
  const items = await todasLasPaginas("leads", { q: `CustomerId=${partyId}`, fields: "LeadId,LeadNumber,StatusCode,ProductGroupName,CreationDate", orderBy: "CreationDate:desc" });
  return items.map((it) => ({ leadId: texto(it.LeadId), leadNumber: texto(it.LeadNumber), estado: texto(it.StatusCode), programa: texto(it.ProductGroupName), creado: texto(it.CreationDate) }));
}

export type ActividadDeContacto = { activityNumber: string; asunto: string; leadId: string };

/** Actividades del contacto (AccountId = su PartyId). Se actualizan por ActivityNumber: con el ActivityId Oracle responde 404. */
export async function actividadesDeContacto(partyId: string): Promise<ActividadDeContacto[]> {
  if (!/^\d+$/.test(partyId)) return [];
  const items = await todasLasPaginas("activities", { q: `AccountId=${partyId}`, fields: "ActivityNumber,Subject,LeadId" });
  return items.map((it) => ({ activityNumber: texto(it.ActivityNumber), asunto: texto(it.Subject), leadId: texto(it.LeadId) }));
}

/** Oportunidades del contacto (TargetPartyId = su PartyId; así las liga Oracle al convertir un lead). */
export async function oportunidadesDeContacto(partyId: string): Promise<{ numero: string; nombre: string; estado: string }[]> {
  if (!/^\d+$/.test(partyId)) return [];
  const items = await todasLasPaginas("opportunities", { q: `TargetPartyId=${partyId}`, fields: "OptyNumber,Name,StatusCode" });
  return items.map((it) => ({ numero: texto(it.OptyNumber), nombre: texto(it.Name), estado: texto(it.StatusCode) }));
}

/**
 * Pasa la oportunidad a otro contacto (TargetPartyId, por OptyNumber). Oracle actualiza solo sus líneas de
 * ingreso (TargetPartyId, CustomerRegistryId y SalesAccountId), probado el 08/11/2026.
 */
export async function moverOportunidadAContacto(optyNumber: string, partyId: string): Promise<void> {
  await oracleFetch(`/opportunities/${encodeURIComponent(optyNumber)}?onlyData=true`, { method: "PATCH", body: JSON.stringify({ TargetPartyId: Number(partyId) }) });
}

/** Pasa el lead a otro contacto (CustomerId), también si está convertido. AccountPartyNumber lo recalcula Oracle. */
export async function moverLeadAContacto(leadId: string, partyId: string): Promise<void> {
  await oracleFetch(`/leads/${encodeURIComponent(leadId)}?onlyData=true`, { method: "PATCH", body: JSON.stringify({ CustomerId: Number(partyId) }) });
}

/** Pasa la actividad a otro contacto (AccountId). Su LeadId no cambia. */
export async function moverActividadAContacto(activityNumber: string, partyId: string): Promise<void> {
  await oracleFetch(`/activities/${encodeURIComponent(activityNumber)}?onlyData=true`, { method: "PATCH", body: JSON.stringify({ AccountId: Number(partyId) }) });
}

/** Elimina el contacto. Oracle lo rechaza si aún tiene datos que dependen de él. */
export async function eliminarContactoOracle(partyNumber: string): Promise<void> {
  await oracleFetch(`/contacts/${encodeURIComponent(partyNumber)}`, { method: "DELETE" });
}

// ─── Crear contacto por SOAP (Eloqua → Oracle: Crear contacto) ───────────────
//
// Por REST, POST /contacts con documento siempre falla con «El número de documento … ya está en uso» (la validación de
// Application Composer se encuentra a sí misma al crear; probado el 08/11/2026 con números que nadie tenía), y sin
// documento lo rechaza porque es obligatorio. El SOAP PersonService.createPerson sí crea (con documento y fecha de
// nacimiento, que Oracle exige) y sigue rechazando un documento repetido. El resultado es un contacto normal
// (ZCA_CONTACT) que REST ve y edita.

const SOAP_PERSONA = "/foundationParties/PersonService";
const NS_TIPOS = "http://xmlns.oracle.com/apps/cdm/foundation/parties/personService/applicationModule/types/";
const NS_PERSONA = "http://xmlns.oracle.com/apps/cdm/foundation/parties/personService/";
const NS_PARTY = "http://xmlns.oracle.com/apps/cdm/foundation/parties/partyService/";

export interface PersonaNueva {
  nombres: string;
  /** Oracle (su formulario) pide apellido paterno: con identidad validada va un espacio (acuerdo). */
  apellidoPaterno: string;
  apellidoMaterno?: string;
  documento: string;
  tipoDocumento?: string;
  /** YYYY-MM-DD. Obligatoria en Oracle. */
  fechaNacimiento: string;
}

const xml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Sobre SOAP de createPerson (persona con uso CONTACT). Puro: se prueba sin red. */
export function sobreCrearPersona(p: PersonaNueva): string {
  const campo = (nombre: string, valor: string | undefined) => (valor != null && valor !== "" ? `<per:${nombre}>${xml(valor)}</per:${nombre}>` : "");
  return [
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:typ="${NS_TIPOS}" xmlns:per="${NS_PERSONA}" xmlns:par="${NS_PARTY}">`,
    `<soapenv:Header/><soapenv:Body><typ:createPerson><typ:personParty>`,
    `<per:CreatedByModule>HZ_WS</per:CreatedByModule>`,
    `<per:PersonProfile>`,
    campo("PersonFirstName", p.nombres),
    campo("PersonLastName", p.apellidoPaterno),
    `<per:CreatedByModule>HZ_WS</per:CreatedByModule>`,
    campo("CTRNrodedocumento_c", p.documento),
    campo("CTRTipodedocumento_c", p.tipoDocumento),
    campo("CTRApellidoMaterno_c", p.apellidoMaterno),
    campo("DateOfBirth", p.fechaNacimiento),
    `</per:PersonProfile>`,
    `<per:PartyUsageAssignment><par:PartyUsageCode>CONTACT</par:PartyUsageCode><par:CreatedByModule>HZ_WS</par:CreatedByModule></per:PartyUsageAssignment>`,
    `</typ:personParty></typ:createPerson></soapenv:Body></soapenv:Envelope>`,
  ].join("");
}

const decodificar = (v: string) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Lo que importa de una respuesta SOAP: la falla (si la hay) y la persona creada. Puro: se prueba sin red. */
export function leerRespuestaSoap(respuesta: string): { falla: string | null; partyId: string | null; partyNumber: string | null } {
  const valor = (c: string) => respuesta.match(new RegExp(`<(?:[\\w-]+:)?${c}(?:\\s[^>]*)?>([^<]*)<`))?.[1] ?? null;
  const falla = valor("faultstring");
  return { falla: falla ? decodificar(falla) : null, partyId: valor("PartyId"), partyNumber: valor("PartyNumber") };
}

/** Crea la persona (contacto) por SOAP y devuelve su PartyId y PartyNumber. Una falla de Oracle lanza con su mensaje. */
export async function crearPersonaSoap(p: PersonaNueva): Promise<{ partyId: string; partyNumber: string }> {
  const { headers } = config();
  const res = await fetch(`${raizOracle()}${SOAP_PERSONA}`, {
    method: "POST",
    headers: { Authorization: headers.Authorization, "Content-Type": "text/xml; charset=utf-8", SOAPAction: "createPerson" },
    body: sobreCrearPersona(p),
    cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  });
  const r = leerRespuestaSoap(await res.text());
  if (r.falla) throw new Error(`Oracle CRM respondió ${res.status}: ${r.falla}`);
  if (!res.ok || !r.partyId || !r.partyNumber) throw new Error(`Oracle CRM respondió ${res.status} al crear la persona sin devolver su número`);
  return { partyId: r.partyId, partyNumber: r.partyNumber };
}

/**
 * Atributos del contacto que se pueden escribir por SOAP (PersonProfile): los propios (PersonDEO_X → X) y la fecha de
 * nacimiento. Por REST, los propios con lista de valores (grado, institución, tipo de cargo, casillas) responden 500
 * sin texto; por SOAP se guardan (probado el 08/11/2026).
 */
export function nombreSoapDePersona(atributo: string): string | null {
  if (atributo.startsWith("PersonDEO_")) return atributo.slice("PersonDEO_".length);
  if (atributo === "DateOfBirth") return "DateOfBirth";
  return null;
}

/** Sobre SOAP de updatePerson con esos atributos en el PersonProfile. Puro: se prueba sin red. */
export function sobreActualizarPersona(partyId: string, campos: Record<string, unknown>): string {
  const valores = Object.entries(campos)
    .map(([k, v]) => {
      const n = nombreSoapDePersona(k);
      if (!n) throw new Error(`${k} no se puede escribir por SOAP`);
      return v == null || v === "" ? `<per:${n} xsi:nil="true"/>` : `<per:${n}>${xml(String(v))}</per:${n}>`;
    })
    .join("");
  return [
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:typ="${NS_TIPOS}" xmlns:per="${NS_PERSONA}">`,
    `<soapenv:Header/><soapenv:Body><typ:updatePerson><typ:personParty><per:PartyId>${xml(partyId)}</per:PartyId>`,
    `<per:PersonProfile><per:PartyId>${xml(partyId)}</per:PartyId><per:PersonProfileId>${xml(partyId)}</per:PersonProfileId>${valores}</per:PersonProfile>`,
    `</typ:personParty></typ:updatePerson></soapenv:Body></soapenv:Envelope>`,
  ].join("");
}

/** Escribe atributos del contacto por SOAP updatePerson. Una falla de Oracle lanza con su mensaje. */
export async function actualizarPersonaSoap(partyId: string, campos: Record<string, unknown>): Promise<void> {
  const { headers } = config();
  const res = await fetch(`${raizOracle()}${SOAP_PERSONA}`, {
    method: "POST",
    headers: { Authorization: headers.Authorization, "Content-Type": "text/xml; charset=utf-8", SOAPAction: "updatePerson" },
    body: sobreActualizarPersona(partyId, campos),
    cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  });
  const r = leerRespuestaSoap(await res.text());
  if (r.falla) throw new Error(`Oracle CRM respondió ${res.status} (SOAP): ${r.falla}`);
  if (!res.ok) throw new Error(`Oracle CRM respondió ${res.status} (SOAP) al actualizar la persona`);
}

// ─── Cuenta (empresa) por RUC ────────────────────────────────────────────────

export type CuentaOracle = { partyId: string; partyNumber: string; nombre: string; ruc: string };

/** De varias cuentas con el mismo RUC, la más antigua (PartyNumber menor: suele ser la original). */
export function cuentaMasAntigua(cuentas: CuentaOracle[]): CuentaOracle | null {
  return [...cuentas].sort((a, b) => Number(a.partyNumber) - Number(b.partyNumber))[0] ?? null;
}

/** La cuenta activa con ese RUC (campo `DUNSNumber`, que Oracle titula «RUC»); la más antigua si hay varias. */
export async function cuentaPorRuc(ruc: string): Promise<CuentaOracle | null> {
  if (!/^\d{11}$/.test(ruc)) return null;
  const params = new URLSearchParams({ q: `DUNSNumber='${ruc}';PartyStatus='A'`, fields: "PartyId,PartyNumber,OrganizationName,DUNSNumber", onlyData: "true", limit: "50" });
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/accounts?${params}`);
  return cuentaMasAntigua((page.items ?? []).map((a) => ({ partyId: texto(a.PartyId), partyNumber: texto(a.PartyNumber), nombre: texto(a.OrganizationName), ruc: texto(a.DUNSNumber) })));
}

/** Crea la cuenta con la razón social y el RUC (en `DUNSNumber`). */
export async function crearCuenta(c: { razonSocial: string; ruc: string }): Promise<CuentaOracle> {
  const r = await oracleFetch<Record<string, unknown>>(`/accounts?onlyData=true&fields=PartyId,PartyNumber,OrganizationName,DUNSNumber`, {
    method: "POST",
    body: JSON.stringify({ OrganizationName: c.razonSocial, DUNSNumber: c.ruc }),
  });
  return { partyId: texto(r.PartyId), partyNumber: texto(r.PartyNumber), nombre: texto(r.OrganizationName), ruc: texto(r.DUNSNumber) };
}

// ─── Listas de valores del contacto ──────────────────────────────────────────

const listas = new Map<string, { valores: Set<string>; leido: number }>();

/**
 * Códigos válidos de una lista de valores del contacto (`/contacts/{n}/lov/{lista}`), cacheados 30 min. Necesita un
 * contacto cualquiera para leerla (la lista es la misma para todos).
 */
export async function listaDeValores(partyNumber: string, lista: string): Promise<Set<string>> {
  const ya = listas.get(lista);
  if (ya && Date.now() - ya.leido < 30 * 60_000) return ya.valores;
  const page = await oracleFetch<{ items?: Record<string, unknown>[] }>(`/contacts/${encodeURIComponent(partyNumber)}/lov/${encodeURIComponent(lista)}?onlyData=true&limit=500`);
  // Listas de lookup: LookupCode / Value; la de países (CountriesLOV): TerritoryCode.
  const valores = new Set((page.items ?? []).map((i) => texto(i.LookupCode ?? i.Value ?? i.TerritoryCode ?? Object.values(i)[0])).filter(Boolean));
  listas.set(lista, { valores, leido: Date.now() });
  return valores;
}

/**
 * Últimos 10 leads y últimas 10 oportunidades de un contacto, para el puntaje de contactabilidad
 * (src/lib/contactabilidad.ts). Las oportunidades se buscan por TargetPartyId (PrimaryContactPartyId no es consultable).
 */
export async function historialContactabilidad(partyId: string): Promise<{ leads: LeadContactabilidad[]; oportunidades: OportunidadContactabilidad[] }> {
  if (!/^\d+$/.test(partyId)) return { leads: [], oportunidades: [] };
  const pl = new URLSearchParams({ fields: "LeadId,LeadNumber,StatusCode,Rank,RetireReasonCode,CTRGradoNoGrado_c,ProductGroupName,CreationDate", q: `CustomerId=${partyId}`, orderBy: "CreationDate:desc", limit: "10", onlyData: "true" });
  const po = new URLSearchParams({ fields: "OptyNumber,StatusCode,SalesStage,ReasonWonLostCode,CTRGradoNoGrado_c", q: `TargetPartyId=${partyId}`, orderBy: "CreationDate:desc", limit: "10", onlyData: "true" });
  const [l, o] = await Promise.all([
    oracleFetch<{ items?: Record<string, unknown>[] }>(`/leads?${pl}`),
    oracleFetch<{ items?: Record<string, unknown>[] }>(`/opportunities?${po}`),
  ]);
  return {
    leads: (l.items ?? []).map((it) => ({ numero: texto(it.LeadNumber), estado: texto(it.StatusCode), rank: texto(it.Rank), motivoBaja: texto(it.RetireReasonCode), grado: texto(it.CTRGradoNoGrado_c), id: texto(it.LeadId), programa: texto(it.ProductGroupName), fecha: texto(it.CreationDate) })),
    oportunidades: (o.items ?? []).map((it) => ({ numero: texto(it.OptyNumber), estado: texto(it.StatusCode), etapa: texto(it.SalesStage), motivo: texto(it.ReasonWonLostCode), grado: texto(it.CTRGradoNoGrado_c) })),
  };
}

/** Nombre y correo de un vendedor por su PartyNumber (el dueño de un lead). null = no existe. */
export async function recursoPorPartyNumber(partyNumber: string): Promise<{ nombre: string; correo: string } | null> {
  if (!/^\d+$/.test(partyNumber)) return null;
  const params = new URLSearchParams({ fields: "PartyName,ResourceEmail", q: `ResourcePartyNumber=${partyNumber}`, onlyData: "true", limit: "1" });
  const page = await oracleFetch<{ items?: ResourceUser[] }>(`/resourceUsers?${params}`);
  const r = page.items?.[0];
  return r ? { nombre: r.PartyName ?? "", correo: r.ResourceEmail ?? "" } : null;
}

/** ResourcePartyId (OwnerId del lead) de un vendedor por su PartyNumber. */
export async function ownerIdDeVendedor(partyNumber: string): Promise<string | null> {
  if (!/^\d+$/.test(partyNumber)) return null;
  const params = new URLSearchParams({ fields: "ResourcePartyId", q: `ResourcePartyNumber=${partyNumber}`, onlyData: "true", limit: "1" });
  const page = await oracleFetch<{ items?: ResourceUser[] }>(`/resourceUsers?${params}`);
  const id = page.items?.[0]?.ResourcePartyId;
  return id != null ? String(id) : null;
}
