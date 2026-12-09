export const defaultEmbedder = 'minilm';

export const embedders = {
  minilm: { name: 'MiniLM', description: 'General-purpose semantic similarity', model: 'Xenova/all-MiniLM-L6-v2', pooling: 'mean' },
  bge: { name: 'BGE Small', description: 'Semantic retrieval trained to match queries and passages', model: 'Xenova/bge-small-en-v1.5', pooling: 'cls', queryPrefix: 'Represent this sentence for searching relevant passages: ' },
  words: { name: 'Word frequency', description: 'Compares exact words and their frequency' },
  trigrams: { name: 'Character trigrams', description: 'Compares overlapping three-character sequences within words' },
};

export function lexicalVector(text, embedder) {
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const counts = new Map();
  const add = token => counts.set(token, (counts.get(token) ?? 0) + 1);
  for (const word of words) {
    if (embedder === 'words') {
      add(word);
      continue;
    }
    const characters = [...'^' + word + '$'];
    for (let i = 0; i + 2 < characters.length; i++) add(characters.slice(i, i + 3).join(''));
  }
  const length = Math.sqrt([...counts.values()].reduce((sum, count) => sum + count ** 2, 0));
  return Object.fromEntries([...counts].map(([token, count]) => [token, count / length]));
}
