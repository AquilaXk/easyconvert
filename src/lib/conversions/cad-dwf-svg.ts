import { geometryCommands, entityInk, gouraudParts, sheetPage, toPage, HAIRLINE_PT, MARKER_HALF_SIZE_PT, type ColoredPart, type PathCommand, type Rgb, type SheetPage } from './cad-dwf-paths';
import { imageToPng } from './cad-dwf-images';
import type { NormalizedClip, NormalizedEntity, NormalizedSheet } from './vendor/ezdwf/normalized';
import { figureCommands } from './cad-dwf-paths';

/**
 * A sheet of a DWF file as an SVG document with the colours, pen widths, fills, text and pictures the file states (entry 523 of
 * docs/policy-decisions.md). Every value written is a number or an escaped string and every colour a `#rrggbb` triple, so the document needs no
 * pass through the general sanitizer.
 */

/** The longest side of the declared size of the SVG of a large sheet, in user units: at 300 dpi it renders at about 4,000 pixels. */
export const SVG_MAX_LONG_SIDE = 960;
const FONT_FAMILY = 'Helvetica, Arial, sans-serif';
/** The share of the font height that an em of W2D text is: the height of a W2D font is the height of a capital with its descender. */
const TEXT_EM_SHARE = 1;

const escapeXml = (text: string): string => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] as string);
const hex = (color: Rgb): string => `#${color.map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('')}`;

