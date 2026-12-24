import type { Event } from '../src/events/event.js';
import { nameOf, stableId, type Target } from './target.js';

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

  const iso = timeOf(timestamp);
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

/** By when the next one has to succeed, besides where it belongs. */
export type BackupTarget = Target & { dueHours: number };

/**
 * Turns the "custom" notification of a database or volume backup into a backup event.
 * `backups` is keyed "project/application/database" or "project/application/volume".
 * What kind of notification it is, Dokploy only shows by the fields it fills.
 */
export function mapDokployBackup(
  notification: Record<string, unknown>,
  backups: Record<string, BackupTarget>,
): Event | null {
  const { projectName, applicationName, databaseName, volumeName } =
    notification;
  const { status, timestamp } = notification;
  const name = databaseName ?? volumeName;
  const key = `${projectName}/${applicationName}/${name}`;
  const target = Object.hasOwn(backups, key) && backups[key];
  if (!target || (status !== 'success' && status !== 'error')) return null;
  const iso = timeOf(timestamp);
  const { service, env, dueHours } = target;
  return {
    v: 1,
    id: stableId('bk', key, iso),
    kind: 'backup',
    ...{ service, env },
    at: `${iso.slice(0, 19)}Z`,
    data: {
      backup: nameOf([String(name)]),
      status: status === 'success' ? 'success' : 'failed',
      dueHours,
    },
  };
}

function timeOf(timestamp: unknown) {
  const time = new Date(String(timestamp));
  if (Number.isNaN(time.getTime())) {
    throw new Error('Dokploy notification has no valid timestamp');
  }
  return time.toISOString();
}
