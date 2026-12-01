import { NextResponse, type NextRequest } from 'next/server';
import type { RoutingConfig } from './routing';

/** Request header passed from middleware to Server Components naming the active locale. */
export const INTL_LOCALE_HEADER = 'X-NEXT-INTL-LOCALE';

const HTTP_TEMPORARY_REDIRECT = 307;

function parseAcceptLanguage(headerValue: string, supported: readonly string[]): string | undefined {
  const candidates: Array<{ tag: string; q: number; index: number }> = [];
  const parts = headerValue.split(',');
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i].trim();
    if (!raw) continue;
    const [rawTag, ...params] = raw.split(';');
    const tag = rawTag.trim().toLowerCase();
    if (!tag || tag === '*') continue;
    let q = 1;
    for (const param of params) {
      const trimmed = param.trim().toLowerCase();
      if (trimmed.startsWith('q=')) {
        const parsed = Number.parseFloat(trimmed.slice(2));
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          q = parsed;
        } else {
          q = 0;
        }
      }
    }
    if (q > 0) {
      candidates.push({ tag, q, index: i });
    }
  }

  candidates.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

  const supportedLower = supported.map((locale) => ({ locale, lower: locale.toLowerCase() }));
  for (const { tag } of candidates) {
    const exact = supportedLower.find((entry) => entry.lower === tag);
    if (exact) return exact.locale;
    const primary = tag.split('-')[0];
    const base = supportedLower.find((entry) => entry.lower === primary || entry.lower.split('-')[0] === primary);
    if (base) return base.locale;
  }
  return undefined;
}

function detectLocale(request: NextRequest, config: RoutingConfig): string {
  if (config.localeDetection === false) return config.defaultLocale;

  if (config.localeCookie !== false) {
    const cookieName = config.localeCookie?.name ?? 'NEXT_LOCALE';
    const cookieLocale = request.cookies.get(cookieName)?.value;
    if (cookieLocale && config.locales.includes(cookieLocale)) {
      return cookieLocale;
    }
  }

  const acceptLanguage = request.headers.get('accept-language');
  if (acceptLanguage) {
    const matched = parseAcceptLanguage(acceptLanguage, config.locales);
    if (matched) return matched;
  }

  return config.defaultLocale;
}

function withLocaleHeaders(request: NextRequest, locale: string): Headers {
  const headers = new Headers(request.headers);
  headers.set(INTL_LOCALE_HEADER, locale);
  return headers;
}

function isMalformedPercentEncoding(pathname: string): boolean {
  try {
    decodeURI(pathname);
    return false;
  } catch {
    return true;
  }
}

export default function createIntlMiddleware<const Locales extends readonly string[]>(
  config: RoutingConfig<Locales>
): (request: NextRequest) => NextResponse {
  const prefixMode = config.localePrefix ?? 'always';

  return function handleIntlRequest(request: NextRequest): NextResponse {
    const pathname = request.nextUrl.pathname;
    const search = request.nextUrl.search;

    if (isMalformedPercentEncoding(pathname)) {
      return NextResponse.next({ request: { headers: new Headers(request.headers) } });
    }

    const [, firstSegment = '', ...restSegments] = pathname.split('/');
    const matchedLocale = config.locales.find((locale) => locale.toLowerCase() === firstSegment.toLowerCase());

    if (matchedLocale) {
      const strippedPath = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';

      if (prefixMode === 'as-needed' && matchedLocale === config.defaultLocale) {
        return NextResponse.redirect(new URL(`${strippedPath}${search}`, request.url), HTTP_TEMPORARY_REDIRECT);
      }

      if (firstSegment !== matchedLocale) {
        const canonicalPath = restSegments.length > 0 ? `/${matchedLocale}/${restSegments.join('/')}` : `/${matchedLocale}`;
        return NextResponse.redirect(new URL(`${canonicalPath}${search}`, request.url), HTTP_TEMPORARY_REDIRECT);
      }

      return NextResponse.next({ request: { headers: withLocaleHeaders(request, matchedLocale) } });
    }

    const locale = detectLocale(request, config);
    const prefixedPath = pathname === '/' ? `/${locale}` : `/${locale}${pathname}`;

    if (prefixMode === 'always' || locale !== config.defaultLocale) {
      return NextResponse.redirect(new URL(`${prefixedPath}${search}`, request.url), HTTP_TEMPORARY_REDIRECT);
    }

    return NextResponse.rewrite(new URL(`${prefixedPath}${search}`, request.url), {
      request: { headers: withLocaleHeaders(request, locale) },
    });
  };
}
