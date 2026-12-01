/**
 * Indexed PNG palette reindexing using Zeng's co-occurrence greedy insertion algorithm with
 * Pinho-Neves incremental cost updates (A. J. Pinho & A. J. R. Neves, "A note on Zeng's
 * technique for color reindexing of palette-based images", IEEE Signal Processing Letters, 2004),
 * followed by adjacent-pair local improvement and dominant-colour index-0 rotation so PNG row
 * filters and Deflate benefit from low index deltas and run alignment with the 0 filter byte.
 */

const PALETTE_LIMIT = 256;
const MIN_REINDEX_COLOURS = 3;
const DOMINANT_RATIO_NUM = 3;
const DOMINANT_RATIO_DEN = 20;
const ADJACENCY_DEGREE_FACTOR = 4;

/** Builds the symmetric `colours x colours` 4-neighbour pixel co-occurrence count matrix. */
function buildAdjacencyMatrix(
  indices: Uint8Array,
  width: number,
  height: number,
  colours: number
): Uint32Array {
  const mat = new Uint32Array(colours * colours);
  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width;
    for (let x = 0; x < width; x += 1) {
      const cur = indices[rowBase + x];
      if (x > 0) mat[indices[rowBase + x - 1] * colours + cur] += 1;
      if (y > 0) mat[indices[rowBase - width + x] * colours + cur] += 1;
    }
  }
  for (let r = 0; r < colours; r += 1) {
    const rowOff = r * colours;
    for (let c = 0; c <= r; c += 1) {
      const total = mat[rowOff + c] + mat[c * colours + r];
      mat[rowOff + c] = total;
      mat[c * colours + r] = total;
    }
  }
  return mat;
}

/** Finds the distinct colour pair `(c0, c1)` with the largest co-occurrence weight. */
function findStrongestPair(mat: Uint32Array, colours: number): [number, number] | null {
  let bestPair: [number, number] | null = null;
  let maxWeight = 0;
  for (let i = 0; i < colours; i += 1) {
    const rowOff = i * colours;
    for (let j = 0; j < i; j += 1) {
      const w = mat[rowOff + j];
      if (w > maxWeight) {
        maxWeight = w;
        bestPair = [j, i];
      }
    }
  }
  return bestPair;
}

/**
 * Greedy Pinho-Neves insertion: repeatedly selects the unplaced colour with maximum total
 * adjacency to already-placed colours and inserts it at the position minimizing weighted
 * index-distance cost using incremental O(k) left/right cumulative weights.
 */
function buildGreedyPaletteOrder(
  mat: Uint32Array,
  colours: number,
  seedPair: [number, number]
): number[] {
  const seq = [seedPair[0], seedPair[1]];
  const seedWeight = mat[seedPair[0] * colours + seedPair[1]];
  const leftSum = [0, seedWeight];
  const rightSum = [seedWeight, 0];

  const remaining: number[] = [];
  const affinity: number[] = [];
  let pickSlot = 0;
  let pickWeight = 0;
  for (let c = 0; c < colours; c += 1) {
    if (c === seedPair[0] || c === seedPair[1]) continue;
    const w = mat[c * colours + seedPair[0]] + mat[c * colours + seedPair[1]];
    if (w > pickWeight) {
      pickSlot = remaining.length;
      pickWeight = w;
    }
    remaining.push(c);
    affinity.push(w);
  }

  const adjToPlaced = new Uint32Array(colours);
  while (remaining.length > 0) {
    const chosen = remaining[pickSlot];
    const rowOff = chosen * colours;
    const placedLen = seq.length;

    let totalW = 0;
    let distCost = 0;
    for (let k = 0; k < placedLen; k += 1) {
      const w = mat[rowOff + seq[k]];
      adjToPlaced[k] = w;
      totalW += w;
      distCost += w * (k + 1);
    }

    let bestPos = 0;
    let bestDelta = distCost;
    let splitPenalty = 0;
    let prefixW = 0;
    for (let pos = 0; pos < placedLen; pos += 1) {
      distCost += 2 * prefixW + adjToPlaced[pos] - totalW;
      splitPenalty += rightSum[pos] - leftSum[pos];
      prefixW += adjToPlaced[pos];
      const cost = distCost + splitPenalty;
      if (cost < bestDelta) {
        bestDelta = cost;
        bestPos = pos + 1;
      }
    }

    let leftAdded = 0;
    for (let k = 0; k < bestPos; k += 1) {
      rightSum[k] += adjToPlaced[k];
      leftAdded += adjToPlaced[k];
    }
    for (let k = bestPos; k < placedLen; k += 1) {
      leftSum[k] += adjToPlaced[k];
    }
    seq.splice(bestPos, 0, chosen);
    leftSum.splice(bestPos, 0, leftAdded);
    rightSum.splice(bestPos, 0, totalW - leftAdded);

    const tail = remaining.length - 1;
    remaining[pickSlot] = remaining[tail];
    affinity[pickSlot] = affinity[tail];
    remaining.length = tail;
    affinity.length = tail;

    pickSlot = 0;
    pickWeight = 0;
    for (let i = 0; i < remaining.length; i += 1) {
      const updated = affinity[i] + mat[rowOff + remaining[i]];
      affinity[i] = updated;
      if (updated > pickWeight) {
        pickSlot = i;
        pickWeight = updated;
      }
    }
  }
  return seq;
}

