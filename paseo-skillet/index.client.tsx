import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { contributePills } from "./client/pill";
import { SkillsScreen } from "./client/screen";

const SCREEN = "skills";

function SkillsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="BookOpen" active={currentScreen?.screenId === SCREEN} onPress={() => openScreen({ screenId: SCREEN })} />;
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({ id: SCREEN, title: "Skills", Component: SkillsScreen }),
    client.addSidebarHeaderItem({ id: SCREEN, title: "Skills", Component: SkillsItem }),
    client.addCommandCenterItem({
      id: "open",
      title: "Manage skills",
      icon: "BookOpen",
      keywords: ["skill", "skillet", "install", "update"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREEN }),
    }),
    contributePills(client, ({ name, scope }) => client.openScreen({ screenId: SCREEN, params: { name, ...(scope === null ? {} : { scope }) } })),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
