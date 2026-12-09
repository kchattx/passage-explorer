import { embedders, lexicalVector } from './embedders.js';

const extractors = new Map();
const loadingModels = new Map();

function modelProgress(embedder, progress) {
  const loading = loadingModels.get(embedder);
  loading.progress = progress;
  for (const id of loading.requests) self.postMessage({ id, progress });
}

self.onmessage = async ({ data: { id, texts, embedder, query } }) => {
  try {
    const config = embedders[embedder];
    if (!config.model) {
      self.postMessage({ id, vectors: texts.map(text => lexicalVector(text, embedder)) });
      return;
    }
    if (!extractors.has(embedder)) {
      loadingModels.set(embedder, { requests: new Set(), progress: { stage: 'model', loaded: 0 } });
      let lastUpdate = -Infinity;
      const loading = (async () => {
        const { env, pipeline } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2');
        env.allowLocalModels = false;
        env.backends.onnx.wasm.numThreads = 1;
        return pipeline('feature-extraction', config.model, {
          dtype: 'q8',
          device: 'wasm',
          progress_callback: event => {
            if (event.status !== 'progress' || !event.file?.endsWith('.onnx')) return;
            const now = performance.now();
            if (now - lastUpdate < 100 && event.loaded !== event.total) return;
            lastUpdate = now;
            modelProgress(embedder, { stage: 'model', loaded: event.loaded, total: event.total });
          },
        });
      })().catch(error => {
        extractors.delete(embedder);
        throw error;
      }).finally(() => loadingModels.delete(embedder));
      extractors.set(embedder, loading);
    }
    const loading = loadingModels.get(embedder);
    if (loading) {
      loading.requests.add(id);
      self.postMessage({ id, progress: loading.progress });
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
