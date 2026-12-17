import type { ReactNode } from 'react';
import { DAILY_STORM } from '@bloomshock/engine';
import { art, specimenArt } from './art';
import { dailyLink, installLink } from './links';
import { emit } from './telemetry';

export function Brand() {
  return <a className="brand" href="/" aria-label="Bloomshock home">
    <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
      <path d="M16 1 31 16 16 31 1 16Z M16 6V26 M16 19C8 18 7 12 8 10c6 1 8 4 8 9Zm0 3c8-1 9-7 8-9-6 1-8 4-8 9Z" fill="none" stroke="currentColor" />
    </svg>
    <span>Bloomshock</span>
  </a>;
}

export function Header({ home = false }: { home?: boolean }) {
  return <header className="site-header wrap"><Brand />
    <nav aria-label="Main">
      {home && <a href="#specimens">Specimens</a>}
      <a href={dailyLink()}>Daily Storm <span aria-hidden="true">↗</span></a>
    </nav>
  </header>;
}

export function Footer() {
  return <footer className="site-footer wrap">
    <Brand />
    <nav aria-label="Site policies"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/get">Get the app</a></nav>
    <div><a href="mailto:moderation@bloomshock.app">moderation@bloomshock.app</a><small>Reports acted on within 24 hours</small></div>
  </footer>;
}

export function Arch({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={'arch ' + className}>
    <div className="arch-ribs" aria-hidden="true" />
    <i className="arch-mark" aria-hidden="true">✦</i>
    {children}
  </div>;
}

export function PlantPlate({ species, caption, className = '' }: { species: string; caption?: string; className?: string }) {
  return <figure className={'plant-plate ' + className}>
    <Arch>
      <div className="plate-orbit" aria-hidden="true" />
      <img className="plate-plant" src={specimenArt(species)} alt="" />
      <img className="plate-filigree" src={art('copper_filigree')} alt="" />
    </Arch>
    {caption && <figcaption>{caption}</figcaption>}
  </figure>;
}

export function Home() {
  return <><Header home />
    <main>
      <section className="hero wrap">
        <div className="hero-copy">
          <p className="kicker">Botanical strategy</p>
          <h1>Read the storm.<br />Build the chain.</h1>
          <p className="hero-line">Harvest before it shatters—or before rivals skim the prize.</p>
          <p>Arrange strange flora. Chain weather into mutations. Decide how much to risk when the next storm rolls in.</p>
          <a className="button primary" href={dailyLink()}>Play Daily Storm <span aria-hidden="true">↗</span></a>
          <small>Free {DAILY_STORM.totalSeconds}-second practice in your browser</small>
        </div>
        <PlantPlate species="stormvein_orchid" caption="Stormvein Orchid · Rare specimen" className="hero-plate" />
      </section>
      <section id="specimens" className="showcase wrap">
        <div className="section-title"><h2>Specimen showcase</h2><p>Three silhouettes from the conservatory.</p></div>
        <div className="specimen-spread">
          <PlantPlate species="blackglass_thistle" caption="Blackglass Thistle" />
          <PlantPlate species="starfruit_titan" caption="Starfruit Titan" />
          <PlantPlate species="red_maw" caption="Red Maw" />
        </div>
      </section>
    </main><Footer /></>;
}

export function PageMessage({ title, children }: { title: string; children: ReactNode }) {
  return <><Header /><main className="wrap prose"><h1>{title}</h1>{children}</main><Footer /></>;
}

export function NotFound({ title = 'Page not found' }: { title?: string }) {
  return <PageMessage title={title}><p>This link is unavailable. The Daily Storm is open for practice.</p>
    <a className="button primary" href={dailyLink()}>Play Daily Storm</a>
  </PageMessage>;
}

export function InfoPage({ page }: { page: 'privacy' | 'terms' | 'get' }) {
  if (page === 'get') return <PageMessage title="Get Bloomshock">
    <p>App store links are not live yet. You can play the Daily Storm in your browser.</p>
    <a className="button primary" href={dailyLink()}>Play Daily Storm</a>
  </PageMessage>;
  if (page === 'privacy') return <PageMessage title="Privacy">
    <p className="notice">Draft awaiting legal review</p>
    <h2>Browser identifier</h2>
    <p>When you open an SOS or replay link or complete a Daily Storm practice run, this site uses a first-party session cookie for a random browser identifier. The cookie lets the SOS service recognize a returning browser and supplies the identifier for anonymous web events.</p>
    <h2>Web events and requests</h2>
    <p>The site sends events for SOS and replay opens, reinforce attempts, completed practice runs and install-link clicks on SOS, replay and Daily Storm pages. These events include the browser identifier, event time, share code, artifact type and channel. Reinforce events include verification status, and practice events include the played day. The website has no account form. Practice runs are played locally.</p>
    <p>The SOS service uses the cookie, network checks against the defender’s recent network and per-token limits to verify web reinforcement. When available, install links open the app attribution service and can pass along the shared link’s code. Demo SOS tokens are omitted from the attribution link.</p>
    <h2>Contact</h2>
    <p>Report player content to <a href="mailto:moderation@bloomshock.app">moderation@bloomshock.app</a>. Reports are acted on within 24 hours.</p>
  </PageMessage>;
  return <PageMessage title="Terms">
    <p className="notice">Draft awaiting legal review</p>
    <h2>Practice and shared links</h2>
    <p>Daily Storm web practice runs on the previous UTC day’s seed for the date in the link. Practice is unranked. Ranked Daily Storm permits one attempt per account per UTC day in the app.</p>
    <h2>Reinforcements</h2>
    <p>The SOS service verifies web reinforcements and applies the game’s shared limits to live SOS and Standing Guard extensions. Demo reinforcements leave live raids unchanged. A Revenge Assist is cosmetic.</p>
    <h2>Player conduct</h2>
    <p>The game supports reporting, blocking and privacy controls for player-visible content. Repeat offenders may be removed. Report abusive content to <a href="mailto:moderation@bloomshock.app">moderation@bloomshock.app</a>. Reports are acted on within 24 hours.</p>
  </PageMessage>;
}

export function Invite({ token, demo, className = 'button primary' }: { token: string; demo: boolean; className?: string }) {
  return <a className={className} href={installLink('sos', demo ? undefined : token)}
    onClick={() => emit('sos', token, { event: 'install_from_share' })}>Get Bloomshock <span aria-hidden="true">↗</span></a>;
}
