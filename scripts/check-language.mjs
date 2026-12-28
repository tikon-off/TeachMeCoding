#!/usr/bin/env node
// Fails when a tracked file contains Han, Hiragana, Katakana, Hangul or Cyrillic text.
//
// The product is English-only (see docs/development.md, "Language check"). The check reads:
// - every tracked text file (git decides what is text: `git grep -I`), decoded leniently;
// - the text of tracked PDF files, extracted with poppler's `pdftotext` (the same tool the
//   application's document reader needs, so no extra dependency);
// - the text of tracked DOCX files, read from the XML parts of the ZIP (word/*.xml, docProps/*.xml)
//   with node:zlib and a small ZIP reader.
// Other binary files (images, archives, fonts) are not inspected.
//
// Tracked file names are checked too. A file that cannot be read (a corrupt DOCX, a PDF that pdftotext rejects, a DOCX that
// inflates beyond 50 MB) is a warning; with --strict (used by CI and `pnpm test`) a warning fails the check, because Han text
// inside such a file would otherwise pass.
//
// Usage: node scripts/check-language.mjs [--strict] [--root <repository>]
// Exit codes: 0 clean, 1 forbidden text found (or a warning in strict mode), 2 the check itself could not run.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

// Script properties (not Script_Extensions: that would also match U+00B7 and other shared punctuation),
// plus the CJK punctuation and kana blocks and the fullwidth forms that Script=Common leaves out.
const scripts = ['Han', 'Hiragana', 'Katakana', 'Hangul', 'Cyrillic'];
const extra = /[\u3000-\u30ff\u31f0-\u31ff\uff00-\uffef]/u;
const forbidden = new RegExp(`${scripts.map((name) => `\\p{Script=${name}}`).join('|')}|${extra.source}`, 'u');
const scriptOf = (character) => scripts.find((name) => new RegExp(`\\p{Script=${name}}`, 'u').test(character)) ?? 'CJK punctuation or fullwidth form';
const maxPerSource = 5;
const maxInflatedBytes = 50 * 1024 * 1024;

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const rootIndex = args.indexOf('--root');
const root = resolve(rootIndex >= 0 ? args[rootIndex + 1] ?? '' : join(dirname(fileURLToPath(import.meta.url)), '..'));

const git = (...gitArgs) => execFileSync('git', ['-C', root, ...gitArgs], { maxBuffer: 1 << 30 });
const names = (output) => output.toString('utf8').split('\0').filter(Boolean);

let tracked, textFiles;
try {
  tracked = names(git('ls-files', '-z'));
  // `-e ''` matches every line, so this lists each non-empty tracked file that git considers text.
  const grep = spawnSync('git', ['-C', root, 'grep', '-I', '-l', '-z', '-e', ''], { maxBuffer: 1 << 30 });
  if (grep.error || ![0, 1].includes(grep.status)) throw grep.error ?? new Error(grep.stderr.toString('utf8'));
  textFiles = names(grep.stdout);
} catch (error) {
  console.error(`check-language: cannot list tracked files in ${root}: ${error.message}`);
  process.exit(2);
}

const findings = [];
const warnings = [];

/** Record every forbidden character of `text`; `where(line)` formats the location. */
function scan(text, where) {
  let count = 0;
  const lines = text.split(/\r\n|\r|\n|\f/);
  for (let index = 0; index < lines.length; index++) {
    const match = forbidden.exec(lines[index]);
    if (!match) continue;
    if (++count > maxPerSource) continue;
    const [character] = match;
    const from = Math.max(0, match.index - 15);
    const context = lines[index].slice(from, match.index + 25).replace(/\s+/g, ' ').trim();
    findings.push(`${where(index + 1)}:${match.index + 1}: U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} (${scriptOf(character)}) in "${context}"`);
  }
  if (count > maxPerSource) findings.push(`${where(0).replace(/:0( |$)/, '$1')}: ${count - maxPerSource} more line(s) with forbidden text`);
}

// 0. Tracked file names.
for (const file of tracked) scan(file, () => `${file} (file name)`);

