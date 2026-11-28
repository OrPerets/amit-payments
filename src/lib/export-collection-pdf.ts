import { PDFDocument, PageSizes } from "pdf-lib";
import type { Reconciliation } from "../domain/types";
import { collectionTables, columns } from "./collection-tables";
import { fractionDigits, localDate } from "../components/common";
import { total } from "../domain/ledger";

export async function downloadCollectionPdf(
  report: Reconciliation,
  building: string,
) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("דוח גבייה לבניין");
  pdf.setAuthor("עמית אקסלנס אחזקות בע״מ");
  const logo = new Image();
  logo.src = "/brand/collection-logo.jpg";
  await Promise.all([
    logo.decode(),
    document.fonts.load("700 16px Assistant"),
    document.fonts.load("400 16px Assistant"),
  ]);
  const tables = collectionTables(report);
  const [width, height] = PageSizes.A4;
  const canvas = document.createElement("canvas");
  const scale = 3;
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.direction = "rtl";
  ctx.textBaseline = "middle";
  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    max: number,
    bold = false,
    color = "#171717",
    align: CanvasTextAlign = "right",
  ) {
    ctx.font = `${bold ? 700 : 400} ${size}px Assistant`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y, max);
  }
  const currency = report.metadata.currency;
  const digits = fractionDigits(currency);
  const formatter = new Intl.NumberFormat("he-IL", {
    maximumFractionDigits: digits,
  });
  const format = (n: number) =>
    currency ? formatter.format(n / 10 ** digits) : "—";
  const count = 7;
  const pages = Math.ceil(tables.length / count);
  const left = 17,
    right = width - left;
  for (let p = 0; p < pages; p++) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(logo, width * 0.58, 9, 93, 71);
    text(
      "עמית אקסלנס אחזקות בע״מ – שירותי אחזקה וניקיון",
      width * 0.52,
      24,
      11,
      265,
      true,
    );
    text("טל׳: 0774024003     פקס: 0774034012", width * 0.52, 41, 10, 265);
    text("דוא״ל: office@amit-ex.net", width * 0.52, 56, 10, 265);
    ctx.fillStyle = "#292929";
    ctx.fillRect(left, 84, right - left, 0.8);
    text(
      "נכון לתאריך: " + localDate(report.metadata.asOf),
      left,
      95,
      9,
      190,
      true,
      "#171717",
      "left",
    );
    text(
      building ? "דוח גבייה לבניין: " + building : "דוח גבייה לבניין",
      width / 2,
      112,
      17,
      right - left,
      true,
      "#171717",
      "center",
    );
    text(
      "שולם = תקבולי בנק משויכים בניכוי החזרים  ·  יתרה = חיובים פחות שולם, כולל חיובים עתידיים",
      width / 2,
      132,
      9,
      right - left,
      false,
      "#343434",
      "center",
    );
    text(
      `מטבע: ${currency ?? "לא ידוע"}  ·  מקף מציין שאין נתון מזוהה  ·  הסיכומים כוללים נתונים מזוהים בלבד`,
      width / 2,
      146,
      9,
      right - left,
      false,
      "#343434",
      "center",
    );
    for (const [i, table] of tables
      .slice(p * count, (p + 1) * count)
      .entries()) {
      const y = 174 + i * 90;
      text(table.title, right, y, 11, right - left, true);
      const labels = [table.year, ...columns, "סה״כ"];
      const widths = [
        40,
        ...columns.map(() => (right - left - 85) / columns.length),
        45,
      ];
      const cellHeight = 14;
      const present = table.cells.filter((c) => c !== null);
      const sums = {
        charged: total(present.map((c) => c.charged)),
        paid: total(present.map((c) => c.paid)),
      };
      const cells = [...table.cells, present.length ? sums : null];
      const data = [
        labels,
        ...["לתשלום", "שולם", "יתרה"].map((label, r) => [
          label,
          ...cells.map((c) =>
            !c
              ? "—"
              : format(
                  r === 0
                    ? c.charged
                    : r === 1
                      ? c.paid
                      : total([c.charged, -c.paid]),
                ),
          ),
        ]),
      ];
      data.forEach((line, r) => {
        let x = right;
        line.forEach((v, j) => {
          const w = widths[j];
          x -= w;
          const top = y + 9 + r * cellHeight;
          ctx.fillStyle = r === 0 ? "#c5e1f4" : "#fff";
          ctx.fillRect(x, top, w, cellHeight);
          ctx.strokeStyle = "#939393";
          ctx.lineWidth = 0.45;
          ctx.strokeRect(x, top, w, cellHeight);
          const debt =
            r === 3 &&
            j > 0 &&
            cells[j - 1] &&
            cells[j - 1]!.charged > cells[j - 1]!.paid;
          text(
            v,
            x + w / 2,
            top + cellHeight / 2,
            9,
            w - 2,
            r === 0 || j === 0 || j === line.length - 1,
            debt ? "#ac1616" : "#151515",
            "center",
          );
        });
      });
    }
    text(
      `עמוד ${p + 1} מתוך ${pages}`,
      width / 2,
      height - 17,
      9,
      150,
      false,
      "#555",
      "center",
    );
    const page = pdf.addPage(PageSizes.A4);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("PDF rendering failed"))),
        "image/png",
      ),
    );
    page.drawImage(await pdf.embedPng(await png.arrayBuffer()), {
      x: 0,
      y: 0,
      width,
      height,
    });
  }
  canvas.width = canvas.height = 0;
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(await pdf.save())], { type: "application/pdf" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `דוח-גבייה-${report.metadata.asOf ?? "בניין"}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
