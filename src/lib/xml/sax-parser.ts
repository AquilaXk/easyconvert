/**
 * Clean-room W3C XML 1.0 (Fifth Edition) and Namespaces in XML 1.0 (Third Edition)
 * single-pass SAX parser. Enforces XML 1.0 well-formedness, Char/Name validity,
 * line-ending and attribute-value normalization, and namespace prefix resolution without
 * external DTD loading.
 */

export interface XmlSaxOptions {
  xmlns?: boolean;
  position?: boolean;
  defaultXMLVersion?: '1.0';
  forceXMLVersion?: boolean;
}

export interface XmlSaxAttributeNS {
  name: string;
  value: string;
  prefix: string;
  local: string;
  uri: string;
}

export interface XmlSaxTagPlain {
  name: string;
  attributes: Record<string, string>;
  isSelfClosing: boolean;
}

export interface XmlSaxTagNS {
  name: string;
  prefix: string;
  local: string;
  uri: string;
  ns: Record<string, string>;
  attributes: Record<string, XmlSaxAttributeNS>;
  isSelfClosing: boolean;
}

export interface XmlSaxProcessingInstruction {
  target: string;
  body: string;
}

const XML_NS_URI = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS_URI = 'http://www.w3.org/2000/xmlns/';

const DEFAULT_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function isXmlWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isValidXmlChar(cp: number): boolean {
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
  if (cp >= 0x20 && cp <= 0xd7ff) return true;
  if (cp >= 0xe000 && cp <= 0xfffd) return true;
  return cp >= 0x10000 && cp <= 0x10ffff;
}

function isNameStartChar(cp: number): boolean {
  if (cp >= 0x41 && cp <= 0x5a) return true;
  if (cp >= 0x61 && cp <= 0x7a) return true;
  if (cp === 0x5f || cp === 0x3a) return true;
  if (cp < 0xc0) return false;
  if (cp <= 0xd6 || (cp >= 0xd8 && cp <= 0xf6) || (cp >= 0xf8 && cp <= 0x2ff)) return true;
  if ((cp >= 0x370 && cp <= 0x37d) || (cp >= 0x37f && cp <= 0x1fff)) return true;
  if (cp === 0x200c || cp === 0x200d || (cp >= 0x2070 && cp <= 0x218f)) return true;
  if ((cp >= 0x2c00 && cp <= 0x2fef) || (cp >= 0x3001 && cp <= 0xd7ff)) return true;
  if ((cp >= 0xf900 && cp <= 0xfdcf) || (cp >= 0xfdf0 && cp <= 0xfffd)) return true;
  return cp >= 0x10000 && cp <= 0xeffff;
}

function isNameChar(cp: number): boolean {
  if (isNameStartChar(cp)) return true;
  if (cp === 0x2d || cp === 0x2e || (cp >= 0x30 && cp <= 0x39) || cp === 0xb7) return true;
  return (cp >= 0x0300 && cp <= 0x036f) || cp === 0x203f || cp === 0x2040;
}

function validateXmlChars(str: string): number {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0x20 && code <= 0xd7ff) continue;
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          i += 1;
          continue;
        }
      }
      return i;
    }
    if (code >= 0xe000 && code <= 0xfffd) continue;
    return i;
  }
  return -1;
}

function normalizeLineEndings(str: string): string {
  if (!str.includes('\r')) return str;
  return str.replace(/\r\n?/g, '\n');
}

function splitQName(name: string): { prefix: string; local: string } | null {
  const firstColon = name.indexOf(':');
  if (firstColon === -1) return { prefix: '', local: name };
  if (firstColon === 0 || firstColon === name.length - 1) return null;
  if (name.indexOf(':', firstColon + 1) !== -1) return null;
  return { prefix: name.slice(0, firstColon), local: name.slice(firstColon + 1) };
}

interface RawAttr {
  name: string;
  value: string;
}

interface OpenElement {
  name: string;
  nsScope: Record<string, string>;
  tag: XmlSaxTagPlain | XmlSaxTagNS;
}

