import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { ModelsScreen } from "./client/models-screen";
import { listServers } from "./shared/servers";

function ModelsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const get = useRpc(listServers);
  const servers = useQuery({ queryKey: ["mlx-servers"], queryFn: () => get({}), refetchInterval: 15_000 }).data?.servers ?? [];
  const failed = servers.filter((server) => server.state === "failed").length;
  const running = servers.filter((server) => server.state === "running").length;
  const label = failed ? `Models · ${failed} failed` : servers.length ? `Models · ${running}/${servers.length} running` : "Models";
  return <SidebarRow icon="Cpu" label={label} active={currentScreen?.screenId === "models"} onPress={() => openScreen({ screenId: "models" })} />;
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "models", title: "Models", Component: ModelsScreen });
  client.addSidebarHeaderItem({ id: "models", title: "Models", Component: ModelsItem });
  client.addCommandCenterItem({
    id: "open-models",
    title: "Open MLX models",
    icon: "Cpu",
    keywords: ["mlx", "mlx-serve", "local models", "llm", "pull"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "models" });
    },
  });
  return () => {};
}
