// Regenerates tests/fixtures/library-reference.pdf and library-reference.docx.
// Run from the repository root: node tests/fixtures/generate-library-reference.mjs
// No dependencies; the output is byte-for-byte reproducible.
//
// What the tests rely on (apps/server/src/agents/runtime.test.ts, tests/browser/library.spec.ts):
// - Latin text, document codes, and an XML-special expression `A&B < C`.
// - Non-ASCII Latin letters and 3/4-byte UTF-8 symbols: é ï ö ß ñ € → 🙂.
// - A 2-page PDF with misleading metadata (the page count in the title is wrong on purpose).
// - A DOCX with bold/italic runs split inside one paragraph and a table.
// If you change the text, update the expected paragraphs in runtime.test.ts to match.
import { crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const SYMBOLS = 'Accents and symbols: café naïve Größe señor € → 🙂';
const TITLE = 'Metadata only: wrong count 99';
const CREATOR = 'Remind Me How To Code synthetic fixture';
const out = (name) => new URL(name, import.meta.url);

// ---------- DOCX (a ZIP of stored, uncompressed entries) ----------
const escapeXml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const run = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
const paragraph = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const cell = (text) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${paragraph(run(text))}</w:tc></w:tr>`;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const docxFiles = {
  '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`,
  '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`,
  'docProps/core.xml': `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>${TITLE}</dc:title>
<dc:creator>${CREATOR}</dc:creator>
</cp:coreProperties>`,
  'word/document.xml': `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${paragraph(run('Library DOCX body'))}
${paragraph(run('Reading reference '), run('DOCX-', '<w:b/>'), run('7319', '<w:i/>'))}
${paragraph(run('Expression: A&B < C'))}
${paragraph(run(SYMBOLS))}
<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
${cell('blue=17')}
${cell('orange=29')}
</w:tbl>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`,
};

function zip(files) {
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1, time = 0; // 2026-01-01 00:00, fixed for reproducibility
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name), data = Buffer.from(text), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(time, 12); central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data); centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
writeFileSync(out('library-reference.docx'), zip(docxFiles));

// ---------- PDF (hand-written, 2 pages, standard Helvetica) ----------
// Latin-1 letters and € use WinAnsi codes; → and 🙂 have no Helvetica glyph, so they take private codes 1 and 2.
// The ToUnicode map makes every non-ASCII code extractable as the intended text (what pdftotext reads);
// the two private symbols render as blanks, which the tests do not look at.
const codes = new Map([...'éïößñ'].map((c) => [c, c.codePointAt(0)]).concat([['€', 0x80], ['→', 1], ['🙂', 2]]));
const hex = (text) => '<' + [...text].map((c) => {
  const code = c.codePointAt(0) < 0x80 ? c.codePointAt(0) : codes.get(c);
  if (code === undefined) throw new Error(`No PDF code for ${JSON.stringify(c)}`);
  return code.toString(16).padStart(2, '0');
}).join('') + '>';
const utf16 = (c) => [...Buffer.from(c, 'utf16le').swap16()].map((b) => b.toString(16).padStart(2, '0')).join('');
const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <00> <ff> endcodespacerange
${codes.size} beginbfchar
${[...codes].map(([c, code]) => `<${code.toString(16).padStart(2, '0')}> <${utf16(c)}>`).join('\n')}
endbfchar
endcmap CMapName currentdict /CMap defineresource pop end end`;
const page = (lines) => `BT /F1 14 Tf 18 TL 72 760 Td\n${lines.map((l) => `${hex(l)} Tj T*`).join('\n')}\nET`;
const pages = [
  ['Library PDF body', 'Reference PDF-4826', 'Expression: A&B < C', SYMBOLS],
  ['Second-page facts: blue 17, orange 29.', 'Second-page code: PDF-PAGE2-9281'],
];
// Object numbers: 1 catalog, 2 page tree, 3 font, 4 ToUnicode, 5 info, then page and content stream pairs.
const bodies = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Kids [${pages.map((_, i) => `${6 + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [1 /arrowright /space] >> /ToUnicode 4 0 R >>`,
  `<< /Length ${Buffer.byteLength(toUnicode)} >>\nstream\n${toUnicode}\nendstream`,
  `<< /Title (${TITLE}) /Creator (${CREATOR}) >>`,
  ...pages.flatMap((lines, i) => [
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${7 + 2 * i} 0 R >>`,
    `<< /Length ${Buffer.byteLength(page(lines))} >>\nstream\n${page(lines)}\nendstream`,
  ]),
];
let pdf = '%PDF-1.4\n';
const offsets = bodies.map((body, i) => { const at = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync(out('library-reference.pdf'), pdf, 'latin1');
