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

- The file imports `FormatError` and `info` from `../shared/util.js` of pdf.js, which this repository does not have: the byte copy `ccitt.js` was not imported by anything and the next commit made it `ccitt.ts`. Local changes are listed under "Local changes" below, each made in a commit after the copy.

## Local changes

- `ccitt.js` became `ccitt.ts` (`git diff -M` of the commit shows the changes): the tables, the class fields and the parameters have types; the two `typedef`s of the source are the interfaces `CCITTFaxDecoderSource` and `CCITTFaxDecoderOptions`.
- The import of `FormatError` and `info` is gone. `FormatError` becomes `CcittFaxError` (also thrown for options the decoder refuses); the nine `info(...)` log calls become `_report(...)`, which counts them in `badCodes`. The `typeof this.outputBits !== "number"` check of `readNextChar` is dropped: the field is typed.
- The constructor refuses `Columns` that is not an integer from 1 to `CCITT_MAX_COLUMNS` (65,535, the 16-bit column count of a W2D picture; the decoder allocates two arrays of that width), `Rows` below 0 and a `K` that is not an integer, with `CcittFaxError`.
- `readNextChar` returns -1 for `eof` only once the bytes of the row in progress are given (`this.eof && this.outputBits === 0`, `this.eof` in the source). The decoder sets `eof` when the data ends at the end of a row, which is what a strip with no end-of-block code does (the Group 3 strips of libtiff, a Group 4 strip without EOFB), and the source then lost the rest of that last row. In a Group 4 stream with `EndOfLine` off an end-of-line code after a row is the start of the end-of-block code, so `eof` is set there too: the source went on to decode a row from the code and handed it out.
- `StartAtFirstBit` (an option, default off) keeps the constructor from skipping the zero bits and the end-of-line code at the start; `readBits`, `hasBits` and `readRunLengthRow` are new methods. They read the Group 3X rasters of W2D, which are rows of one-dimensional runs behind a 2-bit method, bit after bit with no end-of-line codes and no byte alignment (`readRunLengthRow` is the one-dimensional branch of `readNextChar`).
- The rest of the decoding code (the code readers and the tables) is not changed.
