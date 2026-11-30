import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { FileEmbedder, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFFont, type PDFImage, type PDFPage, rgb } from "pdf-lib";
import { ecoFileLabel, type EcoAttachment } from "./eco-files";

export const FORM_FONT_SIZE = 12;
const height = 841.89, left = 36, width = 523.28, bottom = 778, lineHeight = 15;
const tightTable = { bottom: 795, lineHeight: 13.5, padding: 1.25, rowHeight: 16, imageRowHeight: 24, sectionGap: 3 };
type Cell = { text: string; bold?: boolean; boldChecked?: boolean; shade?: boolean; image?: string; imageHeight?: number; minHeight?: number; align?: "center" | "right" | "justify"; attachments?: EcoAttachment[] };
export type FormCell = string | Cell;
type Direction = "rtl" | "ltr";
function tokens(text: string) { return text.split(/(\[X\]|\[ \])/).filter(Boolean); }
const measuredWidths = new WeakMap<PDFFont, Map<string, number>>();
function textWidth(font: PDFFont, value: string) {
  let cache = measuredWidths.get(font);
  if (!cache) { cache = new Map(); measuredWidths.set(font, cache); }
  const cached = cache.get(value);
  if (cached !== undefined) return cached;
  const width = font.widthOfTextAtSize(value, FORM_FONT_SIZE);
  cache.set(value, width); return width;
}
function layoutUnits(baseFont: PDFFont, text: string, checkedFont?: PDFFont) {
  const parts = tokens(text);
  return parts.flatMap((token, index) => /^\[(X| )\]$/.test(token)
    ? [{ text: token, font: baseFont, checkbox: true, width: 12, leading: false, trailing: false }]
    : directionalTextLayout(token).runs.filter(run => run.text.trim()).map(run => {
      const value = run.text.trim();
      const font = parts[index - 1] === "[X]" ? checkedFont ?? baseFont : baseFont;
      return { text: run.direction === "rtl" ? value.replace(/[()]/g, character => character === "(" ? ")" : "(") : value, font, checkbox: false, width: textWidth(font, value), leading: /^\s/.test(run.text), trailing: /\s$/.test(run.text) };
    }));
}
function measure(font: PDFFont, text: string, checkedFont?: PDFFont) { const units = layoutUnits(font, text, checkedFont); return units.reduce((total, unit, index) => total + unit.width + (index < units.length - 1 && (unit.trailing || units[index + 1].leading) ? 3.5 : 0), 0); }
export function directionalTextLayout(value: string) {
  const characters = Array.from(value);
  const strong = characters.map((character): Direction | null => /\p{Script=Hebrew}/u.test(character) ? "rtl" : /[A-Za-z0-9]/.test(character) ? "ltr" : null);
  const numberedHebrew = /^\s*\d+[.)]\s/.test(value) && /\p{Script=Hebrew}/u.test(value);
  const baseDirection = numberedHebrew ? "rtl" : strong.find((direction): direction is Direction => direction !== null) ?? "ltr";
  const parentheses: number[] = [];
  characters.forEach((character, index) => {
    if (character === "(") parentheses.push(index);
    else if (character === ")" && parentheses.length) {
      const opening = parentheses.pop()!;
      const direction = strong.slice(opening + 1, index).find(value => value !== null) ?? baseDirection;
      strong[opening] = direction; strong[index] = direction;
    }
  });
  const resolved = strong.map((direction, index) => {
    if (direction) return direction;
    for (let previous = index - 1; previous >= 0; previous--) if (strong[previous]) return strong[previous] as Direction;
    for (let next = index + 1; next < strong.length; next++) if (strong[next]) return strong[next] as Direction;
    return baseDirection;
  });
  const runs: Array<{ direction: Direction; text: string }> = [];
  characters.forEach((character, index) => { const last = runs.at(-1); if (last?.direction === resolved[index]) last.text += character; else runs.push({ direction: resolved[index], text: character }); });
  return { baseDirection, runs };
}

