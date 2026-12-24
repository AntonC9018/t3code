import { T, Var, useGT } from "gt-react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { derivePromptCacheStatus } from "@t3tools/shared/promptCache";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useNowAfter } from "~/hooks/useDeadline";
import { cn } from "~/lib/utils";

export function PromptCacheIndicator(props: {
  driver: ProviderDriverKind | undefined;
  usage?:
    | Pick<OrchestrationV2ProviderTurnTokenUsage, "promptCacheExpiresAt" | "promptCacheTtlMs">
    | null
    | undefined;
  hasContext: boolean;
}) {
  const gt = useGT();
  const minute = useNowMinute();
  const expiry = Date.parse(props.usage?.promptCacheExpiresAt ?? "");
  const afterDeadline = useNowAfter(Number.isFinite(expiry) ? expiry : null);
  const nowMs = Math.max(Date.parse(`${minute}:00.000Z`), afterDeadline);
  const status = derivePromptCacheStatus({ ...props, nowMs });
  if (status.state === "unsupported" || status.state === "fresh") return null;
  const cold = status.state === "expired" || status.state === "unknown";
  const minutes = Math.ceil((status.remainingMs ?? 0) / 60_000);
  const label = cold
    ? status.state === "unknown"
      ? gt`Cache unknown`
      : gt`Cache expired`
    : gt`Cache ~${{ minutes }}m`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span tabIndex={0} />}
        className={cn(
          "shrink-0 text-2xs tabular-nums",
          cold
            ? "text-destructive"
            : status.state === "expiring"
              ? "text-warning"
              : "text-muted-foreground",
        )}
      >
        {label}
      </TooltipTrigger>
      <TooltipPopup>
        {Number.isFinite(expiry) ? (
          <T>
            Estimated prompt-cache lifetime. Changes to the prompt or model can invalidate cached
            context earlier. Estimated expiry: <Var>{new Date(expiry).toLocaleString()}</Var>.
          </T>
        ) : (
          <T>
            Estimated prompt-cache lifetime. Changes to the prompt or model can invalidate cached
            context earlier.
          </T>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
