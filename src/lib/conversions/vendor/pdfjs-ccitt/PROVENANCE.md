# CCITT fax decoder of pdf.js (vendored)

- Source: https://github.com/mozilla/pdf.js, `src/core/ccitt.js` (`CCITTFaxDecoder`), the file pdf.js decoded CCITT Group 3 and Group 4 pictures of PDF files with until its removal.
- Commit: `fe48736846e2043696738bd54435ebb5ab24ecff` (the last commit of `main` that holds the file, 2026-04-21; the next commit, `a6988582d22488021734027cd05358e04a3cda05`, "Replace the CCITT and JBig2 fallback decoders with a JS version of the PDFium decoder", deletes it).
- Why not the tag of `pdfjs-dist`: the tag `v6.3.289` (commit `1c8020a7d4e43668ac287a3ecf9a8dbea17e4c56`) that the repository depends on has no `src/core/ccitt.js`: its CCITT pictures go to `external/jbig2/jbig2.wasm`, the PDFium fax decoder compiled to WebAssembly, and `src/core/jbig2_ccittFax.js` only calls it. The JavaScript decoder is the one the same project used before that change; it needs no WebAssembly module and no pdf.js internals.
- Licence: Apache License 2.0, Copyright 2012 Mozilla Foundation. The second header of the file states that the CCITT stream is "a JavaScript port of XPDF's implementation, made available under the Apache 2.0 open source license" (Copyright 1996-2003 Glyph & Cog, LLC). The licence text is `LICENSE` next to this file (`LICENSE` of pdf.js at the same commit).
- Files copied byte for byte, in the commit that adds this directory:

```
8980bb0c99f970579d9241f5458f3e946d6811658ef12e8f1b3acf7994414f43  ccitt.js
0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594  LICENSE
```

- The file imports `FormatError` and `info` from `../shared/util.js` of pdf.js, which this repository does not have: the copy is not imported by anything until the commit that makes it TypeScript. Local changes are listed under "Local changes" below, each made in a commit after the copy.

## Local changes

None yet.
