/**
 * Carga del padrón reducido del RUC de SUNAT por tramos, para que corra en Vercel (sin disco y con menos de 300 s
 * por función, el tope del plan Hobby). Misma lógica de `scripts/identidad/ingestar.ts`, en dos etapas:
 *  1. repartir (TRAMOS pasos): cada uno lee el zip al vuelo y procesa solo su cubeta de RUC; sube completos sus
 *     archivos `dni/` y `ruc/` y deja las líneas de `nombres/` y `empresas/` en intermedios por tramo de destino.
 *  2. juntar (TRAMOS pasos): cada uno arma sus archivos `nombres/` y `empresas/` con los intermedios de todas las
 *     cubetas. Un archivo pertenece al tramo `Number(shard) % TRAMOS`.
 *
 * Puro salvo `node:zlib`: no toca Supabase ni la red (eso está en `sincronizar-padron.ts`). El formato de cada
 * línea es exactamente el del script, así que `padron.ts` lee igual lo que suba cualquiera de los dos.
 */
import { createInflateRaw, gzipSync } from "node:zlib";
import { clavesIndiceEmpresa, clavesIndicePersona, shardDni, shardEmpresa, shardNombre, shardRuc } from "./texto";

export const URL_PADRON = "https://www2.sunat.gob.pe/padron_reducido_ruc.zip";
/** Cubetas de la etapa 1 y tramos de la etapa 2. */
export const TRAMOS = 16;
export const PREFIJOS = ["dni", "ruc", "nombres", "empresas"] as const;

export interface Conteos {
  lineas: number;
  dni: number;
  ruc: number;
  nombres: number;
  empresas: number;
  malFormadas: number;
}
export const conteosVacios = (): Conteos => ({ lineas: 0, dni: 0, ruc: 0, nombres: 0, empresas: 0, malFormadas: 0 });

/** Catálogos de estado y condición del contribuyente. Solo se agregan valores al final: los índices no cambian. */
export interface Catalogo {
  estados: string[];
  condiciones: string[];
}

const VACIOS = new Set(["-", "--", "NO DISPONIBLE", "SIN DATO", ""]);
export function limpio(v: string | undefined): string {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (VACIOS.has(s.toUpperCase())) return "";
  // SUNAT publica en mayúsculas pero a veces con la ñ en minúscula ("PIñA").
  return (/[a-z]/.test(s) ? s : s.toUpperCase()).replace(/\|/g, " ");
}

/** Dónde empieza el contenido deflate del zip de SUNAT (una sola entrada). Lanza si el formato cambió. */
export function inicioDeflate(cab: Buffer): number {
  if (cab.length < 30 || cab.readUInt32LE(0) !== 0x04034b50) throw new Error("El archivo de SUNAT no es un .zip válido");
  if (cab.readUInt16LE(8) !== 8) throw new Error("El zip de SUNAT no viene con deflate: cambió el formato");
  return 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);
}

export interface ResultadoReparto {
  /** Archivos `dni/…` y `ruc/…` completos de esta cubeta (sus shards caen enteros en ella). */
  finales: Map<string, string[]>;
  /** Por tramo de destino (shard % TRAMOS): líneas «archivo\tlínea» de `nombres/…` y `empresas/…`. */
  intermedios: Map<number, string[]>;
  conteos: Conteos;
}

/**
 * Etapa 1 · repartir: lee el zip completo (en el orden en que llega) pero procesa a fondo solo las líneas de su
 * cubeta: las de RUC cuyos dígitos 8 a 10 (el shard de `dni/` y `ruc/`) dan `% total === cubeta`. Descomprimir y
 * recorrer todo toma ~13 s; el trabajo pesado (nombres, catálogos, claves del índice) es 1/total.
 * `catalogo` se modifica: si aparece un estado o condición nuevo se agrega al final.
 */
