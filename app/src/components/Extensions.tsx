import { useEffect, useState } from "react";
import { I } from "../icons";
import { call, pickFile } from "../engine";
import { get, set, toast } from "../store";

// Extensions: turn parts of GIS Pro on or off, and add toolboxes other people wrote.

async function refreshOrg() {
  try { const o = await call("org.get"); set({ org: { ...get().org, ...o } }); } catch { /* keep the current one */ }
}

export function Extensions() {
  const [l, setL] = useState<any>(null);
  const [pending, setPending] = useState<any>(null);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const load = () => call("extensions.list").then(setL).catch((e) => toast(e.message));
  useEffect(() => { load(); }, []);
  async function apply(r: any) {
    setL(r);
    if (r.tools) set({ tools: r.tools } as any);
    await refreshOrg();
  }
  async function toggle(id: string, on: boolean) {
    try { await apply(await call("extensions.set", { id, enabled: on })); } catch (e: any) { toast(e.message); }
  }
  async function choose() {
    const f = await pickFile({ title: "Install an extension", filters: [{ name: "GIS Pro extension", extensions: ["zip"] }] });
    if (!f) return;
    try { setPending({ path: f, ...(await call("extensions.inspect", { path: f })) }); setTrust(false); } catch (e: any) { toast(e.message); }
  }
  async function install() {
    setBusy(true);
    try { await apply(await call("extensions.install", { path: pending.path, trust })); toast(`Installed ${pending.name}`); setPending(null); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function remove(x: any) {
    if (!confirm(`Remove ${x.name}? Its folder and tools are deleted from this computer.`)) return;
    try { await apply(await call("extensions.remove", { id: x.id })); toast(`Removed ${x.name}`); } catch (e: any) { toast(e.message); }
  }
  async function create() {
    if (!newName.trim()) return;
    try {
      const r = await call<any>("extensions.create", { name: newName.trim() });
      await apply(r);
      setNewName("");
      toast(`Created ${r.path}. Edit it, then turn the extension off and on to reload.`);
    } catch (e: any) { toast(e.message); }
  }
  if (!l) return <div className="pb"><p className="note">Loading extensions…</p></div>;
  return (
    <div className="pb exts">
      <div className="card">
        <h3>Built in</h3>
        {l.builtin.map((x: any) => (
          <div key={x.id} className="extrow">
            <div style={{ flex: 1, minWidth: 0 }}><b>{x.name}</b><small>{x.description}</small></div>
            <label className="tog" title={x.enabled ? "On" : "Off"}><input type="checkbox" role="switch" checked={x.enabled} onChange={(e) => toggle(x.id, e.target.checked)} aria-label={x.name} /><span /></label>
          </div>
        ))}
        <p className="note">Turning one off hides its tools, menus and buttons. Nothing is deleted.</p>
      </div>

      <div className="card">
        <h3>Added by you</h3>
        {l.user.length === 0 && !pending && <p className="note" style={{ marginTop: 0 }}>Extensions add toolboxes: Python tools with dialogs, History and Undo, just like the built-in ones. Install one from a .zip, or start your own.</p>}
        {l.user.map((x: any) => (
          <div key={x.id} className="extrow">
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{x.name}{x.version ? <span className="ver"> {x.version}</span> : null}</b>
              <small>{x.description || x.id}{x.author ? ` · ${x.author}` : ""}</small>
              {x.permission_labels?.length > 0 && <small>Asks to: {x.permission_labels.join(", ").toLowerCase()}</small>}
              {x.error && <small style={{ color: "var(--red)" }}>{x.error}</small>}
            </div>
            <button className="x" aria-label={`Remove ${x.name}`} title="Remove" onClick={() => remove(x)}><I n="trash" size={13} /></button>
            <label className="tog" title={x.enabled ? "On" : "Off"}><input type="checkbox" role="switch" checked={x.enabled} onChange={(e) => toggle(x.id, e.target.checked)} aria-label={x.name} /><span /></label>
          </div>
        ))}
        {pending ? (
          <div className="pending">
            <b>{pending.name}{pending.version ? ` ${pending.version}` : ""}</b>
            {pending.description && <p className="note" style={{ margin: "2px 0" }}>{pending.description}</p>}
            {pending.author && <p className="note" style={{ margin: "2px 0" }}>By {pending.author}</p>}
            {pending.permission_labels?.length > 0 && <p className="note" style={{ margin: "2px 0" }}>Asks to: {pending.permission_labels.join(", ").toLowerCase()}</p>}
            <p className="warn">An extension's tools are Python code that runs with the same access to your files as GIS Pro. Only install extensions from people you trust.</p>
            <label className="chk"><input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />I trust this extension</label>
            <div className="acts"><button className="btn" onClick={() => setPending(null)}>Cancel</button><button className="btn pri" disabled={!trust || busy} onClick={install}>{busy ? "Installing…" : "Install"}</button></div>
          </div>
        ) : (
          <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={choose}>Install from a file…</button></div>
        )}
      </div>

      <div className="card">
        <h3>Make your own</h3>
        <div className="inrow">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name, e.g. Forestry tools" onKeyDown={(e) => { if (e.key === "Enter") create(); }} />
          <button className="btn sm" disabled={!newName.trim()} onClick={create}>Create</button>
        </div>
        <p className="note">Creates a folder with extension.json and a tools.py you can edit, in {l.folder}. Share it as a .zip of that folder.</p>
      </div>
    </div>
  );
}
