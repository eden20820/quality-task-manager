export const ONLINE_FORM_CATEGORY = "טופס מקוון";
export const ECO_ARCHIVE_EDIT_STORAGE_KEY = "quality-eco-archive-edit";
export const ECO_ARCHIVE_RECORD_STORAGE_KEY = "quality-eco-archive-record";
export const ECO_FORM_TITLE = "טופס ECO";
export function isEcoFormDescription(description: string | null) { return parseArchivedFormDescription(description).title === ECO_FORM_TITLE; }
export const RIR_ARCHIVE_EDIT_STORAGE_KEY = "quality-rir-archive-edit";
export const SHELF_INSPECTION_ARCHIVE_EDIT_STORAGE_KEY = "quality-shelf-inspection-archive-edit";
export const SHELF_INSPECTION_ARCHIVE_RECORD_STORAGE_KEY = "quality-shelf-inspection-archive-record";
export const SHELF_INSPECTION_FORM_TITLE = "טופס ביקורת קבלה למוצר מדף";
export const ADHESION_LEAK_TEST_ARCHIVE_EDIT_STORAGE_KEY = "quality-adhesion-leak-test-archive-edit";
export const ADHESION_LEAK_TEST_ARCHIVE_RECORD_STORAGE_KEY = "quality-adhesion-leak-test-archive-record";
export const ADHESION_LEAK_TEST_FORM_TITLE = "טופס בדיקת אטימות – הדבקה";
export const DEVELOPMENT_INSPECTION_ARCHIVE_EDIT_STORAGE_KEY = "quality-development-inspection-archive-edit";
export const DEVELOPMENT_INSPECTION_ARCHIVE_RECORD_STORAGE_KEY = "quality-development-inspection-archive-record";
export const DEVELOPMENT_INSPECTION_FORM_TITLE = "טופס ביקורת קבלה – מוצרי פיתוח";

export type QualityFormStatus = "pending-signature" | "signed" | "archived";

const FORM_STATUS_TOKEN = "|||status:";

export function buildArchivedFormDescription(title: string, status?: QualityFormStatus) {
  return status ? `${title}${FORM_STATUS_TOKEN}${status}` : title;
}

export function parseArchivedFormDescription(description: string | null) {
  const value = description ?? "טופס מקוון";
  const [title, rawStatus] = value.split(FORM_STATUS_TOKEN, 2);
  const status = rawStatus === "pending-signature" || rawStatus === "signed" || rawStatus === "archived" ? rawStatus : null;
  return { title, status: status as QualityFormStatus | null };
}

export function isAdhesionFormDescription(description: string | null) {
  return parseArchivedFormDescription(description).title === ADHESION_LEAK_TEST_FORM_TITLE;
}

export function isDevelopmentInspectionDescription(description: string | null) {
  return parseArchivedFormDescription(description).title === DEVELOPMENT_INSPECTION_FORM_TITLE;
}

export function isPendingSignatureDescription(description: string | null) {
  const parsed = parseArchivedFormDescription(description);
  return parsed.status === "pending-signature" || (parsed.status === null && parsed.title === ADHESION_LEAK_TEST_FORM_TITLE);
}

function safeFilePart(value: string, fallback: string) {
  return value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 60) || fallback;
}

export function buildQualityFormFileName(input: {
  supplierName: string;
  date: string;
  catalogNumber: string;
  extension: string;
}) {
  const supplier = safeFilePart(input.supplierName, "ללא-ספק");
  const date = safeFilePart(input.date.replace(/\//g, "-"), "ללא-תאריך");
  const catalog = safeFilePart(input.catalogNumber, "ללא-מקט");
  const extension = safeFilePart(input.extension.replace(/^\./, ""), "bin").toLowerCase();
  return `${supplier}_${date}_${catalog}.${extension}`;
}

export function buildQualityFormDownloadName(catalogNumber: string, extension: string) {
  const catalog = safeFilePart(catalogNumber, "טופס");
  const safeExtension = safeFilePart(extension.replace(/^\./, ""), "bin").toLowerCase();
  return `${catalog}.${safeExtension}`;
}

export function downloadNameFromArchivedFile(fileName: string) {
  const match = fileName.match(/_(?:\d{4}-\d{2}-\d{2}|ללא-תאריך)_(.+)\.([^.]+)$/);
  return match ? buildQualityFormDownloadName(match[1], match[2]) : fileName;
}

const archiveDatePattern = String.raw`(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})`;
const archiveDateOnly = new RegExp(`^${archiveDatePattern}$`);
const archiveDateInName = new RegExp(String.raw`(?<!\d)(${archiveDatePattern})(?!\d)`, "g");
const removeDirectionMarks = (value: string) => value.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");

export function normalizeArchiveDate(value: string): string | null {
  const clean = removeDirectionMarks(value).trim();
  if (!archiveDateOnly.test(clean)) return null;
  const [first, month, last] = clean.split(/[./-]/);
  const [year, day] = first.length === 4 ? [first, last] : [last, first];
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export function dateFromArchivedFormName(fileName: string, title = ""): string | null {
  const name = removeDirectionMarks(fileName);
  // Prefer the date segment of the generated supplier_date_catalog filename.
  const generatedDate = normalizeArchiveDate(name.split("_")[1] ?? "");
  if (generatedDate) return generatedDate;
  for (const value of [name, removeDirectionMarks(title)]) {
    for (const [match] of value.matchAll(archiveDateInName)) {
      const date = normalizeArchiveDate(match);
      if (date) return date;
    }
  }
  return null;
}

export type ArchiveFormSort = "saved" | "form-date" | "name";

export function searchArchivedForms<T extends { title: string; file_name: string; description: string | null }>(
  forms: T[], { search, date, sort }: { search: string; date: string; sort: ArchiveFormSort },
): T[] {
  const query = search.trim().toLocaleLowerCase("he");
  const queryDate = normalizeArchiveDate(query);
  const formDate = normalizeArchiveDate(date);
  const matches = forms.map(form => ({ form, date: dateFromArchivedFormName(form.file_name, form.title) }))
    .filter(entry => {
      if (formDate && formDate !== entry.date) return false;
      if (queryDate) return entry.date === queryDate;
      const { form } = entry;
      return !query || `${form.title} ${parseArchivedFormDescription(form.description).title} ${form.file_name}`.toLocaleLowerCase("he").includes(query);
    });
  if (sort === "form-date") matches.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  if (sort === "name") matches.sort((a, b) => a.form.file_name.localeCompare(b.form.file_name, "he", { numeric: true }));
  return matches.map(entry => entry.form);
}
