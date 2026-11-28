import ExcelJS from "exceljs";
import Papa from "papaparse";
import { PDFDocument, PDFName } from "pdf-lib";
import { unzipSync } from "fflate";
import { AnalysisError } from "./errors";

export const MAX_PAIR_BYTES = 4_000_000;
export const MAX_REQUEST_BYTES = MAX_PAIR_BYTES + 32_768;
export type Role = "bank" | "collection";
export interface Part {
  role: Role;
  id: string;
  context: string;
  contextOnly: { kind: "pdf-pages" | "sheet-rows"; indexes: number[] };
  indexes: number[];
  filename: string;
  data: string;
  split?: () => Promise<[Part, Part]>;
}
interface Row {
  index: number;
  values: string[];
}
const MAX_ROWS = 2400;
const MAX_SHEETS = 16;
const MAX_COLUMNS = 180;
const MAX_CELL_CHARS = 4000;
const MAX_CHUNK_CHARS = 24000;
const privateHeader =
  /^(?:(?:(?:mobile|phone|telephone|fax|e-?mail|social security|national id|identity|identity card|bank account|iban|mailing address|street address|address)(?: (?:number|no\.?|address|id))?)|(?:כתובת (?:מייל|דוא.?ל)|מספר (?:טלפון|נייד|חשבון(?: בנק)?|זהות)|טלפון(?: נייד)?|נייד|דוא.?ל|דואר אלקטרוני|כתובת מגורים|כתובת למשלוח דואר|כתובת פרטית|תעודת זהות|ת.?ז|אימייל))$/iu;
const privateValue =
  /(?:\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b|[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:מספר חשבון|מספר זהות|תעודת זהות|טלפון|bank account|national id|phone)(?:\s*(?:number|no\.?))?\s*[:#]\s*[+\d][\d ./()-]{5,}\d)/giu;

function safeText(value: string) {
  if (value.length > MAX_CELL_CHARS)
    throw new AnalysisError(
      "נמצא תא ארוך מדי. יש לצמצם את הטבלה לעמודות הכספיות הנחוצות.",
    );
  return value.trim().replace(privateValue, "[הושחר]");
}

function createPart(
  role: Role,
  id: string,
  context: string,
  indexes: number[],
  bytes: Uint8Array,
  extension: "txt" | "pdf",
  contextIndexes: number[] = [],
): Part {
  const mime = extension === "pdf" ? "application/pdf" : "text/plain";
  return {
    role,
    id,
    context,
    contextOnly: {
      kind: extension === "pdf" ? "pdf-pages" : "sheet-rows",
      indexes: contextIndexes,
    },
    indexes,
    filename: id + "." + extension,
    data: "data:" + mime + ";base64," + Buffer.from(bytes).toString("base64"),
  };
}

function tableParts(
  role: Role,
  sheets: { name: string; rows: Row[] }[],
): Part[] {
  const parts: Part[] = [];
  let rowCount = 0;
  for (const { name, rows } of sheets) {
    rowCount += rows.length;
    if (rowCount > MAX_ROWS)
      throw new AnalysisError(
        "מספר השורות חורג מהמגבלה. יש לבחור תקופת דיווח קצרה יותר.",
      );
    const masked = new Set<number>();
    const cleaned = rows.map(({ index, values }) => {
      if (values.length > MAX_COLUMNS)
        throw new AnalysisError(
          "מספר העמודות גדול מדי. יש לצמצם את הקובץ לעמודות הדרושות.",
        );
      const entries = values
        .map((v, column) => ({ text: v.trim(), column }))
        .filter((e) => e.text);
      // A vertical label/value form must not hide unrelated identifiers on later rows.
      const vertical =
        entries.length === 2 &&
        privateHeader.test(entries[0].text) &&
        !privateHeader.test(entries[1].text) &&
        /[\d@]/.test(entries[1].text);
      if (vertical)
        return {
          index,
          values: values.map((cell, column) =>
            column === entries[1].column ? "[הושחר]" : safeText(cell),
          ),
        };
      values.forEach((cell, column) => {
        if (privateHeader.test(cell.trim())) masked.add(column);
      });
      return {
        index,
        values: values.map((cell, column) =>
          masked.has(column) ? "[הושחר]" : safeText(cell),
        ),
      };
    });
    if (!cleaned.length) continue;
    // Context rows are labelled and never count twice as financial records.
    const contextRows = cleaned.slice(0, 3);
    function build(start: number, end: number, id: string): Part {
      const batch = cleaned.slice(start, end);
      const preceding = cleaned.slice(Math.max(0, start - 5), start);
      const context =
        start === 0
          ? []
          : Array.from(
              new Map(
                [
                  ...contextRows.filter(
                    (row) => row.index < cleaned[start].index,
                  ),
                  ...preceding,
                ].map((row) => [row.index, row]),
              ).values(),
            );
      const source = JSON.stringify({
        sheet: safeText(name),
        columns:
          "zero-based array index 0=A, 1=B, etc.; indexes are original 1-based row numbers",
        contextOnlyDoNotExtract: context,
        rowsToExtract: batch,
      });
      const part = createPart(
        role,
        id,
        "Original sheet " + safeText(name) + ". Cite original row and column.",
        batch.map((r) => r.index),
        Buffer.from(source),
        "txt",
        context.map((r) => r.index),
      );
      if (end - start > 1) {
        const middle = start + Math.ceil((end - start) / 2);
        part.split = async () => [
          build(start, middle, id + "a"),
          build(middle, end, id + "b"),
        ];
      }
      return part;
    }
    let next = 0;
    while (next < cleaned.length) {
      const start = next;
      let size = 0;
      while (
        next < cleaned.length &&
        next - start < (role === "collection" ? 24 : 42)
      ) {
        const row = cleaned[next];
        const chars = JSON.stringify(row).length;
        if (chars > MAX_CHUNK_CHARS)
          throw new AnalysisError("שורה בקובץ גדולה מכדי לעבד אותה במלואה.");
        if (next > start && size + chars > MAX_CHUNK_CHARS) break;
        next++;
        size += chars;
      }
      parts.push(build(start, next, role + "-" + (parts.length + 1)));
    }
  }
  return parts;
}

function csvRows(bytes: Uint8Array): Row[] {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    text = new TextDecoder("utf-16le").decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff)
    text = new TextDecoder("utf-16be").decode(bytes);
  else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1255").decode(bytes);
    }
  }
  if (text.includes("\u0000"))
    throw new AnalysisError("קובץ ה־CSV אינו קובץ טקסט קריא.");
  const rows: Row[] = [];
  let index = 0;
  Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    delimitersToGuess: [",", ";", "\t", "|"],
    step(result) {
      index++;
      if (result.errors.some((e) => e.code !== "UndetectableDelimiter"))
        throw new AnalysisError(
          "מבנה ה־CSV אינו תקין. יש לבדוק את המרכאות והמפרידים.",
        );
      if (result.data.some((v) => v.trim()))
        rows.push({ index, values: result.data });
      if (rows.length > MAX_ROWS)
        throw new AnalysisError("מספר השורות בקובץ גדול מדי.");
    },
  });
  return rows;
}

