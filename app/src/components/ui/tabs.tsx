import { Tabs as Segments } from "@mantine/core";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Tabs({ onValueChange, ...props }: ComponentProps<typeof Segments> & { onValueChange?: (value: string) => void }) {
  return <Segments unstyled variant="unstyled" keepMounted={false} onChange={v => { if (v !== null) onValueChange?.(v); }} {...props} />;
}
export function TabsList({ className, ...props }: ComponentProps<typeof Segments.List>) {
  return <Segments.List className={cn("inline-flex flex-wrap items-center gap-1 rounded-xl border border-border/70 bg-sunken p-1", className)} {...props} />;
}
export function TabsTrigger({ className, ...props }: ComponentProps<typeof Segments.Tab>) {
  return <Segments.Tab type="button" className={cn(
    "inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-lg bg-transparent px-3 py-1 text-sm font-medium text-muted-foreground transition-all duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 data-[active]:bg-raised data-[active]:text-primary data-[active]:shadow-sm data-[active]:ring-1 data-[active]:ring-border/70",
    className
  )} {...props} />;
}
export function TabsContent({ className, ...props }: ComponentProps<typeof Segments.Panel>) {
  return <Segments.Panel className={cn("mt-3 outline-none animate-in fade-in-0 duration-150", className)} {...props} />;
}
