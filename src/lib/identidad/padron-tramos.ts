/**
 * Carga del padrón reducido del RUC de SUNAT por tramos, para que corra en Vercel (sin disco y con tope de tiempo
 * por función). Es la misma lógica de `scripts/identidad/ingestar.ts`, pero cada tramo lee el zip completo al vuelo
 * y se queda solo con los archivos que le tocan: `Number(shard) % TRAMOS === tramo`, en los cuatro prefijos.
 *
 * Puro salvo `node:zlib`: no toca Supabase ni la red (eso está en `sincronizar-padron.ts`). El formato de cada
 * línea es exactamente el del script, así que `padron.ts` lee igual lo que suba cualquiera de los dos.
 */
import { createInflateRaw, gzipSync } from "node:zlib";
import { clavesIndiceEmpresa, clavesIndicePersona, shardDni, shardEmpresa, shardNombre, shardRuc } from "./texto";

export const URL_PADRON = "https://www2.sunat.gob.pe/padron_reducido_ruc.zip";
/** Cuántas partes: cada una lee el zip entero (~400 MB) y guarda 1/TRAMOS de los ~8.100 archivos. */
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

export const enTramo = (shard: string, tramo: number, total = TRAMOS) => Number(shard) % total === tramo;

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

export interface ResultadoTramo {
  /** `dni/123` → líneas sin ordenar (pueden repetirse; `comprimir` las limpia). */
  archivos: Map<string, string[]>;
  conteos: Conteos;
}

/**
 * Lee el zip completo (en el orden en que llega) y arma los archivos del tramo. `catalogo` se modifica: si aparece
 * un estado o condición nuevo se agrega al final. `alLeer` recibe los bytes del zip leídos hasta ahora.
 */
export async function leerTramo(
  zip: AsyncIterable<Uint8Array>,
  tramo: number,
  catalogo: Catalogo,
  alLeer?: (bytes: number) => void,
  total = TRAMOS,
): Promise<ResultadoTramo> {
  const archivos = new Map<string, string[]>();
  const c = conteosVacios();
  const agregar = (archivo: string, linea: string) => {
    const b = archivos.get(archivo);
    if (b) b.push(linea);
    else archivos.set(archivo, [linea]);
  };
  const idx = (cat: string[], v: string | undefined) => {
    const t = limpio(v);
    if (!t) return -1;
    const i = cat.indexOf(t);
    return i >= 0 ? i : cat.push(t) - 1;
  };

  const procesar = (buf: Buffer) => {
    c.lineas++;
    if (c.lineas === 1) return; // cabecera
    if (buf.indexOf(0x7c) !== 11) return;
    const p = buf.toString("latin1").split("|"); // el padrón reducido viene en latin-1
    const ruc = p[0];
    if (!/^\d{11}$/.test(ruc)) return void c.malFormadas++;
    const nombre = limpio(p[1]);
    if (!nombre) return void c.malFormadas++;
    if (ruc.startsWith("10")) {
      const dni = ruc.slice(2, 10);
      const sd = shardDni(dni);
      if (enTramo(sd, tramo, total)) {
        agregar(`dni/${sd}`, `${dni}|${nombre}|${idx(catalogo.estados, p[2])}|${idx(catalogo.condiciones, p[3])}`);
        c.dni++;
      }
      for (const clave of clavesIndicePersona(nombre)) {
        const sn = shardNombre(clave);
        if (!enTramo(sn, tramo, total)) continue;
        agregar(`nombres/${sn}`, `${dni}|${nombre}`);
        c.nombres++;
      }
    } else {
      const sr = shardRuc(ruc);
      if (enTramo(sr, tramo, total)) {
        agregar(`ruc/${sr}`, `${ruc}|${nombre}|${idx(catalogo.estados, p[2])}|${idx(catalogo.condiciones, p[3])}`);
        c.ruc++;
      }
      if (ruc.startsWith("20")) {
        for (const palabra of clavesIndiceEmpresa(nombre)) {
          const se = shardEmpresa(palabra);
          if (!enTramo(se, tramo, total)) continue;
          agregar(`empresas/${se}`, `${ruc}|${nombre}`);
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
      procesar(buf.subarray(ini, fin));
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
  if (resto.length) procesar(resto);
  return { archivos, conteos: c };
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
