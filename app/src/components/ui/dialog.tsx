import * as React from "react";
import { Modal, Text } from "@mantine/core";
import { useUncontrolled } from "@mantine/hooks";
import { cn } from "@/lib/utils";

const State = React.createContext<{ opened: boolean; set: (value: boolean) => void } | null>(null);

export function Dialog({ children, open, onOpenChange }: React.PropsWithChildren<{
  open?: boolean; onOpenChange?: (value: boolean) => void;
}>) {
  const [opened, set] = useUncontrolled({ value: open, finalValue: false, onChange: onOpenChange });
  return <State.Provider value={{ opened, set }}>{children}</State.Provider>;
}

export function DialogTrigger({ children }: { children: React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>> }) {
  const { opened, set } = React.useContext(State)!;
  return React.cloneElement(children, {
    "aria-expanded": opened, "aria-haspopup": "dialog",
    onClick: event => {
      children.props.onClick?.(event);
      if (!event.defaultPrevented) set(true);
    },
  });
}

export function DialogContent({ className, children }: React.HTMLAttributes<HTMLDivElement>) {
  const { opened, set } = React.useContext(State)!;
  return (
    <Modal.Root opened={opened} onClose={() => set(false)} centered size="100%" radius="xl" padding={0} transitionProps={{ duration: 180, transition: "pop" }}>
      <Modal.Overlay backgroundOpacity={0.45} blur={4} />
      <Modal.Content classNames={{ content: cn("relative grid max-h-[88vh] w-full max-w-lg gap-4 overflow-y-auto rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl", className) }}>
        <Modal.CloseButton variant="subtle" color="gray" size="sm" radius="xl" aria-label="关闭" className="absolute right-4 top-4 z-10" />
        {children}
      </Modal.Content>
    </Modal.Root>
  );
}

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1.5 pr-8", className)} {...props} />;
}
export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />;
}
export function DialogTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <Modal.Title className={cn("text-base font-semibold leading-snug tracking-tight", className)} {...props} />;
}
export function DialogDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <Text size="sm" className={cn("text-xs leading-relaxed text-muted-foreground", className)} {...props} />;
}
