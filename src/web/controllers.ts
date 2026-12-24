import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { RequestError, stored, wantsPage } from '../errors.js';
import { Incidents } from '../incidents/incidents.js';
import { IncidentReader } from '../incidents/read.js';
import { LANGUAGES } from '../language.js';
import { newToken } from '../tokens.js';
import {
  AccessGuard,
  checkCsrf,
  csrfFor,
  field,
  frameOf,
  known,
  ownPath,
  preferenceCookie,
  readToken,
  sessionCookie,
  THEMES,
  type Viewer,
  type WebRequest,
} from './access.js';
import { Sessions } from './sessions.js';
import { renderPage } from './ui/render.js';

interface Reply {
  setHeader(name: string, value: string | string[]): unknown;
  redirect(status: number, path: string): unknown;
  status(code: number): Reply;
  type(name: string): Reply;
  send(body: unknown): unknown;
  json(body: unknown): unknown;
}

/** Login and logout. A stranger gets a token too, so the login form is protected. */
@Controller()
export class SessionController {
  constructor(@Inject(Sessions) private readonly sessions: Sessions) {}

  @Get('login')
  login(@Req() request: WebRequest, @Res() reply: Reply) {
    let token = readToken(request);
    if (!token) {
      token = newToken();
      reply.setHeader('Set-Cookie', sessionCookie(token));
    }
    const props = { csrf: csrfFor(token), failed: false };
    reply
      .type('html')
      .send(renderPage({ page: 'login', props }, frameOf(request)));
  }

  @Post('session')
  async open(
    @Req() request: WebRequest,
    @Body() body: unknown,
    @Res() reply: Reply,
  ) {
    const current = readToken(request);
    checkCsrf(current, body);
    const token = await stored(
      this.sessions.open(
        field(body, 'login'),
        field(body, 'password'),
        current ?? '',
      ),
    );
    if (!token) {
      const props = { csrf: csrfFor(current ?? ''), failed: true };
      const page = renderPage({ page: 'login', props }, frameOf(request));
      reply.status(401).type('html').send(page);
      return;
    }
    reply.setHeader('Set-Cookie', sessionCookie(token));
    reply.redirect(303, '/');
  }

  @Post('logout')
  async close(
    @Req() request: WebRequest,
    @Body() body: unknown,
    @Res() reply: Reply,
  ) {
    const token = readToken(request);
    checkCsrf(token, body);
    await stored(this.sessions.close(token ?? ''));
    reply.setHeader('Set-Cookie', `${sessionCookie('')}; Max-Age=0`);
    reply.redirect(303, '/login');
  }

  /**
   * The language and the theme. Also before login and for a viewer, and without a form
   * token: another site could change only how the pages look.
   */
  @Post('preferences')
  prefer(@Body() body: unknown, @Res() reply: Reply) {
    const language = known(LANGUAGES, field(body, 'lang'));
    const theme = known(THEMES, field(body, 'theme'));
    reply.setHeader('Set-Cookie', [
      ...(language ? [preferenceCookie('lang', language)] : []),
      ...(theme ? [preferenceCookie('theme', theme)] : []),
    ]);
    reply.redirect(303, ownPath(field(body, 'back')));
  }
}

const viewerOf = ({ viewer }: WebRequest): Viewer => {
  if (!viewer) throw new RequestError(401, 'unauthorized');
  return viewer;
};

@Controller()
@UseGuards(AccessGuard)
export class PagesController {
  constructor(
    @Inject(IncidentReader) private readonly reader: IncidentReader,
  ) {}

  @Get()
  async list(
    @Req() request: WebRequest,
    @Query() query: Record<string, unknown>,
  ) {
    const list = await stored(this.reader.list(query));
    const filter = {
      state: field(query, 'state'),
      service: field(query, 'service'),
    };
    const services = await stored(this.reader.services());
    const days = await stored(this.reader.days(query));
    const props = { list, days, services, filter };
    return renderPage({ page: 'incidents', props }, frameOf(request));
  }

  @Get('incidents/:id')
  async incident(@Req() request: WebRequest, @Param('id') id: string) {
    const frame = frameOf(request);
    const incident = await stored(this.reader.detail(id, frame.language));
    const trends = await stored(this.reader.trends(incident));
    const props = { incident, trends };
    return renderPage({ page: 'incident', props }, frame);
  }

  @Get('status')
  async status(@Req() request: WebRequest) {
    const props = await stored(this.reader.overview());
    return renderPage({ page: 'services', props }, frameOf(request));
  }

  @Get('sources')
  async sources(@Req() request: WebRequest) {
    const props = await stored(this.reader.status());
    return renderPage({ page: 'sources', props }, frameOf(request));
  }
}

const versionOf = (body: unknown) => {
  // A form sends text and JSON a number.
  const version = Number(Object(body).version ?? Number.NaN);
  if (!Number.isInteger(version) || version < 1 || version > 2 ** 31 - 2) {
    throw new RequestError(400, 'invalid_version');
  }
  return version;
};

@Controller('v1/incidents')
@UseGuards(AccessGuard)
export class IncidentsController {
  constructor(
    @Inject(IncidentReader) private readonly reader: IncidentReader,
    @Inject(Incidents) private readonly incidents: Incidents,
  ) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return stored(this.reader.list(query));
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return stored(this.reader.detail(id));
  }

  @Get(':id/evidence/:eid')
  evidence(@Param('id') id: string, @Param('eid') eid: string) {
    return stored(this.reader.evidence(id, eid));
  }

  @Post(':id/ack')
  async acknowledge(
    @Req() request: WebRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() reply: Reply,
  ) {
    const { login } = viewerOf(request).user;
    const changed = this.incidents.acknowledge(id, versionOf(body), login);
    answer(request, reply, await stored(changed));
  }

  @Post(':id/close')
  async close(
    @Req() request: WebRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() reply: Reply,
  ) {
    const { login } = viewerOf(request).user;
    const reason = field(body, 'reason');
    const changed = this.incidents.close(id, versionOf(body), reason, login);
    answer(request, reply, await stored(changed));
  }

  @Post(':id/feedback')
  async feedback(
    @Req() request: WebRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() reply: Reply,
  ) {
    const { login } = viewerOf(request).user;
    const opinion = {
      about: field(body, 'about'),
      verdict: field(body, 'verdict'),
      note: field(body, 'note'),
    };
    const saved = this.incidents.feedback(id, versionOf(body), opinion, login);
    answer(request, reply, await stored(saved));
  }
}

/** The sources page and the status page as JSON. */
@Controller('v1/status')
@UseGuards(AccessGuard)
export class StatusController {
  constructor(
    @Inject(IncidentReader) private readonly reader: IncidentReader,
  ) {}

  @Get()
  status() {
    return stored(this.reader.status());
  }

  @Get('services')
  services() {
    return stored(this.reader.overview());
  }
}

/** A form goes back to the page. An API client gets the new version. */
function answer(
  request: WebRequest,
  reply: Reply,
  result: { id: string; state: string; version: number },
) {
  if (wantsPage(request)) reply.redirect(303, `/incidents/${result.id}`);
  else reply.status(200).json(result);
}
