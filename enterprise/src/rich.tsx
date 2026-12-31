// Rich text for stories, dashboards and portfolios. Stored as HTML, but only a short list of
// tags and safe links survive, both when it's saved and when it's shown, so pasted or shared
// content can't run script in a viewer's browser.
import { useEffect, useRef } from "react";
import { I } from "./ui";
import { AiWrite } from "./ai";

const TAGS = new Set(["P", "BR", "B", "STRONG", "I", "EM", "U", "S", "A", "UL", "OL", "LI", "H2", "H3", "H4", "BLOCKQUOTE", "CODE", "SUB", "SUP", "MARK", "SPAN", "DIV"]);
const BLOCK_DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "SVG", "MATH", "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT", "LINK", "META"]);

export function safeUrl(u: string | null | undefined, allowRelative = true): string | null {
  const s = String(u || "").trim();
  if (!s) return null;
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (allowRelative && /^(#|\.\/|api\/files\/|site\/files\/)/.test(s)) return s;
  return null;
}

export function sanitize(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html || ""}</div>`, "text/html");
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      if (BLOCK_DROP.has(child.tagName)) { child.remove(); continue; }
      if (!TAGS.has(child.tagName)) {
        walk(child);
        child.replaceWith(...child.childNodes);
        continue;
      }
      for (const a of [...child.attributes]) {
        if (child.tagName === "A" && a.name === "href") {
          const ok = safeUrl(a.value);
          if (!ok) child.removeAttribute("href");
        } else child.removeAttribute(a.name);
      }
      if (child.tagName === "A") { child.setAttribute("target", "_blank"); child.setAttribute("rel", "noopener noreferrer"); }
      walk(child);
    }
  };
  const root = doc.body.firstElementChild as Element;
  walk(root);
  return root.innerHTML;
}

export function RichView({ html, className }: { html: string; className?: string }) {
  return <div className={"rich " + (className || "")} dangerouslySetInnerHTML={{ __html: sanitize(html) }} />;
}

export function RichEdit({ html, onChange, placeholder = "Write something…", className, toolbar = true, aiContext = "" }: { html: string; onChange: (h: string) => void; placeholder?: string; className?: string; toolbar?: boolean; aiContext?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const sel = useRef<Range | null>(null);
  // AI works on the selected text if there is some, otherwise on all of it
  const aiGet = () => {
    const s = window.getSelection();
    sel.current = null;
    if (s && s.rangeCount && !s.isCollapsed && el.current?.contains(s.anchorNode)) {
      const r = s.getRangeAt(0); sel.current = r.cloneRange();
      const d = document.createElement("div"); d.appendChild(r.cloneContents()); return d.innerHTML;
    }
    return el.current?.innerHTML || "";
  };
  const aiPut = (h: string) => {
    if (sel.current && el.current) {
      el.current.focus();
      const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(sel.current);
      document.execCommand("insertHTML", false, h);
    } else if (el.current) { el.current.focus(); document.execCommand("selectAll"); document.execCommand("insertHTML", false, h); }
    emit();
  };
  const last = useRef<string>("");
  useEffect(() => {
    if (el.current && html !== last.current) { el.current.innerHTML = sanitize(html); last.current = html; }
  }, [html]);
  const emit = () => {
    const h = sanitize(el.current?.innerHTML || "");
    last.current = h;
    onChange(h);
  };
  const cmd = (c: string, v?: string) => { el.current?.focus(); document.execCommand(c, false, v); emit(); };
  return (
    <div className={"richedit " + (className || "")}>
      {toolbar && (
        <div className="rtb" onMouseDown={(e) => e.preventDefault()}>
          <button title="Bold (Ctrl+B)" onClick={() => cmd("bold")}><b>B</b></button>
          <button title="Italic (Ctrl+I)" onClick={() => cmd("italic")}><i>I</i></button>
          <button title="Underline (Ctrl+U)" onClick={() => cmd("underline")}><u>U</u></button>
          <button title="Heading" onClick={() => cmd("formatBlock", "<h3>")}>H</button>
          <button title="Paragraph" onClick={() => cmd("formatBlock", "<p>")}>¶</button>
          <button title="Quote" onClick={() => cmd("formatBlock", "<blockquote>")}><I n="quote" size={14} /></button>
          <button title="Bulleted list" onClick={() => cmd("insertUnorderedList")}><I n="list" size={14} /></button>
          <button title="Numbered list" onClick={() => cmd("insertOrderedList")}>1.</button>
          <button title="Highlight" onClick={() => cmd("hiliteColor", "#fff3a3")}><mark>A</mark></button>
          <button title="Link" onClick={() => {
            const u = prompt("Link address (https://…)");
            if (u === null) return;
            if (!safeUrl(u, false)) { alert("Use a link that starts with https://, http:// or mailto:"); return; }
            cmd("createLink", u);
          }}><I n="link" size={14} /></button>
          <button title="Clear formatting" onClick={() => cmd("removeFormat")}>Tx</button>
          <span className="grow" />
          <AiWrite get={aiGet} put={aiPut} html context={aiContext} label="Write with AI" />
        </div>
      )}
      <div ref={el} className="rich ed" contentEditable suppressContentEditableWarning data-ph={placeholder} onInput={emit} onBlur={emit} role="textbox" aria-multiline="true" aria-label={placeholder} />
    </div>
  );
}

export const plain = (html: string) => new DOMParser().parseFromString(html || "", "text/html").body.textContent || "";
