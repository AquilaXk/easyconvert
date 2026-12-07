'use client';

import React, { Suspense, useEffect, useId, useRef, useState } from 'react';
import NextLink from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useLocale, useTranslations } from '#intl';
import { getPathname, usePathname } from '@/i18n/navigation';
import { LOCALE_COOKIE, routing, type AppLocale } from '@/i18n/routing';

/** Each language is named in itself, so a reader finds theirs whatever the page's language is. */
const LANGUAGE_NAMES: Readonly<Record<AppLocale, string>> = {
  en: 'English',
  ko: '한국어',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
};

/** Remembers the chosen language, so the root opens in it next time. */
function rememberLocale(locale: AppLocale): void {
  document.cookie = `${LOCALE_COOKIE.name}=${locale}; path=/; samesite=${LOCALE_COOKIE.sameSite}`;
}

type SwitcherVariant = 'menu' | 'inline';

function LanguageLinks({
  query,
  variant,
  onSelect,
}: Readonly<{ query: string; variant: SwitcherVariant; onSelect?: () => void }>) {
  const locale = useLocale() as AppLocale;
  const pathname = usePathname() ?? '/';
  const hrefIn = (target: AppLocale) => {
    const localized = getPathname({ href: pathname, locale: target });
    return query ? `${localized}?${query}` : localized;
  };

  if (variant === 'inline') {
    return (
      <ul className="flex flex-wrap items-center gap-1">
        {routing.locales.map((target) => {
          const isCurrent = target === locale;
          return (
            <li key={target} className="flex items-center">
              <NextLink
                href={hrefIn(target)}
                hrefLang={target}
                prefetch={isCurrent ? undefined : false}
                onClick={isCurrent ? undefined : () => rememberLocale(target)}
                lang={target}
                aria-current={isCurrent ? 'true' : undefined}
                className={`min-h-[44px] px-2.5 inline-flex items-center rounded-sm text-sm transition-colors ${
                  isCurrent ? 'font-medium text-ink bg-sunken/70' : 'font-normal text-ink-3 hover:text-ink hover:bg-sunken/50'
                }`}
              >
                {LANGUAGE_NAMES[target]}
              </NextLink>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <ul className="py-1">
      {routing.locales.map((target) => {
        const isCurrent = target === locale;
        return (
          <li key={target}>
            <NextLink
              href={hrefIn(target)}
              hrefLang={target}
              prefetch={isCurrent ? undefined : false}
              onClick={() => {
                if (!isCurrent) rememberLocale(target);
                onSelect?.();
              }}
              lang={target}
              aria-current={isCurrent ? 'true' : undefined}
              className={`min-h-[44px] w-full px-3 inline-flex items-center justify-between gap-3 text-sm transition-colors hover:bg-sunken/50 ${
                isCurrent ? 'font-medium text-ink' : 'font-normal text-ink-2 hover:text-ink'
              }`}
            >
              <span>{LANGUAGE_NAMES[target]}</span>
              {isCurrent && <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />}
            </NextLink>
          </li>
        );
      })}
    </ul>
  );
}

function LanguageLinksWithQuery({ variant, onSelect }: Readonly<{ variant: SwitcherVariant; onSelect?: () => void }>) {
  return <LanguageLinks query={useSearchParams()?.toString() ?? ''} variant={variant} onSelect={onSelect} />;
}

/**
 * Links to the current page, query included, in every language, at the URL that language has (English unprefixed, so no
 * link answers with a redirect). A link to another language writes the locale cookie when followed, so the root opens in
 * the chosen language next time. The desktop variant uses a WAI-ARIA disclosure button so the header stays compact with
 * five locales, while keeping the links in the SSR DOM for crawlers and keeping Escape/focus-out dismissal accessible.
 * The query is known only in the browser, so a prerendered page links the path alone until it loads (the Suspense boundary
 * keeps the page static).
 */
export default function LanguageSwitcher({
  className = '',
  variant = 'menu',
}: Readonly<{ className?: string; variant?: SwitcherVariant }>) {
  const t = useTranslations('languageSwitcher');
  const locale = useLocale() as AppLocale;
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!isOpen) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (containerRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setIsOpen(false);
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('focusin', handleFocusIn);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  if (variant === 'inline') {
    return (
      <nav aria-label={t('label')} className={className}>
        <Suspense fallback={<LanguageLinks query="" variant="inline" />}>
          <LanguageLinksWithQuery variant="inline" />
        </Suspense>
      </nav>
    );
  }

  return (
    <nav aria-label={t('label')} className={`relative ${className}`.trim()}>
      <div ref={containerRef} className="relative">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((open) => !open)}
          aria-expanded={isOpen}
          aria-controls={panelId}
          aria-label={t('currentLabel', { language: LANGUAGE_NAMES[locale] })}
          className={`min-h-[44px] px-2.5 inline-flex items-center gap-1.5 rounded-xs text-sm font-medium transition-colors cursor-pointer hover:text-ink hover:bg-sunken/50 ${
            isOpen ? 'text-ink bg-sunken/50' : 'text-ink-2'
          }`}
        >
          <Globe aria-hidden="true" className="size-4 shrink-0" />
          <span lang={locale}>{LANGUAGE_NAMES[locale]}</span>
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 shrink-0 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>

        <div
          id={panelId}
          hidden={!isOpen}
          className="absolute right-0 top-full mt-1 min-w-[10rem] rounded-xs bg-surface text-ink border border-rule shadow-elev-2 z-50"
        >
          <Suspense fallback={<LanguageLinks query="" variant="menu" onSelect={() => setIsOpen(false)} />}>
            <LanguageLinksWithQuery variant="menu" onSelect={() => setIsOpen(false)} />
          </Suspense>
        </div>
      </div>
    </nav>
  );
}