type EventHandlerMap = {
  opentag?: (tag: XmlSaxTagPlain | XmlSaxTagNS) => void;
  closetag?: (tag: XmlSaxTagPlain | XmlSaxTagNS) => void;
  text?: (text: string) => void;
  cdata?: (text: string) => void;
  doctype?: (doctype: string) => void;
  processinginstruction?: (pi: XmlSaxProcessingInstruction) => void;
  comment?: (comment: string) => void;
  error?: (err: Error) => void;
  end?: () => void;
};

export class XmlSaxParser<TNs extends boolean = false> {
  line = 1;
  column = 0;
  ENTITIES: Record<string, string> = { ...DEFAULT_ENTITIES };

  private readonly xmlns: boolean;
  private readonly forceXMLVersion: boolean;
  private readonly handlers: EventHandlerMap = {};
  private chunks: string[] = [];

  private text = '';
  private len = 0;
  private pos = 0;
  private nextNl = -1;
  private stack: OpenElement[] = [];
  private sawRoot = false;
  private closedRoot = false;
  private sawDoctype = false;
  private sawAnyMarkup = false;
  private hadError = false;

  constructor(options: XmlSaxOptions & { xmlns?: TNs } = {}) {
    this.xmlns = Boolean(options.xmlns);
    this.forceXMLVersion = Boolean(options.forceXMLVersion);
  }

  get position(): number {
    return this.pos;
  }

  get tags(): readonly { name: string }[] {
    return this.stack;
  }

  on(event: 'opentag', handler: (tag: TNs extends true ? XmlSaxTagNS : XmlSaxTagPlain) => void): this;
  on(event: 'closetag', handler: (tag: TNs extends true ? XmlSaxTagNS : XmlSaxTagPlain) => void): this;
  on(event: 'text' | 'cdata' | 'doctype' | 'comment', handler: (text: string) => void): this;
  on(event: 'processinginstruction', handler: (pi: XmlSaxProcessingInstruction) => void): this;
  on(event: 'error', handler: (err: Error) => void): this;
  on(event: 'end', handler: () => void): this;
  on(event: keyof EventHandlerMap, handler: (...args: never[]) => void): this {
    (this.handlers as Record<string, unknown>)[event] = handler;
    return this;
  }

  write(chunk: string): this {
    if (chunk.length > 0) this.chunks.push(chunk);
    return this;
  }

  close(): this {
    const raw = this.chunks.length === 1 ? this.chunks[0] : this.chunks.join('');
    this.chunks = [];
    this.parseDocument(raw);
    return this;
  }

  private advancePos(to: number): void {
    const src = this.text;
    if (this.nextNl === -1 || this.nextNl >= to) {
      this.column += to - this.pos;
      this.pos = to;
      return;
    }
    let lastNl = this.nextNl;
    while (this.nextNl !== -1 && this.nextNl < to) {
      this.line += 1;
      lastNl = this.nextNl;
      this.nextNl = src.indexOf('\n', this.nextNl + 1);
    }
    this.column = to - lastNl - 1;
    this.pos = to;
  }

  private emitError(message: string): void {
    this.hadError = true;
    const err = new Error(`${this.line}:${this.column + 1}: ${message}`);
    if (this.handlers.error) {
      this.handlers.error(err);
      return;
    }
    throw err;
  }

  private skipWs(): boolean {
    const start = this.pos;
    while (this.pos < this.len && isXmlWhitespace(this.text.charCodeAt(this.pos))) {
      if (this.text.charCodeAt(this.pos) === 0x0a) {
        this.line += 1;
        this.column = 0;
      } else {
        this.column += 1;
      }
      this.pos += 1;
    }
    return this.pos > start;
  }

  private readName(): string | null {
    if (this.pos >= this.len) return null;
    const start = this.pos;
    const firstCp = this.text.codePointAt(this.pos)!;
    if (!isNameStartChar(firstCp)) return null;
    const firstStep = firstCp > 0xffff ? 2 : 1;
    this.pos += firstStep;
    this.column += firstStep;
    while (this.pos < this.len) {
      const cp = this.text.codePointAt(this.pos)!;
      if (!isNameChar(cp)) break;
      const step = cp > 0xffff ? 2 : 1;
      this.pos += step;
      this.column += step;
    }
    return this.text.slice(start, this.pos);
  }

