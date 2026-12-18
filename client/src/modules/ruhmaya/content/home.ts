import { howWeWork } from './how-we-work.ts';

export const home = {
  topBar: '✦ A JOURNEY BACK TO YOURSELF ✦',
  hero: {
    title: 'Come Back to Yourself.',
    paragraphs: [
      'There is more to you than the roles you play, the patterns you repeat, and the expectations you carry. RUHMAYA helps you pause, understand your inner world, and choose how you want to move forward.',
    ],
    buttons: {
      howWeWork: howWeWork.eyebrow,
      startJourney: 'Start your Healing Journey with Ruhmaya',
    },
  },
  welcome: {
    title: 'Welcome to Ruhmaya – Come Back to Yourself.',
    paragraphs: [
      'Ruhmaya is a space for self-discovery and personal transformation, where we use the understanding of neuroscience and emotional awareness to help you recognise your thought patterns, understand emotional triggers and work through the beliefs and experiences that may be holding you back.',
      'Through guided conversations, practical techniques, EFT tapping and mindful practices, we help you build self-confidence, emotional balance, and a deeper understanding of yourself.',
      'The goal is simple: To help you move from living on autopilot to consciously creating a life that feels happier, healthier and more fulfilling.',
    ],
  },
  philosophyBanner: {
    button: 'The Ruhmaya Philosophy',
  },
} as const;
