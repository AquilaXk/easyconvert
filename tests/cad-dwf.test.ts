import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertFile } from '../src/lib/conversions';
import { readDwfDocument } from '../src/lib/conversions/cad-dwf-reader';
import { sheetToDxf } from '../src/lib/conversions/cad-dwf-dxf';
import { sheetToSvg } from '../src/lib/conversions/cad-dwf-svg';
import { geometryTypeName } from '../src/lib/conversions/vendor/ezdwf/normalized';
import { getFormatByExtension } from '../src/lib/registry';
import { CadExpansionLimitError, CorruptStreamError, DecompressionLimitError, UnprocessableCadInputError } from '../src/lib/types';
import { requireRealworldSample } from './helpers/realworld-sample';
import { getOracleToolPath } from './helpers/differential-oracle';
import { skipUnless } from './helpers/strict-skip';

/**
 * Entry 523: the DWF reader. Each real file is pinned by URL and SHA-256 in bench/realworld/manifest.json (the DWF files) and
 * bench/dwf/manifest.json (the DWFx files), and the table tests/fixtures/dwf/ezdwf-counts.json holds what the Python package ezdwf reports of it
 * (entities by type, the sheet names, the first texts); the reader here is a translation of the same parser, so the table checks the translation
 * sheet by sheet. The pictures are checked by the text and the geometry they hold, read by tools that are not the writers.
 */

interface CountsFile {
  files: Record<string, Array<{ name: string; by_type: Record<string, number>; entity_count: number; text_count: number; texts: string[] }>>;
}
const COUNTS = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'dwf', 'ezdwf-counts.json'), 'utf-8')) as CountsFile;
const TIMEOUT_MS = 120_000;

// The ids, one string each, so that `npm run prefetch:test-samples` fetches them before the run.
const SAMPLE_IDS = [
  'tika-testdwf2010.dwf',
  'aspose-cad-site.dwf',
  'aspose-cad-for-layers-test.dwf',
  'aspose-cad-tyrannosaurus.dwfx',
  'ezdwf-fuzz-visual-image-font.dwfx',
  'benign-documents-649352.dwf',
  'benign-documents-807045.dwf',
  'benign-documents-711765.dwf',
  'benign-documents-756096.dwf',
  'benign-documents-1122797-rcp1.dwf',
  'benign-documents-a300.dwf',
  'benign-documents-02085sa-100a.dwf',
  'benign-documents-048-134.dwf',
  'benign-documents-2003-002-08-000.dwf',
  'benign-documents-1005174394358.dwf',
  'benign-documents-043304.dwf',
];

describe('every sample of the corpus has a row in the table', () => {
  it('names the same files', () => {
    expect(Object.keys(COUNTS.files).sort()).toEqual([...SAMPLE_IDS].sort());
  });
});

describe('the reader against the table of ezdwf', () => {
  for (const id of SAMPLE_IDS) {
    it(`${id}: sheets, entities by type and texts`, async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, id);
    const document = await readDwfDocument(bytes, id);
    const expected = COUNTS.files[id];
    expect(document.sheets.map((sheet) => sheet.name).sort()).toEqual(expected.map((sheet) => sheet.name).sort());
    for (const reference of expected) {
      const sheet = document.sheets.find((candidate) => candidate.name === reference.name);
      if (sheet === undefined) throw new Error(`no sheet ${reference.name}`);
      const byType: Record<string, number> = {};
      for (const entity of sheet.entities) byType[geometryTypeName(entity.geometry)] = (byType[geometryTypeName(entity.geometry)] ?? 0) + 1;
      expect(byType, `${id} / ${reference.name}`).toEqual(reference.by_type);
      expect(sheet.entities.length).toBe(reference.entity_count);
      const texts = sheet.entities.flatMap((entity) => (entity.geometry.kind === 'text' ? [entity.geometry.text] : []));
      expect(texts.length).toBe(reference.text_count);
      expect(texts.filter((text) => text !== '').slice(0, reference.texts.length)).toEqual(reference.texts);
    }
    expect(document.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    }, TIMEOUT_MS);
  }

  it('puts the sheets of a package in plot order and keeps the model sheet first', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'aspose-cad-for-layers-test.dwf');
    const document = await readDwfDocument(bytes, 'layers.dwf');
    expect(document.sheets.map((sheet) => sheet.name)).toEqual(['Drawing1-Model', 'Drawing1-Layout1', 'Drawing1-Layout2']);
    expect(document.sheets.map((sheet) => sheet.paperBounds?.slice(2).map((value) => Math.round(value)))).toEqual([[210, 297], [297, 210], [297, 210]]);
  });

  it('reads the release of each kind of file', async (ctx) => {
    const releases = new Map<string, string | null>();
    for (const id of ['benign-documents-02085sa-100a.dwf', 'benign-documents-048-134.dwf', 'benign-documents-1005174394358.dwf', 'aspose-cad-site.dwf', 'aspose-cad-tyrannosaurus.dwfx']) {
      const document = await readDwfDocument((await requireRealworldSample(ctx, id)).bytes, id);
      releases.set(id, `${document.kind} ${document.release}`);
    }
    expect([...releases.values()]).toEqual(['legacy_dwf 00.34', 'legacy_dwf 00.42', 'legacy_dwf 00.50', 'dwf_package 06.00', 'dwfx null']);
  });
});

