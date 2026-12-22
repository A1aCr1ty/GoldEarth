import { createTheme, MantineProvider, Modal, SegmentedControl, Table, Tooltip } from "@mantine/core";
import { useSyncExternalStore, type ReactNode } from "react";

const segmentedVars = {
  "--sc-color": "hsl(var(--surface-raised))",
  "--sc-shadow": "0 1px 3px rgb(15 23 42 / 0.12)",
  "--sc-label-color": "hsl(var(--primary))",
} as Record<"--sc-color" | "--sc-shadow" | "--sc-label-color", string>;

const theme = createTheme({
  primaryColor: "teal",
  defaultRadius: "lg",
  components: {
    Modal: Modal.extend({
      defaultProps: { centered: true, radius: "xl" },
      styles: {
        content: { border: "1px solid hsl(var(--border))", boxShadow: "0 24px 64px -16px rgb(0 0 0 / 0.28)" },
        header: { backgroundColor: "transparent" },
      },
    }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: { radius: "lg" },
      vars: () => ({ root: segmentedVars }),
      styles: {
        root: { backgroundColor: "hsl(var(--surface-sunken))", border: "1px solid hsl(var(--border) / 0.7)" },
      },
    }),
    Table: Table.extend({
      defaultProps: { horizontalSpacing: "sm", verticalSpacing: "xs" },
      classNames: { table: "app-data-table" },
    }),
    Tooltip: Tooltip.extend({ defaultProps: { radius: "md", openDelay: 200 } }),
  },
  fontFamily: "var(--app-font, system-ui), sans-serif",
  headings: { fontFamily: "inherit", fontWeight: "600" },
});

function watchTheme(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function DesignProvider({ children }: { children: ReactNode }) {
  const dark = useSyncExternalStore(watchTheme, () => document.documentElement.classList.contains("dark"));
  return <MantineProvider theme={theme} forceColorScheme={dark ? "dark" : "light"}>{children}</MantineProvider>;
}
