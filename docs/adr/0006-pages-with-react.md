# The pages are drawn by React on the server, and run one script

The pages were HTML from template strings, without a script. They grew to six pages with tables, forms and
filters, all in Persian. The maintainer chose the design system and the components of
[beUI](https://beui.dev), which are React components with Tailwind and Motion, two languages, and a light and
a dark theme.

The NestJS process still draws every page, now with React, and the browser continues from the same markup.
The parts of beUI in use are copied into `src/web/ui/beui`, as beUI intends, and two charts of
[EvilCharts](https://evilcharts.com) into `src/web/ui/evilcharts`. Everything the pages need is bundled by
the build, so the image installs no package for them.

## Considered options

- **A separate front end, such as Next.js.** A second process and a public API for what only the pages read.
  RASADIX stays one process.
- **Only the looks of beUI, on the old templates.** No script, but every component would be ours to imitate.
- **React in the browser alone.** An empty page until the script runs, or when it does not.
- **React on the server, continued in the browser (chosen).**

## Consequences

- The policy of the pages now allows scripts, and only files of RASADIX itself: `script-src 'self'`.
  A script inside a page does not run, so text of others that slips into the markup cannot act. Styles set on
  an element are allowed, because Motion moves things with them.
- Reading, signing in, closing and feedback work without the script. It adds filters that need no
  reload, copying and motion.
- The language and the theme are two readable cookies. They say nothing about the person, so changing
  them needs no form token, and it works before login.
- The words of a page are written once for each language, and the type checker wants both. The API and the
  notifications stay Persian.
- Who updates React, Motion or Tailwind has to look at the pages again. The tests read the markup, not the looks.
