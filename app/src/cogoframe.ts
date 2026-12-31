// SPDX-License-Identifier: Apache-2.0
// The plane COGO and segment construction work in: the project's projected coordinate system, or a local
// plane in metres around a point where the project has none.
import { crsUnit, lonLat, projectXY } from "./geo";

export const UNIT_M: Record<string, number> = { ft: 0.3048, ftUS: 1200 / 3937, m: 1 };

export type Frame = { to: (ll: number[]) => number[]; from: (xy: number[]) => number[]; unit: string; projected: boolean };

/** Project <-> lon/lat, or a local plane in metres around the origin where the project has no projected system. */
export function frame(origin: number[] | null): Frame {
  const u = crsUnit();
  const proj = u && u !== "°" && projectXY(0, 0) != null;
  if (proj) return { to: (ll: number[]) => projectXY(ll[0], ll[1]) as number[], from: (xy: number[]) => lonLat(xy[0], xy[1]) as number[], unit: u in UNIT_M ? u : "m", projected: true };
  const [lon0, lat0] = origin || [0, 0];
  const R = 6371008.8, c = Math.cos((lat0 * Math.PI) / 180);
  return {
    to: (ll: number[]) => [((ll[0] - lon0) * Math.PI * R * c) / 180, ((ll[1] - lat0) * Math.PI * R) / 180],
    from: (xy: number[]) => [lon0 + (xy[0] * 180) / (Math.PI * R * c), lat0 + (xy[1] * 180) / (Math.PI * R)],
    unit: "m", projected: false,
  };
}
