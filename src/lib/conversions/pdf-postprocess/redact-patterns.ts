/**
 * Pattern, PII/strict preset matching, and bounding-box extraction for PDF content redaction.
 * Every matcher is strictly bounded and deterministic (no user regex execution; fixed linear-time checks).
 */
import type { PdfRedactPreset } from '../../types';
import { displayedSizePoints, type PdfPageFrame, pxToPdfUserSpace } from '../pdf-page-geometry';
import { runPdfTextJob } from '../pdf-text-geometry';
import type { OcrLineBlock, OcrResult } from '../ocr-pdf-combiner';

export const MAX_REDACT_PATTERNS = 100;
export const MAX_REDACT_PATTERN_CHARS = 256;
export const MAX_LINE_SCAN_CHARS = 32_768;

export interface PdfRedactionRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** True when the rect comes from a literal pattern/preset search rather than an explicit region box. */
  fromPattern?: boolean;
}

export interface TextMatchSpan {
  start: number;
  end: number;
  kind: string;
}

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g;
const HTTP_SCHEME_PREFIX = /https?:\/\/\S*$/i;
const SSN_PATTERN = /(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)/g;
const KR_RRN_PATTERN = /(?<!\d)(\d{2})(\d{2})(\d{2})-[1-8]\d{6}(?!\d)/g;
const CREDIT_CARD_PATTERN = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;
const PHONE_PATTERN = /(?<![\d.])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{4}(?!\d)/g;
const IBAN_PATTERN = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}(?![A-Za-z0-9])/g;
const IPV4_PATTERN = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/g;
const URL_CANDIDATE_PATTERN = /https?:\/\/[^\s"'<>()[\]]{1,1024}/gi;
const CREDENTIAL_OR_QUERY_URL = /^https?:\/\/(?:[^/?#\s]+:[^/?#\s]+@|[^?\s]+\?[^\s]+$)/i;

function isValidLuhn(digits: string): boolean {
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleDigit) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function isValidRrnDate(yy: number, mm: number, dd: number, genderDigit: number): boolean {
  if (mm < 1 || mm > 12 || dd < 1) return false;
  let century = 1900;
  if (genderDigit === 3 || genderDigit === 4 || genderDigit === 7 || genderDigit === 8) century = 2000;
  else if (genderDigit === 9 || genderDigit === 0) century = 1800;
  const year = century + yy;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return dd <= daysInMonth[mm - 1];
}

function isValidIban(candidate: string): boolean {
  const compact = candidate.replace(/ /g, '');
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const value = code - 55;
      remainder = (remainder * 100 + value) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function collectRegexMatches(
  text: string,
  pattern: RegExp,
  kind: string,
  matches: TextMatchSpan[],
  accept?: (match: RegExpExecArray) => boolean
): void {
  pattern.lastIndex = 0;
  let found: RegExpExecArray | null;
  while ((found = pattern.exec(text)) !== null) {
    if (!accept || accept(found)) {
      matches.push({ start: found.index, end: found.index + found[0].length, kind });
    }
    if (found.index === pattern.lastIndex) pattern.lastIndex++;
  }
}

function collectLiteralMatches(
  text: string,
  patterns: readonly string[],
  caseSensitive: boolean,
  matches: TextMatchSpan[]
): void {
  const haystack = caseSensitive ? text : text.toLowerCase();
  for (const pat of patterns) {
    if (pat.length === 0) continue;
    const needle = caseSensitive ? pat : pat.toLowerCase();
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      matches.push({ start: at, end: at + pat.length, kind: 'pattern' });
      from = at + Math.max(1, needle.length);
    }
  }
}

function mergeOverlappingSpans(spans: TextMatchSpan[]): TextMatchSpan[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: TextMatchSpan[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur.start <= prev.end) {
      if (cur.end > prev.end) prev.end = cur.end;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/** Finds all literal `patterns` and preset (`pii`/`strict`) character spans inside `text`. */
export function findPatternMatchesInText(
  text: string,
  patterns: readonly string[],
  preset: PdfRedactPreset | undefined,
  caseSensitive: boolean
): TextMatchSpan[] {
  const capped = text.length > MAX_LINE_SCAN_CHARS ? text.slice(0, MAX_LINE_SCAN_CHARS) : text;
  const matches: TextMatchSpan[] = [];
  if (patterns.length > 0) {
    collectLiteralMatches(capped, patterns, caseSensitive, matches);
  }
  if (preset === 'pii' || preset === 'strict') {
    collectRegexMatches(capped, EMAIL_PATTERN, 'email', matches, (m) => {
      const linePrefix = capped.slice(Math.max(0, m.index - 256), m.index);
      const tokenStart = Math.max(linePrefix.lastIndexOf(' '), linePrefix.lastIndexOf('\t')) + 1;
      return !HTTP_SCHEME_PREFIX.test(linePrefix.slice(tokenStart));
    });
    collectRegexMatches(capped, SSN_PATTERN, 'ssn', matches);
    collectRegexMatches(capped, KR_RRN_PATTERN, 'kr-rrn', matches, (m) => {
      const yy = Number.parseInt(m[1], 10);
      const mm = Number.parseInt(m[2], 10);
      const dd = Number.parseInt(m[3], 10);
      const hyphenIdx = m[0].indexOf('-');
      const genderDigit = Number.parseInt(m[0][hyphenIdx + 1], 10);
      return isValidRrnDate(yy, mm, dd, genderDigit);
    });
    collectRegexMatches(capped, CREDIT_CARD_PATTERN, 'credit-card', matches, (m) => {
      const digits = m[0].replace(/[ -]/g, '');
      return digits.length >= 13 && digits.length <= 19 && isValidLuhn(digits);
    });
    collectRegexMatches(capped, IBAN_PATTERN, 'iban', matches, (m) => isValidIban(m[0]));
    collectRegexMatches(capped, PHONE_PATTERN, 'phone', matches, (m) => {
      const digits = m[0].replace(/\D/g, '');
      if (digits.length < 9 || digits.length > 15) return false;
      const before = capped.slice(Math.max(0, m.index - 2), m.index);
      const after = capped.slice(m.index + m[0].length, m.index + m[0].length + 2);
      // Do not match interior 3-group sub-slices of 4+-group tokens (cards, IBANs).
      if (/\d[\s.-]$/.test(before) || /^[\s.-]\d/.test(after)) return false;
      return !/^(?:19|20)\d{2}[-./](?:0[1-9]|1[0-2])[-./](?:0[1-9]|[12]\d|3[01])$/.test(m[0]);
    });
  }
  if (preset === 'strict') {
    collectRegexMatches(capped, IPV4_PATTERN, 'ipv4', matches);
    collectRegexMatches(capped, URL_CANDIDATE_PATTERN, 'url', matches, (m) => CREDENTIAL_OR_QUERY_URL.test(m[0]));
  }
  return mergeOverlappingSpans(matches);
}

interface WordSpan {
  start: number;
  end: number;
  word: OcrLineBlock['words'][number];
}

function buildLineWordSpans(block: OcrLineBlock): WordSpan[] {
  const spans: WordSpan[] = [];
  let cursor = 0;
  for (const word of block.words) {
    const start = cursor;
    const end = start + word.text.length;
    spans.push({ start, end, word });
    cursor = end + 1;
  }
  return spans;
}

function rectsFromLineMatches(
  block: OcrLineBlock,
  matches: readonly TextMatchSpan[],
  frame: PdfPageFrame,
  geo: OcrResult
): PdfRedactionRect[] {
  const spans = buildLineWordSpans(block);
  const rects: PdfRedactionRect[] = [];
  const fallbackSize = displayedSizePoints(frame);
  const pageMetric = {
    frame,
    dpi: 72,
    widthPx: geo.imageWidth ?? fallbackSize.width,
    heightPx: geo.imageHeight ?? fallbackSize.height,
  };

  for (const match of matches) {
    for (const span of spans) {
      if (span.end <= match.start || span.start >= match.end) continue;
      const len = span.word.text.length;
      if (len === 0) continue;
      const relStart = Math.max(0, match.start - span.start);
      const relEnd = Math.min(len, match.end - span.start);
      if (relEnd <= relStart) continue;

      const box = span.word.bbox;
      const subX = box.x + (box.width * relStart) / len;
      const subWidth = Math.max(1, (box.width * (relEnd - relStart)) / len);
      const userRect = pxToPdfUserSpace(
        { x: subX, y: box.y, width: subWidth, height: box.height },
        pageMetric
      );
      rects.push({
        x: userRect.x0,
        y: userRect.y0,
        width: userRect.x1 - userRect.x0,
        height: userRect.y1 - userRect.y0,
        fromPattern: true,
      });
    }
  }
  return rects;
}

export interface CollectPatternRectsInput {
  plainPdf: Buffer;
  patterns: readonly string[];
  preset: PdfRedactPreset | undefined;
  caseSensitive: boolean;
  pageFrames: readonly PdfPageFrame[];
  targetPages: readonly number[];
  signal?: AbortSignal;
}

/**
 * Extracts text geometry for `targetPages` of `plainPdf`, finds all pattern/preset matches,
 * and returns exact PDF user-space redaction rects mapped per 1-based page number.
 */
export async function collectPatternRedactionRects(input: CollectPatternRectsInput): Promise<Map<number, PdfRedactionRect[]>> {
  const { plainPdf, patterns, preset, caseSensitive, pageFrames, targetPages, signal } = input;
  const result = new Map<number, PdfRedactionRect[]>();
  if ((patterns.length === 0 && preset === undefined) || targetPages.length === 0) {
    return result;
  }

  const textJob = await runPdfTextJob(
    plainPdf,
    {
      geometry: targetPages,
      densityThreshold: 1,
    },
    signal
  );

  for (const pageNumber of targetPages) {
    const geo = textJob.geometry.get(pageNumber);
    const frame = pageFrames[pageNumber - 1];
    if (!geo || !frame || !geo.lineBlocks) continue;
    const pageRects: PdfRedactionRect[] = [];
    for (const block of geo.lineBlocks) {
      const matches = findPatternMatchesInText(block.text, patterns, preset, caseSensitive);
      if (matches.length === 0) continue;
      pageRects.push(...rectsFromLineMatches(block, matches, frame, geo));
    }
    if (pageRects.length > 0) result.set(pageNumber, pageRects);
  }
  return result;
}
