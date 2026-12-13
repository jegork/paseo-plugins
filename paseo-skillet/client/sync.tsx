import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { SyncStatus } from "../shared/contracts";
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
          <View style={{ gap: 8 }}>
            <Text style={styles.text}>Your dotfiles have newer versions of these files. Apply or merge them first, or a sync would undo them:</Text>
            <Text style={styles.mono} selectable>
              {status.newer.join("\n")}
            </Text>
          </View>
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
          <Text style={styles.text}>{status.ahead < 0 ? `Every skill change is committed. ${status.branch} has no remote to push to.` : "Your dotfiles have every skill change."}</Text>
        )}
      </Modal.Content>
    </Modal>
  );
}
