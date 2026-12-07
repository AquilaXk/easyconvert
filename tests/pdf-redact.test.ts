import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { protectPdf, redactPdf, validatePdfRedactOptions } from '../src/lib/conversions/pdf-postprocess';
import { PdfPostprocessError, UnsupportedOptionError } from '../src/lib/types';

function extractTextWithPdftotext(workDir: string, name: string, pdf: Buffer): string {
  const filePath = path.join(workDir, name);
  fs.writeFileSync(filePath, pdf);
  return execFileSync('pdftotext', [filePath, '-'], { encoding: 'utf8' });
}

function decompressPdfWithQpdf(workDir: string, name: string, pdf: Buffer): string {
  const inPath = path.join(workDir, name);
  const outPath = path.join(workDir, `qdf-${name}`);
  fs.writeFileSync(inPath, pdf);
  execFileSync('qpdf', ['--qdf', '--object-streams=disable', inPath, outPath], { stdio: 'pipe' });
  return fs.readFileSync(outPath, 'latin1');
}

function verifyQpdfCheck(workDir: string, name: string, pdf: Buffer): void {
  const filePath = path.join(workDir, name);
  fs.writeFileSync(filePath, pdf);
  execFileSync('qpdf', ['--check', filePath], { stdio: 'pipe' });
}

function readPdfInfo(workDir: string, name: string, pdf: Buffer): string {
  const filePath = path.join(workDir, name);
  fs.writeFileSync(filePath, pdf);
  return execFileSync('pdfinfo', [filePath], { encoding: 'utf8' });
}

