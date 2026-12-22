import type { Event } from '../src/events/event.js';
import { stableId, type Target } from './target.js';

/**
 * Turns a Dokploy "custom" build notification into a deploy event, or null when
 * it is not a build of a configured app. `apps` is keyed "project/application".
 *
 * Dokploy sends no deployment ID and no environment. The build time names the
 * release, and the environment comes from `apps`.
 */
export function mapDokployBuild(
  notification: Record<string, unknown>,
  apps: Record<string, Target>,
): Event | null {
  const { type, status, projectName, applicationName, timestamp } =
    notification;
  const app = `${projectName}/${applicationName}`;
  const target = Object.hasOwn(apps, app) && apps[app];
  if (!target || type !== 'build') return null;
  if (status !== 'success' && status !== 'error') return null;

  const time = new Date(String(timestamp));
  if (Number.isNaN(time.getTime())) {
    throw new Error('Dokploy notification has no valid timestamp');
  }
  const iso = time.toISOString();
  return {
    v: 1,
    id: stableId('dp', app, iso),
    kind: 'deploy',
    ...target,
    at: `${iso.slice(0, 19)}Z`,
    data: {
      release: `build-${iso.replace(/[-:.]/g, '')}`,
      status: status === 'success' ? 'success' : 'failed',
    },
  };
}
