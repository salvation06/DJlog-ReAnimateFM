import type { ArtifactStore } from '../output/ArtifactStore.js';

export function handleList(store: ArtifactStore, limit = 20): object {
  return { artifacts: store.list(limit) };
}
