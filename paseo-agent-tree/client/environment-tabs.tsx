import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/react-native";
import { Pressable, Text } from "react-native";
import type { EnvironmentTab } from "../shared/environments";

interface EnvironmentTabsProps {
  readonly tabs: readonly EnvironmentTab[];
  readonly active: string;
  readonly theme: PluginTheme;
  readonly fontSize: number;
  readonly compact: boolean;
  readonly onSelect: (id: string) => void;
}

/** One press per environment; the count is agents that need you there. */
export function EnvironmentTabs({ tabs, active, theme, fontSize, compact, onSelect }: EnvironmentTabsProps) {
  if (tabs.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 4 }}>
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.attention === 0 ? tab.name : `${tab.name}, ${tab.attention} need you`}
            onPress={() => onSelect(tab.id)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: compact ? 8 : 6,
              borderRadius: 8,
              backgroundColor: selected ? theme.colors.surface2 : "transparent",
            }}
          >
            <Text style={{ fontSize, fontWeight: selected ? "600" : "400", color: selected ? theme.colors.foreground : theme.colors.foregroundMuted }}>
              {tab.name}
            </Text>
            {tab.attention === 0 ? null : <Text style={{ fontSize, color: theme.colors.statusWarning }}>{tab.attention}</Text>}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