// Return visual left-to-right word positions while preserving whole LTR phrases
// inside RTL paragraphs. Expand real word gaps only, never glyphs or a last line.
export function justifiedTextLayout(text: string, available: number, measureWord: (value: string) => number, direction?: Direction) {
  if (/\[(X| )\]/.test(text)) return null;
  const layout = directionalTextLayout(text), groups: Array<{space: true} | {direction: Direction; text: string}> = [];
  layout.runs.forEach((run,index) => {
    if (index && (/\s$/.test(layout.runs[index-1].text) || /^\s/.test(run.text))) groups.push({space:true});
    if (run.text.trim()) groups.push({direction:run.direction,text:run.text.trim()});
  });
  if ((direction ?? layout.baseDirection) === "rtl") groups.reverse();
  const units = groups.flatMap(group => {
    if ("space" in group) return [" "];
    const words=group.text.match(/\S+|\s+/g) ?? [];
    if (group.direction === "rtl") words.reverse();
    return words.map(word=>group.direction==="rtl" ? word.replace(/[()]/g,c=>c==="("?")":"(") : word);
  });
  const spaces=units.filter(unit=>/^\s+$/.test(unit)).length;
  if (!spaces) return null;
  const widths=units.map(unit=>measureWord(/^\s+$/.test(unit)?" ":unit)), natural=widths.reduce((sum,width)=>sum+width,0);
  if (natural > available) return null;
  const extra=(available-natural)/spaces, words:Array<{text:string;x:number;width:number}>=[]; let x=0;
  units.forEach((unit,index)=>{if(/^\s+$/.test(unit))x+=widths[index]+extra;else{words.push({text:unit,x,width:widths[index]});x+=widths[index];}});
  return words;
}

