import type { RpcOutput } from "@getpaseo/plugin";
import { type PluginHostProps, type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { ExternalLink, FlatList, Icon, Loading, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  deleteMemory,
  listSummaries,
  projectForDirectory,
  searchMemories,
  VIEWER_URL,
  type MemoryItem,
} from "../shared/browser";
import { startEngine } from "../shared/engine";
import { useEngineStatus } from "./engine-status";
import { SummaryCard } from "./memory-summary";

type Theme = PluginHostProps["theme"];
type Failure = Exclude<RpcOutput<typeof searchMemories>, { state: "ok" }>;
type Tab = "memories" | "summaries";

const QUERY_KEY = "agentmemory-browser";
const SEARCH_DEBOUNCE_MS = 300;

function useStyles(theme: Theme, compact: boolean) {
  return useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0, padding: compact ? 12 : 24, gap: 12 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      tabs: { flexDirection: "row" as const, gap: 4, padding: 3, borderRadius: 10, backgroundColor: theme.colors.surface1, alignSelf: "flex-start" as const },
      tab: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
      tabActive: { backgroundColor: theme.colors.surface2 },
      filters: { flexDirection: compact ? ("column" as const) : ("row" as const), gap: 8 },
      input: {
        flex: compact ? undefined : 1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
        fontSize: 14,
      },
      chip: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: theme.colors.surface1,
      },
      card: { borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden" as const },
      cardHeader: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 8, padding: 12 },
      cardBody: { borderTopWidth: 1, borderTopColor: theme.colors.border, padding: compact ? 12 : 16, gap: 12 },
      notice: { borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, padding: 16, gap: 10 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      text: { color: theme.colors.foreground, fontSize: 13, lineHeight: 20 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      badge: { color: theme.colors.accent, fontSize: 12, fontWeight: "600" as const },
      button: { alignSelf: "flex-start" as const, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: theme.colors.accent },
      buttonText: { color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" as const },
      danger: { alignSelf: "flex-start" as const, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: theme.colors.statusDanger },
      dangerText: { color: theme.colors.statusDanger, fontSize: 13, fontWeight: "600" as const },
      footer: { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10 },
    }),
    [theme, compact],
  );
}

type Styles = ReturnType<typeof useStyles>;

function formatDate(iso: string): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "";
}

