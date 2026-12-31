// Transport to the Python engine.
// Inside the Tauri shell, calls go through the `engine_call` command and the Rust side forwards them
// over stdio JSON-RPC to the sidecar. In a plain browser (dev mode), the engine runs with
// `pixi run http` and we talk to it at http://127.0.0.1:8765.

type Listener = (params: any) => void;

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const HTTP = (import.meta.env.VITE_ENGINE_URL as string) || "http://127.0.0.1:8765";

const listeners = new Map<string, Set<Listener>>();
let nextId = 1;

export class EngineError extends Error {
  code: number;
  constructor(message: string, code = -32000) {
    super(message);
    this.code = code;
  }
}

export async function call<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    const res: any = await invoke("engine_call", { method, params });
    if (res && res.error) throw new EngineError(res.error.message, res.error.code);
    return res?.result as T;
  }
  const body = JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params });
  let r: Response;
  try {
    r = await fetch(`${HTTP}/rpc`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  } catch {
    throw new EngineError("The GIS Pro engine is not running. Start it with: pixi run http", -1);
  }
  const msg = await r.json();
  if (msg.error) throw new EngineError(msg.error.message, msg.error.code);
  return msg.result as T;
}

export function on(method: string, fn: Listener): () => void {
  if (!listeners.has(method)) listeners.set(method, new Set());
  listeners.get(method)!.add(fn);
  return () => listeners.get(method)!.delete(fn);
}

function emit(method: string, params: any) {
  listeners.get(method)?.forEach((f) => f(params));
  listeners.get("*")?.forEach((f) => f({ method, params }));
}

let started = false;
export async function startEvents() {
  if (started) return;
  started = true;
  if (isTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<any>("engine-event", (e) => emit(e.payload.method, e.payload.params));
    await listen<any>("engine-status", (e) => emit("engine.status", e.payload));
    await listen<any>("files-dropped", (e) => emit("files.dropped", e.payload));
    return;
  }
  let since = 0;
  (async function poll() {
    for (;;) {
      try {
        const r = await fetch(`${HTTP}/events?since=${since}`);
        const evs: any[] = await r.json();
        for (const e of evs) {
          since = Math.max(since, e.seq);
          emit(e.method, e.params);
        }
      } catch {
        await new Promise((res) => setTimeout(res, 2000));
      }
    }
  })();
}

export const inTauri = isTauri;

// Native file dialogs in the shell, a typed path in the browser.
export async function pickFile(opts: { title?: string; save?: boolean; directory?: boolean; filters?: { name: string; extensions: string[] }[]; defaultPath?: string } = {}): Promise<string | null> {
  if (isTauri) {
    const d = await import("@tauri-apps/plugin-dialog");
    if (opts.save) return (await d.save({ title: opts.title, filters: opts.filters, defaultPath: opts.defaultPath })) as string | null;
    const r = await d.open({ title: opts.title, directory: opts.directory, multiple: false, filters: opts.filters, defaultPath: opts.defaultPath });
    return (Array.isArray(r) ? r[0] : r) as string | null;
  }
  if (browserPicker) return browserPicker(opts);
  const p = window.prompt(`${opts.title || "Path"} (full path on this computer)`, opts.defaultPath || "");
  return p && p.trim() ? p.trim() : null;
}

export type PickOpts = Parameters<typeof pickFile>[0];
let browserPicker: ((o: NonNullable<PickOpts>) => Promise<string | null>) | null = null;
// In browser mode the app shows its own file browser, backed by the engine's fs.list.
export function setBrowserPicker(fn: typeof browserPicker) {
  browserPicker = fn;
}
