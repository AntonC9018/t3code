import {
  derivePromptCacheStatus,
  promptCacheNeedsAcknowledgement,
} from "@t3tools/shared/promptCache";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useGT } from "gt-react-native";
import { ComposerInlineControl } from "../../components/ComposerToolbar";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { uuidv4 } from "../../lib/uuid";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Reads the clock at choice time; kept outside the component so render stays pure. */
function shellCacheNeedsAcknowledgement(promptCache: EnvironmentThreadShell["promptCache"]) {
  return promptCacheNeedsAcknowledgement(
    derivePromptCacheStatus({
      driver: undefined,
      hasContext: false,
      ...promptCache,
      nowMs: Date.now(),
    }),
  );
}

export function ThreadCompactionMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: EnvironmentThreadShell;
  readonly config: ServerConfig;
  readonly disabled: boolean;
  readonly cacheReadRequiresAcknowledgement: boolean;
}) {
  const gt = useGT();
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [compacting, setCompacting] = useState(false);
  const pending = useRef(false);
  const nativeAvailable =
    props.config.providers
      .find((provider) => provider.instanceId === props.thread.modelSelection.instanceId)
      ?.slashCommands.some((command) => command.name === "compact") === true;
  const disabled = props.disabled || compacting || !nativeAvailable;

  const reportError = (failure: {
    cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
  }) => {
    const error = squashAtomCommandFailure(failure);
    Dialog.alert(
      gt`Could not compact context`,
      error instanceof Error ? error.message : gt`Try again after the current work finishes.`,
    );
  };
  const runNative = async (allowUncachedRead = false) => {
    if (pending.current || disabled) return;
    pending.current = true;
    setCompacting(true);
    try {
      const result = await startTurn({
        environmentId: props.environmentId,
        input: {
          threadId: props.thread.id,
          message: {
            messageId: MessageId.make(uuidv4()),
            role: "user",
            text: "/compact",
            attachments: [],
            allowUncachedRead,
          },
          runtimeMode: props.thread.runtimeMode,
          interactionMode: props.thread.interactionMode,
        },
      });
      if (result._tag === "Failure") {
        reportError(result);
      }
    } catch (cause) {
      reportError({ cause: Cause.die(cause) });
    } finally {
      pending.current = false;
      setCompacting(false);
    }
  };
  const choose = (id: string) => {
    if (id !== "native") return;
    if (
      props.cacheReadRequiresAcknowledgement ||
      shellCacheNeedsAcknowledgement(props.thread.promptCache)
    ) {
      Dialog.confirm({
        title: gt`Compact with an uncached read?`,
        message: gt`Claude's cache is expired or unknown. Native compaction may reread the full context.`,
        confirmText: gt`Compact anyway once`,
        onConfirm: () => void runNative(true),
      });
    } else {
      void runNative();
    }
  };

  return (
    <View>
      <Menu
        accessibilityLabel={gt`Compact context`}
        title={gt`Compact context`}
        actions={[
          {
            id: "native",
            title: gt`Compact with current model`,
            attributes: { disabled },
          },
        ]}
        onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
      >
        <ComposerInlineControl
          icon="arrow.down.right.and.arrow.up.left"
          label={compacting ? gt`Compacting…` : gt`Compact context`}
          iconOnly
          disabled={props.disabled || !nativeAvailable}
        />
      </Menu>
    </View>
  );
}
