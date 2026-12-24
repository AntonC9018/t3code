import { useContext, useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { randomUUID } from "~/lib/utils";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  describeCompactionProgress,
  describeCustomCompactionFailure,
} from "@t3tools/client-runtime/handoff";
import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { getCustomModelOptionsByInstance, resolveAppModelSelectionState } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Separator } from "../ui/separator";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { TraitsPicker } from "./TraitsPicker";

interface CompactionRequestState {
  readonly pending: boolean;
  readonly error: string | null;
  /** Set after a lost connection, so retrying rejoins that compaction instead of conflicting. */
  readonly retryCommandId: CommandId | null;
}

/**
 * Kept outside the popover, which unmounts when it closes: the request keeps running on the
 * server, so reopening the menu must still show it and its result.
 */
const compactionRequestAtom = Atom.family((threadKey: string) =>
  Atom.make<CompactionRequestState>({ pending: false, error: null, retryCommandId: null }).pipe(
    Atom.keepAlive,
    Atom.withLabel(`custom-compaction:${threadKey}`),
  ),
);

export function CustomCompactionControls(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId | null;
  disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(props.environmentId);
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const candidates = providers.filter((provider) => provider.supportsTextGeneration !== false);
  const entries = providerInstanceEntriesFor(candidates, settings, props.projectId);
  const [selected, setSelected] = useState<ModelSelection | null>(null);
  const selection =
    selected ??
    settings.customCompactionModelSelection ??
    resolveAppModelSelectionState(settings, candidates);
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    candidates,
    selection.instanceId,
    selection.model,
  );
  const canCompact = useAtomValue(
    orchestrationEnvironment.compactContext.permissionAtom(props.environmentId),
  );
  const compact = useOrchestrationCommand(orchestrationEnvironment.compactContext);
  const cancelCompaction = useOrchestrationCommand(orchestrationEnvironment.cancelCompaction);
  // Server-side state, so a compaction started elsewhere or before a reload still shows.
  const running =
    useEnvironmentQuery(
      orchestrationEnvironment.compaction({
        environmentId: props.environmentId,
        input: { threadId: props.threadId },
      }),
    ).data ?? null;
  const registry = useContext(RegistryContext);
  const requestAtom = compactionRequestAtom(
    scopedThreadKey({ environmentId: props.environmentId, threadId: props.threadId }),
  );
  const { pending, error } = useAtomValue(requestAtom);
  const busy = pending || running !== null;
  const disabled =
    props.disabled ||
    busy ||
    !canCompact ||
    !entry?.enabled ||
    !entry.isAvailable ||
    !entry.installed;
  const saveSelection = (next: ModelSelection) => {
    setSelected(next);
    updateSettings({ customCompactionModelSelection: next });
  };
  const run = async () => {
    const current = registry.get(requestAtom);
    if (disabled || current.pending) return;
    const commandId = current.retryCommandId ?? CommandId.make(randomUUID());
    registry.set(requestAtom, { ...current, pending: true, error: null });
    let failure: ReturnType<typeof describeCustomCompactionFailure> | null = null;
    try {
      const result = await compact({
        environmentId: props.environmentId,
        input: { threadId: props.threadId, commandId, modelSelection: selection },
      });
      if (result._tag === "Failure") {
        failure = describeCustomCompactionFailure(squashAtomCommandFailure(result), messages);
      }
    } catch (cause) {
      failure = describeCustomCompactionFailure(cause, messages);
    }
    registry.set(requestAtom, {
      pending: false,
      error: failure === null || failure.cancelled ? null : failure.message,
      retryCommandId: failure?.connectionLost ? commandId : null,
    });
    toastManager.add(
      failure === null
        ? { type: "success", title: gt`Context compacted` }
        : failure.cancelled
          ? { type: "info", title: gt`Compaction cancelled`, description: failure.message }
          : { type: "error", title: gt`Could not compact context`, description: failure.message },
    );
  };
  const cancel = async () => {
    if (running === null) return;
    const result = await cancelCompaction({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, commandId: running.commandId },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not cancel compaction`,
        description: describeCustomCompactionFailure(squashAtomCommandFailure(result), messages)
          .message,
      });
    }
  };
  return (
    <>
      <Separator />
      <div className="text-xs font-medium text-muted-foreground">
        <T>Compact with another model</T>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={props.environmentId}
          activeInstanceId={selection.instanceId}
          model={selection.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={modelOptions}
          triggerAriaLabel={gt`Compaction model`}
          disabled={busy}
          onInstanceModelChange={(instanceId, model) =>
            saveSelection(createModelSelection(instanceId, model))
          }
        />
        {entry ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options}
            allowPromptInjectedEffort={false}
            onModelOptionsChange={(options) =>
              saveSelection(createModelSelection(selection.instanceId, selection.model, options))
            }
          />
        ) : null}
      </div>
      {busy ? (
        <div className="flex items-center gap-1.5">
          <div role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
            {running ? describeCompactionProgress(running, messages) : gt`Compacting…`}
          </div>
          {running && canCompact ? (
            <Button size="xs" variant="outline" onClick={() => void cancel()}>
              <T>Cancel</T>
            </Button>
          ) : null}
        </div>
      ) : (
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => void run()}>
          <T>Compact with selected model</T>
        </Button>
      )}
      {error ? (
        <div role="alert" className="text-xs text-destructive">
          {error}
        </div>
      ) : null}
    </>
  );
}
