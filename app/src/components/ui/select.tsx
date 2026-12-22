import { NativeSelect } from "@mantine/core";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils";

type FieldProps = ComponentPropsWithRef<"select"> & {
  onValueChange?: (value: string) => void;
  placeholder?: string;
};

const CHEVRON_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%23748193' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")";

export function FieldSelect({ children, onValueChange, onChange, className, placeholder, size: htmlSize, style, ...props }: FieldProps) {
  return (
    <NativeSelect unstyled classNames={{ root: "contents", wrapper: "contents", section: "hidden",
      input: cn("control-select h-9 w-full appearance-none rounded-lg border border-border bg-card pl-3 pr-8 text-sm text-foreground transition-all duration-150 hover:border-muted-foreground/35 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50", className) }}
      styles={{ input: { backgroundImage: CHEVRON_ICON, backgroundSize: "14px 14px", backgroundPosition: "right 0.625rem center", backgroundRepeat: "no-repeat", ...style } }}
      attributes={{ input: { size: htmlSize } }} {...props}
      onChange={event => {
        onChange?.(event);
        onValueChange?.(event.currentTarget.value);
      }}>
      {placeholder && <option value="" disabled>{placeholder}</option>}
      {children}
    </NativeSelect>
  );
}
