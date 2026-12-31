// Small global store: the signed-in user, the organization and passing messages.
import { useSyncExternalStore } from "react";
import type { Org, User } from "./api";

export type AppState = {
  ready: boolean;
  error: string | null;
  mode: "server" | "static" | "github" | "offline";
  setup: boolean;
  user: User | null;
  org: Org | null;
  toast: string | null;
  dark: boolean;
  modal: null | { kind: string; data?: any };
};

let state: AppState = { ready: false, error: null, mode: "server", setup: false, user: null, org: null, toast: null, dark: false, modal: null };
const subs = new Set<() => void>();

export const get = () => state;
export function set(p: Partial<AppState>) {
  state = { ...state, ...p };
  subs.forEach((f) => f());
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => sel(state));
}

let toastTimer: any;
export function toast(msg: string) {
  set({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), 3800);
}
export const err = (e: any) => toast(e?.message || String(e));
export const openModal = (kind: string, data?: any) => set({ modal: { kind, data } });
export const closeModal = () => set({ modal: null });
