export function rank(index, pin, query) {
  const buckets = [[], []];
  for (const row of index) {
    const sameFile = row.fileId === pin.fileId;
    if (sameFile && pin.overlap.includes(row.key)) continue;
    const cosine = row.vector.reduce((sum, value, i) => sum + value * query[i], 0);
    const score = Math.max(-1, Math.min(1, cosine));
    const bucket = buckets[sameFile ? 0 : 1];
    const position = bucket.findIndex(result => result.score < score);
    if (position !== -1) bucket.splice(position, 0, { ...row, score });
    else if (bucket.length < 5) bucket.push({ ...row, score });
    if (bucket.length > 5) bucket.pop();
  }
  return buckets;
}

export function context(text, heading = '', before = '', after = '') {
  return [text.slice(0, 720), heading.slice(0, 100), before.slice(-120), after.slice(0, 120)]
    .filter(Boolean).join('\n');
}
