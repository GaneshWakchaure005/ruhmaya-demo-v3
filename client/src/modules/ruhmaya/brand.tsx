import { sessionFlow } from '../../../../server/src/booking/session-flow.js';
import type { ReactNode } from 'react';
import { Link } from './navigation.js';
import { EnquiryForm } from './public-pages.js';
import { NeuralWaves } from './NeuralWaves.js';
import { about, contact, faq, home, howWeWork, ourStory, philosophy, whyRuhmaya } from './content/index.js';
import { paths } from './routes.js';
import './brand.css';

// Shared blocks for the brand pages (plan §2). Every visible string comes from ./content, word for word.

// Decided with the client (plan §3.7, §6.9); not part of Appendix A, so it is not in content/contact.ts.
const workingHours = 'Monday to Friday, 12 pm to 5 pm';

type Tone = 'light' | 'dark';

/** Reference section pattern: white text sections, or black sections with the moving waves behind. */
export function Section({ id, tone = 'light', labelledBy, label, className, children }: {
  id?: string; tone?: Tone; labelledBy?: string; label?: string; className?: string; children: ReactNode;
}) {
  return <section id={id} className={'rm-section rm-section--' + tone + (className ? ' ' + className : '')}
    aria-labelledby={labelledBy} aria-label={label}>
    {tone === 'dark' && <NeuralWaves variant="band"/>}
    <div className="rm-wrap" data-reveal>{children}</div>
  </section>;
}

/** Black page hero with white waves and a centred heading, as the reference hero. */
function PageHero({ id, eyebrow, title, children }: { id: string; eyebrow?: string; title: ReactNode; children?: ReactNode }) {
  return <section className="rm-page-hero" aria-labelledby={id}>
    <NeuralWaves variant="hero"/>
    <div className="rm-wrap rm-narrow rm-center" data-reveal>
      <Heading id={id} level={1} eyebrow={eyebrow} title={title}>{children}</Heading>
    </div>
  </section>;
}

export function Heading({ id, eyebrow, title, level = 2, children }: {
  id: string; eyebrow?: string; title: ReactNode; level?: 1 | 2; children?: ReactNode;
}) {
  const Tag = level === 1 ? 'h1' : 'h2';
  return <header className="rm-heading">
    {eyebrow && <p className="rm-eyebrow">{eyebrow}</p>}
    <Tag id={id} className="rm-display" tabIndex={-1}>{title}</Tag>
    <span className="rm-rule" aria-hidden="true"/>
    {children}
  </header>;
}

export function Prose({ paragraphs }: { paragraphs: readonly string[] }) {
  return <div className="rm-prose">{paragraphs.map(text => <p key={text}>{text}</p>)}</div>;
}

export function CardGrid({ items, numbered = false }: {
  items: readonly { readonly title: string; readonly description: string; readonly number?: string }[]; numbered?: boolean;
}) {
  const List = numbered ? 'ol' : 'ul';
  return <List className={'rm-cards' + (numbered ? ' rm-cards--steps' : '')} role="list">
    {items.map(item => <li key={item.title} className="rm-card">
      <div className="rm-tile-art" aria-hidden="true">{item.number && <span className="rm-card-number">{item.number}</span>}</div>
      <div className="rm-card-body">
        <h3>{item.title}</h3>
        <p>{item.description}</p>
      </div>
    </li>)}
  </List>;
}

export function FaqList({ items }: { items: readonly { readonly question: string; readonly answer: string }[] }) {
  return <div className="rm-faq-list">
    {items.map(({ question, answer }) => <details key={question}>
      <summary><span>{question}</span><span className="rm-faq-icon" aria-hidden="true"/></summary>
      <p>{answer}</p>
    </details>)}
  </div>;
}

/** Closing call to action on every brand page: the client's own button text, to the session offerings. */
export function CtaBand({ href = paths.services, onClick }: { href?: string; onClick?: () => void }) {
  const label = home.hero.buttons.startJourney;
  return <section className="rm-cta" aria-label={label}>
    <NeuralWaves variant="band"/>
    <div className="rm-wrap" data-reveal>
      {href.startsWith('#')
        ? <a className="rm-btn" href={href} onClick={onClick}>{label}</a>
        : <Link className="rm-btn" href={href}>{label}</Link>}
    </div>
  </section>;
}

