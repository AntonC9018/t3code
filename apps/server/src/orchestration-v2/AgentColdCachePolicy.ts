import {
  deriveSendPromptCacheStatus,
  promptCacheNeedsAcknowledgement,
} from "@t3tools/shared/promptCache";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

type Send = ThreadManagement.ThreadManagementServiceShape["sendToThread"];

/**
 * `sendToThread` serves only agents and scheduled tasks, which have nobody to confirm an
 * uncached Claude read; `agentColdCachePolicy` decides instead. Wraps the base service.
 */
export const layer = Layer.effect(
  ThreadManagement.ThreadManagementService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const serverSettings = yield* ServerSettings.ServerSettingsService;

    const sendToThread: Send = Effect.fn("AgentColdCachePolicy.sendToThread")(function* (input) {
      if (input.allowUncachedRead === true || input.freshContext === true)
        return yield* threads.sendToThread(input);
      const records = yield* threads.getThreadRecords(input.threadId, [
        "providerThreads",
        "providerTurns",
        "attempts",
        "runs",
      ]);
      const status = deriveSendPromptCacheStatus({
        thread: records.thread,
        providerThreads: records.providerThreads,
        providerTurns: records.providerTurns,
        attempts: records.attempts,
        runs: records.runs,
        modelSelection: input.modelSelection ?? records.thread.modelSelection,
        nowMs: DateTime.toEpochMillis(yield* DateTime.now),
      });
      if (!promptCacheNeedsAcknowledgement(status)) return yield* threads.sendToThread(input);
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      if (settings.agentColdCachePolicy === "allow") {
        return yield* threads.sendToThread({ ...input, allowUncachedRead: true });
      }
      return yield* new ThreadManagement.ThreadManagementPromptCacheColdError({
        threadId: input.threadId,
        cacheStatus: status.state === "expired" ? "expired" : "unknown",
        detail:
          "Agent sends to cold Claude threads are blocked in settings. Ask the user to compact the thread or send the message themselves.",
      });
    });

    return { ...threads, sendToThread };
  }),
);
