// The real wiring for the AI pipeline: every call goes through a service as
// aiActor() (Rule 8, Rule 14). Unit tests use fakes instead of this file.

import "server-only";
import { aiActor } from "@/lib/auth/actor";
import * as aiService from "@/lib/services/ai";
import * as fields from "@/lib/services/fields";
import * as kb from "@/lib/services/kb";
import * as suggestions from "@/lib/services/suggestions-propose";
import { ticketOrigin } from "@/lib/services/ai-autosend";
import * as teams from "@/lib/services/teams";
import * as tickets from "@/lib/services/tickets";
import { publicArticleUrl } from "./links";
import type { PipelineDeps, TicketPatch } from "./pipeline";

export function pipelineDeps(): PipelineDeps {
  const actor = aiActor();
  return {
    resolveModel: aiService.resolveAiModel,
    claim: aiService.claimTicketForAi,
    setState: aiService.setAiState,
    release: aiService.releaseTicketForAi,
    databaseNow: aiService.databaseNow,
    async currentTriage(number) {
      const t = await tickets.get(actor, { number });
      return { category: t.category, priority: t.priority };
    },
    markSkipped: aiService.markAiSkippedIfUntouched,
    findCompletedStep: aiService.findCompletedStep,
    recordRun: (ticketId, messageId, run) => aiService.recordAiRun({ ticketId, messageId, ...run }),
    autoSendSettings: aiService.getAutoSendSettings,

    thread: (number) => tickets.listMessages(actor, { number }),

    async previousSubjects(requesterId, number) {
      const page = await tickets.list(actor, { requesterId, limit: 6 });
      return page.items.filter((t) => t.number !== number).slice(0, 5).map((t) => t.subject);
    },

    async fillableFields() {
      const active = (await fields.list(actor, { entity: "ticket" })).filter((d) => !d.archived);
      const byKey = new Map(active.map((d) => [d.key, d]));
      // Fillable fields, plus every field above a fillable child (Make for a
      // fillable Model), so the AI's chain can be checked against it.
      const wanted = new Set<string>();
      for (const d of active.filter((f) => f.aiFillable)) {
        for (let f: typeof d | undefined = d; f && !wanted.has(f.key); f = f.dependsOn ? byKey.get(f.dependsOn) : undefined) wanted.add(f.key);
      }
      return active
        .filter((d) => wanted.has(d.key))
        .map((d) => ({
          key: d.key,
          label: d.label,
          description: d.description,
          type: d.type,
          dependsOn: d.dependsOn,
          options: d.options,
          aiFillable: d.aiFillable,
          archived: d.archived,
        }));
    },

    async ticketState(number) {
      const t = await tickets.get(actor, { number });
      return { custom: t.custom ?? {}, teamId: t.team?.id ?? null };
    },

    // Read-only: the AI never creates departments or changes who is in them (Rule 8).
    async teamRouting() {
      const [enabled, all, defaultId] = await Promise.all([aiService.getTeamRoutingSetting(), teams.teamTree(), teams.defaultTeamId()]);
      return { enabled, teams: all.filter((t) => !t.archived), defaultTeamId: defaultId };
    },

    // Agents and admins the AI may suggest as the owner (names and ids only).
    agents: async () => (await tickets.listAssignees(actor)).map(({ id, name }) => ({ id, name })),

    async searchKb(query) {
      const page = await kb.search(actor, { query, limit: 3 });
      return page.items.map((a) => ({ id: a.id, title: a.title, body: a.bodyMd }));
    },

    async publishedArticles(ids) {
      const found = await kb.getPublishedByIds(actor, ids);
      // Keep the caller's order (search rank).
      return ids.flatMap((id) => found.filter((a) => a.id === id)).map((a) => ({ id: a.id, title: a.title, body: a.bodyMd }));
    },

    async updateTicket(number, patch) {
      const before = await tickets.get(actor, { number });
      const changed: string[] = [];
      const update: { number: number } & TicketPatch = { number };
      if (patch.category !== undefined && patch.category !== before.category) {
        update.category = patch.category;
        changed.push("category");
      }
      if (patch.priority && patch.priority !== before.priority) {
        update.priority = patch.priority;
        changed.push("priority");
      }
      if (patch.status && patch.status !== before.status) {
        update.status = patch.status;
        changed.push("status");
      }
      if (patch.teamId && patch.teamId !== before.team?.id) {
        update.teamId = patch.teamId;
        changed.push("team");
      }
      if (patch.summary !== undefined && patch.summary !== before.summary) update.summary = patch.summary;
      if (patch.custom) {
        const custom: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(patch.custom)) {
          if (JSON.stringify(before.custom[key]) !== JSON.stringify(value)) {
            custom[key] = value;
            changed.push(`custom.${key}`);
          }
        }
        if (Object.keys(custom).length) update.custom = custom;
      }
      if (Object.keys(update).length > 1) await tickets.update(actor, update);
      return changed;
    },

    addDraft: async (number, bodyMd) => {
      await tickets.addNote(actor, { number, bodyText: bodyMd });
    },

    reply: async (number, bodyMd, citedArticleIds, confidence) => {
      await tickets.reply(actor, { number, bodyText: bodyMd, citedArticleIds, confidence });
    },

    articleUrl: publicArticleUrl,
    ticketOrigin,

    // Proposals only: each becomes an actions row a person approves (Rule 8).
    suggestions: {
      settings: suggestions.getSuggestionSettings,
      relatedContext: (ticketId) => suggestions.relatedContext(actor, { ticketId }),
      proposeRelated: (input) => suggestions.proposeRelated(actor, input),
      proposeSplits: (input) => suggestions.proposeSplits(actor, input),
      hasStrongDuplicate: suggestions.hasStrongDuplicateSuggestion,
    },
  };
}
