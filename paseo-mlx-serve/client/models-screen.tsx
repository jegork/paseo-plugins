import type { PluginHostProps, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { LoadTimeline } from "./load-timeline";
import {
  engineOf,
  keepStopped,
  listModels,
  listPulls,
  listServers,
  getServerList,
  mlxSettingsSchema,
  saveServerList,
  serverAction,
  serverCards,
  serverLog,
  serverSchema,
  startPull,
  type ServerConfig,
  type ServerEngine,
  type ServerStatus,
} from "../shared/servers";

type Theme = PluginHostProps["theme"];
type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: Theme, compact: boolean) {
  const c = theme.colors;
  return {
    screen: { flex: 1, backgroundColor: c.surface0 },
    content: { padding: compact ? 16 : 24, gap: 24, maxWidth: 960, width: "100%" as const, alignSelf: "center" as const },
    h2: { color: c.foreground, fontSize: 15, fontWeight: "600" as const },
    hint: { color: c.foregroundMuted, fontSize: 12 },
    text: { color: c.foreground, fontSize: 13 },
    mono: { color: c.foregroundMuted, fontSize: 11, fontFamily: "Menlo" },
    error: { color: c.statusDanger, fontSize: 12 },
    card: { borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1, padding: 12, gap: 8 },
    row: { flexDirection: compact ? ("column" as const) : ("row" as const), gap: 8, alignItems: compact ? ("stretch" as const) : ("center" as const) },
    inline: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, alignItems: "center" as const },
    button: { borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: c.surface2 },
    buttonText: { color: c.foreground, fontSize: 12 },
    primary: { borderRadius: 6, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: c.accent },
    primaryText: { color: c.accentForeground, fontSize: 12, fontWeight: "600" as const },
    input: { borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6, color: c.foreground, backgroundColor: c.surface0, fontSize: 13, flex: compact ? undefined : 1 },
    log: { backgroundColor: c.surface0, borderRadius: 6, padding: 8, maxHeight: 260 },
  };
}

const STATE_LABEL: Record<ServerStatus["state"], string> = {
  checking: "Checking",
  running: "Running",
  starting: "Starting",
  stopped: "Stopped",
  failed: "Failed",
};

