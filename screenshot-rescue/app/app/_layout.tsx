import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";

import { start } from "../src/store";

export default function RootLayout() {
  // One open ledger for the whole session; `start` is idempotent.
  useEffect(() => {
    start();
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: "#f7f4ef" },
          headerTintColor: "#1d1b18",
          headerShadowVisible: false,
          contentStyle: { backgroundColor: "#f7f4ef" },
        }}
      >
        <Stack.Screen name="index" options={{ title: "LiberAudio" }} />
        <Stack.Screen name="review" options={{ title: "Review" }} />
        <Stack.Screen name="recap" options={{ title: "Recap" }} />
        <Stack.Screen name="settings" options={{ title: "Settings" }} />
        <Stack.Screen name="ocr-probe" options={{ title: "OCR probe" }} />
      </Stack>
    </>
  );
}
