// The real wiring for the AI pipeline: every call goes through a service as
// aiActor() (Rule 8, Rule 14). Unit tests use fakes instead of this file.

import "server-only";
import { aiActor } from "@/lib/auth/actor";
import * as aiService from "@/lib/services/ai";
import * as fields from "@/lib/services/fields";
import * as kb from "@/lib/services/kb";
import { NotImplemented } from "@/lib/services/shared";
import * as tickets from "@/lib/services/tickets";
import { publicArticleUrl } from "./links";
import type { PipelineDeps, TicketPatch } from "./pipeline";

export function pipelineDeps(): PipelineDeps {
  const actor = aiActor();
  return {
    resolveModel: aiService.resolveAiModel,
    claim: aiService.claimTicketForAi,
    setState: aiService.setAiState,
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
      let defs: { key: string; label: string; description: string | null; type: string; options: { value: string; label: string }[]; aiFillable: boolean; archived: boolean }[];
      try {
        defs = await fields.list(actor, { entity: "ticket" });
      } catch (err) {
        // TODO(step5): drop this fallback once fields.list is built. Until
        // then, read the active definitions through the ticket service.
        if (!(err instanceof NotImplemented)) throw err;
        defs = (await tickets.activeTicketFields()).map((d) => ({ ...d, archived: d.archivedAt !== null }));
      }
      return defs
        .filter((d) => d.aiFillable && !d.archived)
        .map((d) => ({ key: d.key, label: d.label, description: d.description, type: d.type, options: d.options, aiFillable: d.aiFillable, archived: d.archived }));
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
  };
}
