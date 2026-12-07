import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { recognizePage, shutdownOcrWorkerPool } from '../src/lib/conversions/ocr';
import { locateLanguageData } from '../src/lib/conversions/ocr-language-data';
import { onnxOcrUnavailableReason } from '../src/lib/conversions/ocr-onnx-helper';
import { hasUncoveredRuledTableInk } from '../src/lib/conversions/ocr-ruled-table';
import { wordRecall } from './helpers/ocr-cer';
import { isStrictMode, skipUnless, skipWithoutTools } from './helpers/strict-skip';

/**
 * Real bordered-table corpus with human-corrected cell transcriptions from the ICDAR 2013 Table Competition
 * (bsmock/ICDAR-2013-Table-Competition-Corrected, CDLA-Permissive-2.0). Policy decision 394 previously measured
 * the dropped-cell ruled-table trigger only on 16 synthetic tables and 3 un-transcribed scans; this suite pins
 * 12 real US Government and EU bordered-table pages by archive and entry SHA-256 and evaluates both the
 * ruled-table detector (ocr-ruled-table.ts) and the product OCR pipeline against the human XML transcriptions.
 */

interface RealTableArtifact {
  entry: string;
  bytes: number;
  sha256: string;
}

interface RealTablePage {
  id: string;
  subset: 'us-gov' | 'eu';
  page: number;
  cellCount: number;
  expectRuledTrigger: boolean;
  pdf: RealTableArtifact;
  groundTruthXml: RealTableArtifact;
}

interface RealTablesManifest {
  schemaVersion: number;
  source: {
    id: string;
    title: string;
    url: string;
    terms: string;
    licence: string;
    revision: string;
    bytes: number;
    sha256: string;
  };
  pages: RealTablePage[];
}

const MANIFEST_PATH = path.join(__dirname, 'fixtures', 'ocr-tables', 'real-manifest.json');
const CACHE_DIR = path.join(os.homedir(), '.cache', 'easyconvert-ocr-real-tables');
const TIMEOUT_MS = 180_000;

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RealTablesManifest;
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const toolsMissing = skipWithoutTools('pdftoppm', 'tar');
const engMissing = skipUnless('eng.traineddata (Tesseract English data)', locateLanguageData('eng') !== null);
const onnxAvailable = onnxOcrUnavailableReason(undefined, 'eng') === null;

let extractedRoot: string | null = null;