async function createPiiAndTextPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle('Confidential Financial Record');
  doc.setAuthor('Secret Author');
  doc.setKeywords(['TOP-SECRET-KEYWORD']);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([612, 792]);
  // Same-line mixed content: keep "Employee:" and "department" while redacting the secret PII tokens between them
  page1.drawText('Employee: alice.secret@example.com works in Engineering', { x: 50, y: 720, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('Contact phone +1 415 555 0199 extension 42', { x: 50, y: 690, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('Card 4111 1111 1111 1111 verified, invalid 5222 2222 2222 2223 kept', { x: 50, y: 660, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('SSN 123-45-6789 and RRN 900101-1234567 plus bad-date 901332-1234567', { x: 50, y: 630, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('IBAN DE89 3704 0044 0532 0130 00 vs invalid DE99 3704 0044 0532 0130 01', { x: 50, y: 600, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('Server 192.168.10.25 and url https://user:pwtoken@internal.example.org/hook', { x: 50, y: 570, size: 12, font, color: rgb(0, 0, 0) });
  page1.drawText('Public summary remains readable below.', { x: 50, y: 520, size: 12, font, color: rgb(0, 0, 0) });

  const page2 = doc.addPage([612, 792]);
  page2.drawText('Project Apollo secret codename: OMEGA-BLACK-VAULT', { x: 50, y: 700, size: 12, font, color: rgb(0, 0, 0) });
  page2.drawText('Unrelated archive note stays intact.', { x: 50, y: 660, size: 12, font, color: rgb(0, 0, 0) });

  return Buffer.from(await doc.save({ useObjectStreams: true }));
}

async function createImageBackedPdf(): Promise<Buffer> {
  // Tiny 200x40 opaque white PNG painted onto the page behind text coordinates
  const png = await sharp({
    create: { width: 200, height: 40, channels: 3, background: { r: 240, g: 240, b: 255 } },
  }).png().toBuffer();

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const img = await doc.embedPng(png);
  const page = doc.addPage([612, 792]);
  page.drawImage(img, { x: 50, y: 690, width: 200, height: 40 });
  page.drawText('IMAGE_SECRET_TOKEN', { x: 60, y: 705, size: 12, font, color: rgb(0, 0, 0) });
  page.drawText('AFTER_IMAGE_VISIBLE', { x: 50, y: 600, size: 12, font, color: rgb(0, 0, 0) });
  return Buffer.from(await doc.save());
}

describe('pdf.redact permanent destruction engine', () => {
  let workDir: string;
  let samplePdf: Buffer;
  let imagePdf: Buffer;

  beforeAll(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-pdf-redact-test-'));
    samplePdf = await createPiiAndTextPdf();
    imagePdf = await createImageBackedPdf();
  });

  afterAll(() => {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('permanently excises matching pattern words in stream mode while keeping surrounding words on the same line selectable', async () => {
    const redacted = await redactPdf(samplePdf, {
      patterns: ['OMEGA-BLACK-VAULT', 'alice.secret@example.com'],
      mode: 'stream',
      color: '#111827',
    });

    verifyQpdfCheck(workDir, 'redact-stream.pdf', redacted);
    const extracted = extractTextWithPdftotext(workDir, 'redact-stream.pdf', redacted);
    expect(extracted.includes('OMEGA-BLACK-VAULT')).toBe(false);
    expect(extracted.includes('alice.secret@example.com')).toBe(false);
    // Surrounding same-line text remains selectable
    expect(extracted).toMatch(/Employee:\s+works in Engineering/);
    expect(extracted.includes('Public summary remains readable below.')).toBe(true);
    expect(extracted.includes('Unrelated archive note stays intact.')).toBe(true);

    // Decompressed PDF byte stream (qpdf --qdf) must contain ZERO trace of the redacted tokens
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-stream.pdf', redacted);
    expect(qdfText.includes('OMEGA-BLACK-VAULT')).toBe(false);
    expect(qdfText.includes('alice.secret@example.com')).toBe(false);
  });

  it('detects and permanently destroys all pii preset categories while preserving non-matching invalid lookalikes', async () => {
    const redacted = await redactPdf(samplePdf, {
      preset: 'pii',
      mode: 'stream',
    });

    const extracted = extractTextWithPdftotext(workDir, 'redact-pii.pdf', redacted);
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-pii.pdf', redacted);

    // Valid PII must be wiped from BOTH extracted text and raw decompressed object streams
    for (const secret of [
      'alice.secret@example.com',
      '415',
      '0199',
      '4111',
      '123-45-6789',
      '900101-1234567',
      'DE89',
      '0130 00',
    ]) {
      expect(extracted).not.toContain(secret);
      expect(qdfText).not.toContain(secret);
    }

    // Invalid Luhn / bad KR RRN date / bad IBAN mod-97 / strict-only URL stay preserved in pii preset
    expect(extracted).toContain('5222 2222 2222 2223');
    expect(extracted).toContain('901332-1234567');
    expect(extracted).toContain('DE99 3704 0044 0532 0130 01');
    expect(extracted).toContain('192.168.10.25');
    expect(extracted).toContain('pwtoken');
  });

  it('redacts strict preset targets (IPv4 + credential/query URL) and strips document metadata by default', async () => {
    const redacted = await redactPdf(samplePdf, {
      preset: 'strict',
      mode: 'stream',
    });

    const extracted = extractTextWithPdftotext(workDir, 'redact-strict.pdf', redacted);
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-strict.pdf', redacted);
    expect(extracted.includes('192.168.10.25')).toBe(false);
    expect(extracted.includes('pwtoken')).toBe(false);
    expect(qdfText.includes('192.168.10.25')).toBe(false);
    expect(qdfText.includes('pwtoken')).toBe(false);

    // Document /Info metadata was stripped cleanly
    const info = readPdfInfo(workDir, 'redact-strict.pdf', redacted);
    expect(info.includes('Confidential Financial Record')).toBe(false);
    expect(info.includes('Secret Author')).toBe(false);
    expect(qdfText.includes('TOP-SECRET-KEYWORD')).toBe(false);
  });

  it('handles explicit coordinate regions and optional overlayText cleanly', async () => {
    const redacted = await redactPdf(samplePdf, {
      regions: [{ page: 2, x: 200, y: 690, width: 220, height: 30 }],
      overlayText: '[REDACTED]',
      mode: 'stream',
    });

    const extracted = extractTextWithPdftotext(workDir, 'redact-region.pdf', redacted);
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-region.pdf', redacted);
    expect(extracted.includes('OMEGA-BLACK-VAULT')).toBe(false);
    expect(qdfText.includes('OMEGA-BLACK-VAULT')).toBe(false);
    expect(extracted.includes('[REDACTED]')).toBe(true);
    expect(extracted.includes('Unrelated archive note stays intact.')).toBe(true);
  });

  it('escalates intersecting raster images to rasterize in auto mode and fails closed in stream mode', async () => {
    await expect(
      redactPdf(imagePdf, {
        regions: [{ page: 1, x: 50, y: 690, width: 200, height: 40 }],
        mode: 'stream',
      })
    ).rejects.toThrow(PdfPostprocessError);

    const autoRedacted = await redactPdf(imagePdf, {
      regions: [{ page: 1, x: 50, y: 690, width: 200, height: 40 }],
      mode: 'auto',
      dpi: 150,
    });
    verifyQpdfCheck(workDir, 'redact-auto-image.pdf', autoRedacted);
    const extracted = extractTextWithPdftotext(workDir, 'redact-auto-image.pdf', autoRedacted);
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-auto-image.pdf', autoRedacted);
    expect(extracted).not.toContain('IMAGE_SECRET_TOKEN');
    expect(extracted).not.toContain('AFTER_IMAGE_VISIBLE'); // page 1 escalated cleanly to full-page rasterization
    expect(qdfText).not.toContain('IMAGE_SECRET_TOKEN');

    // Verify rendered raster pixel inside redacted region { x: 50, y: 690, width: 200, height: 40 } is opaque black
    const rasterCheckPrefix = path.join(workDir, 'verify-auto-img');
    execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-png', '-singlefile', path.join(workDir, 'redact-auto-image.pdf'), rasterCheckPrefix], { stdio: 'pipe' });
    const renderedPng = await sharp(`${rasterCheckPrefix}.png`).raw().toBuffer({ resolveWithObject: true });
    // Center of box (x=150, y=710 in PDF bottom-up coords -> top-down y = 792 - 710 = 82)
    const sampleIdx = (82 * renderedPng.info.width + 150) * renderedPng.info.channels;
    expect(renderedPng.data[sampleIdx]).toBeLessThan(15);
    expect(renderedPng.data[sampleIdx + 1]).toBeLessThan(15);
    expect(renderedPng.data[sampleIdx + 2]).toBeLessThan(15);
  });

  it('escalates intersecting Form XObjects cleanly in auto mode and fails closed in stream mode', async () => {
    const srcDoc = await PDFDocument.create();
    const font = await srcDoc.embedFont(StandardFonts.Helvetica);
    const srcPage = srcDoc.addPage([200, 60]);
    srcPage.drawText('FORM_SECRET_99', { x: 10, y: 20, size: 12, font });

    const hostDoc = await PDFDocument.create();
    const [embeddedForm] = await hostDoc.embedPdf(srcDoc, [0]);
    const page = hostDoc.addPage([612, 792]);
    page.drawPage(embeddedForm, { x: 50, y: 690 });
    const formPdf = Buffer.from(await hostDoc.save());

    await expect(
      redactPdf(formPdf, {
        regions: [{ page: 1, x: 50, y: 690, width: 200, height: 60 }],
        mode: 'stream',
      })
    ).rejects.toThrow(PdfPostprocessError);

    const autoForm = await redactPdf(formPdf, {
      regions: [{ page: 1, x: 50, y: 690, width: 200, height: 60 }],
      mode: 'auto',
      dpi: 150,
    });
    expect(extractTextWithPdftotext(workDir, 'redact-auto-form.pdf', autoForm).includes('FORM_SECRET_99')).toBe(false);
    expect(decompressPdfWithQpdf(workDir, 'redact-auto-form.pdf', autoForm).includes('FORM_SECRET_99')).toBe(false);
  });

  it('supports explicit rasterize mode without leaving any selectable text on affected pages', async () => {
    const redacted = await redactPdf(samplePdf, {
      patterns: ['OMEGA-BLACK-VAULT'],
      mode: 'rasterize',
      dpi: 150,
      overlayText: 'REMOVED',
    });

    verifyQpdfCheck(workDir, 'redact-rasterize.pdf', redacted);
    const extracted = extractTextWithPdftotext(workDir, 'redact-rasterize.pdf', redacted);
    // Page 2 had match -> rasterized (no text); page 1 was untouched -> still has text
    expect(extracted.includes('OMEGA-BLACK-VAULT')).toBe(false);
    expect(extracted.includes('Public summary remains readable below.')).toBe(true);
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-rasterize.pdf', redacted);
    expect(qdfText.includes('OMEGA-BLACK-VAULT')).toBe(false);
  });

  it('decrypts password-protected PDFs before redaction and strips intersecting annotations', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    page.drawText('Hidden link secret@example.org here', { x: 50, y: 700, size: 12, font });
    // Add an annotation intersecting the redacted region
    const linkAnnot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [120, 695, 290, 720],
      A: { Type: 'Action', S: 'URI', URI: 'https://secret.example.org/private' },
    });
    const annotRef = doc.context.register(linkAnnot);
    page.node.set(PDFName.of('Annots'), doc.context.obj([annotRef]));
    const raw = Buffer.from(await doc.save());

    const encrypted = await protectPdf(raw, {
      userPassword: 'redact-open-pw',
      ownerPassword: 'redact-owner-pw',
      keyLength: 256,
    });

    const redacted = await redactPdf(
      encrypted,
      { preset: 'pii', mode: 'stream' },
      { password: 'redact-open-pw', confirmEditRights: true }
    );
    const qdfText = decompressPdfWithQpdf(workDir, 'redact-annot-enc.pdf', redacted);
    expect(qdfText.includes('secret@example.org')).toBe(false);
    expect(qdfText.includes('https://secret.example.org/private')).toBe(false);
  });

  it('rejects invalid options and adversarial inputs cleanly', async () => {
    expect(() => validatePdfRedactOptions({})).toThrow(UnsupportedOptionError);
    expect(() => validatePdfRedactOptions({ patterns: ['ok'], dpi: 72 })).toThrow(UnsupportedOptionError);
    expect(() => validatePdfRedactOptions({ patterns: ['ok'], overlayText: 'bad\nline' })).toThrow(UnsupportedOptionError);
    expect(() => validatePdfRedactOptions({ patterns: Array.from({ length: 101 }, (_, i) => `p${i}`) })).toThrow(UnsupportedOptionError);
    expect(() =>
      validatePdfRedactOptions({
        regions: Array.from({ length: 501 }, () => ({ page: 1, x: 0, y: 0, width: 10, height: 10 })),
      })
    ).toThrow(UnsupportedOptionError);
    expect(() =>
      validatePdfRedactOptions({ regions: [{ page: 1, x: 0, y: 0, width: -5, height: 10 }] })
    ).toThrow(UnsupportedOptionError);

    await expect(
      redactPdf(samplePdf, { regions: [{ page: 99, x: 0, y: 0, width: 50, height: 20 }] })
    ).rejects.toThrow(UnsupportedOptionError);
  });
});
