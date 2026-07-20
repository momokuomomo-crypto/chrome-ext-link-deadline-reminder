export interface ReminderEntry {
  id: string;
  title: string;
  url: string;
  dueAt: number;
  createdAt: number;
  notifiedAt: number | null;
  acknowledgedAt: number | null;
}

export interface ReminderStorage {
  schemaVersion: 1;
  entries: Record<string, ReminderEntry>;
}
