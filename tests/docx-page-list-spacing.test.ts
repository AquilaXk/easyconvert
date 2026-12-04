import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { documentToDocx } from '../src/lib/conversions/document-model/docx';
import type { Block, DocumentModel } from '../src/lib/conversions/document-model/model';

/** A document that keeps the pages of a PDF sets each paragraph where the page had it: no style may move a paragraph by its own spacing rules. */

const text = (value: string): Block => ({ type: 'paragraph', runs: [{ text: value, bold: false, italic: false, monospace: false }], rtl: false, align: 'left' });

const list = (size?: number): Block => ({
  type: 'list',
  id: 1,
  levels: [{ kind: 'bullet', punctuation: 'dot', glyph: '-' }],
  items: [{ runs: [{ text: 'item', bold: false, italic: false, monospace: false }], level: 0, rtl: false, value: 1, ...(size === undefined ? {} : { size }) }],
});

function model(pageFlow: boolean, blocks: Block[] = [text('a')]): DocumentModel {
  return {
    sections: [{ columns: 1, blocks }],
    images: [],
    pageWidthPt: 612,
    pageHeightPt: 792,
    margins: { top: 36, right: 36, bottom: 36, left: 36 },
    bodySize: 11,
    bodyFont: 'sans',
    headingSizes: [],
    pageCount: 1,
    ...(pageFlow ? { pageFlow: true as const } : {}),
  };
}

async function styles(pageFlow: boolean): Promise<string> {
  return (await JSZip.loadAsync(await documentToDocx(model(pageFlow)))).file('word/styles.xml')!.async('string');
}

describe('the style of a list paragraph in a document that keeps its pages', () => {
  it('does not drop the gap above a paragraph that follows one of the same style', async () => {
    const xml = await styles(true);
    expect(xml).toContain('w:styleId="ListParagraph"');
    expect(xml).not.toContain('contextualSpacing');
  });

  it('keeps contextual spacing for a document that sets its own spacing', async () => {
    const xml = await styles(false);
    expect(xml).toContain('<w:contextualSpacing/>');
  });
});


describe('the text of a list item that the page set at its own size', () => {
  const body = async (size?: number): Promise<string> => (await JSZip.loadAsync(await documentToDocx(model(true, [list(size)])))).file('word/document.xml')!.async('string');

  it('is written at that size, as the page wrapped it', async () => {
    expect(await body(28.5)).toContain('<w:sz w:val="57"/>');
  });

  it('is written at the body size when the item has none', async () => {
    expect(await body()).not.toContain('<w:sz ');
  });
});