export async function repartir(
  zip: AsyncIterable<Uint8Array>,
  cubeta: number,
  catalogo: Catalogo,
  alLeer?: (bytes: number) => void,
  total = TRAMOS,
): Promise<ResultadoReparto> {
  const finales = new Map<string, string[]>();
  const intermedios = new Map<number, string[]>();
  const c = conteosVacios();
  const final = (archivo: string, linea: string) => {
    const b = finales.get(archivo);
    if (b) b.push(linea);
    else finales.set(archivo, [linea]);
  };
  const intermedio = (shard: string, archivo: string, linea: string) => {
    const t = Number(shard) % total;
    const b = intermedios.get(t);
    if (b) b.push(`${archivo}\t${linea}`);
    else intermedios.set(t, [`${archivo}\t${linea}`]);
  };
  const idx = (cat: string[], v: string | undefined) => {
    const t = limpio(v);
    if (!t) return -1;
    const i = cat.indexOf(t);
    return i >= 0 ? i : cat.push(t) - 1;
  };
  const digito = (b: number) => (b >= 48 && b <= 57 ? b - 48 : NaN);

  const procesar = (buf: Buffer, ini: number, fin: number) => {
    c.lineas++;
    if (c.lineas === 1) return; // cabecera
    if (fin - ini < 12 || buf[ini + 11] !== 0x7c) return;
    // Cubeta por bytes, sin convertir la línea: así las 15/16 ajenas cuestan casi nada.
    const sh = digito(buf[ini + 7]) * 100 + digito(buf[ini + 8]) * 10 + digito(buf[ini + 9]);
    if (!(sh % total === cubeta)) return;
    const p = buf.toString("latin1", ini, fin).split("|"); // el padrón reducido viene en latin-1
    const ruc = p[0];
    if (!/^\d{11}$/.test(ruc)) return void c.malFormadas++;
    const nombre = limpio(p[1]);
    if (!nombre) return void c.malFormadas++;
    if (ruc.startsWith("10")) {
      const dni = ruc.slice(2, 10);
      final(`dni/${shardDni(dni)}`, `${dni}|${nombre}|${idx(catalogo.estados, p[2])}|${idx(catalogo.condiciones, p[3])}`);
      c.dni++;
      for (const clave of clavesIndicePersona(nombre)) {
        const sn = shardNombre(clave);
        intermedio(sn, `n${sn}`, `${dni}|${nombre}`);
        c.nombres++;
      }
    } else {
      final(`ruc/${shardRuc(ruc)}`, `${ruc}|${nombre}|${idx(catalogo.estados, p[2])}|${idx(catalogo.condiciones, p[3])}`);
      c.ruc++;
      if (ruc.startsWith("20")) {
        for (const palabra of clavesIndiceEmpresa(nombre)) {
          const se = shardEmpresa(palabra);
          intermedio(se, `e${se}`, `${ruc}|${nombre}`);
          c.empresas++;
        }
      }
    }
  };

  let resto: Buffer = Buffer.alloc(0);
  const inflate = createInflateRaw();
  inflate.on("data", (chunk: Buffer) => {
    const buf = resto.length ? Buffer.concat([resto, chunk]) : chunk;
    let ini = 0;
    let nl: number;
    while ((nl = buf.indexOf(0x0a, ini)) !== -1) {
      let fin = nl;
      if (fin > ini && buf[fin - 1] === 0x0d) fin--;
      procesar(buf, ini, fin);
      ini = nl + 1;
    }
    resto = Buffer.from(buf.subarray(ini));
  });
  const terminado = new Promise<void>((ok, fail) => {
    inflate.on("end", ok);
    inflate.on("error", fail);
  });

  // La cabecera local del zip dice dónde empieza el deflate; se junta lo justo para leerla.
  let cabecera: Buffer | null = Buffer.alloc(0);
  let saltar = -1;
  let leidos = 0;
  for await (const trozo of zip) {
    let chunk = Buffer.from(trozo.buffer, trozo.byteOffset, trozo.byteLength);
    leidos += chunk.length;
    alLeer?.(leidos);
    if (cabecera) {
      cabecera = Buffer.concat([cabecera, chunk]);
      if (cabecera.length < 30) continue;
      if (saltar < 0) saltar = 30 + cabecera.readUInt16LE(26) + cabecera.readUInt16LE(28);
      if (cabecera.length < saltar) continue;
      inicioDeflate(cabecera);
      chunk = cabecera.subarray(saltar);
      cabecera = null;
    }
    if (!inflate.write(chunk)) await new Promise((r) => inflate.once("drain", r));
  }
  if (cabecera) throw new Error("El zip de SUNAT llegó vacío o cortado");
  inflate.end();
  await terminado;
  if (resto.length) procesar(resto, 0, resto.length);
  return { finales, intermedios, conteos: c };
}

/** Etapa 2 · juntar: las líneas «archivo\tlínea» de todas las cubetas para un tramo → archivo → líneas. */
export function juntar(lineas: Iterable<string>): Map<string, string[]> {
  const archivos = new Map<string, string[]>();
  for (const l of lineas) {
    const tab = l.indexOf("\t");
    if (tab < 0) continue;
    const clave = l.slice(0, tab);
    const archivo = `${clave[0] === "n" ? "nombres" : "empresas"}/${clave.slice(1)}`;
    const b = archivos.get(archivo);
    if (b) b.push(l.slice(tab + 1));
    else archivos.set(archivo, [l.slice(tab + 1)]);
  }
  return archivos;
}

/** Ordenadas, sin repetidos (una persona puede caer dos veces en un shard de nombres) y en gzip, como el script. */
export function comprimir(lineas: string[]): Buffer {
  const unicas = [...new Set(lineas)].sort();
  return gzipSync(Buffer.from(unicas.join("\n") + "\n", "utf8"), { level: 9 });
}

/** El manifest que lee `padron.ts`; mismo formato que el del script. */
export function armarManifest(o: { fechaFuente: string | null; catalogo: Catalogo; conteos: Conteos; bytes: number; archivos: number }) {
  return {
    fuente: "padron_reducido_ruc (SUNAT)",
    url: URL_PADRON,
    fecha_fuente: o.fechaFuente,
    generado_en: new Date().toISOString(),
    cargado_desde: "plataforma (Vercel, por tramos)",
    formato: {
      dni: "dni|nombre|idx_estado|idx_condicion · shard = dni.slice(5,8)",
      ruc: "ruc|razon_social|idx_estado|idx_condicion · shard = ruc.slice(7,10)",
      nombres: "dni|nombre · shard = fnv1a(PALABRA/INICIAL) % 4096 (ver clavesIndicePersona)",
      empresas: "ruc|razon_social · shard = fnv1a(PALABRA) % 2048 (ver clavesIndiceEmpresa)",
    },
    estados: o.catalogo.estados,
    condiciones: o.catalogo.condiciones,
    conteos: o.conteos,
    bytes_comprimidos: o.bytes,
    archivos: o.archivos,
  };
}
