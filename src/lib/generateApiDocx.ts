import { saveAs } from "file-saver";

type DocxModule = typeof import("docx");

interface Endpoint {
  method: string;
  path: string;
  description: string;
  params?: { name: string; type: string; required: boolean; description: string }[];
  bodyFields?: { name: string; type: string; required: boolean; description: string }[];
  exampleResponse: string;
}

function makeHeaderCell(docx: DocxModule, text: string) {
  return new docx.TableCell({
    children: [new docx.Paragraph({ children: [new docx.TextRun({ text, bold: true, size: 20, font: "Calibri" })] })],
    shading: { fill: "E2E8F0" },
  });
}

function makeCell(docx: DocxModule, text: string) {
  return new docx.TableCell({
    children: [new docx.Paragraph({ children: [new docx.TextRun({ text, size: 20, font: "Calibri" })] })],
  });
}

function buildParamTable(docx: DocxModule, fields: { name: string; type: string; required: boolean; description: string }[]) {
  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    borders: {
      top: { style: docx.BorderStyle.SINGLE, size: 1 },
      bottom: { style: docx.BorderStyle.SINGLE, size: 1 },
      left: { style: docx.BorderStyle.SINGLE, size: 1 },
      right: { style: docx.BorderStyle.SINGLE, size: 1 },
      insideHorizontal: { style: docx.BorderStyle.SINGLE, size: 1 },
      insideVertical: { style: docx.BorderStyle.SINGLE, size: 1 },
    },
    rows: [
      new docx.TableRow({ children: [makeHeaderCell(docx, "Name"), makeHeaderCell(docx, "Type"), makeHeaderCell(docx, "Required"), makeHeaderCell(docx, "Description")] }),
      ...fields.map(
        (f) =>
          new docx.TableRow({
            children: [makeCell(docx, f.name), makeCell(docx, f.type), makeCell(docx, f.required ? "Yes" : "No"), makeCell(docx, f.description)],
          })
      ),
    ],
  });
}

export async function generateApiDocx(
  baseUrl: string,
  endpoints: Record<string, Endpoint[]>,
): Promise<void> {
  try {
    const docx = await import("docx");
    const children: any[] = [];

  // Title
  children.push(
    new docx.Paragraph({
      heading: docx.HeadingLevel.TITLE,
      children: [new docx.TextRun({ text: "Maharaja Marble CRM — API Documentation", bold: true, size: 36, font: "Calibri" })],
    }),
    new docx.Paragraph({
      children: [new docx.TextRun({ text: `Generated: ${new Date().toLocaleString()}`, italics: true, size: 20, font: "Calibri", color: "666666" })],
    }),
    new docx.Paragraph({ children: [] })
  );

  // Auth section
  children.push(
    new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_1, children: [new docx.TextRun({ text: "Authentication", bold: true })] }),
    new docx.Paragraph({ children: [new docx.TextRun({ text: "All requests require a Bearer token:", size: 22, font: "Calibri" })] }),
    new docx.Paragraph({ children: [new docx.TextRun({ text: "Authorization: Bearer mmcrm_YOUR_KEY_HERE", size: 22, font: "Courier New" })] }),
    new docx.Paragraph({ children: [new docx.TextRun({ text: `Base URL: ${baseUrl}`, size: 22, font: "Courier New" })] }),
    new docx.Paragraph({ children: [new docx.TextRun({ text: "Rate limit: 200 requests/hour per key.", size: 20, font: "Calibri", color: "666666" })] }),
    new docx.Paragraph({ children: [] })
  );

  // Endpoints by section
  for (const [section, eps] of Object.entries(endpoints)) {
    children.push(
      new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_1, children: [new docx.TextRun({ text: section, bold: true })] })
    );

    for (const ep of eps) {
      children.push(
        new docx.Paragraph({
          heading: docx.HeadingLevel.HEADING_2,
          children: [
            new docx.TextRun({ text: `${ep.method} `, bold: true, color: ep.method === "GET" ? "16A34A" : ep.method === "POST" ? "2563EB" : ep.method === "DELETE" ? "DC2626" : "D97706" }),
            new docx.TextRun({ text: ep.path, font: "Courier New" }),
          ],
        }),
        new docx.Paragraph({ children: [new docx.TextRun({ text: ep.description, size: 22, font: "Calibri" })] })
      );

      if (ep.params?.length) {
        children.push(
          new docx.Paragraph({ children: [new docx.TextRun({ text: "Query Parameters", bold: true, size: 22 })] }),
          buildParamTable(docx, ep.params)
        );
      }

      if (ep.bodyFields?.length) {
        children.push(
          new docx.Paragraph({ children: [new docx.TextRun({ text: "Request Body", bold: true, size: 22 })] }),
          buildParamTable(docx, ep.bodyFields)
        );
      }

      // Example response
      let formatted: string;
      try {
        formatted = JSON.stringify(JSON.parse(ep.exampleResponse), null, 2);
      } catch {
        formatted = ep.exampleResponse;
      }
      children.push(
        new docx.Paragraph({ children: [new docx.TextRun({ text: "Example Response:", bold: true, size: 20 })] }),
        new docx.Paragraph({ children: [new docx.TextRun({ text: formatted, size: 18, font: "Courier New" })] }),
        new docx.Paragraph({ children: [] })
      );
    }
  }

  const doc = new docx.Document({
    sections: [{ children }],
    creator: "Maharaja Marble CRM",
    description: "API Documentation",
  });

  const blob = await docx.Packer.toBlob(doc);
  saveAs(blob, `CRM_API_Documentation_${new Date().toISOString().slice(0, 10)}.docx`);
  } catch (error) {
    console.error("API DOCX generation failed:", error);
    throw new Error("Could not load the DOCX export tool or complete the download. Please check your connection and try again.");
  }
}
