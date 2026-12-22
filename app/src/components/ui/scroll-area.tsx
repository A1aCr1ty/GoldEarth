import { ScrollArea as Viewport, type ScrollAreaProps } from "@mantine/core";
export function ScrollArea(props: ScrollAreaProps) {
  return <Viewport type="auto" scrollbars="y" scrollbarSize={6} {...props} />;
}
