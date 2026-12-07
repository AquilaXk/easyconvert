import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { convertFile } from '../src/lib/conversions';
import { assertReadableDwg, identifyDwgVersion } from '../src/lib/conversions/cad-dwg';
import { decodeDocxSymbolCode, mapDocxRunSymbolText } from '../src/lib/conversions/docx-styles';
import { extractTextFromDoc } from '../src/lib/conversions/office';
import { UnsupportedDwgVersionError } from '../src/lib/types';
import { isStrictMode } from './helpers/strict-skip';

/**
 * Rare real-world samples pinned in tests/fixtures/rare-samples/manifest.json:
 *  - Pre-R13 AutoCAD DWG drawings (R10 AC1006, R11/R12 AC1009) from LibreDWG test-data, verified to fail closed
 *    with a typed 422 UnsupportedDwgVersionError instead of invoking dwg2dxf on an unsupported legacy layout.
 *  - Word binary (.doc) and OOXML (.docx) documents using Wingdings / Wingdings 2 check boxes and <w:sym>
 *    elements from LibreOffice sw/qa, verified to map private-use codes to their exact Unicode characters.
 */

interface RareSampleEntry {
  id: string;
  category: string;
  description: string;
  url: string;
  terms: string;
  licence: string;
  bytes: number;
  sha256: string;
  meta: Record<string, string>;
}

interface RareManifest {
  schemaVersion: number;
  samples: RareSampleEntry[];
}

const MANIFEST_PATH = path.join(__dirname, 'fixtures', 'rare-samples', 'manifest.json');
const CACHE_DIR = path.join(os.homedir(), '.cache', 'easyconvert-rare-samples');
const PRIVATE_USE_RE = /[\uE000-\uF8FF]/u;
const FETCH_TIMEOUT_MS = 60_000;

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RareManifest;
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function loadRareSample(entry: RareSampleEntry): Promise<Buffer | null> {
  const cachedPath = path.join(CACHE_DIR, `${entry.sha256}-${entry.id}`);
  if (fs.existsSync(cachedPath)) {
    const existing = fs.readFileSync(cachedPath);
    if (existing.length === entry.bytes && sha256(existing) === entry.sha256) return existing;
  }
  try {
    const response = await fetch(entry.url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${entry.id}: HTTP ${response.status} from ${entry.url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = sha256(bytes);
    if (bytes.length !== entry.bytes || digest !== entry.sha256) {
      throw new Error(`${entry.id}: digest mismatch (got ${bytes.length} bytes / ${digest}, expected ${entry.bytes} / ${entry.sha256})`);
    }
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(cachedPath, bytes);
    return bytes;
  } catch (error) {
    if (isStrictMode()) throw error;
    return null;
  }
}

async function buildMinimalDocx(documentXml: string, stylesXml?: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      (stylesXml ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' : '') +
      '</Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  );
  if (stylesXml) {
    zip.file(
      'word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>'
    );
    zip.file('word/styles.xml', stylesXml);
  }
  zip.file('word/document.xml', documentXml);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('rare samples manifest', () => {
  it('pins every sample with an https URL, licence, byte length, and 64-hex SHA-256', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.samples.length).toBeGreaterThanOrEqual(6);
    const ids = new Set<string>();
    for (const sample of manifest.samples) {
      expect(ids.has(sample.id), sample.id).toBe(false);
      ids.add(sample.id);
      expect(sample.url, sample.id).toMatch(/^https:\/\//);
      expect(sample.terms, sample.id).toMatch(/^https:\/\//);
      expect(sample.licence.trim().length, sample.id).toBeGreaterThan(0);
      expect(sample.bytes, sample.id).toBeGreaterThan(0);
      expect(sample.sha256, sample.id).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(manifest.samples.filter((s) => s.category === 'dwg-pre-r13').length).toBeGreaterThanOrEqual(3);
    expect(manifest.samples.filter((s) => s.category === 'word-wingdings-checkboxes').length).toBeGreaterThanOrEqual(3);
  });
});

describe('DOCX Wingdings check-box and symbol-font decoding', () => {
  it('decodes <w:sym> codes in both F0xx and 00xx forms and rejects surrogates and unmapped codes', () => {
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fe)).toBe('\u{1F5F9}');
    expect(decodeDocxSymbolCode('Wingdings', 0x00fe)).toBe('\u{1F5F9}');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fd)).toBe('\u{1F5F7}');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fc)).toBe('\u2713');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0a8)).toBe('\u{1F78E}');
    expect(decodeDocxSymbolCode('Wingdings 2', 0xf052)).toBe('\u2611');
    expect(decodeDocxSymbolCode('Wingdings 2', 0xf053)).toBe('\u2BBD');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0ff)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', 0xd800)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', 0x00a9)).toBe('\u00A9');
  });

  it('maps private-use characters inside symbol-font runs while leaving plain ASCII untouched', () => {
    expect(mapDocxRunSymbolText('\uF052 ok \uF053', 'Wingdings 2')).toBe('\u2611 ok \u2BBD');
    expect(mapDocxRunSymbolText('\uF0FE done \uF0A8 todo', 'Wingdings')).toBe('\u{1F5F9} done \u{1F78E} todo');
    expect(mapDocxRunSymbolText('plain ASCII text', 'Wingdings')).toBe('plain ASCII text');
    expect(mapDocxRunSymbolText('\uF0FE', undefined)).toBe('\uF0FE');
  });

  it('converts a DOCX with Wingdings <w:sym>, direct Wingdings 2 runs, and style-override resets cleanly', async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Checklist"><w:name w:val="Checklist"/><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr></w:style>' +
      '</w:styles>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r><w:r><w:t xml:space="preserve"> Checked </w:t></w:r>' +
      '<w:r><w:sym w:font="Wingdings" w:char="00A8"/></w:r><w:r><w:t xml:space="preserve"> Unchecked </w:t></w:r>' +
      '<w:r><w:sym w:font="Wingdings" w:char="F0FD"/></w:r><w:r><w:t xml:space="preserve"> Crossed</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Checklist"/></w:pPr>' +
      '<w:r><w:t>&#xF0FC;</w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t xml:space="preserve"> Inherited check</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const docx = await buildMinimalDocx(documentXml, stylesXml);
    const txt = await convertFile(docx, 'docx', 'txt', {}, 'checklist.docx');
    const out = txt.buffer.toString('utf8');
    expect(out).toBe('\u{1F5F9} Checked \u{1F78E} Unchecked \u{1F5F7} Crossed\n\n\u2713 Inherited check');
    expect(out).not.toMatch(PRIVATE_USE_RE);
  });
});

