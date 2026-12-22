import { Input } from "@mantine/core";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Label({ className, ...props }: ComponentProps<typeof Input.Label>) {
  return <Input.Label className={cn("mb-1.5 block text-xs font-medium text-foreground/90", className)} {...props} />;
}
