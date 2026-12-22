import { FieldArea } from "./fields";
import * as React from "react";
import { cn } from "@/lib/utils";

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, ...props }, ref) => {
  return (
    <FieldArea
      className={cn(
        "flex min-h-[4rem] w-full rounded-lg border border-border bg-card px-3 py-2 text-sm leading-relaxed transition-all duration-150 placeholder:text-muted-foreground/70 hover:border-muted-foreground/35 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    />
  );
});
Textarea.displayName = "Textarea";

export { Textarea };
