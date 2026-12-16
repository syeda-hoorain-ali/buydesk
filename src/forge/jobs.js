/** Scheduled jobs: hourly migration check, daily approval reminders, hourly Jira repair. */
import { getServices } from './runtime.js';
import { ensureMigrated } from '../db/migrate.js';

export async function migrate() {
  await ensureMigrated();
}

export async function remind() {
  const services = await getServices();
  await services.sendApprovalReminders();
}

export async function repair() {
  const services = await getServices();
  await services.repairJiraSync();
}
