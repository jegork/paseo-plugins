import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { parseRemote, prBadgeLabel, type PrState } from "../shared/pr";
import { azurePrBadges } from "../shared/pr-rpc";
import type { WorkspaceInfo } from "../shared/tree";

const AZURE_REFRESH_MS = 5 * 60_000;

export interface PrBadge {
  readonly label: string;
  readonly state: PrState;
}

/** Paseo's own PR status where it has one, else a slow Azure DevOps lookup by branch. */
export function usePrBadges(workspaces: ReadonlyMap<string, WorkspaceInfo> | undefined): ReadonlyMap<string, PrBadge> {
  const fetchAzure = useRpc(azurePrBadges);
  const azure = useMemo(
    () =>
      [...(workspaces?.values() ?? [])]
        .filter((info) => info.remoteUrl != null && info.branch != null && parseRemote(info.remoteUrl)?.forge === "azure")
        .map((info) => ({
          workspaceId: info.id,
          remoteUrl: info.remoteUrl!,
          branch: info.branch!,
          ...(info.directory === undefined ? {} : { directory: info.directory }),
          history: info.ownWorktree === true,
        }))
        .sort((left, right) => left.workspaceId.localeCompare(right.workspaceId)),
    [workspaces],
  );
  const { data } = useQuery({
    queryKey: ["agent-tree", "azure-pr-badges", azure],
    enabled: azure.length > 0,
    staleTime: AZURE_REFRESH_MS,
    refetchInterval: AZURE_REFRESH_MS,
    queryFn: () => fetchAzure({ workspaces: azure }),
  });

  return useMemo(() => {
    const badges = new Map<string, PrBadge>();
    for (const info of workspaces?.values() ?? []) {
      const pr = info.pullRequest;
      if (pr != null) badges.set(info.id, { label: prBadgeLabel(pr.forge, pr.number, pr.state), state: pr.state });
    }
    for (const [workspaceId, pr] of Object.entries(data?.badges ?? {})) {
      if (badges.has(workspaceId)) continue;
      const more = pr.more > 0 ? ` +${pr.more}` : "";
      badges.set(workspaceId, { label: `${prBadgeLabel("azure", pr.number, pr.state)}${more}`, state: pr.state });
    }
    return badges;
  }, [workspaces, data]);
}
