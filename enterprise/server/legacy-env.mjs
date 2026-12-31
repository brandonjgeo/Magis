// Settings from before the rename: GISPRO_* environment variables still work, as their MAGIS_* names.
// Imported first by each command (server, seed, export), so the rest only reads MAGIS_*.
for (const [k, v] of Object.entries(process.env)) {
  const n = k.startsWith("GISPRO_") ? "MAGIS_" + k.slice(7) : null;
  if (n && process.env[n] === undefined) process.env[n] = v;
}
