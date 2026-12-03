/**
 * Carga única de esfuerzo, distribución y prioridad desde los Excel de S3 a Supabase.
 * Uso: node --env-file=.env.local scripts/regla-ventas/carga-inicial.mjs
 * Se niega a correr si alguna tabla ya tiene datos: repetirla pisaría los contadores en uso.
 */
import ExcelJS from "exceljs";
import { createClient } from "@supabase/supabase-js";

const BASE = "https://area-comercial-proyectos.s3.us-east-1.amazonaws.com/Infobip/Territorios";
const LOTE = 500;

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY.trim(), { auth: { persistSession: false } }).schema("Regla_ventas");

function clave(v) {
  if (v === null || v === undefined) return "";
  const t = String(v).trim();
  return t.endsWith(".0") ? t.slice(0, -2) : t;
}

async function hoja(nombre) {
  const res = await fetch(`${BASE}/${nombre}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${nombre}: S3 respondió ${res.status}`);
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(await res.arrayBuffer());
  const ws = libro.getWorksheet("Detalle");
  const columnas = [];
  ws.getRow(1).eachCell((c, i) => (columnas[i] = String(c.value).trim()));
  const filas = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const f = {};
    columnas.forEach((nombreCol, i) => (f[nombreCol] = row.getCell(i).value));
    filas.push(f);
  });
  return filas;
}

async function vacia(tabla) {
  const { count, error } = await db.from(tabla).select("*", { count: "exact", head: true });
  if (error) throw new Error(`${tabla}: ${error.message}. ¿Corriste el SQL y expusiste el schema Regla_ventas?`);
  if (count) throw new Error(`${tabla} ya tiene ${count} filas: la carga inicial no se repite.`);
}

async function insertar(tabla, filas) {
  for (let i = 0; i < filas.length; i += LOTE) {
    const { error } = await db.from(tabla).insert(filas.slice(i, i + LOTE));
    if (error) throw new Error(`${tabla}: ${error.message}`);
  }
  console.log(`${tabla}: ${filas.length} filas`);
}

for (const t of ["esfuerzo", "distribucion", "prioridad"]) await vacia(t);
const [territorios, distribucion, prioridades] = await Promise.all([hoja("DetalleTerritorios.xlsx"), hoja("DistribucionLeads.xlsx"), hoja("TablaPrioridades.xlsx")]);

const esfuerzos = new Map();
for (const f of territorios) {
  const k = `${clave(f.P_CTRNumProducto_c)}|${clave(f.V_ResourceNumber)}`;
  esfuerzos.set(k, { codigo_crm: clave(f.P_CTRNumProducto_c), party_number: clave(f.V_ResourceNumber), esfuerzo: Number(f.Vendedor_Esfuerzo) || 0 });
}

const totales = new Map();
for (const f of distribucion) {
  const codigo = clave(f.P_CodigoCRM);
  const party = clave(f.PartyNumber);
  if (!codigo || !party) continue;
  const k = `${codigo}|${party}`;
  const t = totales.get(k) ?? { codigo_crm: codigo, party_number: party, email: f.EmailAddress ?? null, tr_marketing: 0, tr_ventas: 0, tr_reasignacion_a_favor: 0, tr_reasignacion_en_contra: 0 };
  t.tr_marketing += Number(f.TR_MARKETING) || 0;
  t.tr_ventas += Number(f.TR_VENTAS) || 0;
  t.tr_reasignacion_a_favor += Number(f.TR_REASIGNACION_A_FAVOR) || 0;
  t.tr_reasignacion_en_contra += Number(f.TR_REASIGNACION_EN_CONTRA) || 0;
  totales.set(k, t);
}

// La primera fila del Excel es la más reciente: se inserta al final para que tenga el id más alto.
const prioridad = prioridades.map((f) => ({ lead_id: clave(f.LeadId), cartera_jp: String(f["Cartera + JP"]), party_number: clave(f.ResourceNumber) })).reverse();

await insertar("esfuerzo", [...esfuerzos.values()]);
await insertar("distribucion", [...totales.values()]);
await insertar("prioridad", prioridad);
console.log("Carga inicial lista.");
