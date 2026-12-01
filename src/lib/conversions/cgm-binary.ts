import { CadGeometryUnavailableError } from '../types';

/**
 * The binary encoding of a Computer Graphics Metafile (ISO/IEC 8632-3): the element framing, indicator enumerations, and
 * parameter encoders used by the CGM writers.
 *
 * Adapted from twenzel/CGM (https://github.com/twenzel/CGM) at commit a95e6a05b8fe17bb2a2701516237cc94439a4c5f:
 * - src/Export/DefaultBinaryWriter.cs (SHA-256 942b56d53a498cd60ffdc63e8552d8db7398c5e282e2e74b4c6d18a6420719be):
 *   short/long command header framing (`WriteHeader`), single-octet string count (`WriteDataLength` for < 255), word padding (`WriteCommand`, `FillToWord`)
 * - src/Commands/CapCommand.cs (SHA-256 762ff6e3ac88e3d29084e2cca3388a3ae10a75708fd8c1f957cb5644e33c5633)
 * - src/Enums/LineCapIndicator.cs (SHA-256 b036644ec62a14411966a10470dc32955081b3ff76870885cc702d7103a6661d)
 * - src/Enums/DashCapIndicator.cs (SHA-256 2fd552de1c21b06c426e572408239848e19bed59dc19ac0648034e20b4128b8c)
 * - src/Enums/JoinIndicator.cs (SHA-256 87077d5d0a02cabc4dac841a92f151bbe6893b7d5e23aac8272882e099129ef4)
 * - src/Commands/PolygonSet.cs (SHA-256 4392ca151470a3f547f599d56c9b36221812f185e4cc8d0c03c456f2feccbe00)
 * - src/Commands/CellArray.cs (SHA-256 901f66bb2071563a04c894ad0fe1fd7222875076c96b23486d11a7b8d36204fa)
 *
 * MIT License
 *
 * Copyright (c) 2019 Toni Wenzel
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Local hardening beyond upstream: no partitioned elements (`CGM_MAX_PARAMETER_BYTES = 0x7ffe`, because LibreOffice
 * `filter/source/graphicfilter/icgm` misreads the partition flag bit 15 as part of the length), fail-closed 16-bit/header/enum
 * bounds instead of silent truncation, and 254-octet ASCII string capping (avoiding upstream's >32767 string partition bug).
 * Everything is big-endian.
 */

/** Element classes of ISO 8632-1 clause 8 that the writers use. */
export const CGM_CLASS = { delimiter: 0, metafileDescriptor: 1, pictureDescriptor: 2, control: 3, primitive: 4, attribute: 5 } as const;

/** Element ids, by class. */
export const CGM_ID = {
  beginMetafile: 1,
  endMetafile: 2,
  beginPicture: 3,
  beginPictureBody: 4,
  endPicture: 5,
  metafileVersion: 1,
  metafileDescription: 2,
  vdcType: 3,
  integerPrecision: 4,
  colourPrecision: 7,
  colourValueExtent: 10,
  metafileElementList: 11,
  colourMode: 2,
  lineWidthMode: 3,
  vdcExtent: 6,
  backgroundColour: 7,
  vdcIntegerPrecision: 1,
  polyline: 1,
  polygon: 7,
  polygonSet: 8,
  cellArray: 9,
  lineWidth: 3,
  lineColour: 4,
  lineCap: 37,
  lineJoin: 38,
  interiorStyle: 22,
  fillColour: 23,
} as const;

/** Line cap indicators (ISO/IEC 8632-1 clause 7.7.37; twenzel/CGM `LineCapIndicator`). */
export const CGM_LINE_CAP_INDICATOR = {
  unspecified: 1,
  butt: 2,
  round: 3,
  projectingSquare: 4,
  triangle: 5,
} as const;

/** Dash cap indicators (ISO/IEC 8632-1 clause 7.7.37; twenzel/CGM `DashCapIndicator`). Only 1..3 are valid. */
export const CGM_DASH_CAP_INDICATOR = {
  unspecified: 1,
  butt: 2,
  match: 3,
} as const;

/** Line join indicators (ISO/IEC 8632-1 clause 7.7.38; twenzel/CGM `JoinIndicator`). */
export const CGM_JOIN_INDICATOR = {
  unspecified: 1,
  mitre: 2,
  round: 3,
  bevel: 4,
} as const;

/** Polygon set edge-out flags (ISO/IEC 8632-1 clause 8.6.8; twenzel/CGM `PolygonSet.EdgeFlag`). */
export const CGM_EDGE_FLAG = {
  invis: 0,
  vis: 1,
  closeInvis: 2,
  closeVis: 3,
} as const;

/** A parameter list of up to 30 octets is in the 5 bits of the command header; 31 there says that a length word follows (ISO 8632-3 clause 5.2). */
const SHORT_FORM_MAX_BYTES = 30;
const LONG_FORM = 31;
const CLASS_SHIFT = 12;
const CLASS_MAX = 0x0f;
const ID_SHIFT = 5;
const ID_MAX = 0x7f;
/**
 * The most octets a parameter list holds here. The standard lets a longer list continue in partitions (the length word's bit 15), but the
 * office suite's reader takes that bit as part of the length and draws garbage, so no element is partitioned: a long run of points is
 * several elements (`CGM_MAX_POINTS`) and a large picture several cell arrays.
 */
export const CGM_MAX_PARAMETER_BYTES = 0x7ffe;
/** A string of up to 254 octets has a one-octet count; the writers cut a longer name there. */
const STRING_MAX_BYTES = 254;
const INT16_MAX = 0x7fff;
const INT16_MIN = -0x8000;
export const POINT_BYTES = 4;