describe('real pre-R13 DWG and Word Wingdings rare samples', () => {
  for (const sample of manifest.samples.filter((s) => s.category === 'dwg-pre-r13')) {
    it(
      `${sample.id}: identifies ${sample.meta.magic} (${sample.meta.release}) and refuses conversion with 422 UnsupportedDwgVersionError`,
      async (ctx) => {
        const bytes = await loadRareSample(sample);
        // skip-ok: loadRareSample returns null only outside ORACLE_STRICT_MODE when offline; strict mode throws.
        if (!bytes) return ctx.skip();
        const detected = identifyDwgVersion(bytes);
        expect(detected).toEqual({ magic: sample.meta.magic, release: sample.meta.release, readable: false });
        expect(() => assertReadableDwg(bytes)).toThrow(UnsupportedDwgVersionError);
        await expect(convertFile(bytes, 'dwg', 'svg', {}, sample.id)).rejects.toMatchObject({
          name: 'UnsupportedDwgVersionError',
          status: 422,
          magic: sample.meta.magic,
        });
      },
      FETCH_TIMEOUT_MS
    );
  }

  it(
    'word-wingdings-checkboxes-tdf92281.doc: decodes all four real Word 97-2003 Wingdings check/cross glyphs without PUA leaks',
    async (ctx) => {
      const entry = manifest.samples.find((s) => s.id === 'word-wingdings-checkboxes-tdf92281.doc')!;
      const bytes = await loadRareSample(entry);
      // skip-ok: loadRareSample returns null only outside ORACLE_STRICT_MODE when offline; strict mode throws.
      if (!bytes) return ctx.skip();
      const text = extractTextFromDoc(bytes);
      expect(text).toContain('\u{1F5F6}\tWindings cross');
      expect(text).toContain('\u2713\tWindings check');
      expect(text).toContain('\u{1F5F7}\tWindings cross in a box');
      expect(text).toContain('\u{1F5F9}\tWindings check in a box');
      expect(text).not.toMatch(PRIVATE_USE_RE);
      expect(text).not.toContain('\uFFFD');
    },
    FETCH_TIMEOUT_MS
  );

  it(
    'word-wingdings-sym-tdf103664.docx: decodes real DOCX <w:sym w:font="Wingdings"> elements without PUA leaks',
    async (ctx) => {
      const entry = manifest.samples.find((s) => s.id === 'word-wingdings-sym-tdf103664.docx')!;
      const bytes = await loadRareSample(entry);
      // skip-ok: loadRareSample returns null only outside ORACLE_STRICT_MODE when offline; strict mode throws.
      if (!bytes) return ctx.skip();
      const result = await convertFile(bytes, 'docx', 'txt', {}, entry.id);
      const text = result.buffer.toString('utf8');
      expect(text).toContain('\u2713'); // Wingdings F0FC check mark
      expect(text).toContain('\u2B8A'); // Wingdings F0DC right arrow
      expect(text).toContain('\u2780'); // Wingdings F081 circled 1
      expect(text).not.toMatch(PRIVATE_USE_RE);
    },
    FETCH_TIMEOUT_MS
  );

  it(
    'word-wingdings2-checkboxes-tdf171762.docx: decodes real DOCX Wingdings 2 check boxes (☑ and ⮽) without PUA leaks',
    async (ctx) => {
      const entry = manifest.samples.find((s) => s.id === 'word-wingdings2-checkboxes-tdf171762.docx')!;
      const bytes = await loadRareSample(entry);
      // skip-ok: loadRareSample returns null only outside ORACLE_STRICT_MODE when offline; strict mode throws.
      if (!bytes) return ctx.skip();
      const result = await convertFile(bytes, 'docx', 'txt', {}, entry.id);
      const text = result.buffer.toString('utf8');
      expect(text).toBe('do tick mark if Ok (\u2611) and (\u2BBD) if Not Ok');
      expect(text).not.toMatch(PRIVATE_USE_RE);
    },
    FETCH_TIMEOUT_MS
  );
});