function Lotus() {
  return <svg className="rm-lotus" viewBox="0 0 64 40" width="64" height="40" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M32 4c6 7 6 21 0 32-6-11-6-25 0-32Z"/>
    <path d="M32 36c-3-10-10-17-19-19 0 10 8 18 19 19Z"/>
    <path d="M32 36c3-10 10-17 19-19 0 10-8 18-19 19Z"/>
    <path d="M32 36C24 32 12 30 4 32c6 4 18 6 28 4Z"/>
    <path d="M32 36c8-4 20-6 28-4-6 4-18 6-28 4Z"/>
  </svg>;
}

/** Puts one exact substring of client text in a tag (bold/italic as in the client's designs) without altering the text. */
function mark(text: string, part: string, wrap: (part: string) => ReactNode) {
  const at = text.indexOf(part);
  if (at < 0) return text;
  return <>{text.slice(0, at)}{wrap(part)}{text.slice(at + part.length)}</>;
}

const lines = (text: string) => text.split('\n').map((line, index) => <span key={index} className="rm-line">{line}</span>);

export function AboutPage() {
  const [first, ...rest] = about.paragraphs;
  const [greeting, ...firstRest] = first.split('\n');
  const last = rest.pop()!;
  return <div className="rm-brand-page">
    <PageHero id="about-title" eyebrow={about.eyebrow} title={about.title}/>
    <Section label={about.title}>
      <div className="rm-about">
        {/* Portrait slot: the original high-resolution photo of Snnehaa Johri goes here once supplied (plan §3.2). */}
        <div className="rm-prose rm-prose--story">
          <p className="rm-lead"><span className="rm-line">{mark(greeting, 'Snnehaa Johri', part => <strong>{part}</strong>)}</span>
            {lines(firstRest.join('\n'))}</p>
          {rest.map(text => <p key={text}>{text}</p>)}
          <p>{mark(last, 'Ruhmaya', part => <strong>{part}</strong>)}</p>
        </div>
        <div className="rm-about-close">
          <Lotus/>
          <p className="rm-spaced">{lines(about.closing)}</p>
          <a className="rm-spaced rm-domain" href="https://ruhmaya.life">{about.domain}</a>
        </div>
      </div>
    </Section>
    <CtaBand/>
  </div>;
}

export function OurStoryPage() {
  const { meaning, values } = philosophy;
  return <div className="rm-brand-page">
    <PageHero id="story-title" eyebrow={ourStory.title} title={ourStory.subtitle}/>
    <Section label={ourStory.title}>
      <div className="rm-narrow rm-center">
        <Prose paragraphs={ourStory.paragraphs}/>
        <p className="rm-signoff">{lines(ourStory.signOff)}</p>
      </div>
    </Section>
    <Section id="philosophy" tone="dark" labelledBy="philosophy-title">
      <div className="rm-narrow rm-center">
        <Heading id="philosophy-title" eyebrow={home.philosophyBanner.button} title={philosophy.title}>
          <p className="rm-intro">{philosophy.intro}</p>
        </Heading>
      </div>
    </Section>
    <Section labelledBy="meaning-title">
      <div className="rm-narrow rm-center">
        <Heading id="meaning-title" eyebrow={meaning.eyebrow} title={meaning.title}/>
        <Prose paragraphs={meaning.paragraphs}/>
      </div>
    </Section>
    <Section labelledBy="values-title">
      <Heading id="values-title" eyebrow={values.eyebrow} title={values.title}/>
      <CardGrid items={values.items}/>
    </Section>
    <CtaBand/>
  </div>;
}

