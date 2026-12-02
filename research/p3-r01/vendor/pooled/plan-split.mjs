// Layer placement and the model ladder. DOM-free so it can be unit tested.

// Deal L layers over devices in proportion to what each can hold. caps: bytes each device offers
// for layers (host first; the host's cap already has the embedding, head and draft block taken
// out). Every device gets at least one layer; rounding leftovers go to the largest remainders.
// max (optional): the most layers each device may hold (its pledge in whole layers, room/plan.js
// layerCaps). With it no device ever gets more than its max: what a full device cannot take goes to
// the others with room, a device with max 0 holds nothing, and when the maxes cannot hold all L
// layers the deal is not made (`short` says how many layers are missing; the room must not start).
// Returns { assigned: [count per device], ranges: [[lo, hi) per device], short }.
export function planSplit(L, caps, max = null) {
  // a cap that is not a positive number (a malformed pledge) counts as nothing; when nobody
  // offers anything the layers are dealt evenly instead of dividing by zero
  caps = caps.map((c) => (Number.isFinite(c) && c > 0 ? c : 0));
  if (max) return splitWithin(L, caps, max.map((m) => (Number.isFinite(m) && m > 0 ? Math.floor(m) : 0)));
  const top = Math.max(0, ...caps);
  if (top > 0) caps = caps.map((c) => c / top);   // only the ratios matter; keeps L * c finite
  let totalCap = caps.reduce((s, c) => s + c, 0);
  if (!(totalCap > 0)) { caps = caps.map(() => 1); totalCap = caps.length; }
  const assigned = caps.map((c) => Math.floor(L * c / totalCap));
  const fracs = caps.map((c, i) => ({ i, f: L * c / totalCap - assigned[i] })).sort((a, b) => b.f - a.f);
  const rem = L - assigned.reduce((a, b) => a + b, 0);
  for (let k = 0; k < rem; k++) assigned[fracs[k % fracs.length].i]++;
  // the host first (it runs the embedding and the head, so it must hold a layer too), and only
  // take a layer from a device that keeps one: with fewer layers than devices the last ones wait
  for (let i = 0; i < assigned.length; i++)
    if (assigned[i] === 0) { const j = assigned.indexOf(Math.max(...assigned)); if (assigned[j] > 1 || (i === 0 && L > 0)) { assigned[j]--; assigned[i]++; } }
  return { assigned, ranges: rangesOf(assigned), short: 0 };
}
const rangesOf = (assigned) => { const r = []; let acc = 0; for (const a of assigned) { r.push([acc, acc + a]); acc += a; } return r; };

// planSplit with a most-layers-per-device: in proportion to caps, each device held to its max, the
// excess dealt again over the devices with room (in proportion too), rounding leftovers to the
// largest remainders among devices with room. The host keeps at least one layer; a device whose
// max is 0 holds none; the others get one each while there are layers enough.
function splitWithin(L, caps, max) {
  const n = caps.length, assigned = new Array(n).fill(0);
  if (!n || L <= 0) return { assigned, ranges: rangesOf(assigned), short: Math.max(0, L) };
  const room = max.reduce((s, m) => s + m, 0);
  if (max[0] < 1 || room < L) return { assigned, ranges: rangesOf(assigned), short: Math.max(L - room, max[0] < 1 ? 1 : 0) };
  // weights: the byte caps' ratios, or even when none is given; a device with room but no weight
  // (a malformed cap next to a whole max) still counts a little so it can take an overflow
  const top = Math.max(0, ...caps);
  const w = caps.map((c, i) => (max[i] > 0 ? (top > 0 ? Math.max(c / top, 1e-9) : 1) : 0));
  let left = L;
  // water-fill by weight: every round deals what is left over the devices still below their max
  for (let guard = 0; left > 0 && guard < n + 2; guard++) {
    const open = [...Array(n).keys()].filter((i) => assigned[i] < max[i]);
    const tw = open.reduce((s, i) => s + w[i], 0);
    const want = open.map((i) => ({ i, x: left * w[i] / tw }));
    let dealt = 0;
    for (const { i, x } of want) { const t = Math.min(Math.floor(x), max[i] - assigned[i]); assigned[i] += t; dealt += t; }
    left -= dealt;
    if (left > 0) {
      // rounding leftovers: largest remainders among devices that still have room
      const fr = want.filter(({ i }) => assigned[i] < max[i]).map(({ i, x }) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f || a.i - b.i);
      for (const { i } of fr) { if (left <= 0) break; assigned[i]++; left--; }
    }
  }
  // then, as planSplit does, every device with room holds a layer (the host first), taken from the
  // device holding the most while it keeps one: with fewer layers than devices the last ones wait
  for (let i = 0; i < n; i++)
    if (assigned[i] === 0 && max[i] > 0) { const j = assigned.indexOf(Math.max(...assigned)); if (assigned[j] > 1 || (i === 0 && j !== 0)) { assigned[j]--; assigned[i]++; } }
  return { assigned, ranges: rangesOf(assigned), short: 0 };
}

