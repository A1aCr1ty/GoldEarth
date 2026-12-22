import { useEffect, useState } from "react";
import {
  MOBILE_LAYOUT_EVENT, MOBILE_LAYOUT_KEY, detectMobileShell, normalizeMobilePreference,
  type MobileLayoutPreference,
} from "./mobile";

function readStoredPreference(): MobileLayoutPreference {
  try {
    return normalizeMobilePreference(window.localStorage.getItem(MOBILE_LAYOUT_KEY));
  } catch {
    return "auto";
  }
}

export function setMobileLayoutPreference(value: MobileLayoutPreference): void {
  try {
    if (value === "auto") window.localStorage.removeItem(MOBILE_LAYOUT_KEY);
    else window.localStorage.setItem(MOBILE_LAYOUT_KEY, value);
  } catch {}
  window.dispatchEvent(new Event(MOBILE_LAYOUT_EVENT));
}

function computeMobile(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches || (window.navigator.maxTouchPoints ?? 0) > 0 && window.innerWidth <= 1024;
  return detectMobileShell({
    width: window.innerWidth,
    coarsePointer: Boolean(coarse),
    userAgent: window.navigator.userAgent,
    platform: window.navigator.platform,
    maxTouchPoints: window.navigator.maxTouchPoints,
    search: window.location.search,
    preference: readStoredPreference(),
  });
}

export function useMobileLayout(): boolean {
  const [mobile, setMobile] = useState(computeMobile);
  useEffect(() => {
    const sync = () => setMobile(computeMobile());
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener(MOBILE_LAYOUT_EVENT, sync);
    window.addEventListener("storage", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener(MOBILE_LAYOUT_EVENT, sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("ios-mobile", mobile);
    return () => document.documentElement.classList.remove("ios-mobile");
  }, [mobile]);

  return mobile;
}
