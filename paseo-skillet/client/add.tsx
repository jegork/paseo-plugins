import { ExternalLink, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button, Empty, type Theme, useStyles } from "./kit";
import { useBusy, useRun, useSearch } from "./queries";

const TYPING_MS = 400;

/** searches skills.sh; before you type, it offers what the repos you already use still have */
export function AddModal({ theme, compact, open, onClose }: { theme: Theme; compact: boolean; open: boolean; onClose(): void }) {
  return (
    <Modal title="Add a skill" open={open} onOpenChange={(next) => !next && onClose()}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }}>
        {open ? <AddList theme={theme} compact={compact} /> : null}
      </Modal.Content>
    </Modal>
  );
}

function AddList({ theme, compact }: { theme: Theme; compact: boolean }) {
  const styles = useStyles(theme, compact);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), TYPING_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const search = useSearch(query);
  const run = useRun();
  const busy = useBusy();
  const hits = query === "" ? search.data?.hits.filter((hit) => !hit.installed) : search.data?.hits;

  return (
    <View style={{ flex: 1, minHeight: 420 }}>
      <View style={{ padding: 16, gap: 8 }}>
        <TextInput style={styles.input} value={text} onChangeText={setText} placeholder="Search skills.sh" placeholderTextColor={theme.colors.foregroundMuted} autoFocus={!compact} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Search skills.sh" />
        <Text style={styles.muted}>{query === "" ? "From repos you already use" : "A skill can tell your agents what to do, so read it before you trust it."}</Text>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
        {search.isFetching && hits === undefined ? <Empty styles={styles}>Searching…</Empty> : null}
        {search.error ? <Empty styles={styles}>{search.error.message}</Empty> : null}
        {hits?.length === 0 ? <Empty styles={styles}>{query === "" ? "You have every skill of the repos you use. Type to search for others." : "Nothing found."}</Empty> : null}
        {hits?.map((hit) => {
          const installing = run.isPending && run.variables.type === "install" && run.variables.name === hit.name && run.variables.source === hit.source;
          return (
            <View key={`${hit.source}/${hit.name}`} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 }}>
              <View style={[styles.grow, { gap: 1 }]}>
                <Text style={styles.name} numberOfLines={1}>
                  {hit.name}
                </Text>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {hit.url === null ? <Text style={styles.muted}>{hit.source}</Text> : <ExternalLink href={hit.url}>{hit.source}</ExternalLink>}
                  {hit.installs === null ? null : <Text style={styles.muted}>{hit.installs} installs</Text>}
                </View>
              </View>
              {hit.installed ? <Text style={styles.muted}>Installed</Text> : <Button theme={theme} label={installing ? "Installing…" : "Install"} disabled={busy} onPress={() => run.mutate({ type: "install", source: hit.source, name: hit.name })} />}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}
