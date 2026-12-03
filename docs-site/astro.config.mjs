// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import internalLinks from "./src/integrations/internal-links.mjs";
import rehypeBasePath from "./src/integrations/rehype-base-path.mjs";
import rehypeTableWrap from "./src/integrations/rehype-table-wrap.mjs";
import { codeBlockLocale } from "./src/data/code-block-locale";

// Canonical GitHub Pages project URL. The site is served under /easyconvert, so
// Starlight, raw head assets, and Markdown links all emit the /easyconvert prefix.
const SITE_ORIGIN = "https://aquilaxk.github.io";
const BASE_PATH = "/easyconvert";
const SITE_URL = `${SITE_ORIGIN}${BASE_PATH}`;

// NOTE: the WebSite / SoftwareApplication JSON-LD deliberately does NOT live here.
// Google only reads site-name markup from the home page of a site, and a global
// `head` entry would replay one `#website` entity (with the root `url`) on every
// docs page and every locale. The markup is emitted once per locale home page from
// `src/components/SiteJsonLd.astro`.

export default defineConfig({
  site: SITE_ORIGIN,
  base: BASE_PATH,
  trailingSlash: "ignore",
  markdown: {
    rehypePlugins: [[rehypeBasePath, BASE_PATH], rehypeTableWrap],
  },
  // lightningcss merges animation-timeline into the `animation` shorthand,
  // which Chrome cannot parse, so the scroll-driven animations die silently.
  vite: { build: { cssMinify: "esbuild" } },
  integrations: [
    starlight({
      title: "EasyConvert",
      description:
        "The open-source file conversion service with a web app and an HTTP API.",
      tagline: "The open-source file conversion service with a web app and an HTTP API.",
      logo: {
        light: "./src/assets/logo-light.svg",
        dark: "./src/assets/logo-dark.svg",
        replacesTitle: false,
      },
      favicon: "/favicon.ico",
      customCss: [
        "@fontsource-variable/geist",
        "@fontsource-variable/geist-mono",
        "wanted-sans/fonts/webfonts/variable/split/WantedSansVariable.css",
        "./src/styles/custom.css",
        "./src/styles/site-theme.css",
      ],
      components: {
        Header: "./src/components/Header.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      head: [
        // Google favicon guidelines: PNG at a multiple of 48px, exposed via rel="icon".
        { tag: "link", attrs: { rel: "icon", type: "image/png", sizes: "192x192", href: `${BASE_PATH}/favicon.png` } },
        // The app's own icon as a vector; browsers that understand SVG icons prefer it.
        { tag: "link", attrs: { rel: "icon", type: "image/svg+xml", href: `${BASE_PATH}/favicon.svg` } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: `${BASE_PATH}/favicon.png` } },
        { tag: "meta", attrs: { property: "og:image", content: `${SITE_URL}/og.png` } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        { tag: "meta", attrs: { name: "twitter:image", content: `${SITE_URL}/og.png` } },
        { tag: "meta", attrs: { name: "color-scheme", content: "light dark" } },
        { tag: "meta", attrs: { name: "theme-color", media: "(prefers-color-scheme: light)", content: "#ffffff" } },
        { tag: "meta", attrs: { name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0a0a0a" } },
      ],
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/AquilaXk/easyconvert" },
      ],
      editLink: {
        baseUrl: "https://github.com/AquilaXk/easyconvert/edit/main/docs-site/",
      },
      lastUpdated: true,
      expressiveCode: { getBlockLocale: ({ file }) => codeBlockLocale(file) },
      // English at the site root, Korean under /ko: the two UI locales of the app.
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ko: { label: "한국어", lang: "ko" },
      },
      sidebar: [
        {
          label: "Getting Started",
          translations: { ko: "시작하기" },
          items: [
            { label: "API", translations: { ko: "API" }, slug: "getting-started/api" },
            { label: "Self-hosting", translations: { ko: "직접 운영하기" }, slug: "getting-started/self-hosting" },
          ],
        },
        {
          label: "Reference",
          translations: { ko: "레퍼런스" },
          items: [
            { label: "Formats", translations: { ko: "포맷" }, slug: "reference/formats" },
            { label: "Architecture", translations: { ko: "아키텍처" }, slug: "reference/architecture" },
          ],
        },
        {
          label: "Project",
          translations: { ko: "프로젝트" },
          items: [
            { label: "Security and Privacy", translations: { ko: "보안과 개인정보" }, slug: "project/security" },
            { label: "License", translations: { ko: "라이선스" }, slug: "project/license" },
          ],
        },
      ],
    }),
    // Runs after Starlight has written the site: refuses a build with a broken internal link.
    internalLinks(),
  ],
});
