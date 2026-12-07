import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../bench/realworld/manifest';
import { convertFile } from '../src/lib/conversions';
import { assertReadableDwg, identifyDwgVersion } from '../src/lib/conversions/cad-dwg';
import { decodeDocxSymbolCode, mapDocxRunSymbolText } from '../src/lib/conversions/docx-styles';
import { extractTextFromDoc, parseDocxXml } from '../src/lib/conversions/office';
import { UnsupportedDwgVersionError } from '../src/lib/types';
import { requireRealworldSample } from './helpers/realworld-sample';

/**
 * Rare real-world samples pinned in bench/realworld/rare-samples-manifest.json and prefetched by
 * scripts/prefetch-test-samples.ts into the shared real-world corpus cache:
 *  - Pre-R13 AutoCAD DWG drawings (R10 AC1006, R11/R12 AC1009) from LibreDWG test-data, verified to fail closed
 *    with a typed 422 UnsupportedDwgVersionError instead of invoking dwg2dxf on an unsupported legacy layout.
 *  - Word binary (.doc) and OOXML (.docx) documents using Wingdings / Wingdings 2 check boxes and <w:sym>
 *    elements from LibreOffice sw/qa, verified across both docx-model.ts and the office/docx-parse.ts fallback.
 */

const MANIFEST_PATH = path.join(__dirname, '..', 'bench', 'realworld', 'rare-samples-manifest.json');
const PRIVATE_USE_RE = /[\uE000-\uF8FF]/u;
const TEST_TIMEOUT_MS = 60_000;

// Quoted manifest IDs so `npm run prefetch:test-samples` fetches every file before CI runs the suite.
const PRE_R13_DWG_CASES = [
  { id: 'dwg-r11-entities-2d.dwg', magic: 'AC1009', release: 'R11/R12' },
  { id: 'dwg-r11-aceb10.dwg', magic: 'AC1009', release: 'R11/R12' },
  { id: 'dwg-r10-entities.dwg', magic: 'AC1006', release: 'R10' },
] as const;

const WINGDINGS_DOC_ID = 'word-wingdings-checkboxes-tdf92281.doc';
const WINGDINGS_SYM_DOCX_ID = 'word-wingdings-sym-tdf103664.docx';
const WINGDINGS2_DOCX_ID = 'word-wingdings2-checkboxes-tdf171762.docx';

async function buildMinimalDocx(documentXml: string, extras?: { stylesXml?: string; numberingXml?: string }): Promise<Buffer> {
  const zip = new JSZip();
  const overrides = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    ...(extras?.stylesXml
      ? ['<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>']
      : []),
    ...(extras?.numberingXml
      ? ['<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>']
      : []),
  ].join('');
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      overrides +
      '</Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  );
  const docRels: string[] = [];
  if (extras?.stylesXml) {
    docRels.push(
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    );
    zip.file('word/styles.xml', extras.stylesXml);
  }
  if (extras?.numberingXml) {
    docRels.push(
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
    );
    zip.file('word/numbering.xml', extras.numberingXml);
  }
  if (docRels.length > 0) {
    zip.file(
      'word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${docRels.join('')}</Relationships>`
    );
  }
  zip.file('word/document.xml', documentXml);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('rare samples manifest', () => {
  it('validates bench/realworld/rare-samples-manifest.json with pinned https origins, licences, sizes, and SHA-256 digests', () => {
    const manifest = readManifest(MANIFEST_PATH);
    expect(manifest.schema).toBe(1);
    expect(manifest.sources.map((s) => s.id)).toEqual([
      'libredwg-pre-r13',
      'libreoffice-sw-qa',
      'icdar-2013-table-competition-corrected',
    ]);
    const byId = new Map(manifest.files.map((file) => [file.id, file]));
    for (const c of PRE_R13_DWG_CASES) expect(byId.get(c.id)?.format, c.id).toBe('dwg');
    expect(byId.get(WINGDINGS_DOC_ID)?.format).toBe('doc');
    expect(byId.get(WINGDINGS_SYM_DOCX_ID)?.format).toBe('docx');
    expect(byId.get(WINGDINGS2_DOCX_ID)?.format).toBe('docx');
  });
});

