import { SessionOfferings } from './SessionOfferings.js';
import { Link } from './navigation.js';
import { CardGrid, CtaBand, FaqList } from './brand.js';
import { NeuralWaves } from './NeuralWaves.js';
import { MeditatingFigure } from './MeditatingFigure.js';
import { about, faq, home, howWeWork, whyRuhmaya } from './content/index.js';
import './home.css';

// All visitor-facing copy lives once in ./content (verbatim client text, checked by client/test/content.test.mjs).
const { hero, welcome, philosophyBanner } = home;
const journey = howWeWork.journey;
const [greeting = '', founderLine] = about.paragraphs[0].split('\n');
const [, greetingStart, founder, greetingEnd] = /^(.*I’m )(.+?)(\.)$/.exec(greeting) ?? ['', greeting, '', ''];
function toSessions() {
  const heading = document.getElementById('sessions-title');
  heading?.focus({ preventScroll: true });
}

export function HomePage() {
  return <div className="rm-home">
    <section className="rm-hero" aria-labelledby="home-title">
      <NeuralWaves variant="hero" className="rm-hero-waves"/>
      <div className="rm-hero-copy">
        <h1 id="home-title">{hero.title.replace(/Yourself\.$/, '')}<em>Yourself.</em></h1>
        <MeditatingFigure/>
        {hero.paragraphs.map(text => <p key={text}>{text}</p>)}
      </div>
    </section>
    {/* Reference "session strip": the client's two hero buttons as gold links. */}
    <div className="rm-strip">
      <Link href="/how-we-work">{hero.buttons.howWeWork}</Link>
      <a href="#sessions" onClick={toSessions}>{hero.buttons.startJourney}</a>
    </div>

    <SessionOfferings/>

    <section className="rm-section rm-home-section rm-welcome" aria-labelledby="welcome-title">
      <div className="rm-wrap" data-reveal>
        <h2 id="welcome-title" className="rm-display">{welcome.title}</h2>
        <div className="rm-intro-copy">
          {welcome.paragraphs.map((text, index) =>
            <p key={text} className={index === welcome.paragraphs.length - 1 ? 'rm-welcome-goal' : undefined}>{text}</p>)}
        </div>
      </div>
    </section>

    <section className="rm-band" aria-label={philosophyBanner.button}>
      {/* Photo slot: the client's realistic (non-AI) photo of an Indian woman goes here once supplied (plan §3.1). */}
      <NeuralWaves variant="band"/>
      <Link className="rm-btn" href="/our-story#philosophy">{philosophyBanner.button}</Link>
    </section>

    <section className="rm-section rm-home-section" aria-labelledby="founder-title">
      <div className="rm-wrap rm-founder" data-reveal>
        <p className="rm-eyebrow">About Me</p>
        <h2 id="founder-title" className="rm-display">{about.title}</h2>
        <span className="rm-rule" aria-hidden="true"/>
        <p className="rm-founder-quote">{greetingStart}<strong>{founder}</strong>{greetingEnd}<br/>{founderLine}</p>
        <Link className="rm-btn" href="/about">About Me</Link>
      </div>
    </section>

    <section className="rm-section rm-home-section rm-panel-section" aria-labelledby="why-title">
      <div className="rm-wrap">
        <div className="rm-dark-panel" data-reveal>
          <NeuralWaves variant="band"/>
          <div>
            <p className="rm-eyebrow">{whyRuhmaya.intro.title}</p>
            <h2 id="why-title" className="rm-display">{whyRuhmaya.intro.subtitle}</h2>
          </div>
          <div className="rm-prose">
            {whyRuhmaya.intro.paragraphs.map(text => <p key={text}>{text}</p>)}
            <Link className="rm-btn" href="/our-story">{whyRuhmaya.intro.link}</Link>
          </div>
        </div>
      </div>
    </section>

    <section className="rm-section rm-home-section" aria-labelledby="how-we-work">
      <div className="rm-wrap" data-reveal>
        <header className="rm-heading">
          <p className="rm-eyebrow">{journey.eyebrow}</p>
          <h2 id="how-we-work" className="rm-display" tabIndex={-1}>{journey.title}</h2>
          <span className="rm-rule" aria-hidden="true"/>
        </header>
        <CardGrid items={journey.steps} numbered/>
        <div className="rm-center"><Link className="rm-btn" href="/how-we-work">How we work</Link></div>
      </div>
    </section>

    <section className="rm-section rm-home-section" aria-labelledby="faq-title">
      <div className="rm-wrap rm-narrow" data-reveal>
        <header className="rm-heading">
          <h2 id="faq-title" className="rm-display">{faq.title}</h2>
          <span className="rm-rule" aria-hidden="true"/>
          <p className="rm-intro">{faq.intro}</p>
        </header>
        {/* Teaser: the first 3 FAQ items (plan §3.1). */}
        <FaqList items={faq.items.slice(0, 3)}/>
        <div className="rm-center"><Link className="rm-btn" href="/faq">FAQs</Link></div>
      </div>
    </section>

    <CtaBand href="#sessions" onClick={toSessions}/>
  </div>;
}
