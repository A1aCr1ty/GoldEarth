import { PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { errText } from "@/lib/errors";
import { tauri } from "@/lib/tauri";
import {
  ACCENT_PRESETS,
  ZH_FONT_PRESETS,
  LATIN_FONT_PRESETS,
  composeFontStack,
  FONT_SCALES,
  THEME_MODES,
  accentSwatch,
  accentSwatchText,
  setAppearance,
  useAppearance,
  useResolvedTheme,
  type Appearance,
} from "@/lib/appearance";

/**
 * 外观设置：主题模式 / 主题色 / 字体 / 字号。
 *
 * 点一下立刻生效并落盘到 settings.json —— 外观这种东西所见即所得才好挑，
 * 多一步「保存」反而别扭。写盘失败时界面已经变了，所以单独提示一句。
 */
export function AppearanceCard() {
  const appearance = useAppearance();
  // 跟随系统时要按系统深浅色取色块颜色，所以用生效值而不是设置值
  const resolved = useResolvedTheme();
  const [error, setError] = useState<string | null>(null);

  async function change(patch: Partial<Appearance>) {
    const next = setAppearance({ ...appearance, ...patch });
    try {
      // 只传外观这几项：后端是局部更新，不会碰其他设置
      await tauri.updateSettings({
        theme: next.theme,
        accent: next.accent,
        fontZh: next.fontZh,
        fontEn: next.fontEn,
        fontScale: next.fontScale,
      });
      setError(null);
    } catch (e) {
      setError(`外观没保存上：${errText(e)}`);
    }
  }

  const activeTheme = THEME_MODES.find((mode) => mode.key === appearance.theme) ?? THEME_MODES[0];
  const activeAccent =
    ACCENT_PRESETS.find((preset) => preset.key === appearance.accent) ?? ACCENT_PRESETS[0];
  const activeZh = ZH_FONT_PRESETS.find((preset) => preset.key === appearance.fontZh) ?? ZH_FONT_PRESETS[0];
  const activeEn = LATIN_FONT_PRESETS.find((preset) => preset.key === appearance.fontEn) ?? LATIN_FONT_PRESETS[0];
  const currentFontStack = composeFontStack(appearance.fontEn, appearance.fontZh);
  const activeScale =
    FONT_SCALES.find((scale) => scale.value === appearance.fontScale) ?? FONT_SCALES[1];
  const themeIcons = { light: Sun, dark: Moon, system: Monitor };

  return (
    <Card>
      <CardHeader>
        <CardTitle>外观</CardTitle>
        <CardDescription>主题色、深浅色、字体和字号，点一下立即生效并保存。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <Label>主题模式</Label>
            <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-border/70 bg-sunken p-1" role="group" aria-label="主题模式">
              {THEME_MODES.map((mode) => {
                const Icon = themeIcons[mode.key as keyof typeof themeIcons] ?? Monitor;
                const selected = appearance.theme === mode.key;
                return (
                  <PlainButton
                    key={mode.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => void change({ theme: mode.key })}
                    className={cn(
                      "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all duration-150",
                      selected
                        ? "bg-raised text-primary shadow-sm ring-1 ring-border/70"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {mode.label}
                  </PlainButton>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              选「跟随系统」后，系统切到深色这里也会跟着变，不用再进来调。
            </p>
          </div>

          <div className="space-y-2">
            <Label>主题色</Label>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="主题色">
              {ACCENT_PRESETS.map((preset) => {
                const selected = appearance.accent === preset.key;
                return (
                  <PlainButton
                    key={preset.key}
                    type="button"
                    title={preset.label}
                    aria-label={preset.label}
                    aria-pressed={selected}
                    onClick={() => void change({ accent: preset.key })}
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-full transition-transform duration-150 hover:scale-105",
                      selected
                        ? "scale-105 ring-2 ring-primary ring-offset-2 ring-offset-card"
                        : "opacity-85 hover:opacity-100"
                    )}
                    style={{
                      backgroundColor: accentSwatch(preset, resolved),
                      color: accentSwatchText(preset, resolved),
                    }}
                  >
                    {selected && <Check className="h-3.5 w-3.5" />}
                  </PlainButton>
                );
              })}
              <span className="text-xs text-muted-foreground">{activeAccent.label}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              按钮、选中项、输入框描边这些用主色的地方会一起换。
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="appearance-font-zh">中文字体</Label>
            <FieldSelect value={appearance.fontZh} onValueChange={(value) => void change({ fontZh: value })} id="appearance-font-zh">
              {ZH_FONT_PRESETS.map((preset) => (
                <option key={preset.key} value={preset.key}>
                  {preset.label}
                </option>
              ))}
            </FieldSelect>
            <p className="text-xs text-muted-foreground">{activeZh.hint}，负责汉字与中文标点。</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="appearance-font-en">其它字体（字母与数字）</Label>
            <FieldSelect value={appearance.fontEn} onValueChange={(value) => void change({ fontEn: value })} id="appearance-font-en">
              {LATIN_FONT_PRESETS.map((preset) => (
                <option key={preset.key} value={preset.key}>
                  {preset.label}
                </option>
              ))}
            </FieldSelect>
            <p className="text-xs text-muted-foreground">{activeEn.hint}，负责英文、数字等字符。</p>
          </div>

          <div className="space-y-2">
            <Label>字号</Label>
            <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-border/70 bg-sunken p-1" role="group" aria-label="字号">
              {FONT_SCALES.map((scale) => {
                const selected = appearance.fontScale === scale.value;
                return (
                  <PlainButton
                    key={scale.label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => void change({ fontScale: scale.value })}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-xs font-medium transition-all duration-150",
                      selected
                        ? "bg-raised text-primary shadow-sm ring-1 ring-border/70"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {scale.label}
                  </PlainButton>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              这是字号偏好，会和「跟着窗口自动缩放」叠在一起算（基准 16px × 倍数 × 窗口比例）。
            </p>
          </div>

          <div className="space-y-2">
            <Label>字体预览</Label>
            <div
              className="flex h-9 items-center overflow-x-auto whitespace-nowrap rounded-lg border border-border/80 bg-sunken/60 px-3 text-sm"
              style={{ fontFamily: currentFontStack }}
            >
              股票 600519 +1.23%　知识库 · ABC abc 0123
            </div>
            <p className="text-xs text-muted-foreground">点选立即生效，界面与 Markdown 正文同步换用。</p>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          当前：{activeTheme.label} · {activeAccent.label} · 中文 {activeZh.label} · 西文 {activeEn.label} · {activeScale.label}
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