function num(value: number): string {
  const text = value.toFixed(2);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

export function commandsToPathData(commands: readonly PathCommand[], page: SheetPage, userScale: number): string {
  const parts: string[] = [];
  const mapPoint = (x: number, y: number): string => {
    const point = toPage(page, { x, y });
    return `${num(point.x * userScale)} ${num(point.y * userScale)}`;
  };
  for (const command of commands) {
    switch (command.op) {
      case 'M':
        parts.push(`M${mapPoint(command.x, command.y)}`);
        break;
      case 'L':
        parts.push(`L${mapPoint(command.x, command.y)}`);
        break;
      case 'C':
        parts.push(`C${mapPoint(command.x1, command.y1)} ${mapPoint(command.x2, command.y2)} ${mapPoint(command.x, command.y)}`);
        break;
      case 'Z':
        parts.push('Z');
        break;
    }
  }
  return parts.join('');
}

export interface DwfSvg {
  svg: string;
  /** The declared size of the document in user units (pixels at 72 dpi). */
  width: number;
  height: number;
}

class SvgBuilder {
  private readonly defs: string[] = [];
  private readonly body: string[] = [];
  private readonly clipIds = new Map<string, string>();
  private run: { style: string; data: string[] } | null = null;

  constructor(
    private readonly page: SheetPage,
    private readonly userScale: number
  ) {}

  private clipId(clip: NormalizedClip): string {
    const data = commandsToPathData(figureCommands(clip.figures), this.page, this.userScale);
    const key = `${clip.fillRule}|${data}`;
    const known = this.clipIds.get(key);
    if (known !== undefined) return known;
    const id = `c${this.clipIds.size + 1}`;
    this.clipIds.set(key, id);
    this.defs.push(`<clipPath id="${id}"><path clip-rule="${clip.fillRule === 'nonzero' ? 'nonzero' : 'evenodd'}" d="${data}"/></clipPath>`);
    return id;
  }

  private wrap(entity: NormalizedEntity, content: string): string {
    let wrapped = content;
    for (const clip of [...entity.localClips].reverse()) wrapped = `<g clip-path="url(#${this.clipId(clip)})">${wrapped}</g>`;
    for (const clip of [...entity.clips].reverse()) wrapped = `<g clip-path="url(#${this.clipId(clip)})">${wrapped}</g>`;
    return wrapped;
  }

  private pathParts(commands: readonly PathCommand[], entity: NormalizedEntity): { data: string; style: string } {
    const ink = entityInk(entity, this.page);
    const scale = this.userScale;
    const attributes: string[] = [];
    if (ink.fill !== null) {
      attributes.push(`fill="${hex(ink.fill.color)}"`);
      if (ink.fill.alpha < 1) attributes.push(`fill-opacity="${num(ink.fill.alpha)}"`);
      if (ink.fill.evenOdd) attributes.push('fill-rule="evenodd"');
    } else {
      attributes.push('fill="none"');
    }
    if (ink.stroke !== null) {
      const width = entity.geometry.kind === 'polymarker' ? Math.max(ink.stroke.width, MARKER_HALF_SIZE_PT) : ink.stroke.width;
      attributes.push(`stroke="${hex(ink.stroke.color)}"`, `stroke-width="${num(width * scale)}"`, `stroke-linecap="${ink.stroke.cap}"`, `stroke-linejoin="${ink.stroke.join}"`);
      if (ink.stroke.alpha < 1) attributes.push(`stroke-opacity="${num(ink.stroke.alpha)}"`);
      if (ink.stroke.dash.length > 0) attributes.push(`stroke-dasharray="${ink.stroke.dash.map((value) => num(value * scale)).join(' ')}"`);
    }
    return { data: commandsToPathData(commands, this.page, scale), style: attributes.join(' ') };
  }

  /** The element of a pending run of paths that share one pen and have no fill: one `<path>` with the data of all of them. */
  private flushRun(): void {
    if (this.run === null) return;
    this.body.push(`<path d="${this.run.data.join('')}" ${this.run.style}/>`);
    this.run = null;
  }

  /** Adds a stroked path to the run it continues, or starts a new run: a drawing of 47,000 lines in a few pens is a few hundred elements, not 47,000. */
  private addPath(commands: readonly PathCommand[], entity: NormalizedEntity): void {
    const parts = this.pathParts(commands, entity);
    const mergeable = entity.clips.length === 0 && entity.localClips.length === 0 && parts.style.includes('fill="none"') && !parts.style.includes('stroke-opacity');
    if (!mergeable) {
      this.flushRun();
      this.body.push(this.wrap(entity, `<path d="${parts.data}" ${parts.style}/>`));
      return;
    }
    if (this.run !== null && this.run.style === parts.style) {
      this.run.data.push(parts.data);
      return;
    }
    this.flushRun();
    this.run = { style: parts.style, data: [parts.data] };
  }

  private gouraudElement(part: ColoredPart, entity: NormalizedEntity): string {
    const data = commandsToPathData(part.commands, this.page, this.userScale);
    const opacity = part.alpha * entity.style.opacity;
    if (part.filled) return `<path d="${data}" fill="${hex(part.color)}"${opacity < 1 ? ` fill-opacity="${num(opacity)}"` : ''} stroke="${hex(part.color)}" stroke-width="${num(0.3 * this.userScale)}" stroke-linejoin="round"/>`;
    const width = Math.max(entityInk(entity, this.page).stroke?.width ?? 0, HAIRLINE_PT) * this.userScale;
    return `<path d="${data}" fill="none" stroke="${hex(part.color)}" stroke-width="${num(width)}"${opacity < 1 ? ` stroke-opacity="${num(opacity)}"` : ''}/>`;
  }

  private textElement(entity: NormalizedEntity): string | null {
    if (entity.geometry.kind !== 'text' || entity.geometry.text === '') return null;
    const at = toPage(this.page, entity.geometry.position);
    const size = (entity.style.fontHeight ?? 0) * this.page.scale * TEXT_EM_SHARE;
    if (!(size > 0)) return null;
    const textInk = entityInk(entity, this.page);
    const color = (textInk.fill ?? textInk.stroke)?.color ?? [0, 0, 0];
    const x = at.x * this.userScale;
    const y = at.y * this.userScale;
    const rotation = entity.style.fontRotationDegrees ?? 0;
    const transform = Math.abs(rotation) > 1e-6 ? ` transform="rotate(${num(-rotation)} ${num(x)} ${num(y)})"` : '';
    const weight = entity.style.font.bold === true ? ' font-weight="bold"' : '';
    const italic = entity.style.font.italic === true ? ' font-style="italic"' : '';
    return `<text x="${num(x)}" y="${num(y)}" font-family="${FONT_FAMILY}" font-size="${num(size * this.userScale)}" fill="${hex(color)}"${weight}${italic}${transform} xml:space="preserve">${escapeXml(entity.geometry.text)}</text>`;
  }

  private async imageElement(entity: NormalizedEntity): Promise<string | null> {
    if (entity.geometry.kind !== 'image') return null;
    const png = await imageToPng(entity.geometry.image);
    if (png === null) return null;
    const first = toPage(this.page, entity.geometry.image.min);
    const second = toPage(this.page, entity.geometry.image.max);
    const x = Math.min(first.x, second.x) * this.userScale;
    const y = Math.min(first.y, second.y) * this.userScale;
    const width = Math.abs(second.x - first.x) * this.userScale;
    const height = Math.abs(second.y - first.y) * this.userScale;
    return `<image x="${num(x)}" y="${num(y)}" width="${num(width)}" height="${num(height)}" preserveAspectRatio="none" href="data:image/png;base64,${png.toString('base64')}"/>`;
  }

  async add(entity: NormalizedEntity): Promise<void> {
    if (!entity.style.visible) return;
    const geometry = entity.geometry;
    if (geometry.kind !== 'text' && geometry.kind !== 'image' && gouraudParts(geometry) === null) {
      const commands = geometryCommands(geometry);
      if (commands !== null && commands.length > 0) this.addPath(commands, entity);
      return;
    }
    this.flushRun();
    let element: string | null;
    if (geometry.kind === 'text') {
      element = entity.glyphOutline === null ? this.textElement(entity) : this.glyphElement(entity);
    } else if (geometry.kind === 'image') {
      element = await this.imageElement(entity);
    } else {
      element = (gouraudParts(geometry) as ColoredPart[]).map((part) => this.gouraudElement(part, entity)).join('');
    }
    if (element !== null) this.body.push(this.wrap(entity, element));
  }

  private glyphElement(entity: NormalizedEntity): string | null {
    const outline = entity.glyphOutline;
    if (outline === null || outline.length === 0) return null;
    const ink = entityInk(entity, this.page);
    const color = (ink.fill ?? ink.stroke)?.color ?? [0, 0, 0];
    const opacity = (ink.fill ?? ink.stroke)?.alpha ?? 1;
    const data = commandsToPathData(figureCommands(outline), this.page, this.userScale);
    return `<path d="${data}" fill="${hex(color)}"${opacity < 1 ? ` fill-opacity="${num(opacity)}"` : ''} fill-rule="nonzero"/>`;
  }

  build(width: number, height: number, title: string): string {
    this.flushRun();
    const background = `<rect width="${num(width)}" height="${num(height)}" fill="${hex(this.page.background)}"/>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(width)} ${num(height)}" width="${num(width)}" height="${num(height)}">
<title>${escapeXml(title)}</title>
<defs>${this.defs.join('')}</defs>
${background}
${this.body.join('\n')}
</svg>`;
  }
}

/** The SVG of a sheet. A sheet whose long side is over `SVG_MAX_LONG_SIDE` points is declared smaller, so that a raster of it stays within the pixel limits. */
export async function sheetToSvg(sheet: NormalizedSheet, title: string): Promise<DwfSvg> {
  const page = sheetPage(sheet);
  const longest = Math.max(page.widthPt, page.heightPt, 1);
  const userScale = longest > SVG_MAX_LONG_SIDE ? SVG_MAX_LONG_SIDE / longest : 1;
  const width = Math.max(page.widthPt * userScale, 1);
  const height = Math.max(page.heightPt * userScale, 1);
  const builder = new SvgBuilder(page, userScale);
  for (const entity of sheet.entities) await builder.add(entity);
  return { svg: builder.build(width, height, title), width, height };
}
