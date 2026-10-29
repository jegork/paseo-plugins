import type { PluginClientContext } from "@getpaseo/plugin/client";
import { FileImpactPanel } from "./client/file-panel";
import { ImpactPanel } from "./client/panel";
import { symbolAttachments } from "./shared/codegraph";

/** languages codegraph indexes; others only ever reach the not-indexed state */
const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "kts", "scala", "cs", "rb", "php", "swift", "dart", "c", "h", "cc", "cpp", "hpp", "m", "mm", "lua", "vue", "svelte"];

export default function contribute(client: PluginClientContext) {
  client.addAttachmentSource(symbolAttachments);
  client.addWorkspacePanel({
    id: "impact",
    title: "Impact",
    icon: "Waypoints",
    context: "workspace",
    locations: ["explorer", "workspace"],
    Component: ImpactPanel,
  });
  client.addFilePanel({
    id: "impact",
    title: "Impact",
    icon: "Waypoints",
    files: { extensions: SOURCE_EXTENSIONS },
    Component: FileImpactPanel,
  });
  client.addCommandCenterItem({
    id: "open-impact",
    title: "Open impact panel",
    icon: "Waypoints",
    keywords: ["codegraph", "impact", "affected", "dependents", "tests"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("impact");
    },
  });
  return () => {};
}
