/** Scheduled jobs: hourly migration check, daily approval reminders, hourly Jira repair. */
import { getServices } from './runtime';
import { ensureMigrated } from '../db/migrate';

export async function migrate(): Promise<void> {
  await ensureMigrated();
}

export async function remind(): Promise<void> {
  const services = await getServices();
  await services.sendApprovalReminders();
}

export async function repair(): Promise<void> {
  const services = await getServices();
  await services.repairJiraSync();
}
