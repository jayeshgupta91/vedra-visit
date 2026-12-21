// Builds the Vedra Tech quotation (filled) and a reusable DOCX template with {{PLACEHOLDERS}}.
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, BorderStyle, ShadingType, LevelFormat, TableLayoutType,
  Footer, VerticalAlign,
} = require("docx");

// Usage: node build-quotation.cjs [outDir]   (needs the `docx` npm package; defaults to this folder)
const OUT = process.argv[2] ?? __dirname;
const LOGO = fs.readFileSync("C:/D_drive/vedratech/vedra-portfolio/public/brand/vedra-logo-horizontal-on-light.png");

const NAVY = "0C1322", BLUE = "0369A1", MUTED = "5B6676", LINE = "D9E1E8", TINT = "EEF4F8";
const FONT = "Arial";
const W = 9638; // A4 content width at 0.75in... computed below
// A4 = 11906 x 16838 DXA, margins 1134 (2 cm) each side -> 9638 wide.

const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const noBorders = { top: none, bottom: none, left: none, right: none };

const t = (text, o = {}) => new TextRun({ text, font: FONT, size: o.size ?? 21, bold: o.bold, color: o.color ?? NAVY, italics: o.italics });
const p = (runs, o = {}) => new Paragraph({ children: Array.isArray(runs) ? runs : [runs], alignment: o.align, spacing: { before: o.before ?? 0, after: o.after ?? 0 }, border: o.border, keepNext: o.keepNext });

function cell(children, width, o = {}) {
  return new TableCell({
    children, width: { size: width, type: WidthType.DXA },
    borders: o.borders ?? noBorders,
    shading: o.fill ? { type: ShadingType.CLEAR, color: "auto", fill: o.fill } : undefined,
    margins: { top: o.pad ?? 150, bottom: o.pad ?? 150, left: 200, right: 200 },
    verticalAlign: o.v ?? VerticalAlign.CENTER,
  });
}

function build(d) {
  const header = new Table({
    width: { size: W, type: WidthType.DXA }, columnWidths: [5638, 4000], layout: TableLayoutType.FIXED,
    rows: [new TableRow({ children: [
      cell([new Paragraph({ children: [new ImageRun({ type: "png", data: LOGO, transformation: { width: 225, height: 50 } })] }),
            p(t("vedratech.com  |  hello@vedratech.com", { size: 17, color: MUTED }), { before: 100 })], 5638, { pad: 0 }),
      cell([p(t("QUOTATION", { size: 40, bold: true, color: BLUE }), { align: AlignmentType.RIGHT }),
            p(t(d.quoteNo ? `No. ${d.quoteNo}` : "", { size: 17, color: MUTED }), { align: AlignmentType.RIGHT, before: 60 }),
            p(t(d.date, { size: 17, color: MUTED }), { align: AlignmentType.RIGHT, before: 20 })], 4000, { pad: 0 }),
    ] })],
  });

  const rule = p(t(""), { after: 360, border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: BLUE, space: 8 } } });

  const lineLine = { bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE }, top: none, left: none, right: none };
  const C1 = 6638, C2 = 3000;
  const nb = { style: BorderStyle.SINGLE, size: 4, color: NAVY }; const navyB = { top: nb, bottom: nb, left: nb, right: nb };
  const items = new Table({
    width: { size: W, type: WidthType.DXA }, columnWidths: [C1, C2], layout: TableLayoutType.FIXED,
    rows: [
      new TableRow({ tableHeader: true, children: [
        cell([p(t("DESCRIPTION", { size: 18, bold: true, color: "FFFFFF" }))], C1, { fill: NAVY, pad: 200, borders: navyB }),
        cell([p(t("ANNUAL CHARGES", { size: 18, bold: true, color: "FFFFFF" }), { align: AlignmentType.RIGHT })], C2, { fill: NAVY, pad: 200, borders: navyB }),
      ] }),
      ...d.items.map((it) => new TableRow({ cantSplit: true, children: [
        cell([p(t(it.desc, { bold: it.main }))], C1, { borders: lineLine }),
        cell([p(t(it.amount, { bold: true, color: it.main ? NAVY : BLUE }), { align: AlignmentType.RIGHT })], C2, { borders: lineLine }),
      ] })),
    ],
  });

  const total = new Table({
    width: { size: W, type: WidthType.DXA }, columnWidths: [C1, C2], layout: TableLayoutType.FIXED,
    rows: [new TableRow({ cantSplit: true, children: [
      cell([p(t(d.totalLabel, { size: 20, bold: true })), p(t(d.totalWords, { size: 17, color: MUTED }), { before: 80 })], C1, { fill: TINT, pad: 260 }),
      cell([p(t(d.total, { size: 40, bold: true, color: BLUE }), { align: AlignmentType.RIGHT }),
            p(t(d.period, { size: 17, color: MUTED }), { align: AlignmentType.RIGHT, before: 40 })], C2, { fill: TINT, pad: 260 }),
    ] })],
  });

  const bullet = (text) => new Paragraph({ numbering: { reference: "terms", level: 0 }, spacing: { after: 80 }, children: [t(text, { size: 19, color: MUTED })] });

  return new Document({
    creator: "Vedra Tech", title: d.docTitle,
    numbering: { config: [{ reference: "terms", levels: [{ level: 0, format: LevelFormat.BULLET, text: "\u2022", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 240 } } } }] }] },
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      footers: { default: new Footer({ children: [p(t("This is a computer-generated quotation and does not require a signature. It is not a tax invoice.", { size: 16, color: MUTED }), { align: AlignmentType.CENTER })] }) },
      children: [
        header, rule,
        p(t(d.title, { size: 48, bold: true })),
        p(t(d.subtitle, { size: 22, color: MUTED }), { before: 80, after: 400 }),
        p(t("PREPARED FOR", { size: 17, bold: true, color: BLUE }), { after: 60 }),
        p(t(d.client, { size: 22 })),
        ...(d.clientAddr ? [p(t(d.clientAddr, { size: 19, color: MUTED }), { before: 40 })] : []),
        p(t(""), { after: 360 }),
        items,
        p(t(""), { after: 240 }),
        total,
        p(t("Commercial terms", { size: 24, bold: true }), { before: 480, after: 160, keepNext: true }),
        ...d.terms.map(bullet),
        p(t("For Vedra Tech", { size: 21, bold: true }), { before: 480, keepNext: true }),
        p(t("hello@vedratech.com", { size: 19, color: MUTED }), { before: 40 }),
      ],
    }],
  });
}

