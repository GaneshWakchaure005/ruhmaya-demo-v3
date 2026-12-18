import type { Capability } from './models.js';

export const capabilityNames: Record<Capability, string> = {
  text: 'Text', vision: 'Vision', image: 'Image', transcript: 'Transcription', speech: 'Speech',
  embeddings: 'Embeddings', reranking: 'Reranking', decisions: 'Decisions', video: 'Video'
};
export const tierNames = ['low', 'medium', 'high'] as const;
