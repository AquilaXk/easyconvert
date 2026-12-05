import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import JSZip from 'jszip';
import { defaultParseOptions } from '../src/lib/conversions/vendor/ezdwf/dwf-options';
import { DwfError } from '../src/lib/conversions/vendor/ezdwf/dwf-error';
import { detectFormat } from '../src/lib/conversions/vendor/ezdwf/dwf-format';
import { inspectPackage } from '../src/lib/conversions/vendor/ezdwf/dwf-package';
import { adler32, EXPECTED_DICTIONARY_ADLER32, w2dZlibDictionary } from '../src/lib/conversions/vendor/ezdwf/w2d-compression';
import { decodeW2d } from '../src/lib/conversions/vendor/ezdwf/w2d-decoder';
import { normalizeStream } from '../src/lib/conversions/vendor/ezdwf/normalized';

/*
 * The translation of the ezdwf parser (src/lib/conversions/vendor/ezdwf/, MIT, see its PROVENANCE.md). The streams below are written by hand
 * from the W2D record layouts, so each expectation is the value the layout gives and not what the decoder answered.
 */
const options = defaultParseOptions();
const ascii = (text: string): Uint8Array => Buffer.from(text, 'latin1');
const concat = (...parts: Uint8Array[]): Uint8Array => Buffer.concat(parts);
const i32 = (value: number): Uint8Array => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
};

describe('W2D zlib dictionary', () => {
  it('has the length and Adler-32 the zlib streams of W2D name', () => {
    const dictionary = w2dZlibDictionary();
    expect(dictionary.length).toBe(11_476);
    expect(adler32(dictionary)).toBe(EXPECTED_DICTIONARY_ADLER32);
  });
});

describe('decodeW2d', () => {
  it('reads the ASCII records and the rendition state of the entities', () => {
    const stream = decodeW2d(
      ascii("(W2D V06.00)(Layer 4 'Walls')(Color 255 0 0 255)(LineWeight 7)(Line 0 0 100 50)(Polygon 3 0 0 10 0 10 10)(Circle 5 5 3)(Text 1 2 'Hi')"),
      'sheet.w2d',
      options
    );
    expect(stream.version).toBe('06.00');
    expect(stream.entities.map((entity) => entity.geometry.kind)).toEqual(['line', 'polygon', 'circle', 'text']);
    expect(stream.entities.at(0)!.geometry).toEqual({ kind: 'line', start: { x: 0, y: 0 }, end: { x: 100, y: 50 } });
    expect(stream.entities.at(1)!.geometry).toEqual({ kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] });
    expect(stream.entities.at(2)!.geometry).toEqual({ kind: 'circle', center: { x: 5, y: 5 }, radius: 3, startAngle: 0, endAngle: 65_536 });
    expect(stream.entities.at(3)!.geometry).toMatchObject({ kind: 'text', position: { x: 1, y: 2 }, text: 'Hi' });
    expect(stream.entities.at(0)!.rendition.color).toEqual([255, 0, 0, 255]);
    expect(stream.entities.at(0)!.rendition.line.weight).toBe(7);
    expect(stream.entities.at(0)!.rendition.layer).toEqual({ number: 4, name: 'Walls' });
    expect(stream.entities.at(0)!.rendition).toBe(stream.entities.at(1)!.rendition);
    expect(stream.logicalBounds).toEqual([0, 0, 100, 50]);
  });

  it('reads binary 32-bit relative lines from the current point', () => {
    const stream = decodeW2d(concat(ascii('(DWF V00.55)'), ascii('O'), i32(100), i32(200), ascii('l'), i32(5), i32(-5), i32(10), i32(10)), 'legacy.dwf', options);
    expect(stream.sourceFormat).toBe('legacy_dwf');
    expect(stream.entities.at(0)!.geometry).toEqual({ kind: 'line', start: { x: 105, y: 195 }, end: { x: 115, y: 205 } });
  });

  it('expands a zlib wrapper with the preset dictionary and maps the entity to the wrapper', () => {
    const inner = ascii('(Line 1 2 3 4)');
    const deflated = zlib.deflateSync(inner, { dictionary: Buffer.from(w2dZlibDictionary()) });
    const wrapper = concat(ascii('{'), i32(0).subarray(0, 4), Uint8Array.of(0x11, 0x00), deflated, ascii('}'));
    const header = ascii('(W2D V06.00)');
    const stream = decodeW2d(concat(header, wrapper), 'z.w2d', options);
    expect(stream.compressedBlocks).toBe(1);
    expect(stream.entities).toHaveLength(1);
    expect(stream.entities.at(0)!.geometry).toEqual({ kind: 'line', start: { x: 1, y: 2 }, end: { x: 3, y: 4 } });
    expect(stream.entities.at(0)!.source.compressionDepth).toBe(1);
    expect(stream.entities.at(0)!.source.offset).toBe(header.length);
  });

  it('keeps the entities before an unknown opcode and says so', () => {
    const stream = decodeW2d(concat(ascii('(W2D V06.00)(Line 0 0 1 1)'), Uint8Array.of(0x01)), 'cut.w2d', options);
    expect(stream.entities).toHaveLength(1);
    expect(stream.complete).toBe(false);
    expect(stream.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['W2D_STREAM_TRUNCATED']);
  });

  it('refuses a stream with no header, an unsupported version and a record past the limit', () => {
    expect(() => decodeW2d(ascii('(Line 0 0 1 1)'), 'x', options)).toThrow(DwfError);
    expect(() => decodeW2d(ascii('(W2D V07.00)'), 'x', options)).toThrow(/recognized but unsupported/);
    expect(() => decodeW2d(ascii('(W2D V06.00)(Line 0 0 1 1)(Line 0 0 1 1)'), 'x', { ...options, maxW2dRecords: 2 })).toThrow(/more than 2 records/);
    expect(() => decodeW2d(ascii('(W2D V06.00)(Polyline 2000 0 0)'), 'x', { ...options, maxW2dPointsPerEntity: 100 })).toThrow(/exceeding configured limit 100/);
  });

  it('refuses nesting past the limit of an extended record', () => {
    expect(() => decodeW2d(ascii(`(W2D V06.00)${'('.repeat(200)}${')'.repeat(200)}`), 'x', options)).toThrow(/nesting depth/);
  });
});

