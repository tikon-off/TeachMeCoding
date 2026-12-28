import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';

const script = new URL('../scripts/check-language.mjs', import.meta.url).pathname;

/** A throwaway git repository with the given files tracked (added to the index, never committed). */
function repository(files) {
  const root = mkdtempSync(join(tmpdir(), 'check-language-'));
  execFileSync('git', ['init', '-q', root]);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  execFileSync('git', ['-C', root, 'add', '-A']);
  return root;
}
const check = (root, { strict = false, env = process.env } = {}) => {
  const result = spawnSync(process.execPath, [script, ...(strict ? ['--strict'] : []), '--root', root], { encoding: 'utf8', env });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

/** A ZIP with the given entries; `deflate` selects compression method 8 instead of stored. */
function zip(entries, deflate) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name), data = Buffer.from(text), packed = deflate ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const docx = (text, deflate = false) => zip({
  '[Content_Types].xml': '<Types/>',
  'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Plain English</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`,
}, deflate);

/** A one-page PDF in Helvetica whose codes 1..n are mapped to the given characters by a ToUnicode CMap (what pdftotext reads). */
function pdf(lines) {
  const characters = [...new Set(lines.join('').replace(/[\x20-\x7e]/g, ''))];
  const code = (character) => character.codePointAt(0) < 0x80 ? character.codePointAt(0) : characters.indexOf(character) + 1;
  const hex = (text) => `<${[...text].map((character) => code(character).toString(16).padStart(2, '0')).join('')}>`;
  const utf16 = (character) => [...Buffer.from(character, 'utf16le').swap16()].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <00> <ff> endcodespacerange
${characters.length} beginbfchar
${characters.map((character) => `<${code(character).toString(16).padStart(2, '0')}> <${utf16(character)}>`).join('\n')}
endbfchar
endcmap CMapName currentdict /CMap defineresource pop end end`;
  const content = `BT /F1 14 Tf 18 TL 72 760 Td\n${lines.map((line) => `${hex(line)} Tj T*`).join('\n')}\nET`;
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 4 0 R >>',
    `<< /Length ${Buffer.byteLength(toUnicode)} >>\nstream\n${toUnicode}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 6 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = bodies.map((body, index) => { const at = Buffer.byteLength(text); text += `${index + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  text += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}

// Sorted first in `git ls-files`: files whose bytes are not valid UTF-8 must never stop the scan.
const early = {
  '0000-binary.bin': Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0xa0, 0xa1, 0x00]),
  '0001-latin1.txt': Buffer.from('caf\xe9 na\xefve\n', 'latin1'),
};

test('English text, other Latin scripts and malformed bytes pass', () => {
  const root = repository({ ...early, 'README.md': 'Plain English.\nCafé, naïve, Größe, señor € → 🙂 · middle dot\n', 'src/a.ts': 'export const x = 1\n' });
  const { status, output } = check(root);
  assert.equal(status, 0, output);
  assert.match(output, /no Han, Hiragana, Katakana, Hangul or Cyrillic text/);
});

for (const [name, sample, label] of [
  ['Han', '\u4e2d\u6587', 'Han'], ['Hiragana', '\u3072\u3089\u304c\u306a', 'Hiragana'], ['Katakana', '\u30ab\u30bf\u30ab\u30ca', 'Katakana'],
  ['Hangul', '\ud55c\uae00', 'Hangul'], ['Cyrillic', '\u041f\u0440\u0438\u0432\u0435\u0442', 'Cyrillic'], ['fullwidth punctuation', '\uff0c', 'CJK punctuation'],
]) {
  test(`${name} in a text file is reported with file and line, after unreadable binary files`, () => {
    const root = repository({ ...early, 'docs/guide.md': `first line\nsecond ${sample} line\n`, 'zzz.ts': 'ok\n' });
    const { status, output } = check(root);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`docs/guide\\.md:2:8: U\\+[0-9A-F]{4} \\(${label}`));
    assert.doesNotMatch(output, /0000-binary|0001-latin1|zzz/);
  });
}

test('forbidden text next to invalid UTF-8 bytes is still found, and CRLF lines count correctly', () => {
  const root = repository({ ...early, 'a.txt': Buffer.concat([Buffer.from('one\r\ntwo '), Buffer.from([0xff, 0xfe]), Buffer.from(' \u4e2d\n')]) });
  const { status, output } = check(root);
  assert.equal(status, 1, output);
  assert.match(output, /a\.txt:2:\d+: U\+4E2D \(Han\)/);
});

test('long runs of findings are summarised', () => {
  const root = repository({ 'long.txt': `${'\u4e2d\n'.repeat(12)}` });
  const { status, output } = check(root);
  assert.equal(status, 1);
  assert.match(output, /long\.txt: 7 more line\(s\)/);
});

test('DOCX text is read, stored or deflated, including numeric character references', () => {
  for (const [label, file, codePoint] of [['stored', docx('plain \u4e2d\u6587 text'), 'U+4E2D'], ['deflated', docx('plain \u041f\u0440\u0438\u0432\u0435\u0442 text', true), 'U+041F'], ['reference', docx('plain &#x4E2D;&#25991; text'), 'U+4E2D']]) {
    const root = repository({ ...early, 'tests/fixtures/sample.docx': file });
    const { status, output } = check(root);
    assert.equal(status, 1, `${label}: ${output}`);
    assert.match(output, new RegExp(`tests/fixtures/sample\\.docx!word/document\\.xml:2:\\d+: ${codePoint.replace('+', '\\+')} `), `${label}: ${output}`);
  }
  assert.equal(check(repository({ 'ok.docx': docx('only English &amp; symbols') })).status, 0);
});

test('a DOCX that inflates beyond the limit is not read into memory', () => {
  const bomb = docx(' '.repeat(60 * 1024 * 1024), true);
  assert.ok(bomb.length < 1024 * 1024, 'the sample is small on disk');
  const root = repository({ 'bomb.docx': bomb });
  const lenient = check(root);
  assert.equal(lenient.status, 0, lenient.output);
  assert.match(lenient.output, /warning: bomb\.docx: text could not be read/);
  assert.equal(check(root, { strict: true }).status, 1);
});

test('tracked file names are checked', () => {
  const { status, output } = check(repository({ ['docs/\u4e2d\u6587.md']: 'English\n' }));
  assert.equal(status, 1, output);
  assert.match(output, /\(file name\):6: U\+4E2D \(Han\)/);
});

test('strict mode fails on a file that cannot be read, because text inside it would pass unseen', () => {
  const root = repository({ 'broken.docx': Buffer.from('PK not really a zip file') });
  assert.equal(check(root).status, 0);
  const strict = check(root, { strict: true });
  assert.equal(strict.status, 1, strict.output);
  assert.match(strict.output, /error: broken\.docx/);
});

test('a corrupt DOCX is a warning, not a crash', () => {
  const { status, output } = check(repository({ 'broken.docx': Buffer.from('PK not really a zip file') }));
  assert.equal(status, 0, output);
  assert.match(output, /warning: broken\.docx: text could not be read/);
});

test('PDF text is extracted with pdftotext', () => {
  const bad = check(repository({ ...early, 'docs/spec.pdf': pdf(['Page one', 'Second line \u4e2d\u6587']) }));
  assert.equal(bad.status, 1, bad.output);
  assert.match(bad.output, /docs\/spec\.pdf:2 \(pdf page 1\):\d+: U\+4E2D \(Han\)/);
  const cyrillic = check(repository({ 'a.pdf': pdf(['\u041f\u0440\u0438\u0432\u0435\u0442']) }));
  assert.equal(cyrillic.status, 1, cyrillic.output);
  const good = check(repository({ ...early, 'good.pdf': pdf(['Page one', 'Café and € symbols']) }));
  assert.equal(good.status, 0, good.output);
  const broken = check(repository({ 'broken.pdf': Buffer.from('%PDF-1.4 truncated') }));
  assert.equal(broken.status, 0, broken.output);
  assert.match(broken.output, /warning: broken\.pdf: text could not be extracted/);
});

test('a tracked PDF with pdftotext missing is exit code 2, not a silent skip', () => {
  const bin = mkdtempSync(join(tmpdir(), 'check-language-bin-'));
  symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
  const root = repository({ 'doc.pdf': pdf(['Page one']) });
  const missing = check(root, { env: { ...process.env, PATH: bin } });
  assert.equal(missing.status, 2, missing.output);
  assert.match(missing.output, /need `pdftotext`/);
  assert.equal(check(repository({ 'a.txt': 'English\n' }), { env: { ...process.env, PATH: bin } }).status, 0, 'without a tracked PDF the tool is not needed');
});

test('the repository itself is clean', () => {
  const { status, output } = check(new URL('..', import.meta.url).pathname, { strict: true });
  assert.equal(status, 0, output);
});
