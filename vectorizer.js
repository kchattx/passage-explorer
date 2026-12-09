let extractor;

self.onmessage = async ({ data: { id, texts } }) => {
  try {
    extractor ??= (async () => {
      const { env, pipeline } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2');
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = 1;
      return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        dtype: 'q8',
        device: 'wasm',
      });
    })().catch(error => {
      extractor = undefined;
      throw error;
    });
    const model = await extractor;
    const output = await model(texts, { pooling: 'mean', normalize: true });
    const vectors = output.tolist();
    self.postMessage({ id, vectors });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
