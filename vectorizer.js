import { embedders, lexicalVector } from './embedders.js';

const extractors = new Map();

self.onmessage = async ({ data: { id, texts, embedder, query } }) => {
  try {
    const config = embedders[embedder];
    if (!config.model) {
      self.postMessage({ id, vectors: texts.map(text => lexicalVector(text, embedder)) });
      return;
    }
    if (!extractors.has(embedder)) {
      const loading = (async () => {
        const { env, pipeline } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2');
        env.allowLocalModels = false;
        env.backends.onnx.wasm.numThreads = 1;
        return pipeline('feature-extraction', config.model, { dtype: 'q8', device: 'wasm' });
      })().catch(error => {
        extractors.delete(embedder);
        throw error;
      });
      extractors.set(embedder, loading);
    }
    const model = await extractors.get(embedder);
    const inputs = query && config.queryPrefix ? texts.map(text => config.queryPrefix + text) : texts;
    const output = await model(inputs, { pooling: config.pooling, normalize: true });
    const vectors = output.tolist().map(row => new Float32Array(row));
    self.postMessage({ id, vectors }, vectors.map(vector => vector.buffer));
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
