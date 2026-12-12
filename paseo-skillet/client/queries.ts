import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { availableRpc, checkRpc, jobRpc, type JobResult, overviewRpc, readRpc, runRpc, searchRpc, type SkillAction, syncStatusRpc, usedRpc } from "../shared/contracts";

const ROOT = "skillet";
const RUN = [ROOT, "run"];

export function useOverview() {
  const read = useRpc(overviewRpc);
  return useQuery({ queryKey: [ROOT, "overview"], queryFn: () => read({}), staleTime: 10_000 });
}

export function useSkillText(scope: string | null, name: string) {
  const read = useRpc(readRpc);
  return useQuery({ queryKey: [ROOT, "read", scope, name], queryFn: () => read({ scope, name }), retry: false });
}

/** `moment` changes when the agent starts or stops working, which is when it may have loaded a skill */
export function useUsed(agentId: string, moment: string | null) {
  const read = useRpc(usedRpc);
  return useQuery({ queryKey: [ROOT, "used", agentId, moment], queryFn: () => read({ agentId }), placeholderData: keepPreviousData, staleTime: 5_000 });
}

export function useAvailable(agentId: string) {
  const read = useRpc(availableRpc);
  return useQuery({ queryKey: [ROOT, "available", agentId], queryFn: () => read({ agentId }), staleTime: 30_000 });
}

export function useSearch(query: string) {
  const search = useRpc(searchRpc);
  return useQuery({ queryKey: [ROOT, "search", query], queryFn: () => search({ query }), staleTime: 5 * 60_000, retry: false });
}

export function useSyncStatus() {
  const read = useRpc(syncStatusRpc);
  return useQuery({ queryKey: [ROOT, "sync"], queryFn: () => read({}), staleTime: 60_000 });
}

/** asks GitHub about updates, which the server does at most once an hour unless forced */
export function useCheck() {
  const check = useRpc(checkRpc);
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (force: boolean) => check({ force }),
    onSuccess: ({ failed }, force) => {
      if (force && failed.length > 0) toast.error(`Could not reach ${failed.join(", ")}`);
      return client.invalidateQueries({ queryKey: [ROOT, "overview"] });
    },
    onError: (error, force) => {
      if (force) toast.error(error.message);
    },
  });
}

/** runs one change to its end, and refreshes everything it may have touched */
export function useRun() {
  const run = useRpc(runRpc);
  const ask = useRpc(jobRpc);
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationKey: RUN,
    mutationFn: async (action: SkillAction) => {
      let result: JobResult = await run({ action });
      while (result.state === "running") result = await ask({ id: result.id });
      if (result.state === "failed") throw new Error(result.message);
      return result.message;
    },
    onSuccess: (message, action) => {
      // a switch shows its own result
      if (action.type !== "toggle") toast.show(message, { variant: "success" });
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: [ROOT], predicate: (query) => query.queryKey[1] !== "overview" });
      // the caller stays busy until the list shows the change
      return client.invalidateQueries({ queryKey: [ROOT, "overview"] });
    },
  });
}

export const useBusy = () => useIsMutating({ mutationKey: RUN }) > 0;
