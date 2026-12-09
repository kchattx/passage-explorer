# Passage Explorer

A desktop-first HTML document workspace for exploring semantic similarity. GitHub Pages can serve the project directly from its root.

## Run locally

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. Import one or more HTML documents, run the vectorizer, then select text in the viewer and right-click **Pin selected text**. Results show up to five passages from the pinned file and five from the rest of the workspace. Click to jump or right-click to open a separate app tab. The pinned selection is excluded from the results.

Documents and the completed embedding index live in IndexedDB for the current browser and origin. A successful reindex replaces the previous snapshot. Imported HTML is rendered as a restricted subset of HTML in a script-disabled iframe with a restrictive content policy. Bring self-contained, text-oriented documents.

The worker downloads Transformers.js and the quantized MiniLM model on first use. It embeds passage text, its heading, and excerpts from adjacent passages locally. Similarity percentages express cosine similarity. Browser storage, available memory, and inference speed determine practical workspace size.

## GitHub Pages

Set the repository's Pages source to **Deploy from a branch** and select **main / (root)**.
