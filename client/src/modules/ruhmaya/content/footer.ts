import { home } from './home.ts';

export const footer = {
  description: 'A journey back to yourself through self-awareness, emotional clarity and intentional living.',
  explore: {
    title: 'Explore',
    links: ['Our Story', 'How We Work', 'Reflection Room'],
  },
  connect: {
    title: 'Connect',
    links: ['FAQs', 'Contact'],
  },
  tagline: home.hero.title,
  copyright: '© 2026 RUHMAYA. All rights reserved.',
  themes: 'Self-awareness · Healing · Becoming',
} as const;
