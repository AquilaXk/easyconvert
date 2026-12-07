import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/png-to-jpg',
  useSearchParams: () => new URLSearchParams('tab=register&error=oauth_denied'),
}));

import LanguageSwitcher from '../src/components/LanguageSwitcher';
import { attrOf, links, renderDom, select } from './helpers/rendered-dom';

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

  it('renders a closed upward popover button with five hidden SSR hrefLang links and marks the active locale', () => {
    const dom = renderDom(createElement(LanguageSwitcher), 'es');
    const [trigger] = select(dom, 'button', 'aria-expanded', 'false');
    expect(trigger).toBeDefined();
    expect(attrOf(trigger, 'aria-label')).toBe('Idioma: Español');

    const [panel] = select(dom, 'div', 'hidden', '');
    expect(panel).toBeDefined();
    expect(attrOf(panel, 'class')).toContain('bottom-full');

    const anchors = select(panel, 'a');
    expect(anchors.map((a) => ({ hrefLang: attrOf(a, 'hreflang'), lang: attrOf(a, 'lang'), current: attrOf(a, 'aria-current') }))).toEqual([
      { hrefLang: 'en', lang: 'en', current: null },
      { hrefLang: 'ko', lang: 'ko', current: null },
      { hrefLang: 'es', lang: 'es', current: 'true' },
      { hrefLang: 'de', lang: 'de', current: null },
      { hrefLang: 'fr', lang: 'fr', current: null },
    ]);
  });
});
