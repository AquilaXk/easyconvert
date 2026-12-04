import { readSketch } from './sketch-reader';
import { sketchDrawingToSvg, type SketchSvgOptions } from './sketch-svg';

export { readSketch } from './sketch-reader';

export type { SketchSvgOptions } from './sketch-svg';

/** The SVG of a Sketch (.sk) or sK1 (.sk1) drawing; refuses a file that is no drawing with a typed 422 or 413. */
export async function sketchToSvg(bytes: Buffer, options: SketchSvgOptions = {}): Promise<string> {
  return sketchDrawingToSvg(readSketch(bytes), options);
}