describe('the pictures of a real drawing', () => {
  const hasPdftotext = getOracleToolPath('pdftoppm') !== null;

  it('SVG: the text and the colours of the file, and the size of its paper', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'aspose-cad-site.dwf');
    const result = await convertFile(bytes, 'dwf', 'svg', {}, 'site.dwf');
    const svg = result.buffer.toString('utf-8');
    expect(result.mimeType).toBe('image/svg+xml');
    expect(svg).toContain('>LEGEND</text>');
    expect(svg).toContain('>Site Level Benchmark</text>');
    expect(svg).toContain('stroke="#808080"');
    const document = await readDwfDocument(bytes, 'site.dwf');
    const drawn = await sheetToSvg(document.sheets[0], 'site');
    // 420 x 297 mm is 1190.55 x 841.89 points; a sheet over 960 points on a side is declared at 960 so that a raster of it stays under the pixel limits.
    expect(Math.round(drawn.width)).toBe(960);
    expect(Math.round(drawn.height)).toBe(679);
  }, TIMEOUT_MS);

  it('PDF: vector pages with the text of the drawing, one page for the first sheet', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'aspose-cad-site.dwf');
    const result = await convertFile(bytes, 'dwf', 'pdf', {}, 'site.dwf');
    expect(result.buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const pdf = await PDFDocument.load(result.buffer);
    expect(pdf.getPageCount()).toBe(1);
    const [width, height] = [pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()];
    expect(width).toBeCloseTo(420 * (72 / 25.4), 0);
    expect(height).toBeCloseTo(297 * (72 / 25.4), 0);
    if (hasPdftotext) {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'dwf-pdf-'));
      try {
        writeFileSync(path.join(dir, 'a.pdf'), result.buffer);
        const text = execFileSync(getOracleToolPath('pdftoppm') as string, ['-v'], { stdio: ['ignore', 'pipe', 'pipe'] });
        void text;
        const pdftotext = path.join(path.dirname(getOracleToolPath('pdftoppm') as string), 'pdftotext');
        const extracted = execFileSync(pdftotext, [path.join(dir, 'a.pdf'), '-'], { encoding: 'utf-8' });
        expect(extracted).toContain('LEGEND');
        expect(extracted).toContain('Site Level Benchmark');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, TIMEOUT_MS);

  const RASTERS: Array<[string, string, string]> = [
    ['png', 'image/png', 'png'],
    ['jpg', 'image/jpeg', 'jpeg'],
    ['gif', 'image/gif', 'gif'],
    ['tiff', 'image/tiff', 'tiff'],
  ];
  for (const [target, mime, format] of RASTERS) {
    it(`${target}: a picture of the paper that is not blank`, async (ctx) => {
      const { bytes } = await requireRealworldSample(ctx, 'benign-documents-2003-002-08-000.dwf');
      const result = await convertFile(bytes, 'dwf', target, {}, 'part.dwf');
      expect(result.mimeType).toBe(mime);
      const meta = await sharp(result.buffer).metadata();
      expect(meta.format).toBe(format);
      // A3 landscape at 300 dpi would be 4961 x 3508; the sheet is declared 960 user units wide, which renders at 4000 pixels.
      expect(meta.width ?? 0).toBeGreaterThan(3000);
      const { channels } = await sharp(result.buffer).resize(200).greyscale().stats();
      expect(channels[0].mean).toBeLessThan(250);
      expect(channels[0].mean).toBeGreaterThan(100);
    }, TIMEOUT_MS);
  }

  it('BMP: a 32-bit picture of the same size (the image library reads no BMP, so the header is read here)', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-2003-002-08-000.dwf');
    const result = await convertFile(bytes, 'dwf', 'bmp', {}, 'part.dwf');
    expect(result.mimeType).toBe('image/bmp');
    const bmp = result.buffer;
    expect(bmp.subarray(0, 2).toString('latin1')).toBe('BM');
    expect(bmp.readUInt32LE(2)).toBe(bmp.length);
    const [width, height] = [bmp.readInt32LE(18), Math.abs(bmp.readInt32LE(22))];
    expect(width).toBeGreaterThan(3000);
    expect(width / height).toBeCloseTo(960 / 690, 1);
  }, TIMEOUT_MS);

  it('EPS: a PostScript picture', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-048-134.dwf');
    const result = await convertFile(bytes, 'dwf', 'eps', {}, 'part.dwf');
    expect(result.buffer.subarray(0, 11).toString('latin1')).toBe('%!PS-Adobe-');
  }, TIMEOUT_MS);

  it('the width option of a raster resizes the picture, as it does for every drawing', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-048-134.dwf');
    const result = await convertFile(bytes, 'dwf', 'png', { width: 500 }, 'part.dwf');
    expect((await sharp(result.buffer).metadata()).width).toBe(500);
  }, TIMEOUT_MS);

  it('DXF: the entities of the sheet, with the text and the layers of the file', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-2003-002-08-000.dwf');
    const document = await readDwfDocument(bytes, 'part.dwf');
    const result = await convertFile(bytes, 'dwf', 'dxf', {}, 'part.dwf');
    const dxf = result.buffer.toString('latin1');
    const types = new Map<string, number>();
    const lines = dxf.split('\n');
    let inEntities = false;
    for (let index = 0; index + 1 < lines.length; index += 2) {
      const code = lines[index].trim();
      const value = lines[index + 1].trim();
      if (code === '0' && value === 'SECTION') continue;
      if (code === '2' && value === 'ENTITIES') inEntities = true;
      else if (code === '0' && value === 'ENDSEC') inEntities = false;
      else if (inEntities && code === '0') types.set(value, (types.get(value) ?? 0) + 1);
    }
    const sheet = document.sheets[0];
    const count = (kind: string): number => sheet.entities.filter((entity) => entity.geometry.kind === kind).length;
    expect(types.get('LINE')).toBe(count('line'));
    expect(types.get('TEXT')).toBe(sheet.entities.filter((entity) => entity.geometry.kind === 'text' && entity.geometry.text !== '').length);
    expect(types.get('LWPOLYLINE')).toBeGreaterThanOrEqual(count('polyline'));
    expect(sheetToDxf(sheet).equals(result.buffer)).toBe(true);
  }, TIMEOUT_MS);
});

