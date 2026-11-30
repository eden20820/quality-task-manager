import { PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { DavidFormPdf, type FormCell } from "./david-form-pdf";
export { directionalTextLayout } from "./david-form-pdf";
import { isAdhesionLeakTestPayload, type AdhesionLeakTestPayload } from "./adhesion-leak-test";
const payloadKey = PDFName.of("QualityFormPayload");
function filledValue(value: string, fallback = "N/A"): FormCell {
  const text = value.trim() || fallback;
  return { text, bold: Boolean(text) && text.toUpperCase() !== "N/A" };
}
function formatDate(value: string) { const [y, m, d] = value.split("-"); return y && m && d ? `${d}.${m}.${y}` : "N/A"; }
export async function extractAdhesionLeakTestPayload(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const infoRef = pdf.context.trailerInfo.Info;
  if (!infoRef) throw new Error("הקובץ אינו טופס אטימות שנוצר במערכת");
  const info = pdf.context.lookup(infoRef, PDFDict);
  const encoded = info.get(payloadKey);
  if (!(encoded instanceof PDFHexString)) throw new Error("הקובץ אינו כולל נתונים שניתן לערוך");
  const payload: unknown = JSON.parse(encoded.decodeText());
  if (!isAdhesionLeakTestPayload(payload)) throw new Error("נתוני הטופס בקובץ אינם תקינים");
  return payload;
}


export async function buildAdhesionLeakTestPdf(payload: AdhesionLeakTestPayload) {
  const form = await DavidFormPdf.create("טופס בדיקת אטימות - הדבקה", "8.4.2.4.0", { titleSize: 20, compactRows: "tight", flowTextRows: true, inlineHeader: true });
  const fields = (rows: Array<[string, FormCell]>) => form.table(rows.map(([name, value]): FormCell[] =>
    [typeof value === "string" ? filledValue(value) : value, { text: name, bold: true, shade: true, align: "right" }]), [70, 30]);
  const selection = (text: string): FormCell => ({ text, boldChecked: true });
  const choices = (values: string[]) => form.table([[selection(values.join("   ·   "))]], [1]);
  const mark = (checked: boolean) => checked ? "[X]" : "[ ]";
  const yesNo = (value: string) => selection(`${mark(value === "yes")} כן    ${mark(value === "no")} לא`);
  await fields([
    ["תאריך", formatDate(payload.testDate)], ["שם הבודק", payload.testerName], ["מיקום הבדיקה", payload.testLocation],
    ["תיאור הפעולה", payload.operationDescription], ["המוצר הנבדק", payload.testedProduct], ["חומר המוצר המודבק", payload.bondedProductMaterial],
    ["אזור ההדבקה", payload.bondingArea], ["חומר המוצר הנדבק", payload.adheringProductMaterial], ["שטח / אורך תפר ההדבקה", payload.seamAreaOrLength], ["כמות", payload.quantity],
  ]);
  await form.section("פרטי הדבק");
  await fields([["סוג הדבק", payload.adhesiveType], ["יצרן ודגם", payload.adhesiveManufacturerModel], ["תאריך תפוגה", formatDate(payload.adhesiveExpiryDate)],
    ["שיטת הקשיה", selection(`${mark(payload.curingMethod === "epoxy")} אפוקסי    ${mark(payload.curingMethod === "uv")} UV`)],
    ["זמן חשיפה", payload.exposureTime], ["זמן המתנה לפני בדיקה", payload.waitingTime]]);
  await form.section("תנאי סביבה");
  await fields([["טמפרטורה", payload.temperature], ["לחות", payload.humidity], ["עבודה תחת מנדף", yesNo(payload.underHood)], ["הערות", payload.environmentNotes]]);
  await form.section("שיטת בדיקת האטימות");
  const methods = [["בדיקת לחץ אוויר", "air-pressure"], ["בדיקת וואקום", "vacuum"], ["בדיקת בועות (מים/סבון)", "bubbles"], ["בדיקת חדירות צבע", "dye-penetration"]] as const;
  await choices(methods.map(([name, value]) => `${mark(payload.testMethod === value)} ${name}`));
  await form.section("בדיקה ויזואלית");
  await fields([["סדקים", yesNo(payload.cracks)], ["בועות", yesNo(payload.bubbles)], ["היפרדות חומר", yesNo(payload.materialSeparation)]]);
  await form.section("תוצאות בדיקה");
  await fields([["נצפתה דליפה", yesNo(payload.leakObserved)], ["מיקום הדליפה", payload.leakLocation], ["ממצאים", payload.findings]]);
  await form.section("סיכום והחלטות");
  await choices([
    `${mark(payload.decision === "pass")} תקין`, `${mark(payload.decision === "fail")} לא תקין`, `${mark(payload.decision === "repair")} נדרש תיקון ובדיקה חוזרת`,
  ]);
  await form.section("חתימות");
  await form.table([
    [{ text: "", image: payload.checkedBySignature, minHeight: 24 }, filledValue(formatDate(payload.checkedByDate)), filledValue(payload.checkedByName, ""), "נבדק ע״י"],
    [{ text: "", image: payload.approvedBySignature, minHeight: 24 }, filledValue(formatDate(payload.approvedByDate)), filledValue(payload.approvedByName, ""), "אושר ע״י"],
  ], [20, 24, 36, 20], ["חתימה", "תאריך", "שם", "אישור"]);
  form.pdf.context.lookup(form.pdf.context.trailerInfo.Info, PDFDict).set(payloadKey, PDFHexString.fromText(JSON.stringify(payload)));
  return form.finish();
}