/** Local 2-opt adjacent-swap pass minimizing sum of co-occurrence weight times index distance. */
function refineAdjacentPairs(seq: number[], mat: Uint32Array, colours: number): void {
  let swapCount = 2;
  while (swapCount >= 2) {
    swapCount = 0;
    for (let a = 0; a < colours - 1; a += 1) {
      const b = a + 1;
      const rowA = seq[a] * colours;
      const rowB = seq[b] * colours;
      let delta = 0;
      for (let k = 0; k < a; k += 1) delta += mat[rowA + seq[k]] - mat[rowB + seq[k]];
      for (let k = b + 1; k < colours; k += 1) delta -= mat[rowA + seq[k]] - mat[rowB + seq[k]];
      if (delta < 0) {
        const tmp = seq[a];
        seq[a] = seq[b];
        seq[b] = tmp;
        swapCount += 1;
      }
    }
  }
}

/** Rotates (and reverses if in the upper half) a dominant colour (>= 15% of pixels) to index 0. */
function moveDominantToZero(seq: number[], mat: Uint32Array, colours: number, pixelCount: number): void {
  let bestColour = 0;
  let bestRowSum = 0;
  for (let c = 0; c < colours; c += 1) {
    const rowOff = c * colours;
    let sum = 0;
    for (let k = 0; k < colours; k += 1) sum += mat[rowOff + k];
    if (sum > bestRowSum) {
      bestRowSum = sum;
      bestColour = c;
    }
  }
  const threshold = Math.floor((pixelCount * DOMINANT_RATIO_NUM) / DOMINANT_RATIO_DEN);
  if (Math.floor(bestRowSum / ADJACENCY_DEGREE_FACTOR) < threshold) return;

  const pos = seq.indexOf(bestColour);
  if (pos >= Math.floor(colours / 2)) {
    seq.reverse();
    seq.unshift(...seq.splice(seq.length - (pos + 1)));
  } else {
    seq.push(...seq.splice(0, pos));
  }
}

/**
 * Computes a reindexed palette permutation (`order[newIndex] = oldIndex`) for 3..256 colours,
 * or returns `null` when out of range, no distinct colours touch, or identity order is optimal.
 */
export function coOccurrenceOrder(
  indices: Uint8Array,
  width: number,
  height: number,
  colours: number
): Uint8Array | null {
  if (colours < MIN_REINDEX_COLOURS || colours > PALETTE_LIMIT || indices.length !== width * height) {
    return null;
  }
  const mat = buildAdjacencyMatrix(indices, width, height, colours);
  const seed = findStrongestPair(mat, colours);
  if (seed === null) return null;

  const seq = buildGreedyPaletteOrder(mat, colours, seed);
  refineAdjacentPairs(seq, mat, colours);
  moveDominantToZero(seq, mat, colours, indices.length);

  for (let i = 0; i < colours; i += 1) {
    if (seq[i] !== i) return Uint8Array.from(seq);
  }
  return null;
}

/** Remaps pixel palette indices through `order` (`order[newIndex] = oldIndex`). */
export function renumberIndices(indices: Uint8Array, order: Uint8Array): Buffer {
  const inverse = new Uint8Array(PALETTE_LIMIT);
  for (let i = 0; i < order.length; i += 1) {
    inverse[order[i]] = i;
  }
  const remapped = Buffer.allocUnsafe(indices.length);
  for (let i = 0; i < indices.length; i += 1) {
    remapped[i] = inverse[indices[i]];
  }
  return remapped;
}

/**
 * Swaps index 0 with the unique colour appearing most often at scanline left/right borders,
 * or returns `null` if index 0 already wins or there is a tie.
 */
export function edgeColourFirst(
  indices: Uint8Array,
  width: number,
  height: number,
  colours: number
): Uint8Array | null {
  if (colours < 2 || colours > PALETTE_LIMIT || indices.length !== width * height || width === 0) {
    return null;
  }
  const borderCounts = new Uint32Array(PALETTE_LIMIT);
  for (let y = 0; y < height; y += 1) {
    borderCounts[indices[y * width]] += 1;
    borderCounts[indices[(y + 1) * width - 1]] += 1;
  }

  let topColour = 0;
  let topTies = 1;
  for (let c = 1; c < colours; c += 1) {
    if (borderCounts[c] > borderCounts[topColour]) {
      topColour = c;
      topTies = 1;
    } else if (borderCounts[c] === borderCounts[topColour]) {
      topTies += 1;
    }
  }
  if (topColour === 0 || topTies > 1) return null;

  const permutation = new Uint8Array(colours);
  for (let i = 0; i < colours; i += 1) permutation[i] = i;
  permutation[0] = topColour;
  permutation[topColour] = 0;
  return permutation;
}