describe('layouts', () => {
  it('converts the first sheet unless allLayouts is set, and every sheet when it is', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'aspose-cad-for-layers-test.dwf');
    const first = await convertFile(bytes, 'dwf', 'pdf', {}, 'layers.dwf');
    expect((await PDFDocument.load(first.buffer)).getPageCount()).toBe(1);
    const all = await convertFile(bytes, 'dwf', 'pdf', { allLayouts: true }, 'layers.dwf');
    const pdf = await PDFDocument.load(all.buffer);
    expect(pdf.getPageCount()).toBe(3);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(210 * (72 / 25.4), 0);
    expect(pdf.getPage(1).getWidth()).toBeCloseTo(297 * (72 / 25.4), 0);
    expect(pdf.getPage(1).getHeight()).toBeCloseTo(210 * (72 / 25.4), 0);
  }, TIMEOUT_MS);

  for (const target of ['png', 'svg', 'dxf', 'eps']) it(`${target}: one file for the first sheet, a ZIP of one file for each sheet with allLayouts`, async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'aspose-cad-for-layers-test.dwf');
    const single = await convertFile(bytes, 'dwf', target, {}, 'layers.dwf');
    expect(single.filename).toBe(`layers.${target}`);
    const all = await convertFile(bytes, 'dwf', target, { allLayouts: true }, 'layers.dwf');
    expect(all.mimeType).toBe('application/zip');
    expect(all.filename).toBe('layers.zip');
    const zip = await JSZip.loadAsync(all.buffer);
    expect(Object.keys(zip.files).sort()).toEqual([`layers-1-Drawing1-Model.${target}`, `layers-2-Drawing1-Layout1.${target}`, `layers-3-Drawing1-Layout2.${target}`]);
    expect((await zip.file(`layers-1-Drawing1-Model.${target}`)?.async('nodebuffer'))?.length).toBe(single.buffer.length);
  }, TIMEOUT_MS);

  it('a file of one sheet gives the same file with and without allLayouts', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-048-134.dwf');
    const [plain, all] = [await convertFile(bytes, 'dwf', 'svg', {}, 'a.dwf'), await convertFile(bytes, 'dwf', 'svg', { allLayouts: true }, 'a.dwf')];
    expect(all.buffer.equals(plain.buffer)).toBe(true);
    expect(all.filename).toBe('a.svg');
  });
});

