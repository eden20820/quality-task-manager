import { PDFDocument, PDFPage } from "pdf-lib";
import { writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import { buildAdhesionLeakTestPdf, directionalTextLayout, extractAdhesionLeakTestPayload } from "./adhesion-leak-test-pdf";
import { createEmptyAdhesionLeakTest, isAdhesionLeakTestPayload } from "./adhesion-leak-test";

describe("adhesion leak test form", () => {
  it("keeps Hebrew and English in separate directional runs", () => {
    expect(directionalTextLayout("בדיקה ABC תקינה")).toEqual({
      baseDirection: "rtl",
      runs: [
        { direction: "rtl", text: "בדיקה " },
        { direction: "ltr", text: "ABC " },
        { direction: "rtl", text: "תקינה" },
      ],
    });
  });

  it("creates a valid empty payload with today's dates", () => {
    const payload = createEmptyAdhesionLeakTest("2026-11-04");
    expect(payload.testDate).toBe("2026-11-04");
    expect(payload.checkedByDate).toBe("2026-11-04");
    expect(payload.approvedByDate).toBe("2026-11-04");
    expect(isAdhesionLeakTestPayload(payload)).toBe(true);
  });

  it("rejects malformed signatures", () => {
    const payload = { ...createEmptyAdhesionLeakTest("2026-11-04"), checkedBySignature: "x".repeat(1_500_001) };
    expect(isAdhesionLeakTestPayload(payload)).toBe(false);
  });

  it("fits a completed form with both signatures and wrapped notes on one A4 page", async () => {
    const signature = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const payload = {
      ...createEmptyAdhesionLeakTest("2026-11-04"),
      testerName: "עדן אהרון",
      testLocation: "מעבדת אלקטרוניקה",
      operationDescription: "בדיקת אטימות לאחר יציקה לכבלים - מכלול PAPR עם כבל סוללה ומפוח",
      bondedProductMaterial: "אלומיניום AL-6061 תקין",
      testedProduct: "מכלול 101",
      adhesiveManufacturerModel: "יצרן ודגם לדוגמה",
      adhesiveExpiryDate: "2026-11-25",
      curingMethod: "epoxy" as const,
      exposureTime: "42 שעות",
      temperature: "23°C",
      humidity: "45%",
      underHood: "no" as const,
      environmentNotes: "לא נרשמו חריגות בתנאי החדר במהלך הבדיקה. הטמפרטורה והלחות נשארו יציבות לאורך כל שלבי העבודה.",
      testMethod: "bubbles" as const,
      cracks: "no" as const,
      bubbles: "no" as const,
      materialSeparation: "no" as const,
      leakObserved: "no" as const,
      findings: "הבדיקה בוצעה לאחר זמן ההמתנה הנדרש. המכלול נבדק לכל אורך תפר ההדבקה, כולל הפינות והאזורים שבהם עובי החומר משתנה. לא נמצאו בועות, סדקים או דליפה.",
      decision: "pass" as const,
      checkedByName: "עדן",
      approvedByName: "גל",
      checkedBySignature: signature,
      approvedBySignature: signature,
    };
    const bytes = await buildAdhesionLeakTestPdf(payload);
    if (process.env.ADHESION_PDF_SAMPLE_PATH) await writeFile(process.env.ADHESION_PDF_SAMPLE_PATH, bytes);
    const document = await PDFDocument.load(bytes);
    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(await extractAdhesionLeakTestPayload(bytes)).toEqual(payload);
  });

  it("uses one page even when the text and signature fields are blank", async () => {
    const document = await PDFDocument.load(await buildAdhesionLeakTestPdf(createEmptyAdhesionLeakTest("2026-11-04")));
    expect(document.getPageCount()).toBe(1);
  });

  it("bolds filled values and checked options only, leaving N/A and unchecked options regular", async () => {
    const draw = vi.spyOn(PDFPage.prototype, "drawText");
    try {
      await buildAdhesionLeakTestPdf({
        ...createEmptyAdhesionLeakTest("2026-11-04"),
        testerName: "Test Operator",
        checkedByName: "Test Signer",
        operationDescription: " N/A ",
        curingMethod: "uv",
      });
      const weights = (value: string) => draw.mock.calls
        .filter(([text]) => text === value)
        .map(([, options]) => /bold/i.test(options?.font?.name ?? ""));
      for (const value of ["Test Operator", "Test Signer", "04.11.2026", "UV"]) {
        expect(weights(value)).not.toHaveLength(0);
        expect(weights(value)).not.toContain(false);
      }
      for (const value of ["N/A", "אפוקסי"]) {
        expect(weights(value)).not.toHaveLength(0);
        expect(weights(value)).not.toContain(true);
      }
    } finally {
      draw.mockRestore();
    }
  });

  it("does not truncate findings that exceed the available page space", async () => {
    const payload = { ...createEmptyAdhesionLeakTest("2026-11-04"), findings: "תוצאת בדיקה תקינה ABC. ".repeat(240) };
    const bytes = await buildAdhesionLeakTestPdf(payload);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
    expect(await extractAdhesionLeakTestPayload(bytes)).toEqual(payload);
  });
});
