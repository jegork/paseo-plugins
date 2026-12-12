import { Markdown } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { Styles } from "./kit";
import { useSkillText } from "./queries";

export function SkillText({ styles, scope, name }: { styles: Styles; scope: string | null; name: string }) {
  const { data, error } = useSkillText(scope, name);
  if (error) return <Text style={styles.bad}>{error.message}</Text>;
  if (data === undefined) return <Text style={styles.muted}>Reading…</Text>;
  const others = data.files.filter((file) => file !== "SKILL.md");
  return (
    <View style={{ gap: 12 }}>
      {others.length === 0 ? null : (
        <Text style={styles.mono} selectable>
          {others.slice(0, 12).join("\n")}
          {others.length > 12 ? `\nand ${others.length - 12} more` : ""}
        </Text>
      )}
      <Markdown>{data.body}</Markdown>
    </View>
  );
}
