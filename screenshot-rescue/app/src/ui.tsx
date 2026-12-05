/** A few primitives so four screens do not each invent their own spacing. */

import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

const palette = {
  background: "#f7f4ef",
  card: "#fffdf9",
  ink: "#1d1b18",
  muted: "#6b6257",
  line: "#e4ddd2",
  accent: "#a33b2a",
};

export function Screen({ children }: { readonly children: ReactNode }) {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {children}
    </ScrollView>
  );
}

export function Heading({ children }: { readonly children: ReactNode }) {
  return <Text style={styles.heading}>{children}</Text>;
}

export function Card({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title === undefined ? null : <Text style={styles.cardTitle}>{title}</Text>}
      {children}
    </View>
  );
}

export function Body({ children }: { readonly children: ReactNode }) {
  return <Text style={styles.body}>{children}</Text>;
}

export function Note({
  children,
  tone = "plain",
}: {
  readonly children: ReactNode;
  readonly tone?: "plain" | "error";
}) {
  return <Text style={[styles.note, tone === "error" ? styles.noteError : null]}>{children}</Text>;
}

export function Row({ title, meta }: { readonly title: string; readonly meta: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{title}</Text>
      <Text style={styles.rowMeta}>{meta}</Text>
    </View>
  );
}

export function Button({
  label,
  onPress,
  disabled = false,
  tone = "primary",
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly tone?: "primary" | "quiet";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        tone === "quiet" ? styles.buttonQuiet : null,
        disabled ? styles.buttonDisabled : null,
        pressed ? styles.buttonPressed : null,
      ]}
    >
      <Text style={[styles.buttonLabel, tone === "quiet" ? styles.buttonLabelQuiet : null]}>{label}</Text>
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.background },
  content: { padding: 20, paddingBottom: 48, gap: 16 },
  heading: { fontSize: 24, fontWeight: "700", color: palette.ink, lineHeight: 30 },
  card: {
    backgroundColor: palette.card,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    padding: 16,
    gap: 10,
  },
  cardTitle: { fontSize: 16, fontWeight: "600", color: palette.ink },
  body: { fontSize: 14, color: palette.ink, lineHeight: 20 },
  note: { fontSize: 13, color: palette.muted, lineHeight: 19 },
  noteError: { color: palette.accent },
  row: { gap: 2, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line },
  rowTitle: { fontSize: 14, fontWeight: "600", color: palette.ink },
  rowMeta: { fontSize: 12, color: palette.muted },
  button: {
    backgroundColor: palette.ink,
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  buttonQuiet: { backgroundColor: "transparent", borderWidth: 1, borderColor: palette.line },
  buttonDisabled: { opacity: 0.45 },
  buttonPressed: { opacity: 0.8 },
  buttonLabel: { color: palette.card, fontSize: 14, fontWeight: "600" },
  buttonLabelQuiet: { color: palette.ink, fontWeight: "500" },
});
