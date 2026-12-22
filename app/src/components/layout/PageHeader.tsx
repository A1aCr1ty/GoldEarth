import { Paper } from "@mantine/core";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

/** Application toolbars wrap at the available workspace width, independently of sidebar size. */
export function PageHeader({ className, ...props }: ComponentPropsWithoutRef<"header">) {
  return <Paper component="header" radius={0}
    className={cn("page-header flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/80 bg-card py-2.5 text-card-foreground", className)}
    {...props} />;
}
