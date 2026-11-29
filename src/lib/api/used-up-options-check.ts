import type { NextResponse } from 'next/server';
import { isConversionOptionsObject } from '../conversions/options-guard';
import { boundedJsonFieldProblem, parseBoundedJsonField } from './json-body-bounds';
import { fileSentAsText, formText, isMultipartBody, readMultipartForm, releaseMultipartForm } from './multipart-body';
import { parseContentLength, SMALL_REQUEST_BODY_MAX_BYTES } from './request-body-limit';

const OPTIONS_FIELD = 'options';

/**
 * The refusal for a request whose `options` field is malformed, asked of a caller whose credits for the day are used up and
 * whose answer is 429 unless this returns one (docs/policy-decisions.md, entry 477). A request with malformed options is a
 * client error, not a conversion, so it is answered 400 whatever the credits: it never needed one. The 429 gate keeps its
 * place in front of the body (entry 416) for every body that is not small: only a body that declares a length of at most
 * `SMALL_REQUEST_BODY_MAX_BYTES` is read, so a caller without credits cannot make the server spill more than that. A body
 * without a declared length (chunked), a body that is not multipart, a form that cannot be read, and options that parse
 * return undefined, and the caller answers the 429 it was about to send. Nothing is reserved, held or charged here, and the
 * scratch files of the form are removed before this returns.
 *
 * `invalid` builds the 400 in the shape of the route; the options field that is too large for a JSON field is the 413 of
 * every route (`boundedJsonFieldProblem`).
 */
export async function malformedOptionsRefusal(
  req: Request,
  instanceUri: string,
  invalid: (detail: string) => NextResponse,
  headers?: Record<string, string>
): Promise<NextResponse | undefined> {
  if (!isMultipartBody(req)) return undefined;
  const declared = parseContentLength(req.headers.get('content-length'));
  if (declared.kind !== 'bytes' || declared.bytes > SMALL_REQUEST_BODY_MAX_BYTES) return undefined;
  try {
    const body = await readMultipartForm(req);
    if (body.malformed) return undefined;
    if (fileSentAsText(body.form, [OPTIONS_FIELD])) return invalid('The "options" field must be text, not a file.');
    const raw = formText(body.form, OPTIONS_FIELD);
    if (!raw?.trim()) return undefined;
    const parsed = parseBoundedJsonField(raw);
    if (!parsed.ok) {
      return parsed.kind === 'invalid_json'
        ? invalid('Invalid JSON format for "options" parameter.')
        : boundedJsonFieldProblem(OPTIONS_FIELD, parsed.kind, instanceUri, headers);
    }
    return isConversionOptionsObject(parsed.value) ? undefined : invalid('The "options" field must be a JSON object.');
  } catch {
    // A body that fails to read (an abort, a bound of the parser) is not a verdict on the options: the 429 stands.
    return undefined;
  } finally {
    await releaseMultipartForm(req);
  }
}
