import { describe, expect, it } from "vitest";

import { ADHESION_LEAK_TEST_FORM_TITLE, buildArchivedFormDescription, buildQualityFormDownloadName, buildQualityFormFileName, downloadNameFromArchivedFile, isPendingSignatureDescription, parseArchivedFormDescription } from "./form-archive";
import { dateFromArchivedFormName, normalizeArchiveDate, searchArchivedForms } from "./form-archive";

describe("quality form archive filenames", () => {
  it("uses supplier, date and catalog number in the requested order", () => {
    expect(buildQualityFormFileName({ supplierName: "ספק לדוגמה", date: "2026-11-02", catalogNumber: "ABC/123", extension: "xlsx" }))
      .toBe("ספק-לדוגמה_2026-11-02_ABC-123.xlsx");
  });

  it("uses readable fallbacks for missing metadata", () => {
    expect(buildQualityFormFileName({ supplierName: "", date: "", catalogNumber: "", extension: ".docx" }))
      .toBe("ללא-ספק_ללא-תאריך_ללא-מקט.docx");
  });

  it("uses only the catalog number for files downloaded to the computer", () => {
    expect(buildQualityFormDownloadName("CNC/ALM-NSP.034", "xlsx")).toBe("CNC-ALM-NSP.034.xlsx");
    expect(downloadNameFromArchivedFile("LMI_2026-11-02_CNC-ALM-NSP.034.xlsx")).toBe("CNC-ALM-NSP.034.xlsx");
  });
});

describe("quality form archive status", () => {
  it("does not treat a manual archive without signature as signed or pending", () => {
    const description = buildArchivedFormDescription(ADHESION_LEAK_TEST_FORM_TITLE, "archived");
    expect(parseArchivedFormDescription(description).status).toBe("archived"); expect(isPendingSignatureDescription(description)).toBe(false);
  });
  it("stores and hides the internal signature status", () => {
    const description = buildArchivedFormDescription(ADHESION_LEAK_TEST_FORM_TITLE, "pending-signature");
    expect(parseArchivedFormDescription(description)).toEqual({ title: ADHESION_LEAK_TEST_FORM_TITLE, status: "pending-signature" });
    expect(isPendingSignatureDescription(description)).toBe(true);
  });

  it("treats legacy adhesion forms as waiting for signature", () => {
    expect(isPendingSignatureDescription(ADHESION_LEAK_TEST_FORM_TITLE)).toBe(true);
    expect(isPendingSignatureDescription("RIR")).toBe(false);
  });
});

describe("archived form date search and sorting", () => {
  it.each(["2026-12-06", "06-12-2026", "6.12.2026", "06/12/2026", "2026.12.06", "\u200f2026-\u200e12-06"])(
    "normalizes %s to the same day", value => {
      expect(normalizeArchiveDate(value)).toBe("2026-12-06");
    },
  );

  it("validates calendar dates and prioritizes the generated filename date segment", () => {
    expect(normalizeArchiveDate("29.02.2024")).toBe("2024-02-29");
    expect(normalizeArchiveDate("29.02.2026")).toBeNull();
    expect(normalizeArchiveDate("2026-11-31")).toBeNull();
    expect(dateFromArchivedFormName("ספק-2025-01-01_2026-12-06_PN.pdf")).toBe("2026-12-06");
    expect(dateFromArchivedFormName("ספק-06.12.2026-PN.pdf")).toBe("2026-12-06");
    expect(dateFromArchivedFormName("legacy.pdf", "טופס מיום 6/12/2026")).toBe("2026-12-06");
    expect(dateFromArchivedFormName("ספק_ללא-תאריך_12026-12-060.pdf")).toBeNull();
  });

  const forms = [
    { id: "one", title: "", file_name: "Alpha_2026-01-09_11.pdf", description: "ECO" },
    { id: "missing", title: "", file_name: "Alpha_10.pdf", description: null },
    { id: "two", title: "", file_name: "Beta_06.12.2026_22.pdf", description: "RIR" },
    { id: "three", title: "", file_name: "Alpha_2026-12-06_33.pdf", description: null },
  ];
  it("matches both orders of the date in text search and combines date and supplier filters", () => {
    expect(searchArchivedForms(forms, { search: "06/12/2026", date: "", sort: "saved" }).map(x => x.id)).toEqual(["two", "three"]);
    expect(searchArchivedForms(forms, { search: "alpha", date: "2026-12-06", sort: "saved" }).map(x => x.id)).toEqual(["three"]);
    expect(searchArchivedForms(forms, { search: "rir", date: "", sort: "saved" }).map(x => x.id)).toEqual(["two"]);
  });
  it("sorts chronologically by name date or alphabetically by filename without mutating the input", () => {
    expect(searchArchivedForms(forms, { search: "", date: "", sort: "form-date" }).map(x => x.id)).toEqual(["two", "three", "one", "missing"]);
    expect(searchArchivedForms(forms, { search: "", date: "", sort: "name" }).map(x => x.id)).toEqual(["missing", "one", "three", "two"]);
    expect(forms.map(x => x.id)).toEqual(["one", "missing", "two", "three"]);
  });
});
