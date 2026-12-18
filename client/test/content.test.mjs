import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as existingReflection from '../src/modules/aladin/reflection-copy.ts';
import * as content from '../src/modules/ruhmaya/content/index.ts';
import { paths } from '../src/modules/ruhmaya/routes.ts';

const {
  about, contact, faq, footer, home, howWeWork, offerings, ourStory, philosophy,
  progressDetails, reflectionRoom, selfDiscoveryDetails, whyRuhmaya,
} = content;

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const trimLineEnds = text => text.replace(/[\t ]+$/gm, '');
const plan = trimLineEnds(read('../../docs/production_stage_1_feature_plan.md'));
const appendix = new Map(Array.from(
  plan.matchAll(/^### (A\.\d+) .+\n([\s\S]*?)(?=^### A\.\d+ |^## Appendix B\.)/gm),
  ([, heading, section]) => [heading, section],
));

function section(heading) {
  const source = appendix.get(heading);
  assert.ok(source, `${heading} exists in the stage plan`);
  return source;
}

const blocks = heading => Array.from(section(heading).matchAll(/^```text\n([\s\S]*?)\n```$/gm), ([, block]) => block);
const inlineCopy = source => Array.from(source.matchAll(/`([^`\n]+)`/g), ([, value]) => value);
const paragraphs = (...parts) => parts.join('\n\n');
const lines = (...parts) => parts.join('\n');
const copyLines = text => trimLineEnds(text).split('\n').filter(line => line !== '');

function strings(value) {
  if (typeof value === 'string') return [value];
  return Object.entries(value).flatMap(([key, entry]) => key === 'offerId' ? [] : strings(entry));
}

const hero = paragraphs(home.hero.title, ...home.hero.paragraphs);
const welcome = paragraphs(home.welcome.title, ...home.welcome.paragraphs);
const aboutStory = paragraphs(about.eyebrow, about.title, ...about.paragraphs, about.closing);
const footerCopy = paragraphs(
  footer.description,
  lines(footer.explore.title, ...footer.explore.links),
  lines(footer.connect.title, ...footer.connect.links),
  footer.tagline,
  lines(footer.copyright, footer.themes),
);
const faqCopy = paragraphs(lines(faq.title, faq.intro), ...faq.items.map(({ question, answer }) => lines(question, answer)));

const approvedOfferings = plan.match(/^### 4\.2 Exact copy\n([\s\S]*?)(?=^### 4\.3 )/m)[1];
const offeringTagline = approvedOfferings.match(/^Top of section: RUHMAYA logo, "([^"]+)"/m)[1];
const [clarityCopy, selfDiscoveryCopy, progressCopy] = approvedOfferings
  .split(/^\*\*Card \d+\*\*$/m).slice(1)
  .map(card => (card.match(/^ *- .+$/gm) ?? []).flatMap(inlineCopy));
const selfDiscoveryCard = offerings.selfDiscovery;
const selfDiscoveryFormats = Object.entries(selfDiscoveryCard.formatChoice.offers);

const list = ({ title, items }) => lines(title, ...items.map(item => `● ${item}`));
const visibleDetails = heading => blocks(heading)[0].split('\n\n').filter(part => !part.startsWith('✂ ')).join('\n\n');
const selfDiscoveryCopyDetails = paragraphs(
  selfDiscoveryDetails.title,
  lines(selfDiscoveryDetails.description.title, selfDiscoveryDetails.description.text),
  selfDiscoveryDetails.duration,
  selfDiscoveryDetails.sessionCount,
  selfDiscoveryDetails.fee,
  selfDiscoveryDetails.intakeRequirement,
  list(selfDiscoveryDetails.structure),
  list(selfDiscoveryDetails.includes),
  selfDiscoveryDetails.disclaimer,
);
const progressCopyDetails = paragraphs(
  progressDetails.title,
  lines(progressDetails.description.title, progressDetails.description.text),
  progressDetails.duration,
  progressDetails.sessionCount,
  list(progressDetails.includes),
  progressDetails.eligibility,
  progressDetails.disclaimer,
);

test('each content file matches its appendix section exactly', () => {
  const [howWeWorkButton, startJourneyButton, philosophyButton] = inlineCopy(section('A.1'));
  const whyLinks = Array.from(section('A.5').matchAll(/^Link: `([^`]+)`/gm), ([, label]) => label);
  const [whyIntro, whyApproach, whyReminder] = blocks('A.5');
  const [topBar, footerBlock] = blocks('A.10');
  const pages = [
    ['home.ts (A.1, A.2, A.10)', home, [topBar, ...blocks('A.1'), howWeWorkButton, startJourneyButton, ...blocks('A.2'), philosophyButton]],
    ['about.ts (A.3)', about, blocks('A.3')],
    ['our-story.ts (A.4)', ourStory, blocks('A.4')],
    ['why-ruhmaya.ts (A.5)', whyRuhmaya, [whyIntro, whyLinks[0], whyApproach, whyReminder, whyLinks[1]]],
    ['philosophy.ts (A.6)', philosophy, blocks('A.6')],
    ['how-we-work.ts (A.7)', howWeWork, blocks('A.7')],
    ['faq.ts (A.8)', faq, blocks('A.8')],
    ['footer.ts (A.10)', footer, [footerBlock]],
    ['contact.ts (A.11)', contact, [...blocks('A.11'), ...inlineCopy(section('A.11'))]],
    ['offerings.ts (A.12)', selfDiscoveryDetails, [visibleDetails('A.12').replace(/^● /gm, '')]],
    ['offerings.ts (A.13)', progressDetails, [visibleDetails('A.13').replace(/^● /gm, '')]],
  ];

  for (const [file, copy, expected] of pages) {
    const actual = strings(copy).map(trimLineEnds);
    assert.deepEqual(actual.flatMap(copyLines), expected.flatMap(copyLines), file);
    for (const value of actual) {
      assert.ok(expected.some(block => block.includes(value)), `${file}: ${value}`);
    }
  }

  assert.deepEqual(strings(offerings), [offeringTagline, ...clarityCopy, ...selfDiscoveryCopy, ...progressCopy]);
  assert.equal(selfDiscoveryCopyDetails, visibleDetails('A.12'));
  assert.equal(progressCopyDetails, visibleDetails('A.13'));

  for (const label of selfDiscoveryFormats.map(([label]) => label)) {
    assert.ok(selfDiscoveryCard.formatChoice.text.includes(label));
  }
  const offerIds = [
    ...offerings.clarity.priceRows.map(row => row.offerId),
    ...selfDiscoveryFormats.map(([, offer]) => offer.offerId),
    ...offerings.progress.priceRows.map(row => row.offerId),
  ];
  const catalogue = plan.match(/^### 4\.4 Data model:[^\n]*\n([\s\S]*?)(?=^#### 4\.4\.1 )/m)[1];
  const approvedIds = Array.from(catalogue.matchAll(/^\| `([^`]+)` \|/gm), ([, offerId]) => offerId).slice(1);
  assert.deepEqual(offerIds, approvedIds);
});

test('reflection-room.ts re-exports the existing Appendix A.9 narration and prompts verbatim', () => {
  for (const name of ['introduction', 'stages', 'openingPrompts', 'feelings']) {
    assert.strictEqual(reflectionRoom[name], existingReflection[name]);
  }

  const [intro, ...stages] = blocks('A.9')[0].split(/\n\n(?=\d{2}\. )/);
  const [, ...introParagraphs] = intro.split('\n\n');
  assert.deepEqual(reflectionRoom.introduction, introParagraphs);
  assert.equal(reflectionRoom.stages.length, stages.length);
  for (const [index, stage] of stages.entries()) {
    const [, ...stageParagraphs] = stage.split('\n\n');
    const promptLabel = stageParagraphs.findIndex(paragraph => paragraph.endsWith(':'));
    const guidance = promptLabel === -1 ? stageParagraphs : stageParagraphs.slice(0, promptLabel);
    assert.deepEqual(reflectionRoom.stages[index].guidance, guidance, `A.9 stage ${index + 1}`);
  }

  const choices = stage => Array.from(stage.matchAll(/^● (.+)$/gm), ([, choice]) => choice);
  assert.deepEqual(reflectionRoom.openingPrompts, choices(stages[0]));
  assert.deepEqual(reflectionRoom.feelings, choices(stages[1]));
  const [, button] = stages[0].match(/^Button: (.+)$/m);
  assert.ok(read('../src/modules/aladin/ReflectionRoom.tsx').includes(`>${button}</button>`));
});

test.todo('Reflection Room heading casing, stage numbering, and prompt-label punctuation match Appendix A.9');

test('hero welcome footer and faq keep every client paragraph', () => {
  assert.deepEqual([hero], blocks('A.1'));
  assert.deepEqual([welcome], blocks('A.2'));
  assert.deepEqual([home.topBar, footerCopy], blocks('A.10'));
  assert.deepEqual([faqCopy], blocks('A.8'));
});

test('curly apostrophes and en dashes are preserved', () => {
  const punctuation = text => text.match(/[’'–—-]/g);
  const pairs = [
    [welcome, blocks('A.2')[0]],
    [aboutStory, blocks('A.3')[0]],
    [lines(...strings(howWeWork)), blocks('A.7')[0]],
    [lines(...strings(offerings)), lines(offeringTagline, ...clarityCopy, ...selfDiscoveryCopy, ...progressCopy)],
  ];
  for (const [actual, source] of pairs) {
    assert.deepEqual(punctuation(actual), punctuation(source));
  }
});

test('forbidden demo and unapproved strings are absent', () => {
  const approvedCopy = strings(content).join('\n');
  for (const forbidden of [
    'RUHMAYA.COM',
    'Visitor assistant',
    'Your journey. Your becoming.',
    'Explore Ruhmaya',
    'Explore your inner world',
    'Personal Growth',
    'Individual Session Duration: 60 minutes',
    'Session Fee: ₹1,199 per session.',
    'Intake Requirement: Short progress update form to be completed before the session.',
    'How do I begin?',
    'Does the contact form send my message?',
    'Refund policy',
  ]) {
    assert.ok(!approvedCopy.includes(forbidden), `Unexpected copy: ${forbidden}`);
  }
});

test('RUHMAYA.LIFE replaces RUHMAYA.COM and nothing else changed', () => {
  const [, originalDomain] = section('A.3').match(/her design says "([^"]+)"/);
  assert.equal(originalDomain, 'RUHMAYA.COM');
  const [story, approvedDomain] = blocks('A.3');
  assert.equal(approvedDomain, 'RUHMAYA.LIFE');
  assert.equal(paragraphs(aboutStory, about.domain), paragraphs(story, originalDomain).replace(originalDomain, approvedDomain));
});

test('robots blocks private paths and sitemap lists only public pages', () => {
  const origin = 'https://ruhmaya.life';
  const privatePaths = ['/owner', '/staff', '/booking', '/onboarding', '/api'];
  assert.deepEqual(copyLines(read('../public/robots.txt')), [
    'User-agent: *', 'Allow: /', ...privatePaths.map(path => `Disallow: ${path}`), `Sitemap: ${origin}/sitemap.xml`,
  ]);

  // Stage 1's sitemap covers the eight brand and service pages in Agent 6's scope.
  const publicPaths = [paths.home, '/about', '/our-story', '/why-ruhmaya', '/how-we-work', paths.services, '/faq', '/contact'];
  const routeTable = plan.match(/^### 1\.1 Public routes\n([\s\S]*?)(?=^### 1\.2 )/m)[1];
  const plannedPaths = Array.from(routeTable.matchAll(/^\| [^|]+ \| `([^`]+)` \|/gm), ([, path]) => path);
  assert.ok(publicPaths.every(path => plannedPaths.includes(path)));
  const urls = Array.from(read('../public/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g), ([, url]) => url);
  assert.deepEqual(urls, publicPaths.map(path => `${origin}${path}`));
});