describe('the DWG writer (entry 471 and 522) takes the DXF of the sheet', () => {
  const writerMissing = skipUnless('dxf2dwg and dwg2dxf', getOracleToolPath('dwg2dxf') !== null && getOracleToolPath('dxf2dwg' as never) !== null);
  it.skipIf(writerMissing)('writes AutoCAD 2000 by default and the release autocadVersion names', async (ctx) => {
    process.env.DWG2DXF_PATH ??= getOracleToolPath('dwg2dxf') as string;
    process.env.DXF2DWG_PATH ??= getOracleToolPath('dxf2dwg' as never) as string;
    const { bytes } = await requireRealworldSample(ctx, 'benign-documents-048-134.dwf');
    expect((await convertFile(bytes, 'dwf', 'dwg', {}, 'a.dwf')).buffer.subarray(0, 6).toString('latin1')).toBe('AC1015');
    expect((await convertFile(bytes, 'dwf', 'dwg', { autocadVersion: '2007' }, 'a.dwf')).buffer.subarray(0, 6).toString('latin1')).toBe('AC1021');
    await expect(convertFile(bytes, 'dwf', 'dwg', { autocadVersion: '12' }, 'a.dwf')).rejects.toBeInstanceOf(UnprocessableCadInputError);
  }, TIMEOUT_MS);
});

describe('the registry', () => {
  it('offers the twelve targets of the reference for a DWF file', () => {
    const dwf = getFormatByExtension('dwf');
    expect(dwf?.available).toBe(true);
    expect([...(dwf?.targetFormats ?? [])].sort()).toEqual(['bmp', 'cgm', 'dwg', 'dxf', 'eps', 'gif', 'jpg', 'pdf', 'png', 'svg', 'tiff', 'wmf']);
    expect(getFormatByExtension('dwfx')).toBeUndefined();
  });
});