function inspectArchive(bytes: Uint8Array) {
  let size = 0,
    entries = 0,
    workbook = false;
  unzipSync(bytes, {
    filter: (entry) => {
      size += entry.originalSize;
      if (
        ++entries > 1800 ||
        size > 20_000_000 ||
        entry.originalSize > 10_000_000
      )
        throw new AnalysisError("חוברת העבודה גדולה מדי לאחר פתיחה.");
      if (entry.name === "xl/workbook.xml") workbook = true;
      if (/vbaProject\.bin$|^xl\/embeddings\//i.test(entry.name))
        throw new AnalysisError(
          "יש לשמור עותק XLSX פשוט ללא מאקרו או אובייקטים מוטמעים.",
        );
      return false;
    },
  });
  if (!workbook) throw new AnalysisError("קובץ ה־XLSX אינו חוברת עבודה תקינה.");
}

function cellString(value: ExcelJS.CellValue, numberFormat = ""): string {
  if (value == null) return "";
  if (value instanceof Date)
    return value.toISOString().replace(/T00:00:00\.000Z$/, "");
  if (typeof value === "number") {
    // Currency can exist only in Excel's display style. Preserve the symbol as printed (e.g. $ is ambiguous).
    const currency =
      numberFormat.match(
        /(?:USD|ILS|EUR|GBP|CAD|AUD|CHF|JPY|CNY|[₪€£¥₹])/i,
      )?.[0] ??
      (numberFormat.replace(/\[\$-[^\]]*\]/g, "").includes("$") ? "$" : "");
    if (currency) return String(value) + " " + currency;
    if (numberFormat.includes("%")) return String(value * 100) + "%";
  }
  if (typeof value !== "object") return String(value);
  if ("richText" in value)
    return value.richText.map((run) => run.text).join("");
  if ("hyperlink" in value) return value.text;
  if ("error" in value) return "[שגיאה בתא במקור]";
  if ("formula" in value || "sharedFormula" in value) {
    if (value.result == null) return "[נוסחה ללא ערך מחושב במקור]";
    return cellString(value.result, numberFormat);
  }
  return "";
}

