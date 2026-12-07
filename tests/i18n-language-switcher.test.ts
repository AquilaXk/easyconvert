import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/png-to-jpg',
  useSearchParams: () => new URLSearchParams('tab=register&error=oauth_denied'),
}));

import LanguageSwitcher from '../src/components/LanguageSwitcher';
import { links, renderDom } from './helpers/rendered-dom';

const EXPECTED_LINKS = [
  { text: 'English', href: '/png-to-jpg?tab=register&error=oauth_denied' },
  { text: '한국어', href: '/ko/png-to-jpg?tab=register&error=oauth_denied' },
  { text: 'Español', href: '/es/png-to-jpg?tab=register&error=oauth_denied' },
  { text: 'Deutsch', href: '/de/png-to-jpg?tab=register&error=oauth_denied' },
  { text: 'Français', href: '/fr/png-to-jpg?tab=register&error=oauth_denied' },
];

/** The language selector opens the same page, query included, in each language. */
describe('the language selector', () => {
  it('links the current page in every language and keeps its query', () => {
    expect(links(renderDom(createElement(LanguageSwitcher), 'en'))).toEqual(EXPECTED_LINKS);
  });

  it('links English at its unprefixed URL from every non-default locale, so the link answers without a redirect', () => {
    for (const locale of ['ko', 'es', 'de', 'fr'] as const) {
      expect(links(renderDom(createElement(LanguageSwitcher), locale)), locale).toEqual(EXPECTED_LINKS);
    }
  });

  it('renders the inline variant for the mobile menu with all five locales', () => {
    expect(links(renderDom(createElement(LanguageSwitcher, { variant: 'inline' }), 'es'))).toEqual(EXPECTED_LINKS);
  });
});