const TERMS = [
  "Subscription period: 12 months from activation.",
  "Feature scope, implementation timeline and payment terms to be mutually agreed before commencement.",
  "Hardware, third-party messaging and custom integrations are not included unless agreed separately.",
  "Applicable taxes, if any, will be confirmed before acceptance.",
];

const filled = {
  docTitle: "Vedra Tech Quotation - Vedra Visit", quoteNo: "", date: "18 December 2026",
  title: "Visitor Management System", subtitle: "Vedra Visit  \u00B7  Annual cloud software subscription",
  client: "Prospective Client", clientAddr: "",
  items: [
    { desc: "Vedra Visit (Visitor Management System) - annual subscription", amount: "INR 26,000", main: true },
    { desc: "Cloud hosting", amount: "Included" },
    { desc: "Training and support", amount: "Included" },
    { desc: "Standard software updates", amount: "Included" },
  ],
  totalLabel: "TOTAL ANNUAL SUBSCRIPTION", total: "INR 26,000", totalWords: "Indian Rupees Twenty-Six Thousand Only", period: "Per year",
  terms: TERMS, signatory: "Authorised Signatory",
};

const template = {
  docTitle: "Vedra Tech Quotation Template", quoteNo: "{{QUOTE_NO}}", date: "{{QUOTE_DATE}}",
  title: "{{PRODUCT_TITLE}}", subtitle: "{{PRODUCT_SUBTITLE}}",
  client: "{{CLIENT_NAME}}", clientAddr: "{{CLIENT_ADDRESS}}",
  items: [
    { desc: "{{ITEM_1_DESCRIPTION}}", amount: "{{ITEM_1_AMOUNT}}", main: true },
    { desc: "{{ITEM_2_DESCRIPTION}}", amount: "{{ITEM_2_AMOUNT}}" },
    { desc: "{{ITEM_3_DESCRIPTION}}", amount: "{{ITEM_3_AMOUNT}}" },
    { desc: "{{ITEM_4_DESCRIPTION}}", amount: "{{ITEM_4_AMOUNT}}" },
  ],
  totalLabel: "TOTAL ANNUAL SUBSCRIPTION", total: "{{TOTAL}}", totalWords: "{{TOTAL_IN_WORDS}}", period: "{{BILLING_PERIOD}}",
  terms: [...TERMS.slice(0, 3), "Applicable taxes, if any, will be confirmed before acceptance.", "{{ADDITIONAL_TERM}}"],
  signatory: "Authorised Signatory",
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "Vedra_Tech_Quotation_Vedra_Visit.docx"), await Packer.toBuffer(build(filled)));
  fs.writeFileSync(path.join(OUT, "Vedra_Tech_Quotation_Template.docx"), await Packer.toBuffer(build(template)));
  console.log("done");
})();
