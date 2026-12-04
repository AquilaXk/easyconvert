import { CadExpansionLimitError, CorruptStreamError, DecompressionLimitError, UnprocessableCadInputError } from '../types';
import { DwfError, type DwfErrorKind } from './vendor/ezdwf/dwf-error';
import { detectFormat } from './vendor/ezdwf/dwf-format';
import { versionToString, type Diagnostic, type DwfFormat } from './vendor/ezdwf/dwf-model';
import { inspectPackage } from './vendor/ezdwf/dwf-package';
import { defaultParseOptions, type ParseOptions } from './vendor/ezdwf/dwf-options';
import { inspectDwfx } from './vendor/ezdwf/dwfx-parser';
import { normalizeDwfx, normalizePackage, normalizeStream, type NormalizedSheet } from './vendor/ezdwf/normalized';
import { decodeW2d } from './vendor/ezdwf/w2d-decoder';

/**
 * Reading a DWF file: a DWF 6 package, a DWF stream of release 0.17 to 0.55, a bare W2D stream or a DWFx package becomes its sheets, each in the
 * paper coordinates of its page (the reader is the translation of the ezdwf parser in `vendor/ezdwf`, entry 523 of docs/policy-decisions.md).
 */

/** What the reader returns: the kind of file, its release, its sheets in plot order and what the reader had to leave out. */
export interface DwfDocument {
  kind: DwfFormat['kind'];
  release: string | null;
  sheets: NormalizedSheet[];
  diagnostics: Diagnostic[];
}

/**
 * The limits one conversion allows a file. The reader's own limits (1 GB of file, 256 MB for an entry, a ratio of 1,000, 5 million records, 20 million
 * points) are far above what a job of this worker holds in memory, so the entry sizes and the point and visual counts come down to the share a
 * worker can draw.
 */
export const DWF_PARSE_OPTIONS: ParseOptions = {
  ...defaultParseOptions(),
  maxFileSize: 256 * 1024 * 1024,
  maxEntrySize: 128 * 1024 * 1024,
  maxTotalUncompressedSize: 512 * 1024 * 1024,
  maxW2dDecompressedSize: 128 * 1024 * 1024,
  maxW2dTotalPoints: 10_000_000,
  maxW2dEntities: 400_000,
  maxXpsVisuals: 1_000_000,
  maxXpsPathSegments: 10_000_000,
};

const SIZE_LIMITS: ReadonlySet<DwfErrorKind> = new Set<DwfErrorKind>([
  'FileSizeLimitExceeded',
  'EntrySizeLimitExceeded',
  'TotalUncompressedSizeLimitExceeded',
  'CompressionRatioLimitExceeded',
  'XmlSizeLimitExceeded',
  'W2dSourceSizeLimitExceeded',
  'W2dDecompressedSizeLimitExceeded',
]);

/** The typed refusal of a reader error: a size limit is 413, another limit 422, an unsupported feature 422 and a damaged file 400. */
export function refusalOfDwfError(error: DwfError): Error {
  const message = `The DWF file cannot be read: ${error.message}.`;
  if (SIZE_LIMITS.has(error.kind)) return new DecompressionLimitError(message);
  if (error.isLimitError()) return new CadExpansionLimitError(message);
  if (error.isUnsupportedError()) return new UnprocessableCadInputError(message);
  return new CorruptStreamError(message);
}

function plotOrderOf(sheet: NormalizedSheet): number {
  return sheet.plotOrder ?? Number.MAX_SAFE_INTEGER;
}

/** The sheets in plot order, the order of the manifest for sheets of the same order: the first one is the sheet a viewer opens. */
function inPlotOrder(sheets: NormalizedSheet[]): NormalizedSheet[] {
  return sheets
    .map((sheet, index) => ({ sheet, index }))
    .sort((a, b) => plotOrderOf(a.sheet) - plotOrderOf(b.sheet) || a.index - b.index)
    .map(({ sheet }) => sheet);
}

async function readSheets(data: Buffer, format: DwfFormat, name: string, maxSheets: number): Promise<{ sheets: NormalizedSheet[]; diagnostics: Diagnostic[] }> {
  switch (format.kind) {
    case 'dwf_package': {
      const pkg = await inspectPackage(data, DWF_PARSE_OPTIONS, maxSheets);
      return { sheets: normalizePackage(pkg).sheets, diagnostics: pkg.diagnostics };
    }
    case 'dwfx': {
      const pkg = await inspectDwfx(data, DWF_PARSE_OPTIONS);
      return { sheets: normalizeDwfx(pkg).sheets, diagnostics: pkg.diagnostics };
    }
    case 'legacy_dwf':
    case 'w2d_stream': {
      const stream = decodeW2d(data, name, DWF_PARSE_OPTIONS);
      return { sheets: normalizeStream(stream).sheets, diagnostics: stream.diagnostics };
    }
  }
}

/**
 * Reads a DWF or DWFx file. Fails with a typed refusal for a file that is damaged, over a limit, encrypted or without a 2D sheet. `maxSheets` limits the
 * sheets of a DWF 6 package that are decoded to the first ones in plot order; the others are returned with no entities, so the count of sheets is the file's.
 */
export async function readDwfDocument(data: Buffer, name = 'drawing.dwf', maxSheets = Number.POSITIVE_INFINITY): Promise<DwfDocument> {
  try {
    const format = await detectFormat(data, DWF_PARSE_OPTIONS);
    const { sheets, diagnostics } = await readSheets(data, format, name, maxSheets);
    if (sheets.length === 0) {
      throw new UnprocessableCadInputError('The DWF file holds no 2D sheet: it has no ePlot page (a package of 3D models only has nothing to draw).');
    }
    const version = format.kind === 'dwfx' ? null : versionToString(format.version);
    return { kind: format.kind, release: version, sheets: inPlotOrder(sheets), diagnostics };
  } catch (error) {
    if (error instanceof DwfError) throw refusalOfDwfError(error);
    throw error;
  }
}

/** Whether the bytes of a file named `.dwf` are a DWF family file at all (the signature check of the dispatcher, without reading the sheets). */
export function looksLikeDwf(data: Buffer): boolean {
  const head = data.subarray(0, 4).toString('latin1');
  return head === '(DWF' || head === '(W2D' || head.startsWith('PK');
}

