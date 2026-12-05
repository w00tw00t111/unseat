// Reports service. Contract only in Step 1; built on Day 2 (Step 9).

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { NotImplemented } from "./shared";

export const RunReportInput = z.object({
  metric: z.string().min(1),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  // Any field, built-in or custom (Rule 7).
  groupBy: z.string().optional(),
  filters: z.record(z.string(), z.unknown()).default({}),
});

export type ReportResult = {
  metric: string;
  rows: { group: string | null; value: number }[];
};

export async function run(actor: Actor, input: z.input<typeof RunReportInput>): Promise<ReportResult> {
  void actor;
  void input;
  throw new NotImplemented("reports.run");
}