function Button({ label, onPress, styles, kind = "primary", disabled }: { label: string; onPress(): void; styles: Styles; kind?: "primary" | "danger"; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[kind === "danger" ? styles.danger : styles.button, disabled ? { opacity: 0.5 } : null]}>
      <Text style={kind === "danger" ? styles.dangerText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/** Shown instead of results while the engine cannot be reached; starts it through the engine keeper. */
function EngineDown({ styles, onStarted }: { styles: Styles; onStarted(): void }) {
  const status = useEngineStatus();
  const start = useRpc(startEngine);
  const starting = useMutation({ mutationFn: () => start({}) });
  useEffect(() => {
    if (status?.state === "up") onStarted();
  }, [status?.state]);
  const state = starting.isPending || status?.state === "starting" ? "starting" : status?.state;
  return (
    <View style={styles.notice}>
      <Text style={styles.title}>{state === "starting" ? "The memory engine is starting…" : "The memory engine is not running"}</Text>
      {status?.reason && state !== "starting" ? <Text style={styles.muted}>{status.reason}</Text> : null}
      {state === "starting" ? <Loading /> : <Button label="Start the engine" onPress={() => starting.mutate()} styles={styles} />}
    </View>
  );
}

function FailureNotice({ failure, styles, onRetry }: { failure: Failure; styles: Styles; onRetry(): void }) {
  if (failure.state === "down") return <EngineDown styles={styles} onStarted={onRetry} />;
  return (
    <View style={styles.notice}>
      <Text style={styles.title}>{failure.state === "unauthorized" ? "The engine refused the secret" : "The engine returned an error"}</Text>
      <Text style={styles.muted}>
        {failure.state === "unauthorized"
          ? "It answered 401. The plugin sends AGENTMEMORY_SECRET from the daemon's environment, else the one in ~/.agentmemory/.env or ~/.agentmemory/secret. Make it match the engine's, then retry."
          : failure.message}
      </Text>
      <Button label="Retry" onPress={onRetry} styles={styles} />
    </View>
  );
}

function MemoryRow({ item, styles, theme, onDelete }: { item: MemoryItem; styles: Styles; theme: Theme; onDelete(item: MemoryItem): void }) {
  const [open, setOpen] = useState(false);
  const meta = [item.project ?? "no project", formatDate(item.date)].filter(Boolean).join(" · ");
  return (
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${open ? "Collapse" : "Expand"} ${item.title}`} onPress={() => setOpen((v) => !v)} style={styles.cardHeader}>
        <View style={{ paddingTop: 2 }}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={theme.colors.foregroundMuted} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.title} numberOfLines={open ? undefined : 2}>{item.title}</Text>
          <View style={[styles.row, { flexWrap: "wrap" }]}>
            <Text style={styles.badge}>{item.type}</Text>
            <Text style={styles.muted}>{meta}</Text>
          </View>
        </View>
      </Pressable>
      {open ? (
        <View style={styles.cardBody}>
          <Text selectable style={styles.text}>{item.content || "No text stored."}</Text>
          <Button label={item.kind === "lesson" ? "Delete lesson" : "Delete memory"} kind="danger" onPress={() => onDelete(item)} styles={styles} />
        </View>
      ) : null}
    </View>
  );
}

function ProjectPicker({ open, projects, current, onPick, onClose, styles, theme }: {
  open: boolean;
  projects: string[];
  current: string | null;
  onPick(project: string | null): void;
  onClose(): void;
  styles: Styles;
  theme: Theme;
}) {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return projects.filter((p) => p.toLowerCase().includes(needle));
  }, [projects, filter]);
  const choose = (project: string | null) => {
    onPick(project);
    setFilter("");
    onClose();
  };
  const option = (label: string, value: string | null) => (
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={() => choose(value)} style={[styles.row, { paddingVertical: 8 }]}>
      <Icon name={current === value ? "Check" : "Dot"} size={16} color={current === value ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal title="Filter by project" open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        <TextInput value={filter} onChangeText={setFilter} placeholder="Find a project" placeholderTextColor={theme.colors.foregroundMuted} style={styles.input} autoFocus />
        <View>
          {filter.trim() === "" ? option("All projects", null) : null}
          {current !== null && !projects.includes(current) ? option(current, current) : null}
          {shown.map((p) => option(p, p))}
          {shown.length === 0 && filter.trim() !== "" ? <Text style={styles.muted}>No project matches.</Text> : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}

function ConfirmDelete({ item, onCancel, onConfirm, pending, styles }: { item: MemoryItem | null; onCancel(): void; onConfirm(): void; pending: boolean; styles: Styles }) {
  return (
    <Modal title={item?.kind === "lesson" ? "Delete this lesson?" : "Delete this memory?"} open={item !== null} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <Modal.Content>
        <Text style={styles.title}>{item?.title}</Text>
        <Text style={styles.muted}>agentmemory removes it for good, and agents stop recalling it. This cannot be undone here.</Text>
        <View style={styles.row}>
          <Button label={pending ? "Deleting…" : "Delete"} kind="danger" disabled={pending} onPress={onConfirm} styles={styles} />
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={onCancel} style={{ paddingHorizontal: 12, paddingVertical: 7 }}>
            <Text style={styles.text}>Cancel</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** Browse what agentmemory stored: search memories and lessons, read session summaries, delete. */
export function MemoryBrowser({ theme, layout, params }: PluginScreenProps) {
  const styles = useStyles(theme, layout.compact);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("memories");
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState<MemoryItem | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input]);

  // opened from a workspace: start filtered to the project agentmemory files that directory under
  const cwd = params.cwd ?? "";
  const resolve = useRpc(projectForDirectory);
  const focused = useQuery({ queryKey: [QUERY_KEY, "project", cwd], queryFn: () => resolve({ cwd }), enabled: cwd !== "", staleTime: Infinity });
  useEffect(() => {
    if (focused.data) setProject(focused.data.project);
  }, [focused.data?.project]);
  const ready = cwd === "" || !focused.isPending;

  const search = useRpc(searchMemories);
  const results = useQuery({ queryKey: [QUERY_KEY, "search", query, project], queryFn: () => search({ query, project }), enabled: ready });
  const summarize = useRpc(listSummaries);
  const summaries = useQuery({ queryKey: [QUERY_KEY, "summaries", project], queryFn: () => summarize({ project }), enabled: ready && tab === "summaries" });
  const [projects, setProjects] = useState<string[]>([]);
  useEffect(() => {
    if (results.data?.state === "ok" && results.data.projects.length > 0) setProjects(results.data.projects);
  }, [results.data]);

  const remove = useRpc(deleteMemory);
  const deletion = useMutation({
    mutationFn: (item: MemoryItem) => remove({ id: item.id, kind: item.kind }),
    onSuccess(result, item) {
      setConfirming(null);
      if (result.state !== "ok") {
        toast.error(result.state === "error" ? result.message : result.state === "down" ? "The engine is not running." : "The engine refused the secret.");
        return;
      }
      toast.show(result.deleted ? `Deleted "${item.title}"` : "It was already gone.", { variant: result.deleted ? "success" : "info" });
      void queryClient.invalidateQueries({ queryKey: [QUERY_KEY, "search"] });
    },
    onError(error) {
      setConfirming(null);
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const retry = () => void queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });

  const tabButton = (id: Tab, label: string) => (
    <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} accessibilityLabel={label} onPress={() => setTab(id)} style={[styles.tab, tab === id ? styles.tabActive : null]}>
      <Text style={{ color: tab === id ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );

  function body() {
    const active = tab === "memories" ? results : summaries;
    if (!ready || active.isPending) return <Loading />;
    if (active.isError) return <FailureNotice failure={{ state: "error", message: active.error instanceof Error ? active.error.message : String(active.error) }} styles={styles} onRetry={retry} />;
    const data = active.data;
    if (!data) return <Loading />;
    if (data.state !== "ok") return <FailureNotice failure={data} styles={styles} onRetry={retry} />;
    const where = project ? ` for ${project}` : "";
    if ("items" in data) {
      if (data.items.length === 0) {
        return <Text style={styles.muted}>{query ? `No memory or lesson matches "${query}"${where}.` : `agentmemory has no memories or lessons${where} yet.`}</Text>;
      }
      return (
        <FlatList
          data={data.items}
          keyExtractor={(item) => `${item.kind}:${item.id}`}
          contentContainerStyle={{ gap: 8 }}
          renderItem={({ item }) => <MemoryRow item={item} styles={styles} theme={theme} onDelete={setConfirming} />}
        />
      );
    }
    if (data.summaries.length === 0) return <Text style={styles.muted}>{`No recent session has a summary${where} yet.`}</Text>;
    return (
      <FlatList
        data={data.summaries}
        keyExtractor={(s) => `${s.sessionId}:${s.createdAt}`}
        contentContainerStyle={{ gap: 8 }}
        renderItem={({ item }) => <SummaryCard data={item} theme={theme} layout={layout} label={[item.project ?? "no project", formatDate(item.createdAt)].join(" · ")} />}
      />
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {tabButton("memories", "Memories and lessons")}
        {tabButton("summaries", "Session summaries")}
      </View>
      <View style={styles.filters}>
        {tab === "memories" ? (
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="Search memories and lessons"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={styles.input}
            accessibilityLabel="Search memories and lessons"
            returnKeyType="search"
            onSubmitEditing={() => setQuery(input.trim())}
          />
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel={`Project: ${project ?? "all projects"}. Change`} onPress={() => setPicking(true)} style={styles.chip}>
          <Icon name="FolderGit2" size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.text} numberOfLines={1}>{project ?? "All projects"}</Text>
          <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      <View style={{ flex: 1 }}>{body()}</View>
      <View style={styles.footer}>
        <ExternalLink href={VIEWER_URL} accessibilityLabel="Open agentmemory's own viewer">
          <Text style={styles.muted}>{`Everything else (observations, graph, audit) is in agentmemory's viewer at ${VIEWER_URL.replace("http://", "")}`}</Text>
        </ExternalLink>
      </View>
      <ProjectPicker open={picking} projects={projects} current={project} onPick={setProject} onClose={() => setPicking(false)} styles={styles} theme={theme} />
      <ConfirmDelete item={confirming} pending={deletion.isPending} onCancel={() => setConfirming(null)} onConfirm={() => confirming && deletion.mutate(confirming)} styles={styles} />
    </View>
  );
}
