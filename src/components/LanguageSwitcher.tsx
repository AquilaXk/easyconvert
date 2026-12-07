'use client';

import React, { Suspense } from 'react';
import NextLink from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Popover, PopoverBackdrop, PopoverButton, PopoverPanel } from '@headlessui/react';
import { ChevronUp, Globe } from 'lucide-react';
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

function LanguageLinks({
  query,
  label,
  onSelect,
}: Readonly<{ query: string; label: string; onSelect?: () => void }>) {
  const locale = useLocale() as AppLocale;
  const pathname = usePathname() ?? '/';
  const hrefIn = (target: AppLocale) => {
    const localized = getPathname({ href: pathname, locale: target });
    return query ? `${localized}?${query}` : localized;
  };

  return (
    <ul aria-label={label} className="flex flex-col">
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
              className={`focus-inset rounded-none w-full px-5 min-h-[38px] md:min-h-[32px] inline-flex items-center text-sm whitespace-nowrap transition-colors ${
                isCurrent
                  ? 'bg-rule/55 dark:bg-rule font-medium text-ink forced-colors:underline forced-colors:decoration-2 forced-colors:underline-offset-4'
                  : 'font-normal text-ink-2 hover:bg-rule/30 dark:hover:bg-rule/55 hover:text-ink'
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

function LanguageLinksWithQuery({ label, onSelect }: Readonly<{ label: string; onSelect?: () => void }>) {
  return <LanguageLinks query={useSearchParams()?.toString() ?? ''} label={label} onSelect={onSelect} />;
}

/**
 * Footer language switcher linking the current page (query included) in every locale at its canonical URL (English
 * unprefixed). First visits negotiate from `Accept-Language` on `/`; selecting a locale here writes the session
 * locale cookie so subsequent root visits keep that choice. Uses `@headlessui/react` `Popover` (`unmount={false}`)
 * opening upward from the footer while keeping all `<a hrefLang>` links in the SSR DOM for crawlers (policy decision 549).
 */
export default function LanguageSwitcher({ className = '' }: Readonly<{ className?: string }>) {
  const t = useTranslations('languageSwitcher');
  const locale = useLocale() as AppLocale;
  const label = t('label');

  return (
    <Popover className={`relative inline-flex items-center ${className}`.trim()}>
      {({ open, close }) => (
        <>
          <PopoverBackdrop aria-hidden="true" className="fixed inset-0 z-40" />

          <PopoverButton
            aria-label={t('currentLabel', { language: LANGUAGE_NAMES[locale] })}
            className={`group min-h-[44px] px-2.5 inline-flex items-center gap-2 rounded-xs bg-transparent text-sm font-normal whitespace-nowrap transition-colors cursor-pointer hover:text-ink ${
              open ? 'relative z-50 text-ink' : 'text-ink-2'
            }`}
          >
            <Globe
              aria-hidden="true"
              className={`size-4 shrink-0 transition-colors ${open ? 'text-ink' : 'text-ink-3 group-hover:text-ink-2'}`}
            />
            <span lang={locale}>{LANGUAGE_NAMES[locale]}</span>
            <ChevronUp
              aria-hidden="true"
              className={`size-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            />
          </PopoverButton>

          <PopoverPanel
            unmount={false}
            className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 md:left-auto md:translate-x-0 md:right-0 min-w-[170px] rounded-xs bg-surface text-ink border border-rule shadow-elev-2 z-50"
          >
            <div className="max-h-[max(4rem,calc(100dvh-8.5rem))] overflow-y-auto py-2">
              <Suspense fallback={<LanguageLinks query="" label={label} onSelect={close} />}>
                <LanguageLinksWithQuery label={label} onSelect={close} />
              </Suspense>
            </div>
            <svg
              aria-hidden="true"
              width="16"
              height="9"
              viewBox="0 0 16 9"
              fill="none"
              className="pointer-events-none overflow-visible absolute top-full left-1/2 -translate-x-1/2 md:left-auto md:translate-x-0 md:right-2"
            >
              <path d="M0.5 -1 H15.5 V0.5 L8 8 L0.5 0.5 Z" className="fill-surface forced-colors:fill-[Canvas]" />
              <path d="M0 0.5 H0.5 L8 8 L15.5 0.5 H16" className="stroke-rule forced-colors:stroke-[CanvasText]" strokeWidth="1" />
            </svg>
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
}
