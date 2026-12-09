export const defaultEmbedder = 'minilm';

export const embedders = {
  minilm: { name: 'MiniLM', description: 'A compact English language model for semantic similarity. It represents text with a 384-number vector and can match paraphrases that share few words. It reads the heading and nearby text along with each indexed unit, which helps when a sentence is ambiguous on its own. The model downloads on first use and runs in your browser.', model: 'Xenova/all-MiniLM-L6-v2', pooling: 'mean' },
  bge: { name: 'BGE Small', description: 'An English retrieval model that represents text with a 384-number vector. The app labels the pinned selection as a search query, so this is useful for matching a short selection to a longer explanation. It uses headings and nearby text, downloads on first use, and runs in your browser.', model: 'Xenova/bge-small-en-v1.5', pooling: 'cls', queryPrefix: 'Represent this sentence for searching relevant passages: ' },
  words: { name: 'Word frequency', description: 'Counts whole words after folding case and ignoring punctuation, then normalizes the counts so longer text does not win simply by having more words. Repeated terms get more weight. Useful for exact terminology, but synonyms and changes in word form can lower the score. It uses only the indexed text and requires no model download.' },
  trigrams: { name: 'Character trigrams', description: 'Counts overlapping groups of three characters within each word. Words such as “running” and “runner” share groups such as “run” and “unn,” so they can match even without an exact word in common. It can also pick up unrelated words that happen to look alike. It uses only the indexed text and requires no model download.' },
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
