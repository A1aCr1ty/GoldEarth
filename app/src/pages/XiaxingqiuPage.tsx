import { useState } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export const XIAXINGQIU_URL = "http://127.0.0.1:3000";

export default function XiaxingqiuPage() {
  const [revision, setRevision] = useState(0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center justify-between border-b px-4">
        <div className="flex items-baseline gap-2">
          <h1 className="text-base font-semibold">虾星球</h1>
          <span className="text-xs text-muted-foreground">本机服务</span>
        </div>
        <Button variant="ghost" size="icon" title="刷新虾星球" aria-label="刷新虾星球" onClick={() => setRevision(value => value + 1)}>
          <RotateCw className="h-4 w-4" />
        </Button>
      </header>
      <iframe
        key={revision}
        src={XIAXINGQIU_URL}
        title="虾星球网页版"
        className="min-h-0 w-full flex-1 border-0"
        referrerPolicy="no-referrer"
        allowFullScreen
      />
    </div>
  );
}
