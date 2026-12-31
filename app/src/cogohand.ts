// SPDX-License-Identifier: Apache-2.0
// While COGO is drawn by hand, the map hands its clicks, pointer moves and right-clicks to the COGO tab.
export type CogoHand = {
  click: (lonlat: number[]) => void;
  move: (lonlat: number[] | null) => void;
  menu: (x: number, y: number) => void;
};
export const cogoHand: { h: CogoHand | null } = { h: null };
