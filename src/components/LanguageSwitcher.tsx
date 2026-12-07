'use client';

import React, { Suspense } from 'react';
import NextLink from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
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
                className={`min-h-[44px] px-2 inline-flex items-center rounded-xs border text-sm transition-colors ${
                  isCurrent
                    ? 'border-rule bg-surface font-medium text-ink'
                    : 'border-transparent font-normal text-ink-2 hover:text-ink hover:bg-surface/60'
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
    <ul className="flex flex-col gap-0.5">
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
              className={`min-h-[32px] w-full px-2.5 py-1.5 rounded-xs inline-flex items-center justify-between gap-2 text-sm transition-colors ${
                isCurrent
                  ? 'bg-sunken font-medium text-ink'
                  : 'font-normal text-ink-2 hover:bg-sunken/70 hover:text-ink'
              }`}
            >
              <span>{LANGUAGE_NAMES[target]}</span>
              {isCurrent && <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent-ink" />}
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
 * the chosen language next time. The desktop variant uses `@headlessui/react` `Popover` (`unmount={false}`) to keep the
 * header compact with five locales while keeping all `hrefLang` links in the SSR DOM for crawlers (policy decision 549).
 * The query is known only in the browser, so a prerendered page links the path alone until it loads (the Suspense boundary
 * keeps the page static).
 */
export default function LanguageSwitcher({
  className = '',
  variant = 'menu',
}: Readonly<{ className?: string; variant?: SwitcherVariant }>) {
  const t = useTranslations('languageSwitcher');
  const locale = useLocale() as AppLocale;

  if (variant === 'inline') {
    return (
      <nav aria-label={t('label')} className={className}>
        <div className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
          <Globe aria-hidden="true" className="size-3.5 shrink-0" />
          <span>{t('label')}</span>
        </div>
        <Suspense fallback={<LanguageLinks query="" variant="inline" />}>
          <LanguageLinksWithQuery variant="inline" />
        </Suspense>
      </nav>
    );
  }

  return (
    <nav aria-label={t('label')} className={`relative ${className}`.trim()}>
      <Popover className="relative h-full flex items-center">
        {({ open, close }) => (
          <>
            <PopoverButton
              aria-label={t('currentLabel', { language: LANGUAGE_NAMES[locale] })}
              className={`group px-2.5 py-1.5 inline-flex items-center gap-1.5 rounded-xs text-sm font-medium transition-colors cursor-pointer hover:text-ink hover:bg-sunken/50 ${
                open ? 'text-ink bg-sunken/50' : 'text-ink-2'
              }`}
            >
              <Globe
                aria-hidden="true"
                className={`size-3.5 shrink-0 transition-colors ${open ? 'text-ink-2' : 'text-ink-3 group-hover:text-ink-2'}`}
              />
              <span lang={locale}>{LANGUAGE_NAMES[locale]}</span>
              <ChevronDown
                aria-hidden="true"
                className={`size-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
              />
            </PopoverButton>

            <PopoverPanel
              unmount={false}
              className="absolute right-0 top-full mt-1 w-40 rounded-xs bg-surface text-ink border border-rule dark:border-rule-strong/60 shadow-elev-2 p-1 z-50"
            >
              <Suspense fallback={<LanguageLinks query="" variant="menu" onSelect={close} />}>
                <LanguageLinksWithQuery variant="menu" onSelect={close} />
              </Suspense>
            </PopoverPanel>
          </>
        )}
      </Popover>
    </nav>
  );
}