describe('DOCX Wingdings check-box and symbol-font decoding', () => {
  it('decodes <w:sym> codes in F0xx, 00xx, and OpenSymbol forms while rejecting controls, surrogates, PUA without font, and out-of-range codes', () => {
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fe)).toBe('\u{1F5F9}');
    expect(decodeDocxSymbolCode('Wingdings', 0x00fe)).toBe('\u{1F5F9}');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fd)).toBe('\u{1F5F7}');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0fc)).toBe('\u2713');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0a8)).toBe('\u{1F78E}');
    expect(decodeDocxSymbolCode('Wingdings 2', 0xf052)).toBe('\u2611');
    expect(decodeDocxSymbolCode('Wingdings 2', 0xf053)).toBe('\u2BBD');
    expect(decodeDocxSymbolCode('Wingdings', 0xf0ff)).toBe('\uFFFD');
    // OpenSymbol is a Unicode font with extra PUA slots (0xE080..0xE0DD, 0xE00A, 0xE00C): Unicode scalars stay literal.
    expect(decodeDocxSymbolCode('OpenSymbol', 0xe0b7)).toBe('\u03B1');
    expect(decodeDocxSymbolCode('OpenSymbol', 0xe00a)).toBe('\u25AA');
    expect(decodeDocxSymbolCode('OpenSymbol', 0x2022)).toBe('\u2022');
    expect(decodeDocxSymbolCode('OpenSymbol', 0x00b1)).toBe('\u00B1');
    expect(decodeDocxSymbolCode('OpenSymbol', 0xe0ff)).toBe('\uFFFD');
    // Non-symbol fonts reject controls, surrogates, raw symbol-PUA, and out-of-range values cleanly without throwing.
    expect(decodeDocxSymbolCode('Arial', 0x00a9)).toBe('\u00A9');
    expect(decodeDocxSymbolCode('Arial', 0x0000)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', 0x007f)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', 0xd800)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode(undefined, 0xf0fe)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', -1)).toBe('\uFFFD');
    expect(decodeDocxSymbolCode('Arial', 0x110000)).toBe('\uFFFD');
  });

  it('maps private-use characters inside symbol-font and OpenSymbol runs while leaving plain ASCII untouched', () => {
    expect(mapDocxRunSymbolText('\uF052 ok \uF053', 'Wingdings 2')).toBe('\u2611 ok \u2BBD');
    expect(mapDocxRunSymbolText('\uF0FE done \uF0A8 todo', 'Wingdings')).toBe('\u{1F5F9} done \u{1F78E} todo');
    expect(mapDocxRunSymbolText('\uE0B7 + \uE00A', 'OpenSymbol')).toBe('\u03B1 + \u25AA');
    expect(mapDocxRunSymbolText('plain ASCII text', 'Wingdings')).toBe('plain ASCII text');
    expect(mapDocxRunSymbolText('\uF0FE', undefined)).toBe('\uF0FE');
  });

  it('converts a DOCX with Wingdings <w:sym>, inherited style, theme-font reset, and Wingdings checklist bullets cleanly', async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:styleId="Checklist"><w:name w:val="Checklist"/><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr></w:style>' +
      '</w:styles>';
    const numberingXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0FE;"/><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>' +
      '</w:numbering>';
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r><w:r><w:t xml:space="preserve"> Checked </w:t></w:r>' +
      '<w:r><w:sym w:font="Wingdings" w:char="00A8"/></w:r><w:r><w:t xml:space="preserve"> Unchecked </w:t></w:r>' +
      '<w:r><w:sym w:font="Wingdings" w:char="F0FD"/></w:r><w:r><w:t xml:space="preserve"> Crossed</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Checklist"/></w:pPr>' +
      '<w:r><w:t>&#xF0FC;</w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/></w:rPr><w:t xml:space="preserve"> Reset by theme</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet item</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const docx = await buildMinimalDocx(documentXml, { stylesXml, numberingXml });
    const txt = await convertFile(docx, 'docx', 'txt', {}, 'checklist.docx');
    const out = txt.buffer.toString('utf8');
    expect(out).toBe('\u{1F5F9} Checked \u{1F78E} Unchecked \u{1F5F7} Crossed\n\n\u2713 Reset by theme\n\n\u{1F5F9} Bullet item');
    expect(out).not.toMatch(PRIVATE_USE_RE);
  });

  it('decodes Wingdings <w:sym> and symbol-font runs in paragraphs and table cells on the DrawingML fallback path (office/docx-parse.ts)', async () => {
    const documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:body>' +
      '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/>' +
      '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr></wps:wsp>' +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>' +
      '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r><w:r><w:t xml:space="preserve"> Paragraph box </w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:ascii="Wingdings 2" w:hAnsi="Wingdings 2"/></w:rPr><w:t>&#xF052;</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:sym w:font="Wingdings" w:char="00FD"/></w:r><w:r><w:t xml:space="preserve"> Cell crossed</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Wingdings 2" w:hAnsi="Wingdings 2"/></w:rPr><w:t>&#xF053;</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>';
    const docx = await buildMinimalDocx(documentXml);
    const txt = await convertFile(docx, 'docx', 'txt', {}, 'drawing-checklist.docx');
    const out = txt.buffer.toString('utf8');
    expect(out).toContain('\u{1F5F9} Paragraph box \u2611');
    expect(out).toContain('\u{1F5F7} Cell crossed');
    expect(out).toContain('\u2BBD');
    expect(out).not.toMatch(PRIVATE_USE_RE);
  });
});