async function spreadsheet(role: Role, bytes: Uint8Array, warnings: string[]) {
  inspectArchive(bytes);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as Parameters<typeof wb.xlsx.load>[0]);
  if (wb.worksheets.length > MAX_SHEETS)
    throw new AnalysisError(
      "יש יותר מדי גיליונות. יש לבחור את הגיליונות הדרושים בלבד.",
    );
  const sheets: { name: string; rows: Row[] }[] = [];
  let count = 0,
    maskedContent = false;
  for (const ws of wb.worksheets) {
    if (ws.state === "hidden" || ws.state === "veryHidden") {
      maskedContent = true;
      continue;
    }
    const rows: Row[] = [];
    ws.eachRow((row) => {
      if (row.hidden) {
        maskedContent = true;
        return;
      }
      const values: string[] = [];
      row.eachCell((cell, col) => {
        if (col > MAX_COLUMNS)
          throw new AnalysisError("עמודות הנתונים חורגות ממגבלת הרוחב.");
        if (ws.getColumn(col).hidden) {
          maskedContent = true;
          return;
        }
        // Merged cells repeat their master value in ExcelJS. Keep only the source cell.
        if (cell.isMerged && cell.master.address !== cell.address) return;
        values[col - 1] = cellString(cell.value, cell.numFmt);
      });
      if (values.some((v) => v.trim())) {
        rows.push({
          index: row.number,
          values: Array.from(values, (v) => v ?? ""),
        });
        if (++count > MAX_ROWS)
          throw new AnalysisError("מספר השורות בחוברת העבודה גדול מדי.");
      }
    });
    sheets.push({ name: ws.name, rows });
  }
  if (maskedContent)
    warnings.push("קובץ Excel כלל תוכן מוסתר. עובדו רק תאים גלויים.");
  return tableParts(role, sheets);
}

async function pdfParts(role: Role, bytes: Uint8Array) {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-"))
    throw new AnalysisError("חתימת קובץ ה־PDF אינה תקינה.");
  const original = await PDFDocument.load(bytes, { updateMetadata: false });
  const count = original.getPageCount();
  if (count > 48)
    throw new AnalysisError(
      "אפשר לעבד עד 48 עמודים במסמך PDF אחד. יש לבחור תקופה קצרה יותר.",
    );
  const size = role === "collection" ? 1 : 3;
  const parts: Part[] = [];
  async function build(first: number, end: number, id: string): Promise<Part> {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const indexes = Array.from({ length: end - first }, (_, i) => first + i);
    // The prior page supplies header / continued unit context but owns no facts in this slice.
    const preceding = first > 0 ? Array.from(new Set([0, first - 1])) : [];
    for (const page of await pdf.copyPages(original, [
      ...preceding,
      ...indexes,
    ])) {
      page.node.delete(PDFName.of("Annots"));
      pdf.addPage(page);
    }
    const absolute = indexes.map((i) => i + 1);
    const part = createPart(
      role,
      id,
      (first > 0
        ? "The first " +
          preceding.length +
          " physical page(s) correspond to original pages " +
          preceding.map((i) => i + 1).join(", ") +
          " in this order and are CONTEXT ONLY (global headers, debit/credit direction, continuation); never extract records from them. "
        : "") +
        "The target PDF pages are original pages " +
        absolute.join(", ") +
        ". Extract only these in order, with original absolute page numbers in evidence.",
      absolute,
      await pdf.save(),
      "pdf",
      preceding.map((i) => i + 1),
    );
    if (end - first > 1) {
      const middle = first + Math.ceil((end - first) / 2);
      part.split = () =>
        Promise.all([
          build(first, middle, id + "a"),
          build(middle, end, id + "b"),
        ]);
    }
    return part;
  }
  for (let first = 0; first < count; first += size) {
    parts.push(
      await build(
        first,
        Math.min(count, first + size),
        role + "-" + (parts.length + 1),
      ),
    );
  }
  return parts;
}

export async function prepareDocument(
  file: File,
  role: Role,
  warnings: string[] = [],
): Promise<Part[]> {
  if (!file.size || file.size > MAX_PAIR_BYTES)
    throw new AnalysisError("הקובץ ריק או גדול מדי.");
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["csv", "xlsx", "pdf"].includes(ext))
    throw new AnalysisError("יש לבחור קובץ PDF, XLSX או CSV.");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parts =
      ext === "pdf"
        ? await pdfParts(role, bytes)
        : ext === "xlsx"
          ? await spreadsheet(role, bytes, warnings)
          : tableParts(role, [{ name: "CSV", rows: csvRows(bytes) }]);
    if (!parts.length)
      throw new AnalysisError("לא נמצאו בקובץ עמודים או שורות גלויים לקריאה.");
    return parts;
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError(
      "לא ניתן לקרוא את הקובץ. יש לוודא שהפורמט תקין ושהקובץ אינו מוגן בסיסמה.",
    );
  }
}
