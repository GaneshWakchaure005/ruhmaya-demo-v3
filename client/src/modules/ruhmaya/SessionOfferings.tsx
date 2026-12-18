import type { ReactNode } from 'react';
import { Link } from './navigation.js';
import { paths } from './routes.js';
import { offerings } from './content/index.js';
import logo from './assets/ruhmaya-logo-light.png';
import './home.css';

const { clarity, selfDiscovery, progress } = offerings;

type Row = { readonly label: string; readonly price: string; readonly offerId: string };

function Offer({ prefix, name, children }: { prefix: string; name: string; children: ReactNode }) {
  return <article className="rm-tile">
    <div className="rm-tile-art" aria-hidden="true"/>
    <div className="rm-tile-body">
      <h3><span>{prefix}</span><em>{name}</em></h3>
      {children}
    </div>
  </article>;
}

function PriceRows({ rows }: { rows: readonly Row[] }) {
  return <ul className="rm-offer-rows" role="list">
    {rows.map(row => <li key={row.offerId}>
      <Link href={paths.book(row.offerId)} aria-label={`${row.label}, ${row.price}`}>
        <span>{row.label}</span><strong>{row.price}</strong>
      </Link>
    </li>)}
  </ul>;
}

export function SessionOfferings() {
  return <section className="rm-section rm-home-section rm-sessions" id="sessions" aria-labelledby="sessions-title">
    <div className="rm-wrap" data-reveal>
      <img loading="lazy" className="rm-sessions-logo" src={logo} width={640} height={211} alt="RUHMAYA – Come Back to Yourself."/>
      <h2 id="sessions-title" className="rm-visually-hidden" tabIndex={-1}>Sessions</h2>
      <div className="rm-tiles">
        <Offer prefix={clarity.headingPrefix} name={clarity.name}>
          <ul className="rm-offer-points">
            {clarity.bullets.map(text => <li key={text}>{text}</li>)}
          </ul>
          <PriceRows rows={clarity.priceRows}/>
        </Offer>
        <Offer prefix={selfDiscovery.headingPrefix} name={selfDiscovery.name}>
          <ul className="rm-offer-points">
            <li>{selfDiscovery.duration}</li>
            <li>{selfDiscovery.formatChoice.text.split(/(Online|In-Person)/).map((part, index) => {
              const offer = selfDiscovery.formatChoice.offers[part as keyof typeof selfDiscovery.formatChoice.offers];
              return offer ? <Link key={index} href={paths.book(offer.offerId)}>{part}</Link> : part;
            })}</li>
            <li>{selfDiscovery.amount}</li>
            <li>{selfDiscovery.programName}</li>
          </ul>
        </Offer>
        <Offer prefix={progress.headingPrefix} name={progress.name}>
          <ul className="rm-offer-points">
            {progress.bullets.map(text => <li key={text}>{text}</li>)}
          </ul>
          <PriceRows rows={progress.priceRows}/>
        </Offer>
      </div>
    </div>
  </section>;
}
