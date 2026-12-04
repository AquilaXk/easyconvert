/*
 * Copied from nodemailer/nodemailer src/base64/index.ts at commit 6be41c7cdcb3b9d696968b04d13ac1a4e390d292 (MIT No Attribution, LICENSE beside this file).
 * Only the functions the SMTP client needs are kept, unchanged; the import paths point at the sibling copies.
 */

/**
 * Encodes a Buffer into a base64 encoded string
 *
 * @param buffer Buffer to convert
 * @returns base64 encoded string
 */
export function encode(buffer: Buffer | string): string {
    if (typeof buffer === 'string') {
        buffer = Buffer.from(buffer, 'utf-8');
    }

    return buffer.toString('base64');
}
