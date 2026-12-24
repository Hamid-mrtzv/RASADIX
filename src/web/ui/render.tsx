import { MotionConfig } from 'motion/react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import type { Language } from '../../language.js';
import type { Viewer } from '../access.js';
import { App, type AppProps, titleOf, type View } from './app.js';

/** Changes with the content of the assets. The build fills it in. */
declare const ASSETS_VERSION: string;

const asset = (name: string) => `/assets/${name}?v=${ASSETS_VERSION}`;
const FONTS: Record<Language, string[]> = {
  fa: ['vazirmatn-arabic.woff2', 'vazirmatn-latin.woff2'],
  en: ['inter-latin.woff2', 'plus-jakarta-sans-latin.woff2'],
};

/** A page as it was before JSON turned its dates into text. */
export type Shown = {
  page: View['page'];
  props: object;
};

export interface Frame {
  language: Language;
  /** Null follows the system. */
  theme: 'light' | 'dark' | null;
  back: string;
  viewer?: Viewer;
}

/**
 * The whole document. It is complete without the script, which reads the same data
 * from the page and adds what moves.
 */
export function renderPage(view: Shown, { theme, ...frame }: Frame): string {
  // Written into HTML, where "<" could end the element.
  const data = JSON.stringify({ ...view, ...frame }).replaceAll('<', '\\u003c');
  // From the same text as the browser, so both draw the same page.
  const props: AppProps = JSON.parse(data);
  const { language } = props;
  const app = renderToString(
    <MotionConfig reducedMotion="user">
      <App {...props} />
    </MotionConfig>,
  );
  return `<!doctype html>${renderToStaticMarkup(
    <html
      lang={language}
      dir={language === 'fa' ? 'rtl' : 'ltr'}
      className={theme ?? undefined}
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{titleOf(props, language)}</title>
        <link rel="icon" href={asset('icon.svg')} type="image/svg+xml" />
        {FONTS[language].map((font) => (
          <link
            key={font}
            rel="preload"
            href={`/assets/${font}`}
            as="font"
            type="font/woff2"
            crossOrigin=""
          />
        ))}
        <link rel="stylesheet" href={asset('app.css')} />
        <script type="module" src={asset('app.js')} />
      </head>
      <body>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: React wrote it */}
        <div id="root" dangerouslySetInnerHTML={{ __html: app }} />
        <script
          id="data"
          type="application/json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: "<" is escaped above
          dangerouslySetInnerHTML={{ __html: data }}
        />
      </body>
    </html>,
  )}`;
}
