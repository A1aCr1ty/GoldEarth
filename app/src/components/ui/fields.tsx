import { Box, Checkbox, Input as Field, Table, UnstyledButton } from "@mantine/core";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils";

export { UnstyledButton as PlainButton, Table as DataTable };

export function FieldInput({ className, style, size: htmlSize, ...props }: ComponentPropsWithRef<"input">) {
  if (props.type === "checkbox") {
    return <Checkbox unstyled classNames={{ root: "contents", body: "contents", inner: "contents", icon: "hidden",
      input: cn("accent-primary", className) }} styles={{ input: style }} {...props} />;
  }
  if (["range", "file", "hidden", "color"].includes(props.type ?? "")) {
    return <Box component="input" size={htmlSize} className={className} style={style} {...props} />;
  }
  return <Field unstyled attributes={{ input: { size: htmlSize } }} classNames={{ wrapper: "contents", input: cn("control-input", className) }}
    styles={{ input: style }} {...props} />;
}

export function FieldArea({ className, style, ...props }: ComponentPropsWithRef<"textarea">) {
  return <Field component="textarea" unstyled classNames={{ wrapper: "contents", input: cn("control-input", className) }}
    styles={{ input: style }} {...props} />;
}