// 1. Tracked text files. A lenient decode never throws: malformed UTF-8 becomes U+FFFD.
for (const file of textFiles) {
  let data;
  try { data = readFileSync(join(root, file)); } catch { continue; }
  scan(data.toString('utf8'), (line) => `${file}:${line}`);
}

// 2. PDF text through pdftotext.
const pdfs = tracked.filter((file) => /\.pdf$/i.test(file));
for (const file of pdfs) {
  const result = spawnSync('pdftotext', ['-enc', 'UTF-8', join(root, file), '-'], { maxBuffer: 1 << 30 });
  if (result.error?.code === 'ENOENT') {
    console.error('check-language: tracked PDF files need `pdftotext` (poppler-utils; `brew install poppler` on macOS).');
    process.exit(2);
  }
  if (result.error || result.status !== 0) { warnings.push(`${file}: text could not be extracted from this PDF (${result.error?.message ?? result.stderr.toString('utf8').trim().split('\n')[0]})`); continue; }
  let page = 1;
  const pages = result.stdout.toString('utf8').split('\f');
  for (const text of pages) { const current = page++; scan(text, (line) => `${file}:${line} (pdf page ${current})`); }
}

// 3. DOCX text from the XML parts of the ZIP.
function zipEntries(buffer) {
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 0xffff); at--) {
    if (buffer.readUInt32LE(at) === 0x06054b50) { end = at; break; }
  }
  if (end < 0) throw new Error('no ZIP end-of-directory record');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('bad ZIP central directory');
    const method = buffer.readUInt16LE(at + 10), compressed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28), extraLength = buffer.readUInt16LE(at + 30), commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    entries.push({ name, method, compressed, local });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function zipData(buffer, entry) {
  const at = entry.local;
  if (buffer.readUInt32LE(at) !== 0x04034b50) throw new Error(`bad local header for ${entry.name}`);
  const start = at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
  if (entry.compressed > maxInflatedBytes) throw new Error(`${entry.name} is larger than ${maxInflatedBytes >> 20} MB`);
  const raw = buffer.subarray(start, start + entry.compressed);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRawSync(raw, { maxOutputLength: maxInflatedBytes });
  throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
}
const xmlText = (xml) => xml
  .replace(/<\/w:p>|<w:br\s*\/?>|<w:tab\s*\/?>/g, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&#x([0-9a-f]+);|&#(\d+);|&(lt|gt|amp|quot|apos);/gi, (_, hex, decimal, named) => {
    if (named) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[named.toLowerCase()];
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
  });
for (const file of tracked.filter((name) => /\.docx$/i.test(name))) {
  let buffer;
  try { buffer = readFileSync(join(root, file)); } catch { continue; }
  try {
    for (const entry of zipEntries(buffer).filter((candidate) => /^(word|docProps)\/[^/]+\.xml$/.test(candidate.name))) {
      const xml = zipData(buffer, entry).toString('utf8');
      scan(xmlText(xml), (line) => `${file}!${entry.name}:${line}`);
    }
  } catch (error) {
    warnings.push(`${file}: text could not be read from this DOCX (${error.message})`);
  }
}

for (const warning of warnings) console.error(`check-language: ${strict ? 'error' : 'warning'}: ${warning}`);
if (findings.length || (strict && warnings.length)) {
  if (!findings.length) { console.error('check-language: in strict mode a file that cannot be read fails the check, because forbidden text inside it would pass unseen.'); process.exit(1); }
  console.error(`check-language: forbidden text (Han, Hiragana, Katakana, Hangul or Cyrillic) in:\n${findings.map((finding) => `  ${finding}`).join('\n')}`);
  console.error('The product is English-only. Rewrite the text in English, or discuss an exception in the pull request.');
  process.exit(1);
}
console.log(`check-language: ${textFiles.length} text file(s), ${pdfs.length} PDF(s), ${tracked.filter((name) => /\.docx$/i.test(name)).length} DOCX file(s): no Han, Hiragana, Katakana, Hangul or Cyrillic text.`);
