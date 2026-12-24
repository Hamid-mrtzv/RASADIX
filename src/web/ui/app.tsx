import type { ComponentProps, ReactNode } from 'react';
import type { Language } from '../../language.js';
import type { Viewer } from '../access.js';
import { LanguageProvider, WORDS } from './language.js';
import { Failure } from './pages/failure.js';
import { Incident } from './pages/incident.js';
import { Incidents } from './pages/incidents.js';
import { Login } from './pages/login.js';
import { Services } from './pages/services.js';
import { Sources } from './pages/sources.js';
import { Shell } from './shell.js';

const PAGES = {
  login: Login,
  incidents: Incidents,
  incident: Incident,
  services: Services,
  sources: Sources,
  failure: Failure,
};
type Pages = typeof PAGES;

/** One page and exactly what it shows, as it goes to the browser. */
export type View = {
  [K in keyof Pages]: {
    page: K;
    props: Omit<ComponentProps<Pages[K]>, 'viewer'>;
  };
}[keyof Pages];

export type AppProps = View & {
  language: Language;
  back: string;
  viewer?: Viewer;
};

export function titleOf(view: View, language: Language) {
  const { shell, login, error, incident, brand } = WORDS[language];
  const title =
    view.page === 'incident'
      ? incident.title(view.props.incident.service)
      : { ...shell, login: login.title, failure: error.title }[view.page];
  return `${title} | ${brand}`;
}

export function App({ language, back, viewer, page, props }: AppProps) {
  const Page = PAGES[page] as (
    props: object & { viewer?: Viewer },
  ) => ReactNode;
  return (
    <LanguageProvider value={language}>
      <Shell page={page} back={back} viewer={viewer}>
        <Page {...props} viewer={viewer} />
      </Shell>
    </LanguageProvider>
  );
}
