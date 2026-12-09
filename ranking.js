export function rank(index, pin, query) {
  const buckets = [[], []];
  const overlap = new Set(pin.overlap);
  for (const { vector, ...row } of index) {
    const sameFile = row.fileId === pin.fileId;
    if (sameFile && overlap.has(row.key)) continue;
    const cosine = ArrayBuffer.isView(vector) || Array.isArray(vector)
      ? vector.reduce((sum, value, i) => sum + value * query[i], 0)
      : Object.entries(query).reduce((sum, [word, value]) =>
        sum + value * (Object.hasOwn(vector, word) ? vector[word] : 0), 0);
    const score = Math.max(-1, Math.min(1, cosine));
    buckets[sameFile ? 0 : 1].push({ ...row, score });
  }
  return buckets.map(bucket => bucket.sort((a, b) => b.score - a.score));
}

export function context(text, heading = '', before = '', after = '') {
  return [text.slice(0, 720), heading.slice(0, 100), before.slice(-120), after.slice(0, 120)]
    .filter(Boolean).join('\n');
}
