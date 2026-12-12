import { View } from "react-native";
import { type SkillRow, TOOL_LABEL } from "../shared/contracts";
import { Chip, type Theme } from "./kit";
import { useRun } from "./queries";

export function Switches({ theme, skill }: { theme: Theme; skill: SkillRow }) {
  const run = useRun();
  const { name, scope } = skill;
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {skill.switches.map(({ tool, on, locked }) => {
        const busy = run.isPending && run.variables.type === "toggle" && run.variables.tool === tool;
        return <Chip key={tool} theme={theme} role="switch" label={TOOL_LABEL[tool]} on={busy ? !on : on} locked={locked !== null} busy={busy} onPress={() => run.mutate({ type: "toggle", scope, name, tool, on: !on })} />;
      })}
    </View>
  );
}
