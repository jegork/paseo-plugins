import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { applyOpenOps, openStateSettings, type OpenOp, type OpenState } from "../shared/open-state";

// the mobile drawer unmounts the tree whenever it closes; reopening starts from here instead of flashing open
let lastSeen: OpenState = { collapsed: [], expanded: [], environment: "all" };

/** Which sections are open and which environment is shown, kept on this device across drawer closes and app restarts. */
export function useOpenState() {
  const settings = useSettings(openStateSettings);
  const [ops, setOps] = useState<readonly OpenOp[]>([]);
  const ready = settings.status === "ready";
  const saved = ready ? settings.values : null;
  const state = useMemo(() => applyOpenOps(saved ?? lastSeen, ops), [saved, ops]);
  const attempted = useRef<{ ops: readonly OpenOp[]; revision: string } | null>(null);

  useEffect(() => {
    lastSeen = state;
  }, [state]);

  useEffect(() => {
    if (settings.status !== "ready" || settings.saving || ops.length === 0) return;
    const { revision } = settings;
    // a refused save waits for a newer revision or another press instead of looping
    if (attempted.current?.ops === ops && attempted.current.revision === revision) return;
    attempted.current = { ops, revision };
    void settings.save(applyOpenOps(settings.values, ops), revision).then((ok) => {
      if (ok) setOps((current) => current.slice(ops.length));
      else void settings.reload();
    });
  }, [settings, ops]);

  const collapsed = useMemo<ReadonlySet<string>>(() => new Set(state.collapsed), [state.collapsed]);
  const expanded = useMemo<ReadonlySet<string>>(() => new Set(state.expanded), [state.expanded]);
  return {
    collapsed,
    expanded,
    environment: state.environment,
    setEnvironment: (environment: string) => setOps((current) => [...current, { environment }]),
    toggleCollapsed: (key: string) => setOps((current) => [...current, { list: "collapsed", key, on: !collapsed.has(key) }]),
    toggleExpanded: (key: string) => setOps((current) => [...current, { list: "expanded", key, on: !expanded.has(key) }]),
  };
}
