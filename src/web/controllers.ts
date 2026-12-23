import {
  Body,
  Controller,
  Get,
  Header,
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
import { newToken } from '../tokens.js';
import {
  AccessGuard,
  checkCsrf,
  csrfFor,
  field,
  readToken,
  sessionCookie,
  type WebRequest,
} from './access.js';
import { STYLE, type Viewer } from './layout.js';
import {
  incidentPage,
  listPage,
  loginPage,
  sourcesPage,
  statusPage,
} from './pages.js';
import { Sessions } from './sessions.js';

interface Reply {
  setHeader(name: string, value: string): unknown;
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

  @Get('style.css')
  @Header('Content-Type', 'text/css; charset=utf-8')
  style() {
    return STYLE;
  }

  @Get('login')
  login(@Req() request: WebRequest, @Res() reply: Reply) {
    let token = readToken(request);
    if (!token) {
      token = newToken();
      reply.setHeader('Set-Cookie', sessionCookie(token));
    }
    reply.type('html').send(loginPage(csrfFor(token)));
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
      const page = loginPage(csrfFor(current ?? ''), true);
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
    return listPage(list, services, filter, viewerOf(request));
  }

  @Get('incidents/:id')
  async incident(@Req() request: WebRequest, @Param('id') id: string) {
    return incidentPage(
      await stored(this.reader.detail(id)),
      viewerOf(request),
    );
  }

  @Get('status')
  async status(@Req() request: WebRequest) {
    return statusPage(await stored(this.reader.overview()), viewerOf(request));
  }

  @Get('sources')
  async sources(@Req() request: WebRequest) {
    return sourcesPage(await stored(this.reader.status()), viewerOf(request));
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
