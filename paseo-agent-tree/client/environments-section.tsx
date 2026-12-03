import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSelect, type SettingsInputHandle } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Text } from "react-native";
import {
  addEnvironment,
  assignProject,
  environmentsSettings,
  removeEnvironment,
  renameEnvironment,
  type Environments,
} from "../shared/environments";
import { useDirectory } from "./use-directory";

const NONE = "none";

interface EnvironmentRowProps {
  readonly name: string;
  readonly projects: number;
  readonly onRename: (name: string) => string | null;
  readonly onRemove: () => void;
}

function EnvironmentRow({ name, projects, onRename, onRemove }: EnvironmentRowProps) {
  const draft = useRef(name);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [armed, setArmed] = useState(false);
  return (
    <>
      <SettingsInput
        label={name}
        hint={`${projects} ${projects === 1 ? "project" : "projects"}`}
        error={error}
        initialValue={name}
        onChangeText={(text) => {
          draft.current = text;
          setChanged(text.trim() !== name);
          setError(null);
        }}
      />
      {changed ? <SettingsAction label={`Rename ${name}`} actionLabel="Save name" onPress={() => setError(onRename(draft.current))} /> : null}
      <SettingsAction
        label={`Delete ${name}`}
        hint={armed ? "Its projects move to Other. No agent or workspace is touched." : undefined}
        actionLabel={armed ? "Confirm" : "Delete"}
        onPress={() => (armed ? onRemove() : setArmed(true))}
      />
    </>
  );
}

export function EnvironmentsSection({ dangerColor }: { readonly dangerColor: string }) {
  const settings = useSettings(environmentsSettings);
  const { data } = useDirectory();
  const input = useRef<SettingsInputHandle>(null);
  const [error, setError] = useState<string | null>(null);
  if (settings.status !== "ready") return null;
  const { values, revision } = settings;
  const save = (next: Environments) => void settings.save(next, revision);
  const projects = [...new Set(data?.projectIds.values())]
    .map((id) => ({ id, name: data?.projects.get(id) ?? id }))
    .sort((left, right) => left.name.localeCompare(right.name));

  function add() {
    const result = addEnvironment(values, input.current?.getText() ?? "", `env-${Date.now().toString(36)}`);
    setError(result.ok ? null : result.error);
    if (!result.ok) return;
    save(result.state);
    input.current?.replaceText("");
  }

  return (
    <>
      <SettingsSection title="Environments">
        <SettingsCard>
          {values.environments.map(({ id, name }) => (
            <EnvironmentRow
              key={`${id}:${name}`}
              name={name}
              projects={Object.values(values.projects).filter((environment) => environment === id).length}
              onRename={(next) => {
                const result = renameEnvironment(values, id, next);
                if (result.ok) save(result.state);
                return result.ok ? null : result.error;
              }}
              onRemove={() => save(removeEnvironment(values, id))}
            />
          ))}
          <SettingsInput
            ref={input}
            label="New environment"
            hint="Groups projects into a tab at the top of the tree, like Work or Personal"
            placeholder="Name"
            error={error}
            onChangeText={() => setError(null)}
          />
          <SettingsAction label="Add environment" actionLabel="Add" disabled={settings.saving} onPress={add} />
        </SettingsCard>
      </SettingsSection>
      {values.environments.length === 0 ? null : (
        <SettingsSection title="Projects in environments">
          <SettingsCard>
            {projects.map(({ id, name }) => (
              <SettingsSelect
                key={id}
                label={name}
                value={values.projects[id] ?? NONE}
                disabled={settings.saving}
                options={[{ label: "Other", value: NONE }, ...values.environments.map((entry) => ({ label: entry.name, value: entry.id }))]}
                onValueChange={(next) => save(assignProject(values, id, next === NONE ? null : next))}
              />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      {settings.saveError === null ? null : <Text style={{ color: dangerColor, fontSize: 12, paddingHorizontal: 16 }}>{settings.saveError}</Text>}
    </>
  );
}
