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
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap: compact ? 2 : 6 }}
    >
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={
              tab.attention === 0 ? tab.name : `${tab.name}, ${tab.attention} need${tab.attention === 1 ? "s" : ""} you`
            }
            onPress={() => onSelect(tab.id)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              paddingHorizontal: compact ? 7 : 10,
              minWidth: 44,
              minHeight: compact ? 44 : 36,
              borderBottomWidth: 2,
              borderBottomColor: selected ? theme.colors.statusSuccess : "transparent",
              backgroundColor: pressed ? theme.colors.surface2 : "transparent",
            })}
          >
            <Text
              style={{ fontSize, fontWeight: "500", color: selected ? theme.colors.foreground : theme.colors.foregroundMuted }}
            >
              {tab.name}
            </Text>
            {tab.attention === 0 ? null : <Text style={{ fontSize, color: theme.colors.statusWarning }}>{tab.attention}</Text>}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