function stateColor(theme: Theme, state: ServerStatus["state"]): string {
  if (state === "running") return theme.colors.statusSuccess;
  if (state === "failed") return theme.colors.statusDanger;
  if (state === "starting") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function Button({ label, onPress, styles, primary, disabled }: { label: string; onPress: () => void; styles: Styles; primary?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[primary ? styles.primary : styles.button, disabled ? { opacity: 0.5 } : null]}>
      <Text style={primary ? styles.primaryText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

type Action = { name: string; action: "start" | "stop" | "restart" };

function useServerActions(onStopped: (name: string) => void) {
  const run = useRpc(serverAction);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState<(Action & { message: string }) | null>(null);
  const mutation = useMutation({
    mutationFn: (input: Action & { confirm?: boolean }) => run({ ...input, confirm: input.confirm ?? false }),
    onSuccess: (result, input) => {
      if (result.needsConfirm) setConfirm({ ...input, message: result.message });
      else if (result.ok) {
        toast.show(result.message, { variant: "success" });
        if (input.action === "stop") onStopped(input.name);
      }
      else toast.error(result.message);
    },
    onError: (error) => toast.error(String(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mlx-servers"] }),
  });
  return { mutation, confirm, setConfirm };
}

function ServerLog({ name, styles }: { name: string; styles: Styles }) {
  const read = useRpc(serverLog);
  const query = useQuery({ queryKey: ["mlx-log", name], queryFn: () => read({ name, lines: 80 }), refetchInterval: 3_000 });
  const log = query.data;
  if (!log) return <Text style={styles.hint}>{query.error ? String(query.error) : "Reading the log…"}</Text>;
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.hint}>{log.path}</Text>
      <ScrollView style={styles.log}>
        <Text style={styles.mono} selectable>
          {log.lines.length ? log.lines.join("\n") : "The log is empty."}
        </Text>
      </ScrollView>
      {log.startLines.length ? (
        <>
          <Text style={styles.hint}>Start output: {log.startPath}</Text>
          <ScrollView style={styles.log}>
            <Text style={styles.mono} selectable>
              {log.startLines.join("\n")}
            </Text>
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

function ServerCard(props: {
  server: ServerStatus;
  styles: Styles;
  theme: Theme;
  busy: boolean;
  onAction: (action: Action["action"]) => void;
  onToggleKeep: () => void;
  onRemove: () => void;
}) {
  const { server, styles, theme, busy } = props;
  const [showLog, setShowLog] = useState(false);
  const up = server.state === "running" || server.state === "starting";
  const engine = engineOf(server);
  return (
    <View style={styles.card}>
      <View style={styles.inline}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: stateColor(theme, server.state) }} />
        <Text style={styles.h2}>{server.name}</Text>
        <Text style={[styles.text, { color: stateColor(theme, server.state) }]}>{STATE_LABEL[server.state]}</Text>
        {engine === "splash" ? <Text style={styles.hint}>splash</Text> : null}
        {server.adopted ? <Text style={styles.hint}>started outside Paseo</Text> : null}
      </View>
      <Text style={styles.text}>
        {server.model} · {server.baseUrl}
        {server.ctxSize ? ` · ctx ${server.ctxSize}` : ""}
        {server.kvQuant ? ` · kv ${server.kvQuant === "off" ? (engine === "splash" ? "bf16" : "off") : engine === "splash" && server.kvQuant === "4" ? "nvfp4" : `${server.kvQuant}-bit`}` : ""}
        {engine === "mlx-serve" && server.prefixCacheMem ? ` · cache ${server.prefixCacheMem}` : ""}
        {server.prefixCacheDisk ? ` · disk ${server.prefixCacheDisk}` : ""}
        {engine === "mlx-serve" && server.prefillChunk ? ` · chunk ${server.prefillChunk}` : ""}
      </Text>
      <Text style={styles.hint}>
        {server.keepRunning ? "Keep running on" : "Keep running off"}
        {server.pid ? ` · pid ${server.pid}` : ""}
        {server.memoryBytes !== undefined ? ` · ${formatBytes(server.memoryBytes)} ${engine === "splash" ? "Splash" : "MLX"} memory` : ""}
      </Text>
      {server.reason ? <Text style={styles.error}>{server.reason}</Text> : null}
      <View style={styles.inline}>
        {up ? null : <Button label="Start" primary disabled={busy} onPress={() => props.onAction("start")} styles={styles} />}
        {up ? <Button label="Stop" disabled={busy} onPress={() => props.onAction("stop")} styles={styles} /> : null}
        {up ? <Button label="Restart" disabled={busy} onPress={() => props.onAction("restart")} styles={styles} /> : null}
        <Button label={showLog ? "Hide log" : "Log"} onPress={() => setShowLog((value) => !value)} styles={styles} />
        <Button label={server.keepRunning ? "Turn keep running off" : "Turn keep running on"} onPress={props.onToggleKeep} styles={styles} />
        <Button label="Remove" onPress={props.onRemove} styles={styles} />
      </View>
      {showLog ? <ServerLog name={server.name} styles={styles} /> : null}
    </View>
  );
}

type Draft = {
  name: string;
  engine: ServerEngine;
  model: string;
  port: string;
  ctxSize: string;
  kvQuant: "" | "8" | "4" | "off";
  prefixCacheMem: string;
  prefixCacheDisk: string;
  prefillChunk: string;
  keepRunning: boolean;
};
const EMPTY_DRAFT: Draft = {
  name: "",
  engine: "mlx-serve",
  model: "",
  port: "",
  ctxSize: "",
  kvQuant: "",
  prefixCacheMem: "",
  prefixCacheDisk: "",
  prefillChunk: "",
  keepRunning: false,
};
const KV_QUANT_CYCLE: readonly Draft["kvQuant"][] = ["", "8", "4", "off"];

function kvQuantLabel(value: Draft["kvQuant"]): string {
  if (value === "") return "KV quant: default";
  return value === "off" ? "KV quant: off" : `KV quant: ${value}-bit`;
}

function AddServer({ draft, setDraft, styles, onAdd }: { draft: Draft; setDraft: (draft: Draft) => void; styles: Styles; onAdd: (config: ServerConfig) => string | null }) {
  const [error, setError] = useState<string | null>(null);
  const field = (key: keyof Omit<Draft, "keepRunning" | "kvQuant" | "engine">, placeholder: string) => (
    <TextInput
      accessibilityLabel={placeholder}
      style={styles.input}
      placeholder={placeholder}
      value={draft[key]}
      autoCapitalize="none"
      autoCorrect={false}
      onChangeText={(text) => setDraft({ ...draft, [key]: text })}
    />
  );
  function cycleKvQuant() {
    const next = KV_QUANT_CYCLE[(KV_QUANT_CYCLE.indexOf(draft.kvQuant) + 1) % KV_QUANT_CYCLE.length] ?? "";
    setDraft({ ...draft, kvQuant: next });
  }
  function submit() {
    const parsed = serverSchema.safeParse({
      name: draft.name.trim(),
      engine: draft.engine === "mlx-serve" ? undefined : draft.engine,
      model: draft.model.trim(),
      port: Number(draft.port),
      ctxSize: draft.ctxSize.trim() === "" ? undefined : Number(draft.ctxSize),
      kvQuant: draft.kvQuant === "" ? undefined : draft.kvQuant,
      prefixCacheMem: draft.prefixCacheMem.trim() === "" ? undefined : draft.prefixCacheMem.trim(),
      prefixCacheDisk: draft.prefixCacheDisk.trim() === "" ? undefined : draft.prefixCacheDisk.trim(),
      prefillChunk: draft.prefillChunk.trim() === "" ? undefined : Number(draft.prefillChunk),
      keepRunning: draft.keepRunning,
    });
    if (!parsed.success) return setError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
    const refused = onAdd(parsed.data);
    setError(refused);
    if (!refused) setDraft(EMPTY_DRAFT);
  }
  return (
    <View style={styles.card}>
      <Text style={styles.h2}>Add a server</Text>
      <View style={styles.row}>
        {field("name", "name, like clef")}
        {field("model", "org/name in ~/.mlx-serve/models")}
      </View>
      <View style={styles.row}>
        {field("port", "port, 1024 or above")}
        {field("ctxSize", "context size (optional)")}
      </View>
      <View style={styles.row}>
        {field("prefixCacheMem", "prefix cache RAM, e.g. 8GB (optional)")}
        {field("prefixCacheDisk", "prefix cache disk, e.g. 20GB (optional)")}
      </View>
      <View style={styles.row}>
        {field("prefillChunk", "prefill chunk, e.g. 2048 (optional)")}
        <Button label={kvQuantLabel(draft.kvQuant)} onPress={cycleKvQuant} styles={styles} />
      </View>
      <View style={styles.inline}>
        <Button
          label={`Engine: ${draft.engine}`}
          onPress={() => setDraft({ ...draft, engine: draft.engine === "mlx-serve" ? "splash" : "mlx-serve" })}
          styles={styles}
        />
        <Button label={draft.keepRunning ? "Keep running: on" : "Keep running: off"} onPress={() => setDraft({ ...draft, keepRunning: !draft.keepRunning })} styles={styles} />
        <Button label="Add server" primary onPress={submit} styles={styles} />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.hint}>Every server binds 127.0.0.1 only.</Text>
    </View>
  );
}

function PullModel({ styles }: { styles: Styles }) {
  const [ref, setRef] = useState("");
  const pull = useRpc(startPull);
  const list = useRpc(listPulls);
  const toast = useToast();
  const queryClient = useQueryClient();
  const pulls = useQuery({ queryKey: ["mlx-pulls"], queryFn: () => list({}), refetchInterval: (query) => (query.state.data?.pulls.some((p) => p.state === "running") ? 1_000 : 10_000) });
  const start = useMutation({
    mutationFn: () => pull({ ref }),
    onSuccess: (result) => {
      if (!result.ok) return toast.error(result.message);
      setRef("");
      void queryClient.invalidateQueries({ queryKey: ["mlx-pulls"] });
    },
    onError: (error) => toast.error(String(error)),
  });
  const seenDone = pulls.data?.pulls.filter((p) => p.state === "done").length ?? 0;
  // a finished pull adds a model to the downloaded list
  useEffect(() => void queryClient.invalidateQueries({ queryKey: ["mlx-models"] }), [seenDone, queryClient]);
  return (
    <View style={styles.card}>
      <Text style={styles.h2}>Pull a model</Text>
      <View style={styles.row}>
        <TextInput
          accessibilityLabel="Model to pull"
          style={styles.input}
          placeholder="gemma4:26b or org/repo from Hugging Face"
          value={ref}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setRef}
          onSubmitEditing={() => start.mutate()}
        />
        <Button label="Pull" primary disabled={ref.trim() === "" || start.isPending} onPress={() => start.mutate()} styles={styles} />
      </View>
      {pulls.data?.pulls.map((p) => (
        <View key={p.ref} style={{ gap: 2 }}>
          <Text style={styles.text}>
            {p.ref} · {p.state === "running" ? (p.percent !== undefined ? `${p.percent}%` : "downloading") : p.state}
          </Text>
          <Text style={p.state === "failed" ? styles.error : styles.mono} numberOfLines={2}>
            {p.line}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function ModelsScreen({ theme, layout }: PluginScreenProps) {
  const styles = useMemo(() => makeStyles(theme, layout.compact), [theme, layout.compact]);
  const getConfig = useRpc(getServerList);
  const putConfig = useRpc(saveServerList);
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: ["mlx-config"], queryFn: () => getConfig({}), refetchInterval: 3_000 });
  const [saveError, setSaveError] = useState<string | null>(null);
  const getServers = useRpc(listServers);
  const getModels = useRpc(listModels);
  const servers = useQuery({ queryKey: ["mlx-servers"], queryFn: () => getServers({}), refetchInterval: 3_000 });
  const models = useQuery({ queryKey: ["mlx-models"], queryFn: () => getModels({}) });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const toast = useToast();

  function save(next: ServerConfig[]): string | null {
    const current = config.data;
    if (!current) return "The server list is not loaded yet.";
    const parsed = mlxSettingsSchema.safeParse({ servers: next });
    if (!parsed.success) return parsed.error.issues.map((issue) => issue.message).join(" ");
    // shown at once, so a server appears the moment it is added; the refetch below corrects it if the save is refused
    queryClient.setQueryData(["mlx-config"], { ...current, servers: parsed.data.servers });
    void putConfig({ servers: parsed.data.servers, revision: current.revision })
      .then((result) => {
        setSaveError(result.ok ? null : (result.error ?? "The server list was not saved."));
        if (!result.ok) toast.error("The server list was not saved. See the error above the list and try again.");
      })
      .catch((error) => setSaveError(String(error)))
      .finally(() => {
        void config.refetch();
        void servers.refetch();
      });
    return null;
  }
  const configs = config.data?.servers ?? [];
  const cards = config.data ? serverCards(configs, servers.data?.servers ?? [], Date.now()) : servers.data?.servers;
  const update = (name: string, change: (config: ServerConfig) => ServerConfig | null) => {
    const refused = save(configs.flatMap((config) => (config.name === name ? (change(config) ?? []) : [config])));
    if (refused) toast.error(refused);
  };
  // a stopped server stays stopped: otherwise keep running would start it again on the next reload
  const { mutation, confirm, setConfirm } = useServerActions((name) => {
    const next = keepStopped(configs, name);
    if (next) save(next);
  });

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <LoadTimeline theme={theme} />
      <View style={{ gap: 4 }}>
        <Text style={styles.h2}>Servers</Text>
        <Text style={styles.hint}>Servers with keep running on are checked every minute and started when nothing answers on their port.</Text>
      </View>
      {config.data?.error ? <Text style={styles.error}>~/.mlx-serve/servers.json is invalid, so the last valid list is shown: {config.data.error}</Text> : null}
      {saveError ? <Text style={styles.error}>Could not save the server list: {saveError}</Text> : null}
      {servers.error ? <Text style={styles.error}>{String(servers.error)}</Text> : null}
      {!cards && !servers.error ? <Text style={styles.hint}>Checking servers…</Text> : null}
      {cards?.length === 0 ? <Text style={styles.hint}>No servers yet. Add one below.</Text> : null}
      {cards?.map((server) => (
        <ServerCard
          key={server.name}
          server={server}
          styles={styles}
          theme={theme}
          busy={mutation.isPending && mutation.variables?.name === server.name}
          onAction={(action) => mutation.mutate({ name: server.name, action })}
          onToggleKeep={() => update(server.name, (config) => ({ ...config, keepRunning: !config.keepRunning }))}
          onRemove={() => update(server.name, () => null)}
        />
      ))}
      <AddServer draft={draft} setDraft={setDraft} styles={styles} onAdd={(config) => save([...configs, config])} />

      <View style={{ gap: 8 }}>
        <Text style={styles.h2}>Downloaded models</Text>
        {models.data?.error ? <Text style={styles.error}>{models.data.error}</Text> : null}
        {models.data?.models.map((model) => (
          <View key={model.name} style={[styles.card, styles.inline, { justifyContent: "space-between" }]}>
            <View style={{ gap: 2, flexShrink: 1 }}>
              <Text style={styles.text}>{model.name}</Text>
              <Text style={styles.hint}>
                {model.type} · {model.size}
              </Text>
            </View>
            <Button label="Use for a new server" onPress={() => setDraft({ ...draft, model: model.name })} styles={styles} />
          </View>
        ))}
        {models.data && models.data.models.length === 0 && !models.data.error ? <Text style={styles.hint}>No models downloaded.</Text> : null}
      </View>
      <PullModel styles={styles} />

      <Modal
        title="Stop a server started outside Paseo?"
        icon={<Icon name="TriangleAlert" size={18} color={theme.colors.statusWarning} />}
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <Modal.Content>
          <Text style={styles.text}>{confirm?.message ?? ""}</Text>
          <View style={[styles.inline, { justifyContent: "flex-end", marginTop: 12 }]}>
            <Button label="Cancel" onPress={() => setConfirm(null)} styles={styles} />
            <Button
              label={confirm?.action === "restart" ? "Restart it" : "Stop it"}
              primary
              onPress={() => {
                if (confirm) mutation.mutate({ name: confirm.name, action: confirm.action, confirm: true });
                setConfirm(null);
              }}
              styles={styles}
            />
          </View>
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
