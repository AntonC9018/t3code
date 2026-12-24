import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AgentColdCachePolicy as Policy } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentColdCachePolicy from "./AgentColdCachePolicy.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread");
const claude: ModelSelection = { instanceId: ProviderInstanceId.make("claude"), model: "opus" };
const input: ThreadManagement.ThreadManagementSendInput = {
  projectId: ProjectId.make("project"),
  commandId: CommandId.make("send"),
  threadId,
  messageId: MessageId.make("message"),
  text: "Continue",
  attachments: [],
  mode: "queue",
  createdBy: "agent",
  creationSource: "mcp",
};

// An imported Claude conversation: native history exists, but no local turn reported its cache.
const importedClaudeThread = {
  id: ProviderThreadId.make("claude-thread"),
  driver: ProviderDriverKind.make("claudeAgent"),
  providerInstanceId: claude.instanceId,
  appThreadId: threadId,
  ownerNodeId: null,
  forkedFrom: null,
  contextUsage: null,
  lastRunOrdinal: 1,
  updatedAt: DateTime.makeUnsafe(0),
  nativeThreadRef: {
    driver: ProviderDriverKind.make("claudeAgent"),
    nativeId: "imported",
    strength: "strong" as const,
  },
};

function harness(options: { readonly policy: Policy; readonly cold?: boolean }) {
  const sends: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const base = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadRecords: () =>
      Effect.succeed({
        thread: {
          id: threadId,
          activeProviderThreadId: importedClaudeThread.id,
          modelSelection: claude,
        },
        providerThreads: options.cold === false ? [] : [importedClaudeThread],
        providerTurns: [],
        attempts: [],
        runs: [],
      } as never),
    sendToThread: (send) => {
      sends.push(send);
      return Effect.succeed({} as never);
    },
  });
  const layer = AgentColdCachePolicy.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        base,
        ServerSettings.layerTest({
          agentColdCachePolicy: options.policy,
        }),
      ),
    ),
  );
  const send = (sendInput = input) =>
    ThreadManagement.ThreadManagementService.pipe(
      Effect.flatMap((threads) => threads.sendToThread(sendInput)),
      Effect.provide(layer),
    );
  return { send, sends };
}

describe("AgentColdCachePolicy", () => {
  it.effect("passes warm, explicitly acknowledged, and fresh-context sends through untouched", () =>
    Effect.gen(function* () {
      const warm = harness({ policy: "block", cold: false });
      yield* warm.send();
      assert.deepEqual(warm.sends, [input]);
      const acknowledged = harness({ policy: "block" });
      yield* acknowledged.send({ ...input, allowUncachedRead: true });
      assert.equal(acknowledged.sends.length, 1);
      const fresh = harness({ policy: "block" });
      yield* fresh.send({ ...input, freshContext: true });
      assert.equal(fresh.sends.length, 1);
    }),
  );

  it.effect("applies the configured policy to cold sends", () =>
    Effect.gen(function* () {
      const allow = harness({ policy: "allow" });
      yield* allow.send();
      assert.deepEqual(allow.sends, [{ ...input, allowUncachedRead: true }]);

      const block = harness({ policy: "block" });
      const blocked = yield* Effect.flip(block.send());
      assert.equal(blocked._tag, "ThreadManagementPromptCacheColdError");
      assert.deepEqual(block.sends, []);
    }),
  );
});