// Body text stays at 12 pt. Cells grow and wrap instead of shrinking.
export class DavidFormPdf {
  private compactRows = false;
  private tightRows = false;
  private flowTextRows = false;
  private tableLeft = left;
  private tableWidth = width;
  private page!: PDFPage;
  private top = 96;
  private padding = 5;
  private attachmentNumber = 0;
  private constructor(readonly pdf: PDFDocument, private regular: PDFFont, private bold: PDFFont, private logo: PDFImage, private title: string, private annex: string, private titleSize = 12, private inlineHeader = false) {}
  static async create(title: string, annex: string, options: { cellPadding?: number; titleSize?: number; flowTextRows?: boolean; tableWidth?: number; compactRows?: boolean | "tight"; inlineHeader?: boolean } = {}) {
    const pdf = await PDFDocument.create(); pdf.registerFontkit(fontkit);
    const [regular, bold, logo] = await Promise.all([readFile(path.join(process.cwd(), "assets/fonts/David.ttf")), readFile(path.join(process.cwd(), "assets/fonts/David-Bold.ttf")), readFile(path.join(process.cwd(), "public/caeli-logo.png"))]);
    const form = new DavidFormPdf(pdf, await pdf.embedFont(regular, { subset: true }), await pdf.embedFont(bold, { subset: true }), await pdf.embedPng(logo), title, annex, options.titleSize ?? 12, options.inlineHeader);
    form.compactRows = Boolean(options.compactRows);
    form.tightRows = options.compactRows === "tight";
    const defaultPadding = form.tightRows ? tightTable.padding : form.compactRows ? 3 : 5;
    form.padding = Math.max(defaultPadding, Math.min(12, options.cellPadding ?? defaultPadding));
    form.flowTextRows = options.flowTextRows ?? false;
    form.tableWidth = Math.max(380, Math.min(width, options.tableWidth ?? width));
    form.tableLeft = (595.28 - form.tableWidth) / 2;
    form.newPage();
    pdf.setTitle(title); pdf.setSubject(`נספח ${annex}`); return form;
  }
  private newPage() {
    this.page = this.pdf.addPage([595.28, height]); this.top = 96;
    this.page.drawImage(this.logo, { x: left, y: height - 70, width: 74, height: 52 });
    if (this.inlineHeader) {
      this.paint(this.title, left, 34, width, true, "center", this.titleSize);
      this.top = 84;
      return;
    }
    this.paint(this.title, this.titleSize > 12 ? left : left + 84, this.titleSize > 12 ? 76 : 58, this.titleSize > 12 ? width : width - 84, true, "center", this.titleSize);
    if (this.titleSize > 12) this.top = this.compactRows ? 110 : 116;
  }
  private paint(text: string, x: number, top: number, available: number, bold = false, align = "center", size = FORM_FONT_SIZE, direction?: Direction, boldChecked = false) {
    if (!text) return;
    const font = bold ? this.bold : this.regular;
    const layout = directionalTextLayout(text.replace(/\[(X| )\]/g, ""));
    if (direction) layout.baseDirection = direction;
    const checkedFont = boldChecked ? this.bold : undefined;
    const units = layoutUnits(font, text, checkedFont).map(unit => ({ ...unit, width: unit.width * size / FORM_FONT_SIZE }));
    const total = measure(font, text, checkedFont) * size / FORM_FONT_SIZE;
    const effectiveAlign = align === "start" ? layout.baseDirection === "rtl" ? "right" : "left" : align;
    const start = x + Math.max(0, effectiveAlign === "right" ? available - total : effectiveAlign === "left" ? 0 : (available - total) / 2);
    let cursor = layout.baseDirection === "rtl" ? start + total : start;
    for (const [index, unit] of units.entries()) {
        const unitX = layout.baseDirection === "rtl" ? cursor - unit.width : cursor;
        if (unit.checkbox) {
          const y = height - top - 12;
          this.page.drawRectangle({ x: unitX + 1, y, width: 10, height: 10, borderColor: rgb(0, 0, 0), borderWidth: 0.7 });
          if (unit.text === "[X]") for (const reverse of [false, true]) this.page.drawLine({ start: { x: unitX + 3, y: y + (reverse ? 2 : 8) }, end: { x: unitX + 9, y: y + (reverse ? 8 : 2) }, thickness: 0.8 });
        } else this.page.drawText(unit.text, { x: unitX, y: height - top - size, font: unit.font, size, color: rgb(0, 0, 0) });
      const gap = index < units.length - 1 && (unit.trailing || units[index + 1].leading) ? 3.5 * size / FORM_FONT_SIZE : 0;
      cursor += (layout.baseDirection === "rtl" ? -1 : 1) * (unit.width + gap);
    }
  }
  private paintJustified(text: string, x: number, top: number, available: number, bold: boolean, direction: Direction) {
    const font=bold?this.bold:this.regular, words=justifiedTextLayout(text,available,value=>textWidth(font,value),direction);
    if (!words) {this.paint(text,x,top,available,bold,"start",FORM_FONT_SIZE,direction);return;}
    for(const word of words)this.page.drawText(word.text,{x:x+word.x,y:height-top-FORM_FONT_SIZE,font,size:FORM_FONT_SIZE,color:rgb(0,0,0)});
  }
  private wrapLines(text: string, available: number, bold = false, boldChecked = false) {
    const font = bold ? this.bold : this.regular;
    const checkedFont = boldChecked ? this.bold : undefined;
    const lines: Array<{text:string;last:boolean;direction:Direction}> = [];
    for (const paragraph of text.split(/\r?\n/)) {
      const direction=directionalTextLayout(paragraph).baseDirection;
      let current = "";
      for (const word of paragraph.match(/\[(X| )\]|\S+/g) ?? []) {
        if (current && measure(font, `${current} ${word}`, checkedFont) <= available) { current += ` ${word}`; continue; }
        if (current) { lines.push({text:current,last:false,direction}); current = ""; }
        for (const character of Array.from(word)) {
          if (current && measure(font, current + character, checkedFont) > available) { lines.push({text:current,last:false,direction}); current = ""; }
          current += character;
        }
      }
      lines.push({text:current,last:true,direction});
    }
    return lines;
  }
  private wrap(text:string,available:number,bold=false) {return this.wrapLines(text,available,bold).map(line=>line.text);}
  private attachmentRows(files: EcoAttachment[], available: number) {
    const columns = Math.min(2, files.length), cardWidth = available / Math.max(1, columns);
    const rows = [];
    for (let i = 0; i < files.length; i += columns) {
      const cards = files.slice(i, i + columns).map(file => ({ file, lines: this.wrap(file.name, cardWidth - 14) }));
      rows.push({ cards, cardWidth, height: 42 + Math.max(...cards.map(card => card.lines.length)) * lineHeight + 8 });
    }
    return rows;
  }
  private async fileCard(file: EcoAttachment, lines: string[], x: number, top: number, available: number, cardHeight: number) {
    const kind = ecoFileLabel(file.name), color = kind === "PDF" ? rgb(0.7, 0.12, 0.12) : kind === "XLSX" ? rgb(0.1, 0.45, 0.25) : rgb(0.1, 0.3, 0.65);
    this.page.drawRectangle({ x: x + available / 2 - 24, y: height - top - 29, width: 48, height: 26, borderColor: color, borderWidth: 1, color: rgb(0.97, 0.98, 1) });
    this.paint(kind, x, top + 6, available, true);
    lines.forEach((line, index) => this.paint(line, x + 7, top + 35 + index * lineHeight, available - 14));
    // Embed real files, not temporary URLs. No launch actions or JavaScript.
    const embeddedName = `${String(++this.attachmentNumber).padStart(3, "0")}-${file.name}`;
    const ref = await FileEmbedder.for(new Uint8Array(Buffer.from(file.data, "base64")), embeddedName, { mimeType: file.mimeType, description: file.name }).embedIntoContext(this.pdf.context);
    this.pdf.context.lookup(ref, PDFDict).set(PDFName.of("EcoAttachmentId"), PDFHexString.fromText(file.id));
    let names = this.pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    if (!names) { names = this.pdf.context.obj({}); this.pdf.catalog.set(PDFName.of("Names"), names); }
    let embedded = names.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
    if (!embedded) { embedded = this.pdf.context.obj({ Names: [] }); names.set(PDFName.of("EmbeddedFiles"), embedded); }
    const entries = embedded.lookup(PDFName.of("Names"), PDFArray);
    entries.push(PDFHexString.fromText(embeddedName)); entries.push(ref);
    const appearance = this.pdf.context.register(this.pdf.context.formXObject([], { BBox: [0, 0, available, cardHeight] }));
    const annotation = this.pdf.context.register(this.pdf.context.obj({ Type: "Annot", Subtype: "FileAttachment", Rect: [x, height - top - cardHeight, x + available, height - top], FS: ref, Contents: PDFHexString.fromText(file.name), Name: "Paperclip", F: 4, AP: { N: appearance } }));
    this.page.node.addAnnot(annotation);
  }
  async table(rows: FormCell[][], weights: number[], headers?: FormCell[]) {
    const rowLineHeight = this.tightRows ? tightTable.lineHeight : lineHeight;
    const tableBottom = this.tightRows ? tightTable.bottom : bottom;
    const sum = weights.reduce((a, b) => a + b, 0), widths = weights.map(weight => this.tableWidth * weight / sum);
    const render = async (source: FormCell[], header = false) => {
      const cells = source.map(cell => typeof cell === "string" ? { text: cell } : cell);
      const lineLayouts = cells.map((cell, index) => this.wrapLines(cell.text, widths[index] - 12, cell.bold || header, cell.boldChecked));
      const wrapped = lineLayouts.map(lines=>lines.map(line=>line.text));
      const fileRows = cells.map((cell, index) => this.attachmentRows(cell.attachments ?? [], widths[index] - 12));
      const filesHeight = Math.max(0, ...fileRows.map(rows => rows.reduce((sum, row) => sum + row.height, 0)));
      const lineCount = Math.max(1, ...wrapped.map(lines => lines.length));
      // Narrative cells consume the current page before continuing. Keep images,
      // attachment cards and table headers atomic; other forms retain their layout.
      const flowing = this.flowTextRows && !header && !cells.some(cell => cell.image || cell.attachments?.length);
      for (let offset = 0; offset < lineCount;) {
        const remaining = lineCount - offset;
        let count = Math.min(remaining, 40);
        let minimumHeight = offset === 0 ? Math.min(630, Math.max(0, ...cells.map(cell => cell.minHeight ?? 0))) : 0;
        const attachmentHeight = offset === 0 ? filesHeight : 0;
        const baseHeight = cells.some(cell => cell.image)
          ? this.tightRows ? tightTable.imageRowHeight : this.compactRows ? 30 : 38
          : this.tightRows ? tightTable.rowHeight : this.compactRows ? 21 : 25;
        const required = Math.max(baseHeight, minimumHeight, count * rowLineHeight + this.padding * 2) + attachmentHeight;
        if (flowing) {
          // Reserve two lines when possible, avoiding a heading or lone line at
          // the bottom. Do NOT reserve the entire paragraph's minimum height.
          if (tableBottom - this.top < Math.max(baseHeight, Math.min(remaining, 2) * rowLineHeight + this.padding * 2)) {
            this.newPage();
            if (headers) await render(headers, true);
          }
          const available = tableBottom - this.top;
          count = Math.min(remaining, Math.max(1, Math.floor((available - this.padding * 2) / rowLineHeight)));
          if (remaining - count === 1 && count > 2) count--;
          minimumHeight = Math.min(minimumHeight, available);
        } else if (this.top + required > tableBottom) {
          this.newPage();
          if (!header && headers) await render(headers, true);
          count = Math.min(remaining, Math.floor((tableBottom - this.top - this.padding * 2) / rowLineHeight));
        }
        const rowHeight = Math.max(baseHeight, minimumHeight, count * rowLineHeight + this.padding * 2) + attachmentHeight;
        let x = this.tableLeft;
        for (let index = 0; index < cells.length; index++) {
          const cell = cells[index];
          this.page.drawRectangle({ x, y: height - this.top - rowHeight, width: widths[index], height: rowHeight, borderColor: rgb(0, 0, 0), borderWidth: 0.6, color: header || cell.shade ? rgb(0.94, 0.94, 0.94) : undefined });
          const lines = wrapped[index].slice(offset, offset + count);
          const inset = this.tightRows && !fileRows[index].length
            ? (rowHeight - lines.length * rowLineHeight) / 2 : this.padding;
          lines.forEach((line, lineIndex) => {
            const top=this.top+inset+lineIndex*rowLineHeight, layout=lineLayouts[index][offset+lineIndex];
            if(cell.align === "justify" && !layout.last)this.paintJustified(line,x+6,top,widths[index]-12,Boolean(cell.bold||header),layout.direction);
            else this.paint(line,x+6,top,widths[index]-12,cell.bold||header,cell.align==="justify"?"start":cell.align,FORM_FONT_SIZE,cell.align==="justify"?layout.direction:undefined,cell.boldChecked);
          });
          if (offset === 0 && fileRows[index].length) {
            let fileTop = this.top + rowHeight - attachmentHeight;
            for (const row of fileRows[index]) {
              for (const [cardIndex, card] of row.cards.entries()) await this.fileCard(card.file, card.lines, x + 6 + (row.cards.length - 1 - cardIndex) * row.cardWidth, fileTop, row.cardWidth, row.height);
              fileTop += row.height;
            }
          }
          if (cell.image && offset === 0) {
            const match = cell.image.match(/^data:image\/(png|jpeg);base64,(.+)$/);
            if (match) {
              // pdf-lib's JPEG reader uses the backing ArrayBuffer, so avoid pooled Buffer offsets.
              const bytes = new Uint8Array(Buffer.from(match[2], "base64"));
              const image = await (match[1] === "jpeg" ? this.pdf.embedJpg(bytes) : this.pdf.embedPng(bytes));
              const scale = Math.min((widths[index] - 16) / image.width, Math.min(cell.imageHeight ?? 18, rowHeight - this.padding * 2) / image.height);
              const imageHeight = image.height * scale, imageWidth = image.width * scale;
              this.page.drawImage(image, { x: x + (widths[index] - imageWidth) / 2, y: height - this.top - (rowHeight + imageHeight) / 2, width: imageWidth, height: imageHeight });
            }
          }
          x += widths[index];
        }
        this.top += rowHeight; offset += count;
      }
    };
    if (headers) await render(headers, true);
    for (const row of rows) await render(row);
  }
  async section(title: string) {
    this.top += this.tightRows ? tightTable.sectionGap : this.compactRows ? 5 : 10;
    if (this.top + (this.tightRows ? tightTable.rowHeight * 2 : this.compactRows ? 45 : 70) > (this.tightRows ? tightTable.bottom : bottom)) this.newPage();
    await this.table([[{ text: title, bold: true, shade: true }]], [1]);
  }
  startPage() { this.newPage(); }
  gap(points = 12) { this.top += points; }
  ensureSpace(points: number) { if (this.top + points > bottom) this.newPage(); }
  async finish() {
    const pages = this.pdf.getPages();
    pages.forEach((page, index) => {
      this.page = page;
      this.paint("נספח", left + 85, 809, 45, true);
      this.paint(this.annex, left, 809, 80, true);
      this.paint(`${index + 1} / ${pages.length}`, 495, 809, 64);
    });
    return Buffer.from(await this.pdf.save());
  }
}
