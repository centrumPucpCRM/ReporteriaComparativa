/** Qué hay que escribir en Supabase para traer los Excel. Sin E/S. */
import { claveTexto, type Fila } from "./decidir";

export interface FilaEsfuerzo {
  codigo_crm: string;
  party_number: string;
  esfuerzo: number;
}

export interface FilaDistribucion {
  codigo_crm: string;
  party_number: string;
  email: string | null;
  tr_marketing: number;
  tr_ventas: number;
  tr_reasignacion_a_favor: number;
  tr_reasignacion_en_contra: number;
}

const CONTADORES = ["tr_marketing", "tr_ventas", "tr_reasignacion_a_favor", "tr_reasignacion_en_contra"] as const;
const numero = (v: unknown) => Number(v) || 0;
const llave = (f: { codigo_crm: string; party_number: string }) => `${f.codigo_crm}|${f.party_number}`;

/** El esfuerzo es un estado: manda el Excel. */
export function cambiosEsfuerzo(excel: Fila[], actual: FilaEsfuerzo[]): FilaEsfuerzo[] {
  const previo = new Map(actual.map((f) => [llave(f), f.esfuerzo]));
  const nuevos = new Map<string, FilaEsfuerzo>();
  for (const f of excel) {
    const fila = { codigo_crm: claveTexto(f.P_CTRNumProducto_c), party_number: claveTexto(f.V_ResourceNumber), esfuerzo: numero(f.Vendedor_Esfuerzo) };
    if (fila.codigo_crm && fila.party_number) nuevos.set(llave(fila), fila);
  }
  return [...nuevos.values()].filter((f) => previo.get(llave(f)) !== f.esfuerzo);
}

/** Los contadores solo crecen: se queda el mayor, para no perder lo que este flujo sumó y el Excel no conoce. */
export function cambiosDistribucion(excel: Fila[], actual: FilaDistribucion[]): FilaDistribucion[] {
  const totales = new Map<string, FilaDistribucion>();
  for (const f of excel) {
    const fila = { codigo_crm: claveTexto(f.P_CodigoCRM), party_number: claveTexto(f.PartyNumber) };
    if (!fila.codigo_crm || !fila.party_number) continue;
    const t = totales.get(llave(fila)) ?? { ...fila, email: f.EmailAddress ? String(f.EmailAddress) : null, tr_marketing: 0, tr_ventas: 0, tr_reasignacion_a_favor: 0, tr_reasignacion_en_contra: 0 };
    t.tr_marketing += numero(f.TR_MARKETING);
    t.tr_ventas += numero(f.TR_VENTAS);
    t.tr_reasignacion_a_favor += numero(f.TR_REASIGNACION_A_FAVOR);
    t.tr_reasignacion_en_contra += numero(f.TR_REASIGNACION_EN_CONTRA);
    totales.set(llave(fila), t);
  }
  const previo = new Map(actual.map((f) => [llave(f), f]));
  const cambios: FilaDistribucion[] = [];
  for (const t of totales.values()) {
    const p = previo.get(llave(t));
    if (!p) {
      cambios.push(t);
      continue;
    }
    if (CONTADORES.some((c) => t[c] > p[c])) {
      const fila = { ...p, email: p.email ?? t.email };
      for (const c of CONTADORES) fila[c] = Math.max(t[c], p[c]);
      cambios.push(fila);
    }
  }
  return cambios;
}
