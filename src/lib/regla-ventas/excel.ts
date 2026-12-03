/** Lee una hoja de los Excel de la regla de ventas (server-only). */
import ExcelJS from "exceljs";

export type FilaExcel = Record<string, unknown>;

function valorCelda(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined || typeof v !== "object" || v instanceof Date) return v;
  if ("result" in v) return v.result;
  if ("richText" in v) return v.richText.map((t) => t.text).join("");
  if ("text" in v) return v.text;
  return v;
}

export async function leerHoja(buffer: Uint8Array, hoja: string): Promise<FilaExcel[]> {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const ws = libro.getWorksheet(hoja);
  if (!ws) throw new Error(`El Excel no tiene la hoja "${hoja}"`);
  const columnas = new Map<string, number>();
  ws.getRow(1).eachCell((c, i) => columnas.set(String(valorCelda(c.value)).trim(), i));
  const filas: FilaExcel[] = [];
  ws.eachRow((row, numero) => {
    if (numero === 1) return;
    const valores: FilaExcel = {};
    for (const [nombre, i] of columnas) valores[nombre] = valorCelda(row.getCell(i).value);
    filas.push(valores);
  });
  return filas;
}
