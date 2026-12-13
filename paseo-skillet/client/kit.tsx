import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useMemo } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { Invocation } from "../shared/contracts";
import { INVOCATION_TAG } from "../shared/list";

export type Theme = PluginHostProps["theme"];

// an unknown family falls back to a proportional font on Android
export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

export function makeStyles(theme: Theme, compact: boolean) {
  const c = theme.colors;
  return {
    title: { color: c.foreground, fontSize: compact ? 20 : 18, fontWeight: "600" as const },
    name: { color: c.foreground, fontSize: compact ? 15 : 14, fontWeight: "500" as const },
    text: { color: c.foreground, fontSize: 13, lineHeight: 19 },
    muted: { color: c.foregroundMuted, fontSize: 12, lineHeight: 17 },
    section: { color: c.foregroundMuted, fontSize: 12, fontWeight: "600" as const },
    bad: { color: c.statusDanger, fontSize: 12, lineHeight: 17 },
    mono: { color: c.foregroundMuted, fontSize: 11, fontFamily: MONO },
    inline: { flexDirection: "row" as const, alignItems: "center" as const, flexWrap: "wrap" as const, gap: 8 },
    grow: { flex: 1, minWidth: 0 },
    box: { borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1, padding: 12, gap: 10 },
    input: {
      color: c.foreground,
      backgroundColor: c.surface1,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: compact ? 10 : 7,
      // smaller text makes iOS zoom into the page
      fontSize: compact ? 16 : 13,
    },
  };
}

export type Styles = ReturnType<typeof makeStyles>;

export const useStyles = (theme: Theme, compact: boolean) => useMemo(() => makeStyles(theme, compact), [theme, compact]);

/** a finger needs more room than a pointer */
const slop = { top: 8, bottom: 8, left: 4, right: 4 };

interface ButtonProps {
  theme: Theme;
  label: string;
  onPress(): void;
  icon?: string;
  kind?: "primary" | "danger" | "plain";
  disabled?: boolean;
}

export function Button({ theme, label, onPress, icon, kind = "plain", disabled = false }: ButtonProps) {
  const c = theme.colors;
  const filled = kind === "plain" ? c.surface2 : kind === "primary" ? c.accent : c.statusDanger;
  const color = kind === "plain" ? c.foreground : kind === "primary" ? c.accentForeground : c.surface0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-disabled={disabled}
      disabled={disabled}
      hitSlop={slop}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        backgroundColor: filled,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      {icon === undefined ? null : <Icon name={icon} size={14} color={color} />}
      <Text style={{ color, fontSize: 13, fontWeight: kind === "plain" ? "400" : "600" }}>{label}</Text>
    </Pressable>
  );
}

interface ChipProps {
  theme: Theme;
  label: string;
  on: boolean;
  onPress(): void;
  role: "switch" | "radio";
  locked?: boolean;
  busy?: boolean;
}

/** a small two-state control; filled means on */
export function Chip({ theme, label, on, onPress, role, locked = false, busy = false }: ChipProps) {
  const c = theme.colors;
  const color = on ? c.foreground : c.foregroundMuted;
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      aria-checked={on}
      aria-disabled={locked || busy}
      disabled={locked || busy}
      hitSlop={slop}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: on ? c.surface2 : "transparent",
        paddingHorizontal: 9,
        paddingVertical: 4,
        opacity: busy ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      {role === "switch" ? locked ? <Icon name="Lock" size={10} color={color} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: on ? c.statusSuccess : c.border }} /> : null}
      <Text style={{ color, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

/** shown only for a skill that does not work the usual way */
export function InvocationTag({ theme, invocation }: { theme: Theme; invocation: Invocation | null }) {
  const label = invocation === null ? null : INVOCATION_TAG[invocation];
  if (label === null) return null;
  return (
    <View style={{ borderRadius: 4, backgroundColor: theme.colors.surface2, paddingHorizontal: 5, paddingVertical: 1, flexShrink: 0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
    </View>
  );
}

export function BackLink({ theme, label, onPress }: { theme: Theme; label: string; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={slop} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}>
      <Icon name="ChevronLeft" size={14} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

export function Empty({ styles, children }: { styles: Styles; children: ReactNode }) {
  return (
    <View style={{ padding: 24, alignItems: "center" }}>
      <Text style={[styles.muted, { textAlign: "center" }]}>{children}</Text>
    </View>
  );
}
