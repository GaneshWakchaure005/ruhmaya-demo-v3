import { NeuralWaves } from './NeuralWaves.js';
import meditatingIllustration from './assets/meditating-figure.webp';

export function MeditatingFigure() {
  return <div className="rm-figure" aria-hidden="true">
    <img src={meditatingIllustration} width={768} height={768} alt="" fetchPriority="high"/>
    <NeuralWaves variant="foreground"/>
  </div>;
}
