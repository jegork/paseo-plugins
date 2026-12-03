import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { checkClefConnection } from "../shared/rename-rpc";
import { EnvironmentsSection } from "./environments-section";
import { clefApiUrlSchema, treeSettings, type TreeSettingsValues } from "../shared/settings";

function ClefApiSetting({ saved, onSave }: { saved: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(saved);
  const parsed = clefApiUrlSchema.safeParse(draft);
  const isSaved = parsed.success && parsed.data === saved;
  const check = useRpc(checkClefConnection);
  const probe = useMutation({ mutationFn: () => check({}) });
  const result = probe.data;
  return (
    <>
      <SettingsInput
        label="Clef API URL"
        hint="Full endpoint, including /v1/systemone. This server receives the agent title and latest short message."
        initialValue={saved}
        onChangeText={setDraft}
        error={parsed.success ? null : parsed.error.issues[0]?.message}
      />
      <SettingsAction
        label="API address"
        actionLabel="Save URL"
        disabled={!parsed.success || parsed.data === saved}
        onPress={() => { if (parsed.success) onSave(parsed.data); }}
      />
      <SettingsAction
        label="Clef connection"
        hint={!isSaved ? "Save the URL before checking it." : result?.ok ? "Connected. Clef returned a valid decision." : "Send a sample request without sharing any chat text."}
        error={isSaved ? (result?.ok === false ? result.message : probe.isError ? "Could not run the check. Try again." : null) : null}
        actionLabel={probe.isPending ? "Checking…" : "Check connection"}
        disabled={!isSaved || probe.isPending}
        onPress={() => probe.mutate()}
      />
    </>
  );
}

export function TreeSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(treeSettings);

  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {settings.status === "loading" ? "Loading settings" : settings.error}
        </Text>
      </View>
    );
  }

  const { values, revision } = settings;
  function update(patch: Partial<TreeSettingsValues>) {
    void settings.save({ ...values, ...patch }, revision);
  }

  return (
    <View style={{ gap: 16 }}>
      <EnvironmentsSection dangerColor={theme.colors.statusDanger} />

      <SettingsSection title="Filters">
        <SettingsCard>
          <SettingsSwitch
            label="Hide closed agents"
            hint="Closed means the daemon holds no live session, not that the work finished"
            value={values.hideClosed}
            onValueChange={(next) => update({ hideClosed: next })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Bulk archive">
        <SettingsCard>
          <SettingsSelect
            label="Only sweep agents closed for"
            hint="The bulk button never offers a thread that went dormant more recently"
            value={values.sweepAgeDays}
            options={[
              { label: "1 day", value: "1" },
              { label: "3 days", value: "3" },
              { label: "7 days", value: "7" },
              { label: "30 days", value: "30" },
            ]}
            onValueChange={(next) => update({ sweepAgeDays: next as TreeSettingsValues["sweepAgeDays"] })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSelect
            label="Text size"
            value={values.textSize}
            options={[
              { label: "Small", value: "small" },
              { label: "Medium", value: "medium" },
              { label: "Large", value: "large" },
            ]}
            onValueChange={(next) => update({ textSize: next as TreeSettingsValues["textSize"] })}
          />
          <SettingsSelect
            label="Density"
            value={values.density}
            options={[
              { label: "Comfortable", value: "comfortable" },
              { label: "Compact", value: "compact" },
            ]}
            onValueChange={(next) => update({ density: next as TreeSettingsValues["density"] })}
          />
          <SettingsSwitch
            label="Diff stats"
            hint="Additions and deletions on workspace headers"
            value={values.showDiffStats}
            onValueChange={(next) => update({ showDiffStats: next })}
          />
          <SettingsSwitch
            label="Model"
            hint="Show the model on each agent row"
            value={values.showModel}
            onValueChange={(next) => update({ showModel: next })}
          />
          <SettingsSwitch
            label="Last error"
            hint="Show the failure under an erroring agent"
            value={values.showLastError}
            onValueChange={(next) => update({ showLastError: next })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agent names">
        <SettingsCard>
          <SettingsSwitch
            label="Suggest agent renames"
            hint="Use Clef to suggest a name from your latest short message. Nothing is renamed until you confirm."
            value={values.suggestAgentRenames}
            onValueChange={(value) => update({ suggestAgentRenames: value })}
          />
          <ClefApiSetting key={values.clefApiUrl} saved={values.clefApiUrl} onSave={(clefApiUrl) => update({ clefApiUrl })} />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsAction
            label="Restore default settings"
            hint="Shared by every client connected to this host"
            actionLabel="Reset"
            onPress={() => void settings.reset()}
          />
        </SettingsCard>
      </SettingsSection>
      {settings.saveError === null ? null : (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12, paddingHorizontal: 16 }}>
          {settings.saveError}
        </Text>
      )}
    </View>
  );
}