describe('normalizeStream', () => {
  it('moves a drawing that sits at the far end of the int32 range back to zero', () => {
    const drawing = normalizeStream(decodeW2d(ascii('(DWF V00.42)(Line 2147483000 10 2147483100 20)'), 'f.dwf', options));
    expect(drawing.sheets[0].contentShift).toEqual([-2147483000, 0]);
    expect(drawing.sheets[0].entities.at(0)?.geometry).toEqual({ kind: 'line', points: [{ x: 0, y: 10 }, { x: 100, y: 20 }] });
  });
});

describe('inspectPackage', () => {
  async function packageOf(files: Record<string, string>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    return Buffer.concat([Buffer.from('(DWF V06.00)'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })]);
  }
  const manifest = `<dwf:Manifest xmlns:dwf="DWF-Manifest:6.0" version="6.0"><dwf:Sections><dwf:Section type="com.autodesk.dwf.ePlot" name="s1" title="First"><dwf:Toc>
    <dwf:Resource role="descriptor" mime="text/xml" href="s1\\descriptor.xml"/><dwf:Resource role="2d streaming graphics" mime="application/x-w2d" href="s1\\main.w2d"/>
    </dwf:Toc></dwf:Section></dwf:Sections></dwf:Manifest>`;
  const descriptor = `<ePlot:Page xmlns:ePlot="DWF-ePlot:1.2" version="1.2" plotOrder="1" name="Sheet A"><ePlot:Paper show="true" units="mm" width="297" height="210" clip="0 0 297 210"/>
    <ePlot:Resources><ePlot:GraphicResource role="2d streaming graphics" mime="application/x-w2d" href="s1\\main.w2d" transform="1 0 0 0 0 1 0 0 0 0 1 0 5 6 0 1"/></ePlot:Resources></ePlot:Page>`;

  it('reads the manifest, the descriptor and the W2D stream with the page transform', async () => {
    const data = await packageOf({
      'manifest.xml': manifest,
      's1\\descriptor.xml': descriptor,
      's1\\main.w2d': '(W2D V06.00)(Line 0 0 10 10)',
    });
    expect((await detectFormat(data, options)).kind).toBe('dwf_package');
    const pkg = await inspectPackage(data, options);
    const section = pkg.manifest.sections[0];
    expect(section.page?.name).toBe('Sheet A');
    expect(section.page?.paper).toMatchObject({ units: 'mm', width: 297, height: 210 });
    expect(section.w2dStreams[0].entities).toHaveLength(1);
    expect(section.w2dStreams[0].transform?.[12]).toBe(5);
  });

  it('decodes only the first maxSheets sheets in plot order and leaves the others with their descriptor', async () => {
    const section = (name: string, order: number): string =>
      `<dwf:Section type="com.autodesk.dwf.ePlot" name="${name}"><dwf:Toc><dwf:Resource role="descriptor" mime="text/xml" href="${name}/descriptor.xml"/><dwf:Resource role="2d streaming graphics" mime="application/x-w2d" href="${name}/main.w2d"/></dwf:Toc></dwf:Section>`;
    const page = (name: string, order: number): string =>
      `<ePlot:Page xmlns:ePlot="DWF-ePlot:1.2" version="1.2" plotOrder="${order}" name="${name}"><ePlot:Resources><ePlot:GraphicResource role="2d streaming graphics" mime="application/x-w2d" href="${name}/main.w2d"/></ePlot:Resources></ePlot:Page>`;
    const data = await packageOf({
      'manifest.xml': `<dwf:Manifest xmlns:dwf="DWF-Manifest:6.0" version="6.0"><dwf:Sections>${section('late', 2)}${section('early', 1)}</dwf:Sections></dwf:Manifest>`,
      'late/descriptor.xml': page('late', 2),
      'late/main.w2d': '(W2D V06.00)(Line 0 0 1 1)(Line 0 0 2 2)',
      'early/descriptor.xml': page('early', 1),
      'early/main.w2d': '(W2D V06.00)(Line 0 0 3 3)',
    });
    const all = await inspectPackage(data, options);
    expect(all.manifest.sections.map((entry) => entry.w2dStreams[0].entities.length)).toEqual([2, 1]);
    const first = await inspectPackage(data, options, 1);
    expect(first.manifest.sections.map((entry) => [entry.name, entry.page?.name, entry.w2dStreams.map((stream) => stream.entities.length)])).toEqual([
      ['late', 'late', []],
      ['early', 'early', [1]],
    ]);
  });

  it('refuses a missing resource, a doctype and a name that leaves the package', async () => {
    await expect(inspectPackage(await packageOf({ 'manifest.xml': manifest, 's1\\descriptor.xml': descriptor }), options)).rejects.toThrow(/is not present in the package/);
    await expect(inspectPackage(await packageOf({ 'manifest.xml': `<!DOCTYPE x [<!ENTITY a "b">]>${manifest}` }), options)).rejects.toThrow(/DOCTYPE/);
    const escaping = manifest.replace('s1\\descriptor.xml', '..\\descriptor.xml');
    await expect(inspectPackage(await packageOf({ 'manifest.xml': escaping }), options)).rejects.toThrow(/parent traversal/);
  });

  it('refuses a package whose entries expand past the limits', async () => {
    const data = await packageOf({ 'manifest.xml': manifest, 's1\\descriptor.xml': descriptor, 's1\\main.w2d': '(W2D V06.00)' + '(Line 0 0 1 1)'.repeat(2000) });
    await expect(inspectPackage(data, { ...options, maxEntrySize: 100 })).rejects.toThrow(/exceeding configured limit 100/);
    await expect(inspectPackage(data, { ...options, maxCompressionRatio: 2 })).rejects.toThrow(/compression ratio/);
  });
});
