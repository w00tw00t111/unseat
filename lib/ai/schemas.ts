// The structured output each AI pipeline step must return (prod Section 10).
//
// The model never acts directly. It only returns one of these objects; our
// code validates it with zod and then decides what to apply (Rule 8).
//
// Why `.nullable()` instead of `.optional()`: OpenAI's strict structured
// output requires every key to be present. "No value" is sent as null.
// Why custom values are a list of {key, value} strings instead of an object:
// free-form objects are poorly supported by structured output on both
// providers. We convert and validate each value against its field definition.

import { z } from "zod";
import { TICKET_PRIORITIES } from "@/lib/db/schema/enums";

export const PIPELINE_STEPS = ["triage", "summary", "related", "kb_search", "answer", "draft"] as const;
export type PipelineStep = (typeof PIPELINE_STEPS)[number];

/**
 * Every step name an ai_runs row may carry: the pipeline steps, the pipeline's
 * "reply" (an auto-sent answer), and the on-demand helpers agents click.
 */
export const AI_RUN_STEPS = [...PIPELINE_STEPS, "reply", "summary_on_demand", "improve_reply"] as const;
export type AiRunStep = (typeof AI_RUN_STEPS)[number];

// Step 1: triage.
export const TriageOutput = z.object({
  category: z.string().max(60).nullable().describe("Short category such as Hardware, Access, Network, How-to"),
  priority: z.enum(TICKET_PRIORITIES),
  urgency_reason: z.string().max(300).describe("One sentence explaining the priority"),
  language: z.string().max(20).describe("Language of the customer email, e.g. en, de"),
  custom: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .max(20)
    .describe("Values for the listed fillable fields only; omit fields you are unsure about"),
  search_query: z.string().max(200).describe("The customer's question rewritten as a short search query"),
  department_id: z
    .string()
    .max(80)
    .nullable()
    .describe("Id of the department whose work this is, from the Departments list; null when no list is given or you are unsure"),
  // Multi-issue emails (v1.3). The code keeps an issue only if its excerpt is
  // copied word for word from the email (lib/ai/split-guard.ts), so a split
  // ticket always quotes the requester, never text the model wrote.
  issues: z
    .array(
      z.object({
        title: z.string().max(120).describe("A short ticket subject for this request"),
        excerpt: z.string().max(4000).describe("The exact sentences of the email about this request, copied word for word"),
        category: z.string().max(60).nullable(),
        priority: z.enum(TICKET_PRIORITIES).nullable(),
      }),
    )
    .max(5)
    .describe("Separate, unrelated requests in the email, in order. One item (or none) when it asks for one thing"),
});
export type TriageOutput = z.infer<typeof TriageOutput>;
export type TriageIssue = TriageOutput["issues"][number];

// Step "related" (v1.3): likely duplicates among the candidates we found in SQL.
// Only numbers from the candidate list count (lib/ai/related.ts drops the rest).
export const RelatedOutput = z.object({
  matches: z
    .array(
      z.object({
        ticketNumber: z.number().int().describe("Number of one of the candidate tickets"),
        relation: z.enum(["duplicate", "related"]),
        confidence: z.number().min(0).max(1),
        reason: z.string().max(300).describe("One sentence an agent can check"),
      }),
    )
    .max(3)
    .describe("Candidates about the same issue (duplicate) or a connected one (related). Empty when none are"),
});
export type RelatedOutput = z.infer<typeof RelatedOutput>;

// Step 2: summary.
export const SummaryOutput = z.object({
  summary: z.string().max(400).describe("Two short lines for the ticket header"),
});
export type SummaryOutput = z.infer<typeof SummaryOutput>;

// Step 3 (KB search) runs in Postgres, not in the model. Its "output" is the
// list of article ids we found, recorded for the glass box.

// Step 4: answer or hand off.
export const AnswerOutput = z.object({
  decision: z.enum(["answer", "handoff"]),
  answer_md: z.string().max(4000).nullable().describe("The reply to send, in Markdown. Null when handing off"),
  cited_article_ids: z.array(z.string()).max(3).describe("Ids of the articles the answer is based on"),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(300),
});
export type AnswerOutput = z.infer<typeof AnswerOutput>;

// Step 5: draft and route (only when step 4 hands off).
export const DraftOutput = z.object({
  draft_md: z.string().max(4000).describe("A draft reply for the agent to review and edit"),
  suggested_assignee_id: z.string().nullable().describe("Id from the agent list, or null"),
  reason: z.string().max(300),
});
export type DraftOutput = z.infer<typeof DraftOutput>;

// Ticket view helpers ("Improve my reply").
export const ImproveReplyOutput = z.object({
  reply_md: z.string().max(6000),
});
export type ImproveReplyOutput = z.infer<typeof ImproveReplyOutput>;
