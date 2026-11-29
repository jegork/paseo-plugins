import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { z } from "zod";
import { checkClefConnection, listRenameSuggestions, resolveRenameSuggestion, type RenameSuggestion } from "../shared/rename-rpc";
import type { treeSettingsSchema } from "../shared/settings";
import { runCli } from "./pr-lookup";

const relationship = z.enum(["same_task", "detour", "new_task", "unclear"]);
const probability = z.number().min(0).max(1);

const decision = z.object({
  answers: z.object({
    relationship: z.object({
      choice: relationship,
      probabilities: z.record(relationship, probability),
    }),
  }),
});

class ClefResponseError extends Error {}

async function askClef(endpoint: string, title: string, text: string, signal?: AbortSignal) {
  const body = JSON.stringify({
    model: "clef-flash-4bit",
    state: { current_title: title, latest_request: text },
    questions: {
      relationship: {
        type: "choice",
        instructions: "How does the latest request relate to the current task?",
        criteria: {
          same_task: "Continues the current task",
          detour: "Brief aside before returning to the current task",
          new_task: "Switches to a different task",
          unclear: "Not enough information to tell",
        },
      },
    },
  });
  // use the configured endpoint directly, without proxies or redirects
  const send = endpoint.toLowerCase().startsWith("https:") ? httpsRequest : request;
  const timeout = AbortSignal.timeout(5_000);
  const req = send(endpoint, {
    method: "POST",
    agent: false,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
  });
  const received = once(req, "response");
  req.end(body);
  const [response] = await received as [IncomingMessage];
  if (response.statusCode !== 200) {
    response.resume();
    throw new ClefResponseError(`Clef returned HTTP ${response.statusCode}. Check the API URL and that the model is served there.`);
  }
  const parsed = decision.safeParse(await json(response).catch((error: unknown) => {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }));
  if (!parsed.success) throw new ClefResponseError("The server did not return a valid Clef decision. Check that this is the SystemOne endpoint.");
  return parsed.data.answers.relationship;
}

function candidate(text: string): string | null {
  if (/[\r\n\p{Cc}<>]/u.test(text) || text.startsWith("/")) return null;
  const title = text
    .replace(/^(?:(?:also|now|next)[,:]?\s+|(?:can|could|would) you\s+|let['’]s\s+|please\s+)+/i, "")
    .replace(/[.?!]+$/, "")
    .trim();
  return title.length >= 5 && title.length <= 60 ? title[0]!.toUpperCase() + title.slice(1) : null;
}

export function registerRenameSuggestions(server: PluginServerContext, settings: PluginSettings<typeof treeSettingsSchema>) {
  const pending = new Map<string, AbortController>();
  const suggestions = new Map<string, RenameSuggestion>();
  const applying = new Set<string>();

  function clear(agentId: string) {
    pending.get(agentId)?.abort();
    pending.delete(agentId);
    suggestions.delete(agentId);
  }

  async function enabled() {
    const state = await settings.read();
    return state.status === "ready" && state.values.suggestAgentRenames;
  }

  const unsubscribe = settings.subscribe((state) => {
    if (state.status === "ready" && state.values.suggestAgentRenames) return;
    for (const task of pending.values()) task.abort();
    pending.clear();
    suggestions.clear();
  });

  server.on("agent.turn_started", ({ agent }) => clear(agent.id));
  server.on("agent.archived", ({ agent }) => clear(agent.id));
  server.on("agent.turn_ended", async ({ agent, outcome, turnId }, { paseo }) => {
    const oldTitle = agent.title;
    if (outcome.kind !== "completed" || !turnId || !oldTitle || agent.background || agent.parentAgentId) return;
    const controller = new AbortController();
    clear(agent.id);
    pending.set(agent.id, controller);
    try {
      if (!(await enabled()) || controller.signal.aborted) return;
      const page = await paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
      if (page.error || !page.hasOlder || controller.signal.aborted) return;
      let text: string | undefined;
      for (let i = page.entries.length - 1; i >= 0; i--) {
        const entry = page.entries[i]!;
        if (entry.turnId !== turnId || entry.item.type !== "user_message") continue;
        if (entry.item.clientMessageId) text = entry.item.text.trim();
        break;
      }
      if (!text) return;
      const title = candidate(text);
      if (!title || title.toLowerCase() === oldTitle.trim().toLowerCase()) return;
      const state = await settings.read();
      if (state.status !== "ready" || !state.values.suggestAgentRenames || controller.signal.aborted) return;
      const answer = await askClef(state.values.clefApiUrl, oldTitle, text, controller.signal);
      if (controller.signal.aborted || answer.choice !== "new_task" || answer.probabilities.new_task < 0.85) return;
      if (suggestions.size >= 50) suggestions.delete(suggestions.keys().next().value!);
      suggestions.set(agent.id, { agentId: agent.id, turnId, oldTitle, title });
    } catch {
      // local inference is optional; an unavailable model must not interfere with a turn
    } finally {
      if (pending.get(agent.id) === controller) pending.delete(agent.id);
    }
  });

  server.handle(checkClefConnection, async (): Promise<RpcOutput<typeof checkClefConnection>> => {
    const state = await settings.read();
    if (state.status !== "ready") return { ok: false, message: "Save a valid Clef API URL first." };
    try {
      await askClef(state.values.clefApiUrl, "Review export tests", "Also check how the export handles empty rows.");
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof ClefResponseError
          ? error.message
          : "No usable response from Clef within 5 seconds. Check that the server is running and reachable from this host.",
      };
    }
  });

  server.handle(listRenameSuggestions, async () => (await enabled()) ? [...suggestions.values()] : []);
  server.handle(resolveRenameSuggestion, async ({ agentId, turnId, action }, { paseo }) => {
    const suggestion = suggestions.get(agentId);
    if (!suggestion || suggestion.turnId !== turnId || applying.has(agentId)) return { applied: false };
    if (action === "dismiss") {
      suggestions.delete(agentId);
      return { applied: false };
    }
    applying.add(agentId);
    try {
      if (!(await enabled())) return { applied: false };
      const current = await paseo.agents.ref(agentId).refresh();
      if (suggestions.get(agentId) !== suggestion) return { applied: false };
      if (!current || current.agent.archivedAt || current.agent.title !== suggestion.oldTitle) {
        suggestions.delete(agentId);
        return { applied: false };
      }
      // the public plugin SDK does not expose agent title updates
      const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
      const result = await runCli("paseo", ["agent", "update", "--home", home, `--name=${suggestion.title}`, agentId]);
      if (!result.ok) throw new Error("Could not rename the agent. Check that the Paseo CLI is available on the host.");
      if (suggestions.get(agentId) === suggestion) suggestions.delete(agentId);
      return { applied: true };
    } finally {
      applying.delete(agentId);
    }
  });

  return () => {
    unsubscribe();
    for (const task of pending.values()) task.abort();
  };
}