describe('files that are not drawings, are damaged or are hostile', () => {
  const refusals = [CorruptStreamError, DecompressionLimitError, CadExpansionLimitError, UnprocessableCadInputError];
  async function outcome(bytes: Buffer): Promise<'converted' | 'refused'> {
    try {
      await readDwfDocument(bytes, 'x.dwf');
      return 'converted';
    } catch (error) {
      expect(refusals.some((type) => error instanceof type), `${(error as Error).name}: ${(error as Error).message}`).toBe(true);
      return 'refused';
    }
  }

  it('refuses a DXF, a page of HTML and an empty file named .dwf with a typed error', async () => {
    expect(await outcome(Buffer.from('  0\r\nSECTION\r\n  2\r\nHEADER\r\n  0\r\nENDSEC\r\n  0\r\nEOF\r\n'))).toBe('refused');
    expect(await outcome(Buffer.from('<!DOCTYPE html><html><head><title>Not Found</title></head></html>'))).toBe('refused');
    expect(await outcome(Buffer.alloc(0))).toBe('refused');
    expect(await outcome(Buffer.from('(DWF V06.00)'))).toBe('refused');
  });

  it('refuses a package with no 2D sheet (3D models only) and says why', async () => {
    const zip = new JSZip();
    zip.file('manifest.xml', '<dwf:Manifest xmlns:dwf="DWF-Manifest:6.0" version="6.0"><dwf:Sections><dwf:Section type="com.autodesk.dwf.eModel" name="m"><dwf:Toc><dwf:Resource role="graphics" mime="model/vnd.dwf" href="m.w3d"/></dwf:Toc></dwf:Section></dwf:Sections></dwf:Manifest>');
    zip.file('m.w3d', 'x');
    const data = Buffer.concat([Buffer.from('(DWF V06.00)'), await zip.generateAsync({ type: 'nodebuffer' })]);
    await expect(readDwfDocument(data, 'models.dwf')).rejects.toThrow(/no 2D sheet/);
  });

  it('refuses a package whose entries expand a thousand times over what they hold', async () => {
    const zip = new JSZip();
    zip.file('manifest.xml', '<dwf:Manifest xmlns:dwf="DWF-Manifest:6.0"/>');
    zip.file('big.bin', Buffer.alloc(40 * 1024 * 1024));
    const data = Buffer.concat([Buffer.from('(DWF V06.00)'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } })]);
    const failure = await readDwfDocument(data, 'bomb.dwf').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DecompressionLimitError);
    expect((failure as DecompressionLimitError).status).toBe(413);
    expect((failure as Error).message).toBe('The DWF file cannot be read: ZIP entry "big.bin" has compression ratio 1028, exceeding configured limit 1000.');
  });

  it('refuses a stream that declares more points than the limit, without drawing them', async () => {
    const stream = Buffer.from(`(DWF V00.55)(Polyline 5000000 ${'0 0 '.repeat(20)})`);
    const failure = await readDwfDocument(stream, 'points.dwf').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CadExpansionLimitError);
    expect((failure as CadExpansionLimitError).status).toBe(422);
    expect((failure as Error).message).toBe('The DWF file cannot be read: W2D drawable in "points.dwf" at byte offset 12 declares 5000000 points, exceeding configured limit 1000000.');
  });

  it('refuses nested records past the depth limit', async () => {
    const stream = Buffer.from(`(DWF V00.55)${'('.repeat(500)}${')'.repeat(500)}`);
    const failure = await readDwfDocument(stream, 'deep.dwf').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CadExpansionLimitError);
    expect((failure as Error).message).toBe('The DWF file cannot be read: W2D extended ASCII record in "deep.dwf" at byte offset 12 exceeds configured nesting depth 128.');
  });

  for (const id of ['benign-documents-048-134.dwf', 'aspose-cad-for-layers-test.dwf', 'aspose-cad-tyrannosaurus.dwfx']) it(`${id} cut at 40 places either converts what it holds or is refused with a typed error`, async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, id);
    const seen = new Set<string>();
    for (let step = 0; step < 40; step += 1) {
      const length = Math.floor((bytes.length * step) / 40);
      seen.add(await outcome(bytes.subarray(0, length)));
    }
    expect(seen.has('refused')).toBe(true);
  }, TIMEOUT_MS);

  for (const id of ['benign-documents-048-134.dwf', 'aspose-cad-for-layers-test.dwf', 'ezdwf-fuzz-visual-image-font.dwfx']) it(`${id} with 60 rounds of bytes changed at random places never ends in an untyped error`, async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, id);
    let seed = 12345;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let round = 0; round < 60; round += 1) {
      const copy = Buffer.from(bytes);
      for (let flips = 0; flips < 3; flips += 1) copy[next() % copy.length] = next() & 0xff;
      await outcome(copy);
    }
  }, TIMEOUT_MS);
});
