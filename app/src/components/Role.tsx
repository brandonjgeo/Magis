// Roles on a Magis Enterprise portal, and how desktop shows them: Administrator in blue,
// Creator in green, Viewer in yellow.
export const ROLES: Record<string, { label: string; color: string; tint: string }> = {
  admin: { label: "Administrator", color: "#0a84ff", tint: "rgba(10,132,255,.16)" },
  creator: { label: "Creator", color: "#30a14e", tint: "rgba(48,161,78,.16)" },
  viewer: { label: "Viewer", color: "#c99a00", tint: "rgba(255,204,0,.22)" },
};

/** "Role: Creator", in the role's color. */
export function RoleBadge({ role }: { role?: string }) {
  const r = role ? ROLES[role] : null;
  if (!r) return null;
  return <span className="rolebadge" style={{ color: r.color, background: r.tint, borderColor: r.color }}>Role: {r.label}</span>;
}

/** The role picker, highlighted in the chosen role's color. */
export function RoleSelect({ value, onChange, disabled }: { value?: string; onChange: (v: string) => void; disabled?: boolean }) {
  const r = value ? ROLES[value] : null;
  return (
    <select className="rolesel" value={value || ""} disabled={disabled} onChange={(e) => onChange(e.target.value)}
      style={r ? { background: r.tint, borderColor: r.color, color: r.color, fontWeight: 600 } : undefined}>
      <option value="" style={{ background: "var(--solid)", color: "var(--ink)" }}>No role</option>
      {Object.entries(ROLES).map(([k, x]) => <option key={k} value={k} style={{ background: x.tint, color: x.color, fontWeight: 600 }}>{x.label}</option>)}
    </select>
  );
}
