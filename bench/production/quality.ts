/**
 * Quality score of one output where the target family has a metric the quality benchmark already uses:
 *   ssim            raster picture to raster picture; ffmpeg's whole-image SSIM of the output against the source (bench/measure.ts)
 *   word-f1         a document, sheet or slide deck to PDF, text, CSV or HTML (and a PDF to text): word F1 of the output text against the
 *                   source text, read by readers that are not the converter (bench/text-metrics.ts, bench/office-words.ts, `pdftotext`)
 *   duration-ratio  audio or video to audio or video: shorter over longer duration as `ffprobe` reads them
 * A pair with none of these, or whose source a reader cannot open, has no score (null); a missing score is never a failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sourceText } from '../office-words';
import { runTool } from '../tools';
import { wordF1 } from '../text-metrics';
import { measureSsimPsnr, probeFile } from '../../tests/helpers/ffmpeg-measure';
import type { ProbeTools } from './validate';
import type { Quality } from './types';

const RASTER_SOURCES: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif']);
const RASTER_TARGETS: ReadonlySet<string> = new Set([...RASTER_SOURCES, 'avif']);
const TEXT_TARGETS: ReadonlySet<string> = new Set(['pdf', 'txt', 'csv', 'html', 'md']);
const DOCUMENT_CATEGORIES: ReadonlySet<string> = new Set(['document', 'spreadsheet', 'presentation', 'ebook']);
const MEDIA_CATEGORIES: ReadonlySet<string> = new Set(['audio', 'video']);
const PLAIN_TEXT: ReadonlySet<string> = new Set(['txt', 'csv', 'md']);

export interface QualityFacts {
  source: string;
  target: string;
  sourceCategory: string;
  targetCategory: string;
  sourceBytes: Buffer;
  outputBytes: Buffer;
  /** The output is a ZIP of pages: not scored. */
  archive: boolean;
}

const noReader = { server: (): never => { throw new Error('no reader of the 97-2003 formats'); } };

function textOf(format: string, file: string, tools: ProbeTools): Promise<string> {
  if (format === 'pdf') return Promise.resolve(runTool(tools.pdftotext, ['-q', file, '-']).stdout.toString('utf8'));
  if (PLAIN_TEXT.has(format)) return Promise.resolve(fs.readFileSync(file, 'utf8'));
  return sourceText(format, file, noReader);
}

async function scoreText(facts: QualityFacts, tools: ProbeTools, files: { source: string; output: string }): Promise<Quality | null> {
  if (tools.pdftotext === '' || !TEXT_TARGETS.has(facts.target)) return null;
  const sourceIsText = DOCUMENT_CATEGORIES.has(facts.sourceCategory) || facts.source === 'pdf' || facts.source === 'html' || facts.source === 'md';
  if (!sourceIsText) return null;
  const reference = await textOf(facts.source, files.source, tools);
  const hypothesis = await textOf(facts.target, files.output, tools);
  return { metric: 'word-f1', value: wordF1(reference, hypothesis) };
}

function scoreRaster(tools: ProbeTools, files: { source: string; output: string }): Quality | null {
  if (tools.ffmpeg === '' || tools.ffprobe === '') return null;
  const reference = probeFile(tools.ffprobe, files.source).streams[0];
  if (reference?.width === undefined || reference.height === undefined) return null;
  const { ssim } = measureSsimPsnr(tools.ffmpeg, files.output, files.source, { width: reference.width, height: reference.height });
  return { metric: 'ssim', value: ssim };
}

function scoreDuration(tools: ProbeTools, files: { source: string; output: string }): Quality | null {
  if (tools.ffprobe === '') return null;
  const seconds = (file: string): number => Number(probeFile(tools.ffprobe, file).format.duration ?? Number.NaN);
  const [before, after] = [seconds(files.source), seconds(files.output)];
  if (!(before > 0) || !(after > 0)) return null;
  return { metric: 'duration-ratio', value: Math.min(before, after) / Math.max(before, after) };
}

/** The score of an output, or null when the pair has no metric or a reader could not open one side. */
export async function scoreOutput(facts: QualityFacts, tools: ProbeTools, workDir: string): Promise<Quality | null> {
  if (facts.archive) return null;
  const files = { source: path.join(workDir, `quality-source.${facts.source}`), output: path.join(workDir, `quality-output.${facts.target}`) };
  fs.writeFileSync(files.source, facts.sourceBytes);
  fs.writeFileSync(files.output, facts.outputBytes);
  try {
    if (RASTER_SOURCES.has(facts.source) && RASTER_TARGETS.has(facts.target)) return scoreRaster(tools, files);
    if (MEDIA_CATEGORIES.has(facts.sourceCategory) && MEDIA_CATEGORIES.has(facts.targetCategory)) return scoreDuration(tools, files);
    return await scoreText(facts, tools, files);
  } catch {
    return null;
  }
}
