import { frameOf, type WebRequest } from './access.js';
import { renderPage } from './ui/render.js';

/** Never shows what was sent. After a refused form the way back is to its incident. */
export function errorPage(
  code: string,
  requestId: string,
  request: WebRequest & { params?: { id?: string } },
) {
  const id = request.params?.id ?? '';
  const known = /^[0-9a-f-]{36}$/.test(id) && code !== 'not_found';
  const props = { code, requestId, incident: known ? id : null };
  const frame = { ...frameOf(request), back: '/' };
  return renderPage({ page: 'failure', props }, frame);
}
