import type { SubscriptionEvent } from "@getpaseo/plugin";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { getEngineStatus, startEngine, watchEngineStatus } from "../shared/engine";

type Status = SubscriptionEvent<typeof watchEngineStatus>;

// an app that cannot subscribe polls instead
const POLL_MS = 15_000;

export function useEngineStatus(): Status | null {
  const [live, setLive] = useState<Status | null>(null);
  const subscription = useSubscription(watchEngineStatus, {}, setLive);
  const isLive = subscription.status === "live" && live !== null;
  const get = useRpc(getEngineStatus);
  const polled = useQuery({ queryKey: ["agentmemory-engine"], queryFn: () => get({}), refetchInterval: POLL_MS, enabled: !isLive });
  return isLive ? live : polled.data ?? null;
}

/** Shows only while the memory engine is not up, so a healthy engine costs no sidebar space. */
export function EngineStatusItem() {
  const status = useEngineStatus();
  const start = useRpc(startEngine);
  const [pressed, setPressed] = useState(false);
  if (!status || status.state === "up" || status.state === "checking") return null;
  if (status.state === "starting") return <SidebarRow icon="LoaderCircle" label="Memory engine starting…" onPress={() => undefined} />;
  const label = pressed ? "Memory engine down: starting it…" : `Memory engine down${status.reason ? `: ${status.reason}` : ""} Press to start it.`;
  return (
    <SidebarRow
      icon="BrainCircuit"
      label={label}
      onPress={() => {
        setPressed(true);
        start({}).finally(() => setPressed(false));
      }}
    />
  );
}
