import type { PluginFile, PluginFilePanelProps, PluginHostProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { fileImpactRpc, type FileImpactReport, type FileSymbolImpact } from "../shared/codegraph";
import { AffectedSection, FileGroup, plural, useStyles, type PressLocation, type Styles } from "./panel";

/** a save storm or an agent rewriting the file re-runs the analysis at most once per window */
const CHANGE_THROTTLE_MS = 3_000;

function useFileRevision(file: PluginFile): { revision: number; deleted: boolean } {
  const [revision, setRevision] = useState(0);
  const [deleted, setDeleted] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = file.watch((event) => {
      setDeleted(event.type === "deleted");
      if (event.type === "deleted" || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setRevision((value) => value + 1);
      }, CHANGE_THROTTLE_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [file]);
  return { revision, deleted };
}

function lines(symbol: FileSymbolImpact): string {
  return symbol.endLine > symbol.startLine ? `L${symbol.startLine}–${symbol.endLine}` : `L${symbol.startLine}`;
}

function SymbolSection({ symbol, styles, theme, onPressLocation }: { symbol: FileSymbolImpact; styles: Styles; theme: PluginHostProps["theme"]; onPressLocation: PressLocation }) {
  const [expanded, setExpanded] = useState(symbol.focused);
  const dependents = symbol.dependents.reduce((sum, file) => sum + file.dependents.length, 0);
  const counts = [plural(dependents, "dependent"), plural(symbol.tests.length, "test file")].join(" · ");
  return (
    <View style={styles.group}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${symbol.name}, ${counts}`}
        onPress={() => setExpanded((value) => !value)}
        style={styles.groupHead}
      >
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.path} numberOfLines={1}>
          {symbol.name}
        </Text>
        <Text style={styles.count}>{`${symbol.kind} · ${lines(symbol)} · ${counts}`}</Text>
      </Pressable>
      {expanded ? (
        <View style={styles.section}>
          {symbol.dependents.length === 0 && symbol.tests.length === 0 ? <Text style={styles.empty}>Nothing elsewhere depends on this within two hops.</Text> : null}
          {symbol.dependents.map((file) => (
            <FileGroup key={file.filePath} file={file} styles={styles} theme={theme} showVia={false} onPressLocation={onPressLocation} />
          ))}
          {symbol.tests.map((file) => (
            <FileGroup key={file.filePath} file={file} styles={styles} theme={theme} showVia={false} onPressLocation={onPressLocation} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Notice({ report, styles }: { report: FileImpactReport; styles: Styles }) {
  switch (report.status) {
    case "no-index":
      return (
        <View style={styles.section}>
          <Text style={styles.notice}>This file is not in a project with a CodeGraph index. Create one in the project root:</Text>
          <Text style={styles.code}>codegraph init</Text>
        </View>
      );
    case "binary-missing":
      return <Text style={styles.notice}>The codegraph CLI is not on the daemon's PATH.</Text>;
    case "file-not-indexed":
      return <Text style={styles.notice}>{`The index has no record of ${report.relativePath ?? report.path}. New files appear once CodeGraph syncs; configs and docs are never indexed.`}</Text>;
    case "no-symbols":
      return <Text style={styles.notice}>This file defines no functions, methods or classes the index can trace.</Text>;
    case "missing":
      return <Text style={styles.notice}>The file no longer exists.</Text>;
    case "ok":
      return null;
  }
}

export function FileImpactPanel({ theme, layout, file, params }: PluginFilePanelProps) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const fileImpact = useRpc(fileImpactRpc);
  const { revision, deleted } = useFileRevision(file);
  const { lineStart, lineEnd } = params;
  const query = useQuery({
    queryKey: ["codegraph", "file-impact", file.path, lineStart ?? null, lineEnd ?? null, revision],
    queryFn: () => fileImpact({ path: file.path, lineStart, lineEnd }),
    placeholderData: keepPreviousData,
    enabled: !deleted,
  });
  const report = query.data;
  // there is no SDK call to open a file at a line, so a row copies its location instead
  const copyLocation: PressLocation = (filePath, line) => {
    const location = `${report?.projectRoot ?? ""}/${filePath}:${line}`;
    copyText(location).then(
      () => toast.show(`Copied ${location}`),
      () => toast.error("Copying is not available here."),
    );
  };
  const focused = report?.symbols.filter((symbol) => symbol.focused) ?? [];
  const others = report?.symbols.filter((symbol) => !symbol.focused) ?? [];
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.toolbar}>
        <Text style={styles.title}>Impact</Text>
        <Text style={styles.muted}>{query.isFetching ? "Analysing" : report?.cached ? "cached" : ""}</Text>
      </View>
      {deleted ? <Text style={styles.warning}>The file was deleted.</Text> : null}
      {query.error ? <Text style={styles.warning}>{query.error instanceof Error ? query.error.message : String(query.error)}</Text> : null}
      {report?.errors.map((error) => (
        <Text key={error} style={styles.warning}>
          {error}
        </Text>
      ))}
      {!report && !query.error ? <Text style={styles.empty}>Analysing the file…</Text> : null}
      {report ? <Notice report={report} styles={styles} /> : null}
      {report?.status === "ok" && lineStart !== undefined && focused.length === 0 ? (
        <Text style={styles.muted}>{`No traced symbol covers line ${lineEnd !== undefined && lineEnd !== lineStart ? `${lineStart}–${lineEnd}` : lineStart}.`}</Text>
      ) : null}
      {focused.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.heading}>{lineEnd !== undefined && lineEnd !== lineStart ? `Lines ${lineStart}–${lineEnd}` : `Line ${lineStart}`}</Text>
          {focused.map((symbol) => (
            <SymbolSection key={`${symbol.name}:${symbol.startLine}:focused`} symbol={symbol} styles={styles} theme={theme} onPressLocation={copyLocation} />
          ))}
        </View>
      ) : null}
      {others.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.heading}>{focused.length > 0 ? "Other symbols" : `Symbols · ${others.length}`}</Text>
          {others.map((symbol) => (
            <SymbolSection key={`${symbol.name}:${symbol.startLine}`} symbol={symbol} styles={styles} theme={theme} onPressLocation={copyLocation} />
          ))}
        </View>
      ) : null}
      {report && report.skipped > 0 ? <Text style={styles.warning}>{`${plural(report.skipped, "more symbol")} not analysed.`}</Text> : null}
      {report && report.fileTests.length > 0 ? (
        <AffectedSection
          title="Other tests reaching this file"
          files={report.fileTests.map((filePath) => ({ filePath, dependents: [] }))}
          empty=""
          styles={styles}
          theme={theme}
          onPressLocation={copyLocation}
        />
      ) : null}
    </ScrollView>
  );
}
