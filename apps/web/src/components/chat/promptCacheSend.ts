import type { ThreadOutline } from "@t3tools/client-runtime/state/models";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  deriveSendPromptCacheStatus,
  promptCacheNeedsAcknowledgement,
} from "@t3tools/shared/promptCache";
import { mSource, msg, type M } from "gt-react";
import { toastManager } from "../ui/toast";

/** Reads the clock at send time; call it from handlers so render stays pure. */
export function sendNeedsPromptCacheAcknowledgement(
  projection: ThreadOutline | null | undefined,
  modelSelection: ModelSelection,
): boolean {
  if (!projection) return false;
  return promptCacheNeedsAcknowledgement(
    deriveSendPromptCacheStatus({
      thread: projection.thread,
      providerThreads: projection.providerThreads,
      providerTurns: projection.providerTurns,
      attempts: projection.attempts,
      runs: projection.runs,
      modelSelection,
      nowMs: Date.now(),
    }),
  );
}

export function showColdPromptCacheToast(sendAnyway: () => void, resolve: M = mSource) {
  toastManager.add({
    type: "warning",
    title: resolve(msg("Message not sent: Claude cache may be cold")),
    description: resolve(
      msg(
        "Compact with another model from the context menu, or explicitly send with an uncached read.",
      ),
    ),
    actionProps: { children: resolve(msg("Send anyway once")), onClick: sendAnyway },
  });
}
