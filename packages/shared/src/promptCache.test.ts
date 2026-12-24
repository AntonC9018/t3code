import { describe, expect, it } from "vite-plus/test";
import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import {
  COLD_CACHE_ACK_MIN_TOKENS,
  derivePromptCacheStatus,
  deriveSendPromptCacheStatus,
  deriveThreadPromptCacheStatus,
  promptCacheNeedsAcknowledgement,
} from "./promptCache.ts";

const epoch = Date.parse("2026-11-01T00:00:00Z");

describe("prompt cache protection", () => {
  it("distinguishes cache expiry from unknown telemetry and fresh context", () => {
    const base = {
      driver: ProviderDriverKind.make("claudeAgent"),
      nowMs: epoch,
      hasContext: true,
    };
    const warm = derivePromptCacheStatus({
      ...base,
      usage: { promptCacheExpiresAt: "2026-11-01T01:00:00Z", promptCacheTtlMs: 3_600_000 },
    });
    expect(warm.state).toBe("warm");
    expect(promptCacheNeedsAcknowledgement(warm)).toBe(false);
    expect(
      derivePromptCacheStatus({
        ...base,
        usage: { promptCacheExpiresAt: "2026-11-01T00:01:00Z", promptCacheTtlMs: 300_000 },
      }).state,
    ).toBe("expiring");
    for (const usage of [
      undefined,
      { promptCacheExpiresAt: "invalid" },
      { promptCacheTtlMs: 3_600_000 },
    ]) {
      const status = derivePromptCacheStatus({ ...base, usage });
      expect(status.state).toBe("unknown");
      expect(promptCacheNeedsAcknowledgement(status)).toBe(true);
    }
    const expired = derivePromptCacheStatus({
      ...base,
      usage: { promptCacheExpiresAt: "2026-11-01T00:00:00Z" },
    });
    expect(expired.state).toBe("expired");
    expect(promptCacheNeedsAcknowledgement(expired)).toBe(true);
    expect(
      promptCacheNeedsAcknowledgement(
        derivePromptCacheStatus({
          ...base,
          usage: { promptCacheExpiresAt: "2026-11-01T00:00:00Z" },
          usedTokens: COLD_CACHE_ACK_MIN_TOKENS - 1,
        }),
      ),
    ).toBe(false);
    expect(
      promptCacheNeedsAcknowledgement(
        derivePromptCacheStatus({
          ...base,
          usage: { promptCacheExpiresAt: "2026-11-01T00:00:00Z" },
          usedTokens: COLD_CACHE_ACK_MIN_TOKENS,
        }),
      ),
    ).toBe(true);
    expect(
      promptCacheNeedsAcknowledgement(
        derivePromptCacheStatus({
          ...base,
          usage: undefined,
          usedTokens: COLD_CACHE_ACK_MIN_TOKENS - 1,
        }),
      ),
    ).toBe(false);
    expect(derivePromptCacheStatus({ ...base, hasContext: false }).state).toBe("fresh");
    expect(derivePromptCacheStatus({ ...base, driver: "codex" }).state).toBe("unsupported");
  });

  it("does not revive old cache telemetry after replacing a native conversation or changing model", () => {
    const providerThreadId = ProviderThreadId.make("provider-thread");
    const nodeId = NodeId.make("node");
    const attemptId = RunAttemptId.make("attempt");
    const runId = RunId.make("run");
    const modelSelection = { instanceId: ProviderInstanceId.make("claude"), model: "opus" };
    const input: Parameters<typeof deriveThreadPromptCacheStatus>[0] = {
      providerThread: {
        id: providerThreadId,
        driver: ProviderDriverKind.make("claudeAgent"),
        forkedFrom: null,
        nativeThreadRef: {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: "old-native",
          strength: "strong",
        },
      },
      providerTurns: [
        {
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          tokenUsage: {
            usedTokens: 1000,
            promptCacheExpiresAt: "2026-11-01T01:00:00Z",
            updatedAt: "2026-11-01T00:00:00Z",
          },
        },
      ],
      attempts: [
        {
          id: attemptId,
          runId,
          providerThreadId,
          rootNodeId: nodeId,
          nativeThreadId: "old-native",
          providerTurnId: ProviderTurnId.make("turn"),
        },
      ],
      runs: [{ id: runId, modelSelection }],
      modelSelection,
      nowMs: epoch,
    };
    expect(deriveThreadPromptCacheStatus(input).state).toBe("warm");
    // Delegated runs omit fast mode that later sends spell out as off.
    expect(
      deriveThreadPromptCacheStatus({
        ...input,
        modelSelection: { ...modelSelection, options: [{ id: "fastMode", value: false }] },
      }).state,
    ).toBe("warm");
    // A native compaction boundary reports context size without a cache expiry.
    expect(
      deriveThreadPromptCacheStatus({
        ...input,
        providerTurns: [
          ...input.providerTurns,
          {
            ...input.providerTurns[0]!,
            tokenUsage: { usedTokens: 200, updatedAt: "2026-11-01T00:05:00Z" },
          },
        ],
      }).state,
    ).toBe("warm");
    expect(
      deriveThreadPromptCacheStatus({
        ...input,
        modelSelection: { ...modelSelection, model: "sonnet" },
      }).state,
    ).toBe("unknown");
    expect(
      deriveThreadPromptCacheStatus({
        ...input,
        modelSelection: { ...modelSelection, options: [{ id: "fastMode", value: true }] },
      }).state,
    ).toBe("unknown");
    const newNative = {
      ...input,
      providerThread: {
        ...input.providerThread!,
        nativeThreadRef: {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: "new-native",
          strength: "strong",
        },
      },
    } satisfies typeof input;
    expect(deriveThreadPromptCacheStatus(newNative).state).toBe("fresh");
    // Forked and imported conversations carry history no local attempt produced.
    expect(
      deriveThreadPromptCacheStatus({
        ...newNative,
        providerThread: { ...newNative.providerThread, forkedFrom: { providerThreadId } },
      }).state,
    ).toBe("unknown");
    expect(deriveThreadPromptCacheStatus({ ...newNative, attempts: [] }).state).toBe("unknown");
    expect(deriveThreadPromptCacheStatus({ ...input, providerTurns: [] }).state).toBe("unknown");
  });

  it("checks the conversation the selected provider would resume, not the active one", () => {
    const threadId = ThreadId.make("thread");
    const claude = ProviderInstanceId.make("claude");
    const codex = ProviderInstanceId.make("codex");
    const updatedAt = DateTime.makeUnsafe(epoch);
    const root = {
      appThreadId: threadId,
      ownerNodeId: null,
      contextUsage: null,
      forkedFrom: null,
      lastRunOrdinal: 1,
      updatedAt,
    };
    const coldClaude = {
      ...root,
      id: ProviderThreadId.make("claude-thread"),
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: claude,
      nativeThreadRef: {
        driver: ProviderDriverKind.make("claudeAgent"),
        nativeId: "imported",
        strength: "strong" as const,
      },
    };
    const codexThread = {
      ...root,
      id: ProviderThreadId.make("codex-thread"),
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: codex,
      nativeThreadRef: null,
      lastRunOrdinal: 2,
    };
    const base = {
      providerThreads: [coldClaude, codexThread],
      providerTurns: [],
      attempts: [],
      runs: [],
      nowMs: epoch,
    };
    const fromClaude = { ...base, thread: { id: threadId, activeProviderThreadId: coldClaude.id } };
    const fromCodex = { ...base, thread: { id: threadId, activeProviderThreadId: codexThread.id } };
    expect(
      deriveSendPromptCacheStatus({
        ...fromClaude,
        modelSelection: { instanceId: codex, model: "luna" },
      }).state,
    ).toBe("unsupported");
    expect(
      deriveSendPromptCacheStatus({
        ...fromCodex,
        modelSelection: { instanceId: claude, model: "opus" },
      }).state,
    ).toBe("unknown");
    expect(
      deriveSendPromptCacheStatus({
        ...fromCodex,
        providerThreads: [{ ...coldClaude, compactionSuperseded: true as const }, codexThread],
        modelSelection: { instanceId: claude, model: "opus" },
      }).state,
    ).toBe("fresh");
  });
});