async function ensureCorpusExtracted(): Promise<string | null> {
  if (extractedRoot && fs.existsSync(extractedRoot)) return extractedRoot;
  const archivePath = path.join(CACHE_DIR, `${manifest.source.sha256}.tar.gz`);
  if (!fs.existsSync(archivePath) || fs.statSync(archivePath).size !== manifest.source.bytes || sha256(fs.readFileSync(archivePath)) !== manifest.source.sha256) {
    try {
      const response = await fetch(manifest.source.url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${manifest.source.url}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const digest = sha256(bytes);
      if (bytes.length !== manifest.source.bytes || digest !== manifest.source.sha256) {
        throw new Error(`archive digest mismatch: got ${bytes.length} bytes / ${digest}`);
      }
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(archivePath, bytes);
    } catch (error) {
      if (isStrictMode()) throw error;
      return null;
    }
  }
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-icdar13-'));
  const entriesToExtract = Array.from(new Set(manifest.pages.flatMap((p) => [p.pdf.entry, p.groundTruthXml.entry])));
  execFileSync('tar', ['-xzf', archivePath, '-C', dest, ...entriesToExtract], { stdio: 'pipe' });
  extractedRoot = dest;
  return dest;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPageGroundTruth(xml: string, page: number): string[] {
  const regionRe = new RegExp(`<region[^>]*page=['"]${page}['"][\\s\\S]*?<\\/region>`, 'g');
  const cells: string[] = [];
  for (const region of xml.matchAll(regionRe)) {
    for (const cell of region[0].matchAll(/<content>([\s\S]*?)<\/content>/g)) {
      const cleaned = decodeXmlEntities(cell[1]);
      if (cleaned) cells.push(cleaned);
    }
  }
  return cells;
}

function renderPageGray(pdfPath: string, page: number, dir: string, id: string): { png: Buffer; pgm: Buffer } {
  const stem = path.join(dir, id);
  execFileSync('pdftoppm', ['-r', '200', '-gray', '-png', '-singlefile', '-f', String(page), '-l', String(page), pdfPath, stem], { stdio: 'pipe' });
  execFileSync('pdftoppm', ['-r', '200', '-gray', '-singlefile', '-f', String(page), '-l', String(page), pdfPath, stem], { stdio: 'pipe' });
  return { png: fs.readFileSync(`${stem}.png`), pgm: fs.readFileSync(`${stem}.pgm`) };
}

afterAll(async () => {
  await shutdownOcrWorkerPool();
  if (extractedRoot && fs.existsSync(extractedRoot)) {
    fs.rmSync(extractedRoot, { recursive: true, force: true });
    extractedRoot = null;
  }
});

describe('real bordered-table corpus manifest (ICDAR 2013 Corrected)', () => {
  it('pins the CDLA-Permissive-2.0 archive and 12 real US and EU bordered-table pages by SHA-256', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.source.licence).toBe('CDLA-Permissive-2.0');
    expect(manifest.source.url).toMatch(/^https:\/\//);
    expect(manifest.source.terms).toMatch(/^https:\/\//);
    expect(manifest.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.source.bytes).toBeGreaterThan(0);
    expect(manifest.pages).toHaveLength(12);
    expect(manifest.pages.filter((p) => p.subset === 'us-gov').length).toBeGreaterThanOrEqual(8);
    expect(manifest.pages.filter((p) => p.subset === 'eu').length).toBeGreaterThanOrEqual(4);
    for (const page of manifest.pages) {
      expect(page.cellCount, page.id).toBeGreaterThanOrEqual(14);
      expect(page.pdf.sha256, `${page.id} pdf`).toMatch(/^[0-9a-f]{64}$/);
      expect(page.groundTruthXml.sha256, `${page.id} xml`).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe.skipIf(toolsMissing || engMissing)('real bordered-table OCR evaluation', () => {
  it(
    'detects every real bordered table where Tesseract drops cells while scoring high confidence',
    async (ctx) => {
      const root = await ensureCorpusExtracted();
      // skip-ok: ensureCorpusExtracted returns null only outside ORACLE_STRICT_MODE when offline; strict mode throws.
      if (!root) return ctx.skip();

      const renderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-icdar13-render-'));
      let severeDropPages = 0;
      let severeDropCaught = 0;
      let tessRecallSum = 0;
      let productRecallSum = 0;

      try {
        for (const page of manifest.pages) {
          const pdfPath = path.join(root, page.pdf.entry);
          const xmlPath = path.join(root, page.groundTruthXml.entry);
          const pdfBytes = fs.readFileSync(pdfPath);
          const xmlBytes = fs.readFileSync(xmlPath);
          expect(pdfBytes.length, `${page.id} pdf size`).toBe(page.pdf.bytes);
          expect(sha256(pdfBytes), `${page.id} pdf sha256`).toBe(page.pdf.sha256);
          expect(xmlBytes.length, `${page.id} xml size`).toBe(page.groundTruthXml.bytes);
          expect(sha256(xmlBytes), `${page.id} xml sha256`).toBe(page.groundTruthXml.sha256);

          const cells = extractPageGroundTruth(xmlBytes.toString('utf8'), page.page);
          expect(cells.length, `${page.id} cell count`).toBe(page.cellCount);
          const truth = cells.join('\n');

          const { png, pgm } = renderPageGray(pdfPath, page.page, renderDir, page.id);
          // Every page in the manifest must contain a real ruled table grid when no words cover it.
          expect(hasUncoveredRuledTableInk(pgm, []), `${page.id} has ruled table grid`).toBe(true);

          const tess = await recognizePage(png, 'eng', { detectOrientation: false, enginePath: 'wasm' });
          const recall = wordRecall(truth, tess.result.text);
          const triggered = hasUncoveredRuledTableInk(pgm, tess.result.lineBlocks ?? []);
          tessRecallSum += recall;

          if (recall < 0.75) {
            severeDropPages++;
            if (triggered) severeDropCaught++;
          }
          if (page.expectRuledTrigger) {
            expect(triggered, `${page.id}: expected ruled-table detector trigger (tessRecall=${(recall * 100).toFixed(1)}%)`).toBe(true);
          }

          if (onnxAvailable) {
            const prod = await recognizePage(png, 'eng', { detectOrientation: false });
            productRecallSum += wordRecall(truth, prod.result.text);
          }
        }
      } finally {
        fs.rmSync(renderDir, { recursive: true, force: true });
      }

      // At least 5 real tables suffer >=25% word loss under Tesseract alone, and the detector catches 100% of them.
      expect(severeDropPages).toBeGreaterThanOrEqual(5);
      expect(severeDropCaught).toBe(severeDropPages);
      if (onnxAvailable) {
        expect(productRecallSum / manifest.pages.length).toBeGreaterThan(tessRecallSum / manifest.pages.length + 0.1);
      }
    },
    TIMEOUT_MS
  );
});
