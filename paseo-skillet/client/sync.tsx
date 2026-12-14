import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { NewerFile, SyncChoice, SyncStatus } from "../shared/contracts";
import { count } from "../shared/list";
import { Button, Chip, type Theme, useStyles } from "./kit";
import { useBusy, useRun } from "./queries";

/** carries the skills into the dotfiles repo with the skillet cli */
export function SyncModal({ theme, compact, status, open, onClose }: { theme: Theme; compact: boolean; status: SyncStatus; open: boolean; onClose(): void }) {
  const styles = useStyles(theme, compact);
  const [push, setPush] = useState(false);
  const run = useRun();
  const busy = useBusy();
  const sync = (withPush: boolean) => run.mutate({ type: "sync", push: withPush }, { onSuccess: onClose });
  return (
    <Modal title="Sync to your dotfiles" open={open} onOpenChange={(next) => !next && onClose()}>
      <Modal.Content>
        {status.state !== "ready" ? (
          <Text style={styles.text}>{status.state === "missing" ? "The skillet command is not installed." : status.reason}</Text>
        ) : status.newer.length > 0 ? (
          <Resolve theme={theme} compact={compact} files={status.newer} />
        ) : status.pending > 0 ? (
          <View style={{ gap: 14, alignItems: "flex-start" }}>
            <Text style={styles.text}>{`${count(status.pending, "changed file")} will be committed to ${status.branch}.`}</Text>
            <Chip theme={theme} role="switch" label="Also push" on={push} onPress={() => setPush(!push)} />
            {push && status.ahead > 0 ? <Text style={styles.muted}>{`${count(status.ahead, "earlier commit")} on ${status.branch} will be pushed too.`}</Text> : null}
            <Button theme={theme} kind="primary" label={run.isPending ? "Syncing…" : push ? "Commit and push" : "Commit"} disabled={busy} onPress={() => sync(push)} />
          </View>
        ) : status.ahead > 0 ? (
          <View style={{ gap: 14, alignItems: "flex-start" }}>
            <Text style={styles.text}>{`Every skill change is committed. ${count(status.ahead, "commit")} on ${status.branch} ${status.ahead === 1 ? "is" : "are"} not pushed yet, which can include other dotfiles.`}</Text>
            <Button theme={theme} kind="primary" label={run.isPending ? "Pushing…" : `Push ${count(status.ahead, "commit")}`} disabled={busy} onPress={() => sync(true)} />
          </View>
        ) : (
          <Text style={styles.text}>{status.ahead < 0 ? `Every skill change is committed. ${status.branch} has no upstream branch yet, so push it once from a terminal.` : "Your dotfiles have every skill change."}</Text>
        )}
      </Modal.Content>
    </Modal>
  );
}

const SIDES = [
  { use: "theirs", label: "Take theirs" },
  { use: "mine", label: "Keep mine" },
] as const;

/** what a choice would do that its label does not say */
function noteOf({ conflict, here, there }: NewerFile): string | null {
  if (!here) return "Not on this machine. Keep mine deletes it from your dotfiles.";
  if (!there) return `Deleted in your dotfiles${conflict ? ", but changed here" : ""}. Take theirs deletes it here.`;
  return conflict ? "Also changed on this machine." : null;
}

/** picks a side for every file the dotfiles repo has in a newer version */
function Resolve({ theme, compact, files }: { theme: Theme; compact: boolean; files: NewerFile[] }) {
  const styles = useStyles(theme, compact);
  const [picked, setPicked] = useState<Record<string, SyncChoice["use"]>>({});
  const run = useRun();
  const busy = useBusy();
  const choices = files.flatMap((file) => {
    const use = picked[file.path];
    return use === undefined ? [] : [{ ...file, use }];
  });
  const lost = choices.filter((choice) => choice.conflict && choice.here && choice.use === "theirs").length;
  const replaced = choices.filter((choice) => choice.use === "mine").length;
  const open = files.length - choices.length;
  return (
    <View style={{ gap: 14 }}>
      <Text style={styles.text}>Your dotfiles have newer versions of these files. Choose which one to use before you sync.</Text>
      {files.length < 2 ? null : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {SIDES.map(({ use, label }) => (
            <Button key={use} theme={theme} label={`${label} for all`} disabled={busy} onPress={() => setPicked(Object.fromEntries(files.map((file) => [file.path, use])))} />
          ))}
        </View>
      )}
      {files.map((file) => (
        <View key={file.path} style={{ gap: 6 }}>
          <Text style={styles.mono} selectable>{`~/${file.path}`}</Text>
          {noteOf(file) === null ? null : <Text style={[styles.muted, { color: theme.colors.statusWarning }]}>{noteOf(file)}</Text>}
          <View accessibilityRole="radiogroup" accessibilityLabel={file.path} style={{ flexDirection: "row", gap: 6 }}>
            {SIDES.map(({ use, label }) => (
              <Chip key={use} theme={theme} role="radio" label={label} on={picked[file.path] === use} busy={busy} onPress={() => setPicked({ ...picked, [file.path]: use })} />
            ))}
          </View>
        </View>
      ))}
      {lost === 0 ? null : <Text style={[styles.muted, { color: theme.colors.statusWarning }]}>{`Your own changes to ${count(lost, "file")} will be lost.`}</Text>}
      {replaced === 0 ? null : <Text style={styles.muted}>{`The dotfiles version of ${count(replaced, "file")} will be replaced or deleted. Git still has it only if it was committed.`}</Text>}
      <View style={{ alignItems: "flex-start" }}>
        <Button
          theme={theme}
          kind="primary"
          label={run.isPending ? "Applying…" : open > 0 ? `${count(open, "file")} left to choose` : `Apply to ${count(files.length, "file")}`}
          disabled={busy || open > 0}
          onPress={() => run.mutate({ type: "resolve", choices }, { onSuccess: () => setPicked({}) })}
        />
      </View>
    </View>
  );
}