/** One element: the command header, the parameter list and the pad octet that makes the whole an even number of octets. */
export function cgmElement(elementClass: number, id: number, parameters: Buffer = Buffer.alloc(0)): Buffer {
  if (!Number.isInteger(elementClass) || elementClass < 0 || elementClass > CLASS_MAX || !Number.isInteger(id) || id < 0 || id > ID_MAX) {
    throw new CadGeometryUnavailableError(`CGM element header (${elementClass}, ${id}) is outside the 4-bit class / 7-bit id range.`);
  }
  if (parameters.length > CGM_MAX_PARAMETER_BYTES) {
    throw new CadGeometryUnavailableError(`A CGM element of ${parameters.length} octets is longer than the ${CGM_MAX_PARAMETER_BYTES} its length word holds without partitions.`);
  }
  const header = (elementClass << CLASS_SHIFT) | (id << ID_SHIFT);
  const long = parameters.length > SHORT_FORM_MAX_BYTES;
  const lengthBytes = long ? 2 : 0;
  const out = Buffer.alloc(2 + lengthBytes + parameters.length + (parameters.length % 2));
  out.writeUInt16BE(header | (long ? LONG_FORM : parameters.length), 0);
  if (long) out.writeUInt16BE(parameters.length, 2);
  parameters.copy(out, 2 + lengthBytes);
  return out;
}

/** Signed 16-bit integers, the integer and VDC precision the writers declare. */
export function cgmIntegers(...values: number[]): Buffer {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => out.writeInt16BE(cgmInt16(value), i * 2));
  return out;
}

/** An integer that fits the 16-bit precision, or the typed refusal for a coordinate that does not. */
export function cgmInt16(value: number, what = 'Coordinate'): number {
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded) || rounded < INT16_MIN || rounded > INT16_MAX) {
    throw new CadGeometryUnavailableError(`${what} ${rounded} does not fit the 16-bit metafile range.`);
  }
  return rounded;
}

/** Encodes a `LINE CAP` element parameter list (Index, Index), enforcing ISO 8632-1 / `twenzel/CGM` valid indicator bounds. */
export function cgmLineCap(lineCap: number, dashCap: number = CGM_DASH_CAP_INDICATOR.match): Buffer {
  if (!Number.isInteger(lineCap) || lineCap < CGM_LINE_CAP_INDICATOR.unspecified || lineCap > CGM_LINE_CAP_INDICATOR.triangle) {
    throw new CadGeometryUnavailableError(`CGM line cap indicator ${lineCap} is outside the valid range 1..5.`);
  }
  if (!Number.isInteger(dashCap) || dashCap < CGM_DASH_CAP_INDICATOR.unspecified || dashCap > CGM_DASH_CAP_INDICATOR.match) {
    throw new CadGeometryUnavailableError(`CGM dash cap indicator ${dashCap} is outside the valid range 1..3.`);
  }
  return cgmIntegers(lineCap, dashCap);
}

/** Encodes a `LINE JOIN` element parameter list (Index), enforcing ISO 8632-1 / `twenzel/CGM` valid indicator bounds. */
export function cgmLineJoin(join: number): Buffer {
  if (!Number.isInteger(join) || join < CGM_JOIN_INDICATOR.unspecified || join > CGM_JOIN_INDICATOR.bevel) {
    throw new CadGeometryUnavailableError(`CGM line join indicator ${join} is outside the valid range 1..4.`);
  }
  return cgmIntegers(join);
}

/** A string parameter: the octet count, then the characters (ASCII; any other character is a question mark). */
export function cgmString(text: string): Buffer {
  const characters = Buffer.from(text.replace(/[^\x20-\x7e]/g, '?'), 'latin1').subarray(0, STRING_MAX_BYTES);
  return Buffer.concat([Buffer.from([characters.length]), characters]);
}

/** A direct colour of 8-bit components. */
export function cgmColour(colour: { r: number; g: number; b: number }): Buffer {
  return Buffer.from([colour.r, colour.g, colour.b]);
}

/** Points as pairs of signed 16-bit VDC integers. */
export function cgmPoints(points: readonly { x: number; y: number }[]): Buffer {
  const out = Buffer.alloc(points.length * POINT_BYTES);
  points.forEach((point, i) => {
    out.writeInt16BE(cgmInt16(point.x), i * POINT_BYTES);
    out.writeInt16BE(cgmInt16(point.y), i * POINT_BYTES + 2);
  });
  return out;
}

export const POLYGON_SET_VERTEX_BYTES = POINT_BYTES + 2;

/** The most points of a polyline or polygon, and vertices of a polygon set, that fit one element. */
export const CGM_MAX_POINTS = Math.floor(CGM_MAX_PARAMETER_BYTES / POINT_BYTES);
export const CGM_MAX_POLYGON_SET_VERTICES = Math.floor(CGM_MAX_PARAMETER_BYTES / POLYGON_SET_VERTEX_BYTES);

/** The vertices of a polygon set: each ring is a run of points with a flag, the last of which closes it. */
export function cgmPolygonSetPoints(rings: readonly (readonly { x: number; y: number }[])[]): Buffer {
  const out = Buffer.alloc(rings.reduce((sum, ring) => sum + ring.length, 0) * POLYGON_SET_VERTEX_BYTES);
  let at = 0;
  for (const ring of rings) {
    ring.forEach((point, i) => {
      out.writeInt16BE(cgmInt16(point.x), at);
      out.writeInt16BE(cgmInt16(point.y), at + 2);
      out.writeInt16BE(i === ring.length - 1 ? CGM_EDGE_FLAG.closeVis : CGM_EDGE_FLAG.vis, at + 4);
      at += POLYGON_SET_VERTEX_BYTES;
    });
  }
  return out;
}
