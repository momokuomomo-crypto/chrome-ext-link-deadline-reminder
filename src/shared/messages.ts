import type { ReminderEntry } from "./types";

export type Request =
  | { type: "REGISTER"; title: string; url: string; dueAt: number }
  | { type: "ACKNOWLEDGE"; id: string }
  | { type: "DELETE"; id: string }
  | { type: "DELETE_ACKNOWLEDGED_HISTORY" };

export type Response =
  | { type: "REGISTER_RESULT"; status: "registered"; entry: ReminderEntry }
  | {
      type: "REGISTER_RESULT";
      status: "invalid";
      reason: "invalid-url" | "invalid-date" | "past-date" | "quota-exceeded";
    }
  | { type: "MUTATION_RESULT"; ok: true }
  | { type: "MUTATION_RESULT"; ok: false; error: string };
