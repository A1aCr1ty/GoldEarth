import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type NavLayout = 'expanded' | 'collapsed';
export type ReadingMode = 'navigate' | 'split';
export type SplitRatio = 40 | 50 | 60;

export interface LayoutSettings {
  navLayout: NavLayout;
  readingMode: ReadingMode;
  splitRatio: SplitRatio;
}

const STORAGE_KEY = 'xiaxingqiu-layout-settings';
const CHANGE_EVENT = 'xiaxingqiu-layout-settings-change';
const SPLIT_RATIO_CUSTOM_KEY = 'xiaxingqiu-layout-split-ratio-custom';

export const DEFAULT_LAYOUT_SETTINGS: LayoutSettings = {
  navLayout: 'expanded',
  readingMode: 'navigate',
  splitRatio: 50,
};

function isSplitRatio(value: unknown): value is SplitRatio {
  return value === 40 || value === 50 || value === 60;
}

function readSettings(): LayoutSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_LAYOUT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<LayoutSettings>;
    const storedRatio = isSplitRatio(parsed.splitRatio) ? parsed.splitRatio : DEFAULT_LAYOUT_SETTINGS.splitRatio;
    const hasCustomRatio = window.localStorage.getItem(SPLIT_RATIO_CUSTOM_KEY) === '1';
    return {
      navLayout: parsed.navLayout === 'collapsed' ? 'collapsed' : 'expanded',
      readingMode: parsed.readingMode === 'split' ? 'split' : 'navigate',
      splitRatio: hasCustomRatio ? storedRatio : DEFAULT_LAYOUT_SETTINGS.splitRatio,
    };
  } catch {
    return DEFAULT_LAYOUT_SETTINGS;
  }
}

function saveSettings(settings: LayoutSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 隐私模式或存储受限时，当前页面仍然可以正常切换布局。
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

interface LayoutSettingsValue extends LayoutSettings {
  setNavLayout: (value: NavLayout) => void;
  setReadingMode: (value: ReadingMode) => void;
  setSplitRatio: (value: SplitRatio) => void;
}

const LayoutSettingsContext = createContext<LayoutSettingsValue | null>(null);

export function LayoutSettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<LayoutSettings>(readSettings);

  useEffect(() => {
    const sync = () => setSettings(readSettings());
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, []);

  const update = useCallback((patch: Partial<LayoutSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const value = useMemo<LayoutSettingsValue>(() => ({
    ...settings,
    setNavLayout: (value) => update({ navLayout: value }),
    setReadingMode: (value) => update({ readingMode: value }),
    setSplitRatio: (value) => {
      try {
        window.localStorage.setItem(SPLIT_RATIO_CUSTOM_KEY, '1');
      } catch {
        // 存储受限时仍允许当前页面即时切换比例。
      }
      update({ splitRatio: value });
    },
  }), [settings, update]);

  return <LayoutSettingsContext.Provider value={value}>{children}</LayoutSettingsContext.Provider>;
}

export function useLayoutSettings(): LayoutSettingsValue {
  const value = useContext(LayoutSettingsContext);
  if (!value) throw new Error('useLayoutSettings must be used inside LayoutSettingsProvider');
  return value;
}