  private decodeReference(isAttr: boolean): string {
    // Assumes this.text[this.pos] === '&'
    const semi = this.text.indexOf(';', this.pos + 1);
    if (semi === -1) {
      this.emitError('unterminated entity reference');
      this.advancePos(this.len);
      return '';
    }
    const ref = this.text.slice(this.pos + 1, semi);
    this.advancePos(semi + 1);
    if (ref.length === 0) {
      this.emitError('empty entity reference');
      return '';
    }
    if (ref.charCodeAt(0) === 0x23) {
      const isHex = ref.length > 1 && ref.charCodeAt(1) === 0x78;
      const digits = isHex ? ref.slice(2) : ref.slice(1);
      const valid = isHex ? /^[0-9A-Fa-f]+$/.test(digits) : /^[0-9]+$/.test(digits);
      if (!valid) {
        this.emitError(`malformed character reference &${ref};`);
        return '';
      }
      const cp = Number.parseInt(digits, isHex ? 16 : 10);
      if (!Number.isFinite(cp) || !isValidXmlChar(cp)) {
        this.emitError(`disallowed character reference &${ref};`);
        return '';
      }
      return String.fromCodePoint(cp);
    }
    const firstCp = ref.codePointAt(0)!;
    if (!isNameStartChar(firstCp)) {
      this.emitError(`invalid entity name "${ref}"`);
      return '';
    }
    const resolved = Object.prototype.hasOwnProperty.call(DEFAULT_ENTITIES, ref)
      ? DEFAULT_ENTITIES[ref]
      : this.ENTITIES[ref];
    if (resolved === undefined) {
      this.emitError(`undefined entity: ${ref}`);
      return '';
    }
    const normalized = normalizeLineEndings(resolved);
    if (validateXmlChars(normalized) !== -1) {
      this.emitError(`entity "${ref}" expands to invalid XML character`);
      return '';
    }
    return isAttr ? normalized.replace(/[\t\n\r]/g, ' ') : normalized;
  }

  private parseAttributeValue(): string {
    if (this.pos >= this.len) {
      this.emitError('unquoted attribute value');
      return '';
    }
    const quote = this.text.charCodeAt(this.pos);
    if (quote !== 0x22 && quote !== 0x27) {
      this.emitError('attribute value must be quoted');
      return '';
    }
    const quoteChar = quote === 0x22 ? '"' : "'";
    this.pos += 1;
    this.column += 1;

    const qIdx = this.text.indexOf(quoteChar, this.pos);
    if (qIdx === -1) {
      this.advancePos(this.len);
      this.emitError('unterminated attribute value');
      return '';
    }

    const raw = this.text.slice(this.pos, qIdx);
    const ltRel = raw.indexOf('<');
    if (ltRel !== -1) {
      this.advancePos(this.pos + ltRel);
      this.emitError('unexpected "<" inside attribute value');
      return '';
    }

    const firstAmp = raw.indexOf('&');
    if (firstAmp === -1) {
      this.advancePos(qIdx + 1);
      return raw.includes('\t') || raw.includes('\n') ? raw.replace(/[\t\n]/g, ' ') : raw;
    }

    let out = '';
    const basePos = this.pos;
    let rel = 0;
    while (rel < raw.length && !this.hadError) {
      const ampRel = raw.indexOf('&', rel);
      const stopRel = ampRel === -1 ? raw.length : ampRel;
      if (stopRel > rel) {
        const segment = raw.slice(rel, stopRel);
        this.advancePos(basePos + stopRel);
        out += segment.includes('\t') || segment.includes('\n') ? segment.replace(/[\t\n]/g, ' ') : segment;
      }
      if (ampRel !== -1) {
        out += this.decodeReference(true);
        rel = this.pos - basePos;
      } else {
        rel = raw.length;
      }
    }
    if (!this.hadError) {
      this.advancePos(qIdx + 1);
    }
    return out;
  }

