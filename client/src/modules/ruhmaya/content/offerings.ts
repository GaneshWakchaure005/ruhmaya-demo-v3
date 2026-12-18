import { home } from './home.ts';

export const offerings = {
  tagline: home.hero.title,
  clarity: {
    headingPrefix: 'Option 1 – ',
    name: 'Ruhmaya Clarity Session',
    bullets: [
      'Ruhmaya Client Intake Form.',
      'Choose your preferred format for a one-on-one session:',
    ],
    priceRows: [
      {
        offerId: 'clarity-online',
        label: 'One-on-One Session – 45 minutes (Online)',
        price: '₹999/-',
      },
      {
        offerId: 'clarity-in-person',
        label: 'One-on-One Session – 45 minutes (In-Person)',
        price: '₹1,200/-',
      },
    ],
  },
  selfDiscovery: {
    headingPrefix: 'Option 2 – ',
    name: 'Ruhmaya Self Discovery Session',
    duration: 'A complete 4-week program with 4 sessions of 45 minutes each.',
    formatChoice: {
      text: 'Choose your format: Online / In-Person.',
      offers: {
        Online: { offerId: 'self-discovery-online' },
        'In-Person': { offerId: 'self-discovery-in-person' },
      },
    },
    amount: 'Amount – ₹3,999/-',
    programName: 'Program Name – "Ruhmaya Self Discovery Session"',
  },
  progress: {
    headingPrefix: 'Option 3 – ',
    name: 'Ruhmaya Progress Session (Follow-Up)',
    bullets: ['For continued support, choose your preferred format:'],
    priceRows: [
      {
        offerId: 'progress-online',
        label: 'Ruhmaya Progress Session – 45 minutes (Online)',
        price: '₹1,199/-',
      },
      {
        offerId: 'progress-in-person',
        label: 'Ruhmaya In-Person Progress Session – 45 minutes',
        price: '₹1,400/-',
      },
    ],
  },
} as const;

export const selfDiscoveryDetails = {
  title: 'RUHMAYA SELF-DISCOVERY PROGRAMME',
  description: {
    title: 'Description:',
    text: 'A personalised four-week programme designed to help individuals understand their emotions, thoughts, behavioural patterns, limiting beliefs, strengths, and areas of personal growth through guided conversations and self-reflection.',
  },
  duration: 'Programme Duration: 4 Weeks',
  sessionCount: 'Number of Sessions: 4 individual sessions (1 per week)',
  fee: 'Programme Fee: ₹3,999 (complete four-week programme)',
  intakeRequirement: 'Intake Requirement: Mandatory completion of the Ruhmaya Client Intake Form before the first session.',
  structure: {
    title: 'Session Structure:',
    items: [
      'Week 1: Understanding Yourself',
      'Week 2: Understanding Emotional Patterns',
      'Week 3: Reconnecting With Yourself',
      'Week 4: Moving Forward With Intention',
    ],
  },
  includes: {
    title: 'Session Includes:',
    items: [
      'Personalised one-to-one guidance.',
      'Emotional awareness and self-reflection exercises.',
      'Journaling and practical activities.',
      'Personal growth exercises.',
      'Final progress review and action plan.',
    ],
  },
  disclaimer: 'Disclaimer: This programme offers personal development and well-being support. It is not a substitute for clinical therapy, psychological assessment, or medical treatment.',
} as const;

export const progressDetails = {
  title: 'RUHMAYA PROGRESS SESSION',
  description: {
    title: 'Description:',
    text: 'A personalised one-to-one follow-up session designed to review client progress, address ongoing challenges, understand recurring emotional patterns, and strengthen positive changes through guided conversations and practical exercises.',
  },
  duration: 'Session Duration: 45 minutes',
  sessionCount: 'Session Count: One individual session per booking.',
  includes: {
    title: selfDiscoveryDetails.includes.title,
    items: [
      'Progress review.',
      'Emotional check-in.',
      'Identification of ongoing challenges and triggers.',
      'Guided reflection and practical exercises.',
      'Personalised action steps.',
    ],
  },
  eligibility: 'Eligibility: Primarily for existing Ruhmaya clients who have completed an initial consultation or programme.',
  disclaimer: 'Disclaimer: This service offers personal development and well-being support. It is not clinical therapy or medical treatment.',
} as const;
