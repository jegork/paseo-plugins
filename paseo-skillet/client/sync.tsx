import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { SyncStatus } from "../shared/contracts";
import { Button, Chip, type Theme, useStyles } from "./kit";
import { useBusy, useRun } from "./queries";

/** carries the skills into the dotfiles repo with the skillet cli */
export function SyncModal({ theme, compact, status, open, onClose }: { theme: Theme; compact: boolean; status: SyncStatus; open: boolean; onClose(): void }) {
  const styles = useStyles(theme, compact);
  const [push, setPush] = useState(false);
  const run = useRun();
  const busy = useBusy();
  const commits = (count: number) => `${count} commit${count === 1 ? "" : "s"}`;
  return (
    <Modal title="Sync to your dotfiles" open={open} onOpenChange={(next) => !next && onClose()}>
      <Modal.Content>
        {status.state !== "ready" ? (
          <Text style={styles.text}>{status.state === "missing" ? "The skillet command is not installed." : status.reason}</Text>
        ) : status.newer.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text style={styles.text}>Your dotfiles have newer versions of these files. Apply or merge them first, or a sync would undo them:</Text>
            <Text style={styles.mono} selectable>
              {status.newer.join("\n")}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 14, alignItems: "flex-start" }}>
            <Text style={styles.text}>{status.pending === 0 ? "Everything here is already committed." : `${status.pending} changed file${status.pending === 1 ? "" : "s"} will be committed to ${status.branch}.`}</Text>
            <Chip theme={theme} role="switch" label="Also push" on={push} onPress={() => setPush(!push)} />
            {push && status.ahead > 0 ? <Text style={styles.muted}>{`${commits(status.ahead)} on ${status.branch} ${status.ahead === 1 ? "is" : "are"} not pushed yet, and will go along.`}</Text> : null}
            <Button
              theme={theme}
              kind="primary"
              label={run.isPending ? "Syncing…" : push ? "Commit and push" : "Commit"}
              disabled={busy || (status.pending === 0 && !(push && status.ahead > 0))}
              onPress={() => run.mutate({ type: "sync", push }, { onSuccess: onClose })}
            />
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}