export function WhyRuhmayaPage() {
  const { intro, approach, reminder } = whyRuhmaya;
  return <div className="rm-brand-page">
    <PageHero id="why-title" eyebrow={intro.title} title={intro.subtitle}/>
    <Section label={intro.title}>
      <div className="rm-narrow rm-center">
        <Prose paragraphs={intro.paragraphs}/>
        <Link className="rm-btn" href="/our-story">{intro.link}</Link>
      </div>
    </Section>
    <Section labelledBy="approach-title">
      <Heading id="approach-title" eyebrow={approach.eyebrow} title={lines(approach.title)}>
        <p className="rm-intro">{approach.description}</p>
      </Heading>
      <CardGrid items={approach.steps} numbered/>
    </Section>
    <Section tone="dark" labelledBy="reminder-title">
      <div className="rm-narrow rm-center">
        <Heading id="reminder-title" eyebrow={reminder.eyebrow} title={reminder.title}>
          <p className="rm-intro">{reminder.description}</p>
        </Heading>
        <Link className="rm-btn" href="/contact">{reminder.link}</Link>
      </div>
    </Section>
    <CtaBand/>
  </div>;
}

const [flowTitle, ...flowBlocks] = sessionFlow.split('\n\n');

export function HowWeWorkPage() {
  const { journey, audience, note } = howWeWork;
  return <div className="rm-home rm-work">
    <PageHero id="how-title" eyebrow={howWeWork.eyebrow} title={mark(howWeWork.title, 'everyday action.', part => <em>{part}</em>)}>
      <p className="rm-intro">{howWeWork.intro}</p>
    </PageHero>
    <Section tone="dark" labelledBy="journey-title">
      <Heading id="journey-title" eyebrow={journey.eyebrow} title={journey.title}/>
      <CardGrid items={journey.steps} numbered/>
    </Section>
    <details className="rm-flow">
      <summary>{flowTitle}</summary>
      {flowBlocks.map(block => {
        const [heading, ...lines] = block.split('\n');
        return <div key={heading}>
          <h3>{heading}</h3>
          {lines.map(line => <p key={line}>{line}</p>)}
        </div>;
      })}
    </details>
    <Section tone="dark" labelledBy="audience-title">
      <div className="rm-narrow rm-center">
        <Heading id="audience-title" eyebrow={audience.eyebrow} title={audience.title}>
          <p className="rm-intro">{audience.description}</p>
        </Heading>
      </div>
    </Section>
    <Section tone="dark" labelledBy="note-title">
      <div className="rm-narrow rm-center">
        <Heading id="note-title" eyebrow={note.eyebrow} title={note.title}>
          <p className="rm-intro">{note.description}</p>
        </Heading>
      </div>
    </Section>
    <CtaBand/>
  </div>;
}

const faqSchema = JSON.stringify({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: faq.items.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } }))
});

export function FaqPage() {
  return <div className="rm-brand-page">
    <PageHero id="faq-title" title={faq.title}>
      <p className="rm-intro">{faq.intro}</p>
    </PageHero>
    <Section label={faq.title}>
      <div className="rm-narrow">
        <FaqList items={faq.items}/>
      </div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqSchema }}/>
    </Section>
    <CtaBand/>
  </div>;
}

export function ContactPage() {
  const { details, reachOut } = contact;
  return <div className="rm-brand-page">
    <PageHero id="contact-title" eyebrow={contact.title} title={contact.subtitle}>
      <p className="rm-intro">{contact.intro}</p>
    </PageHero>
    <Section id="enquiry" labelledBy="reach-title">
      <div className="rm-split">
        <div>
          <Heading id="reach-title" eyebrow={reachOut.eyebrow} title={reachOut.title}/>
          <Prose paragraphs={[reachOut.description]}/>
          <ul className="rm-contact-list" role="list">
            <li><a href={'https://wa.me/91' + details.whatsapp} target="_blank" rel="noopener">WhatsApp: {details.whatsapp}</a></li>
            <li><a href={'https://instagram.com/' + details.instagram.toLowerCase()} target="_blank" rel="noopener">Instagram: {details.instagram}</a></li>
            <li><a href={'mailto:' + details.email}>{details.email}</a></li>
            <li>{workingHours}</li>
          </ul>
        </div>
        <div className="rm-form-card"><EnquiryForm/></div>
      </div>
    </Section>
  </div>;
}