  private parseXmlDecl(body: string): void {
    if (this.sawAnyMarkup || this.sawRoot || this.sawDoctype) {
      this.emitError('XML declaration is only allowed at the start of the document');
      return;
    }
    const match =
      /^[ \t\n]+version[ \t\n]*=[ \t\n]*(?:"([^"]*)"|'([^']*)')(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(?:"([A-Za-z][A-Za-z0-9._-]*)"|'([A-Za-z][A-Za-z0-9._-]*)'))?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(?:"(yes|no)"|'(yes|no)'))?[ \t\n]*$/.exec(
        body
      );
    if (!match) {
      this.emitError('malformed XML declaration');
      return;
    }
    const version = match[1] ?? match[2];
    if (!/^1\.\d+$/.test(version) || (this.forceXMLVersion && version !== '1.0')) {
      this.emitError(`unsupported XML version "${version}"`);
    }
  }

  private parseProcessingInstruction(): void {
    const startAt = this.pos;
    this.pos += 2; // skip '<?'
    this.column += 2;
    const target = this.readName();
    if (!target) {
      this.emitError('processing instruction missing target');
      return;
    }
    const closeIdx = this.text.indexOf('?>', this.pos);
    if (closeIdx === -1) {
      this.advancePos(this.len);
      this.emitError('unterminated processing instruction');
      return;
    }
    const rawBody = this.text.slice(this.pos, closeIdx);
    if (rawBody.length > 0 && !isXmlWhitespace(rawBody.charCodeAt(0))) {
      this.emitError('missing whitespace after processing instruction target');
      return;
    }
    this.advancePos(closeIdx + 2);
    if (target.toLowerCase() === 'xml') {
      if (target !== 'xml' || startAt > 0) {
        this.emitError('XML declaration must appear at the start of the document with lowercase "xml"');
        return;
      }
      this.parseXmlDecl(rawBody);
      this.sawAnyMarkup = true;
      return;
    }
    if (this.xmlns && target.includes(':')) {
      this.emitError('processing instruction target cannot contain ":" in namespace mode');
      return;
    }
    this.sawAnyMarkup = true;
    this.handlers.processinginstruction?.({ target, body: rawBody.trimStart() });
  }

  private parseComment(): void {
    this.pos += 4; // skip '<!--'
    this.column += 4;
    const closeIdx = this.text.indexOf('-->', this.pos);
    if (closeIdx === -1) {
      this.advancePos(this.len);
      this.emitError('unterminated comment');
      return;
    }
    const body = this.text.slice(this.pos, closeIdx);
    if (body.includes('--') || body.endsWith('-')) {
      this.advancePos(closeIdx);
      this.emitError('double hyphen "--" is not allowed inside XML comments');
      return;
    }
    this.advancePos(closeIdx + 3);
    this.sawAnyMarkup = true;
    this.handlers.comment?.(body);
  }

  private parseCdata(): void {
    if (this.stack.length === 0) {
      this.emitError('CDATA section outside root element');
      return;
    }
    this.pos += 9; // skip '<![CDATA['
    this.column += 9;
    const closeIdx = this.text.indexOf(']]>', this.pos);
    if (closeIdx === -1) {
      this.advancePos(this.len);
      this.emitError('unterminated CDATA section');
      return;
    }
    const body = this.text.slice(this.pos, closeIdx);
    this.advancePos(closeIdx + 3);
    this.handlers.cdata?.(body);
  }

  private parseDoctype(): void {
    if (this.sawRoot || this.sawDoctype) {
      this.emitError('unexpected DOCTYPE declaration');
      return;
    }
    this.sawDoctype = true;
    this.sawAnyMarkup = true;
    this.pos += 9; // skip '<!DOCTYPE'
    this.column += 9;
    const contentStart = this.pos;

    let inSubset = false;
    let quote = 0;
    let angleDepth = 1;
    while (this.pos < this.len) {
      const code = this.text.charCodeAt(this.pos);
      if (quote !== 0) {
        if (code === quote) quote = 0;
        this.advancePos(this.pos + 1);
        continue;
      }
      if (inSubset && this.text.startsWith('<!--', this.pos)) {
        const endC = this.text.indexOf('-->', this.pos + 4);
        if (endC === -1) {
          this.advancePos(this.len);
          this.emitError('unterminated comment in DOCTYPE');
          return;
        }
        this.advancePos(endC + 3);
        continue;
      }
      if (code === 0x22 || code === 0x27) {
        quote = code;
      } else if (code === 0x5b && !inSubset) {
        inSubset = true;
      } else if (code === 0x5d && inSubset) {
        inSubset = false;
      } else if (code === 0x3c && inSubset) {
        angleDepth += 1;
      } else if (code === 0x3e) {
        angleDepth -= 1;
        if (angleDepth === 0) {
          const body = this.text.slice(contentStart, this.pos);
          this.pos += 1;
          this.column += 1;
          this.handlers.doctype?.(body);
          return;
        }
      }
      this.advancePos(this.pos + 1);
    }
    this.emitError('unterminated DOCTYPE declaration');
  }

  private collectNsDeclarations(rawAttrs: readonly RawAttr[]): { nsLocal: Record<string, string>; hasDecls: boolean } | null {
    const nsLocal: Record<string, string> = {};
    let hasDecls = false;
    for (const attr of rawAttrs) {
      if (attr.name === 'xmlns') {
        if (attr.value === XML_NS_URI || attr.value === XMLNS_NS_URI) {
          this.emitError(`reserved namespace URI "${attr.value}" cannot be bound to default namespace`);
          return null;
        }
        nsLocal[''] = attr.value;
        hasDecls = true;
      } else if (attr.name.startsWith('xmlns:')) {
        const pfx = attr.name.slice(6);
        if (pfx.length === 0 || pfx.includes(':') || pfx === 'xmlns') {
          this.emitError(`invalid namespace prefix "${pfx}"`);
          return null;
        }
        if (pfx === 'xml' && attr.value !== XML_NS_URI) {
          this.emitError('prefix "xml" can only bind to http://www.w3.org/XML/1998/namespace');
          return null;
        }
        if (pfx !== 'xml' && (attr.value === XML_NS_URI || attr.value === XMLNS_NS_URI || attr.value === '')) {
          this.emitError(`invalid namespace binding for prefix "${pfx}"`);
          return null;
        }
        nsLocal[pfx] = attr.value;
        hasDecls = true;
      }
    }
    return { nsLocal, hasDecls };
  }

  private resolveNsAttributes(
    rawAttrs: readonly RawAttr[],
    resolvePrefix: (prefix: string) => string | undefined
  ): Record<string, XmlSaxAttributeNS> | null {
    const attributes: Record<string, XmlSaxAttributeNS> = {};
    const expandedSeen = new Set<string>();
    for (const attr of rawAttrs) {
      let prefix = '';
      let local = attr.name;
      let uri = '';
      if (attr.name === 'xmlns') {
        uri = XMLNS_NS_URI;
      } else if (attr.name.startsWith('xmlns:')) {
        prefix = 'xmlns';
        local = attr.name.slice(6);
        uri = XMLNS_NS_URI;
      } else {
        const split = splitQName(attr.name);
        if (!split) {
          this.emitError(`invalid attribute QName "${attr.name}"`);
          return null;
        }
        prefix = split.prefix;
        local = split.local;
        if (prefix !== '') {
          const resolved = resolvePrefix(prefix);
          if (resolved === undefined) {
            this.emitError(`unbound namespace prefix "${prefix}" on attribute "${attr.name}"`);
            return null;
          }
          uri = resolved;
        }
      }
      if (uri !== '') {
        const expanded = `{${uri}}${local}`;
        if (expandedSeen.has(expanded)) {
          this.emitError(`duplicate expanded attribute "${expanded}"`);
          return null;
        }
        expandedSeen.add(expanded);
      }
      attributes[attr.name] = { name: attr.name, value: attr.value, prefix, local, uri };
    }
    return attributes;
  }

  private buildNsTag(
    name: string,
    rawAttrs: readonly RawAttr[],
    isSelfClosing: boolean
  ): { tag: XmlSaxTagNS; nextScope: Record<string, string> } | null {
    const parentScope = this.stack.length > 0 ? this.stack[this.stack.length - 1].nsScope : { '': '' };
    const decls = this.collectNsDeclarations(rawAttrs);
    if (!decls) return null;

    const scope: Record<string, string> = decls.hasDecls ? { ...parentScope, ...decls.nsLocal } : parentScope;
    const resolvePrefix = (prefix: string): string | undefined => {
      if (prefix === 'xml') return XML_NS_URI;
      if (prefix === 'xmlns') return XMLNS_NS_URI;
      return Object.prototype.hasOwnProperty.call(scope, prefix) ? scope[prefix] : undefined;
    };

    const elSplit = splitQName(name);
    if (!elSplit) {
      this.emitError(`invalid QName "${name}"`);
      return null;
    }
    const elUri = elSplit.prefix === '' ? (scope[''] ?? '') : resolvePrefix(elSplit.prefix);
    if (elUri === undefined) {
      this.emitError(`unbound namespace prefix "${elSplit.prefix}"`);
      return null;
    }

    const attributes = this.resolveNsAttributes(rawAttrs, resolvePrefix);
    if (!attributes) return null;

    return {
      tag: { name, prefix: elSplit.prefix, local: elSplit.local, uri: elUri, ns: decls.nsLocal, attributes, isSelfClosing },
      nextScope: scope,
    };
  }

  private parseStartTag(): void {
    if (this.closedRoot) {
      this.emitError('extra content after closing root element');
      return;
    }
    this.pos += 1; // skip '<'
    this.column += 1;
    const name = this.readName();
    if (!name) {
      this.emitError('expected element name after "<"');
      return;
    }
    this.sawRoot = true;
    this.sawAnyMarkup = true;

    const rawAttrs: RawAttr[] = [];
    const seenAttrNames = new Set<string>();
    let isSelfClosing = false;

    while (this.pos < this.len) {
      const hadWs = this.skipWs();
      if (this.pos >= this.len) {
        this.emitError(`unterminated start tag <${name}>`);
        return;
      }
      const code = this.text.charCodeAt(this.pos);
      if (code === 0x3e) {
        this.pos += 1;
        this.column += 1;
        break;
      }
      if (code === 0x2f) {
        if (this.pos + 1 >= this.len || this.text.charCodeAt(this.pos + 1) !== 0x3e) {
          this.emitError(`expected ">" after "/" in <${name}/>`);
          return;
        }
        this.pos += 2;
        this.column += 2;
        isSelfClosing = true;
        break;
      }
      if (!hadWs) {
        this.emitError(`missing whitespace before attribute in <${name}>`);
        return;
      }
      const attrName = this.readName();
      if (!attrName) {
        this.emitError(`expected attribute name in <${name}>`);
        return;
      }
      if (seenAttrNames.has(attrName)) {
        this.emitError(`duplicate attribute "${attrName}" on <${name}>`);
        return;
      }
      seenAttrNames.add(attrName);
      this.skipWs();
      if (this.pos >= this.len || this.text.charCodeAt(this.pos) !== 0x3d) {
        this.emitError(`expected "=" after attribute "${attrName}"`);
        return;
      }
      this.pos += 1;
      this.column += 1;
      this.skipWs();
      const attrValue = this.parseAttributeValue();
      if (this.hadError) return;
      rawAttrs.push({ name: attrName, value: attrValue });
    }

    let emittedTag: XmlSaxTagPlain | XmlSaxTagNS;
    if (this.xmlns) {
      const built = this.buildNsTag(name, rawAttrs, isSelfClosing);
      if (!built) return;
      emittedTag = built.tag;
      this.stack.push({ name, nsScope: built.nextScope, tag: emittedTag });
      this.handlers.opentag?.(emittedTag);
    } else {
      const attributes: Record<string, string> = {};
      for (const attr of rawAttrs) attributes[attr.name] = attr.value;
      const parentScope = this.stack.length > 0 ? this.stack[this.stack.length - 1].nsScope : { '': '' };
      emittedTag = { name, attributes, isSelfClosing };
      this.stack.push({ name, nsScope: parentScope, tag: emittedTag });
      this.handlers.opentag?.(emittedTag);
    }

    if (isSelfClosing) {
      this.stack.pop();
      this.handlers.closetag?.(emittedTag);
      if (this.stack.length === 0) this.closedRoot = true;
    }
  }

  private parseCloseTag(): void {
    this.pos += 2; // skip '</'
    this.column += 2;
    const name = this.readName();
    if (!name) {
      this.emitError('expected tag name after "</"');
      return;
    }
    this.skipWs();
    if (this.pos >= this.len || this.text.charCodeAt(this.pos) !== 0x3e) {
      this.emitError(`expected ">" in closing tag </${name}>`);
      return;
    }
    this.pos += 1;
    this.column += 1;
    const open = this.stack.pop();
    if (!open || open.name !== name) {
      this.emitError(`unexpected close tag </${name}>${open ? ` (expected </${open.name}>)` : ''}`);
      return;
    }
    this.handlers.closetag?.(open.tag);
    if (this.stack.length === 0) this.closedRoot = true;
  }

  private parseTextSegment(): void {
    const lt = this.text.indexOf('<', this.pos);
    const end = lt === -1 ? this.len : lt;
    if (end === this.pos) return;

    if (this.stack.length === 0) {
      const raw = this.text.slice(this.pos, end);
      for (let i = 0; i < raw.length; i += 1) {
        if (!isXmlWhitespace(raw.charCodeAt(i))) {
          this.advancePos(this.pos + i);
          this.emitError('text data outside of root node');
          return;
        }
      }
      this.advancePos(end);
      return;
    }

    const slice = this.text.slice(this.pos, end);
    const firstAmp = slice.indexOf('&');
    if (firstAmp === -1) {
      const badClose = slice.indexOf(']]>');
      if (badClose !== -1) {
        this.advancePos(this.pos + badClose);
        this.emitError('"]]" followed by ">" is not allowed in character data');
        return;
      }
      this.advancePos(end);
      this.handlers.text?.(slice);
      return;
    }

    let out = '';
    const basePos = this.pos;
    let rel = 0;
    while (rel < slice.length && !this.hadError) {
      const ampRel = slice.indexOf('&', rel);
      const stopRel = ampRel === -1 ? slice.length : ampRel;
      if (stopRel > rel) {
        const piece = slice.slice(rel, stopRel);
        const badClose = piece.indexOf(']]>');
        if (badClose !== -1) {
          this.advancePos(basePos + rel + badClose);
          this.emitError('"]]" followed by ">" is not allowed in character data');
          return;
        }
        this.advancePos(basePos + stopRel);
        out += piece;
      }
      if (ampRel !== -1) {
        out += this.decodeReference(false);
        rel = this.pos - basePos;
      } else {
        rel = slice.length;
      }
    }
    if (!this.hadError && out.length > 0) {
      this.handlers.text?.(out);
    }
  }

  private parseDocument(rawInput: string): void {
    const stripped = rawInput.charCodeAt(0) === 0xfeff ? rawInput.slice(1) : rawInput;
    const normalized = normalizeLineEndings(stripped);
    const badIdx = validateXmlChars(normalized);
    this.text = normalized;
    this.len = normalized.length;
    this.pos = 0;
    this.nextNl = normalized.indexOf('\n');

    if (badIdx !== -1) {
      this.advancePos(badIdx);
      this.emitError(`disallowed XML 1.0 character U+${normalized.codePointAt(badIdx)!.toString(16).toUpperCase().padStart(4, '0')}`);
      return;
    }

    while (this.pos < this.len && !this.hadError) {
      if (this.text.charCodeAt(this.pos) !== 0x3c) {
        this.parseTextSegment();
        continue;
      }
      if (this.pos + 1 >= this.len) {
        this.emitError('unexpected "<" at end of input');
        return;
      }
      const next = this.text.charCodeAt(this.pos + 1);
      if (next === 0x2f) {
        this.parseCloseTag();
      } else if (next === 0x3f) {
        this.parseProcessingInstruction();
      } else if (next === 0x21) {
        if (this.text.startsWith('<!--', this.pos)) this.parseComment();
        else if (this.text.startsWith('<![CDATA[', this.pos)) this.parseCdata();
        else if (this.text.startsWith('<!DOCTYPE', this.pos)) this.parseDoctype();
        else this.emitError('unrecognized markup declaration');
      } else {
        this.parseStartTag();
      }
    }

    if (this.hadError) return;
    if (this.stack.length > 0) {
      this.emitError(`unclosed tag <${this.stack[this.stack.length - 1].name}>`);
      return;
    }
    if (!this.sawRoot) {
      this.emitError('document must contain a root element');
      return;
    }
    this.handlers.end?.();
  }
}