describe('real pre-R13 DWG and Word Wingdings rare samples', () => {
  for (const sample of PRE_R13_DWG_CASES) {
    it(
      `${sample.id}: identifies ${sample.magic} (${sample.release}) and refuses conversion with 422 UnsupportedDwgVersionError`,
      async (ctx) => {
        const { bytes } = await requireRealworldSample(ctx, sample.id);
        const detected = identifyDwgVersion(bytes);
        expect(detected).toEqual({ magic: sample.magic, release: sample.release, readable: false });
        expect(() => assertReadableDwg(bytes)).toThrow(UnsupportedDwgVersionError);
        await expect(convertFile(bytes, 'dwg', 'svg', {}, sample.id)).rejects.toMatchObject({
          name: 'UnsupportedDwgVersionError',
          status: 422,
          magic: sample.magic,
        });
      },
      TEST_TIMEOUT_MS
    );
  }

  it(
    `${WINGDINGS_DOC_ID}: decodes all four real Word 97-2003 Wingdings check/cross glyphs without PUA leaks`,
    async (ctx) => {
      const { bytes } = await requireRealworldSample(ctx, WINGDINGS_DOC_ID);
      const text = extractTextFromDoc(bytes);
      expect(text).toContain('\u{1F5F6}\tWindings cross');
      expect(text).toContain('\u2713\tWindings check');
      expect(text).toContain('\u{1F5F7}\tWindings cross in a box');
      expect(text).toContain('\u{1F5F9}\tWindings check in a box');
      expect(text).not.toMatch(PRIVATE_USE_RE);
      expect(text).not.toContain('\uFFFD');
    },
    TEST_TIMEOUT_MS
  );

  it(
    `${WINGDINGS_SYM_DOCX_ID}: decodes real DOCX <w:sym w:font="Wingdings"> elements across both docx-model and parseDocxXml`,
    async (ctx) => {
      const { bytes } = await requireRealworldSample(ctx, WINGDINGS_SYM_DOCX_ID);
      const txt = (await convertFile(bytes, 'docx', 'txt', {}, WINGDINGS_SYM_DOCX_ID)).buffer.toString('utf8');
      expect(txt).toContain('\u2713'); // Wingdings F0FC check mark
      expect(txt).toContain('\u2B8A'); // Wingdings F0DC right arrow
      expect(txt).toContain('\u2780'); // Wingdings F081 circled 1
      expect(txt).not.toMatch(PRIVATE_USE_RE);

      const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
      const parsedText = parseDocxXml(xml).paragraphs.map((p) => p.text).join('\n');
      expect(parsedText).toContain('\u2713');
      expect(parsedText).toContain('\u2B8A');
      expect(parsedText).toContain('\u2780');
      expect(parsedText).not.toMatch(PRIVATE_USE_RE);
    },
    TEST_TIMEOUT_MS
  );

  it(
    `${WINGDINGS2_DOCX_ID}: decodes real DOCX Wingdings 2 check boxes (☑ and ⮽) across both docx-model and parseDocxXml`,
    async (ctx) => {
      const { bytes } = await requireRealworldSample(ctx, WINGDINGS2_DOCX_ID);
      const txt = (await convertFile(bytes, 'docx', 'txt', {}, WINGDINGS2_DOCX_ID)).buffer.toString('utf8');
      expect(txt).toBe('do tick mark if Ok (\u2611) and (\u2BBD) if Not Ok');
      expect(txt).not.toMatch(PRIVATE_USE_RE);

      const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
      const parsedText = parseDocxXml(xml).paragraphs.map((p) => p.text).join('\n');
      expect(parsedText).toBe('do tick mark if Ok (\u2611) and (\u2BBD) if Not Ok');
      expect(parsedText).not.toMatch(PRIVATE_USE_RE);
    },
    TEST_TIMEOUT_MS
  );
});
