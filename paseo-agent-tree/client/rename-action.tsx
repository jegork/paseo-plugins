import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { resolveRenameSuggestion, type RenameSuggestion } from "../shared/rename-rpc";

export function RenameAction({ suggestion, theme, fontSize, indent }: {
  suggestion: RenameSuggestion;
  theme: PluginTheme;
  fontSize: number;
  indent: number;
}) {
  const resolve = useRpc(resolveRenameSuggestion);
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (action: "rename" | "dismiss") => resolve({ agentId: suggestion.agentId, turnId: suggestion.turnId, action }),
    async onSuccess({ applied }) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent-tree", "rename-suggestions"] }),
        ...(applied ? [queryClient.invalidateQueries({ queryKey: ["agent-tree", "directory"] })] : []),
      ]);
    },
  });
  const colors = theme.colors;

  return (
    <View style={{ paddingLeft: indent, paddingRight: 12, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground, fontSize }}>Suggested name: {suggestion.title}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Rename agent to ${suggestion.title}`}
          disabled={action.isPending}
          onPress={() => action.mutate("rename")}
          style={({ pressed }) => ({ minHeight: 48, justifyContent: "center", paddingHorizontal: 8, opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ color: colors.foreground, fontSize, fontWeight: "600" }}>
            {action.isPending && action.variables === "rename" ? "Renaming…" : "Rename"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss name suggestion"
          disabled={action.isPending}
          onPress={() => action.mutate("dismiss")}
          style={({ pressed }) => ({ minHeight: 48, justifyContent: "center", paddingHorizontal: 8, opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize }}>Dismiss</Text>
        </Pressable>
      </View>
      {action.isError ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize }}>
          Could not {action.variables === "rename" ? "rename the agent" : "dismiss the suggestion"}. Try again.
        </Text>
      ) : null}
    </View>
  );
}
