// P3-R01 offline research adapter. No network, models, or worker execution.
import { planSplit } from './vendor/pooled/plan-split.mjs';

const MAX_LAYERS = 4096;
const MAX_PEERS = 64;
const integer = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

// byteWeights are relative positive weights, not an allocation guarantee.
// maxLayers must be independently calculated after reserving runtime overhead.
// Only uniform-cost layers are in scope. Host is the first admitted participant.
export function placeLayers(layerCount, byteWeights, maxLayers) {
  if (!integer(layerCount, 1, MAX_LAYERS) || !Array.isArray(byteWeights) ||
      !Array.isArray(maxLayers) || byteWeights.length !== maxLayers.length ||
      !integer(byteWeights.length, 1, MAX_PEERS)) throw new TypeError('invalid placement shape');
  // Array.from materializes sparse arrays so holes cannot bypass validation.
  const weights = Array.from(byteWeights);
  const limits = Array.from(maxLayers);
  if (weights.some(w => !integer(w, 0, Number.MAX_SAFE_INTEGER)) ||
      limits.some(m => !integer(m, 0, MAX_LAYERS)) ||
      limits.some((m, i) => m > 0 && weights[i] === 0)) {
    throw new TypeError('invalid capacity');
  }
  const total = limits.reduce((sum, m) => sum + m, 0);
  if (limits[0] === 0 || total < layerCount) return { status: 'insufficient-capacity' };
  const result = planSplit(layerCount, weights, limits);
  const { assigned, ranges, short } = result;
  if (short !== 0 || !Array.isArray(assigned) || !Array.isArray(ranges) ||
      assigned.length !== limits.length || ranges.length !== limits.length ||
      assigned[0] < 1) throw new Error('upstream placement invariant');
  let cursor = 0;
  for (let i = 0; i < limits.length; i++) {
    const count = assigned[i], range = ranges[i];
    if (!integer(count, 0, limits[i]) || !Array.isArray(range) ||
        range.length !== 2 || range[0] !== cursor || range[1] !== cursor + count)
      throw new Error('upstream placement invariant');
    cursor += count;
  }
  if (cursor !== layerCount) throw new Error('upstream incomplete placement');
  return { status: 'planned', assigned, ranges };
}
