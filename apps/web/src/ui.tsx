import type { ReactNode } from 'react';
import { DAILY_STORM } from '@bloomshock/engine';
import { art, specimenArt } from './art';
import { dailyLink, installLink, inviteAppLink, storeLinks, validInviteCode } from './links';
import { emit } from './telemetry';

const contactEmail = 'support@the9grounds.com';
const companyName = 'The Nine Grounds LLC';
const policyEffectiveDate = 'December 17, 2026';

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
      {home && <><a href="#specimens">Specimens</a><a href="#mutations">Mutations</a><a href="#companions">Companions</a></>}
      <a href={dailyLink()}>Daily Storm <span aria-hidden="true">↗</span></a>
    </nav>
  </header>;
}

export function Footer() {
  return <footer className="site-footer wrap">
    <Brand />
    <nav aria-label="Site policies"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/delete-account">Delete account</a><a href="/get">Get the app</a></nav>
    <div><a href={'mailto:' + contactEmail}>{contactEmail}</a><small>We act on reports within 24 hours</small></div>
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

const homeSpecimens = [
  { id: 'pearlstorm', name: 'Pearlstorm', rarity: 'Prismatic', note: 'Rarest bloom in the glasshouse' },
  { id: 'starfruit_titan', name: 'Starfruit Titan', rarity: 'Mythic', note: 'Takes 4 beds, can pass 250 kg' },
  { id: 'fulmen_coil', name: 'Fulmen Coil', rarity: 'Mythic', note: 'Splits lightning into two arcs' },
  { id: 'night_sail', name: 'Night Sail', rarity: 'Mythic', note: 'Turns the storm wind clockwise' },
  { id: 'red_maw', name: 'Red Maw', rarity: 'Epic', note: 'High base value, risky to hold' },
  { id: 'ferric_lantern', name: 'Ferric Lantern', rarity: 'Epic', note: 'Pulls charges into nearby beds' },
  { id: 'stormvein_orchid', name: 'Stormvein Orchid', rarity: 'Rare', note: 'Jumps lightning diagonally' },
  { id: 'blackglass_thistle', name: 'Blackglass Thistle', rarity: 'Rare', note: 'Blocks frost down its row' },
  { id: 'undertow_bell', name: 'Undertow Bell', rarity: 'Rare', note: 'Pays out big after heavy rain' },
  { id: 'rainspoon', name: 'Rainspoon', rarity: 'Common', note: 'Draws nearby lightning onto itself' },
  { id: 'brinewick', name: 'Brinewick', rarity: 'Common', note: 'Starter plant that likes rain' },
  { id: 'gutter_umbel', name: 'Gutter Umbel', rarity: 'Common', note: 'Shields the bed downwind' },
  { id: 'sootlace_crozier', name: 'Sootlace Crozier', rarity: 'Common', note: 'Cheap starter fern for early chains' },
] as const;

const homeMutations = [
  { id: 'conducted', name: 'Conducted', note: 'Rain + Lightning. Big payout jump, real shatter risk.' },
  { id: 'overload', name: 'Overload', note: 'Chains lightning across conductive beds next door.' },
  { id: 'short_circuit', name: 'Short Circuit', note: 'Jumps an arc onto a neighbor for a sudden value spike.' },
  { id: 'black_ice', name: 'Black Ice', note: 'Rain + Frost. Freezes a clean multiplier onto the bloom.' },
  { id: 'fracture', name: 'Fracture', note: 'Frost + Lightning. Brittle gamble with big upside.' },
  { id: 'glasswort', name: 'Glasswort', note: 'Grows a glass shell that absorbs one shatter.' },
  { id: 'eclipse', name: 'Eclipse', note: 'Rare dark sky that multiplies everything on the board.' },
] as const;

const homeCompanions = [
  { id: 'guardian_fox', name: 'Guardian Fox', family: 'Fox' },
  { id: 'briar_fox', name: 'Briar Fox', family: 'Fox' },
  { id: 'vesper_fox', name: 'Vesper Fox', family: 'Fox' },
  { id: 'luna_moth', name: 'Luna Moth', family: 'Moth' },
  { id: 'ember_moth', name: 'Ember Moth', family: 'Moth' },
  { id: 'mutator_moth', name: 'Mutator Moth', family: 'Moth' },
  { id: 'harvester_frog', name: 'Harvester Frog', family: 'Frog' },
  { id: 'lotus_frog', name: 'Lotus Frog', family: 'Frog' },
  { id: 'gloam_frog', name: 'Gloam Frog', family: 'Frog' },
  { id: 'titan_beetle', name: 'Titan Beetle', family: 'Beetle' },
  { id: 'scarab_beetle', name: 'Scarab Beetle', family: 'Beetle' },
  { id: 'rhino_beetle', name: 'Rhino Beetle', family: 'Beetle' },
] as const;

export function Home() {
  return <><Header home />
    <main>
      <section className="hero wrap">
        <div className="hero-copy">
          <p className="kicker">Grow giant flowers in bad weather</p>
          <h1>Read the storm.<br />Harvest in time.</h1>
          <p className="hero-line">Let lightning and frost mutate your flowers for bigger payouts.</p>
          <p>Cash out while they are whole, or risk one more strike before the glass breaks or a rival raids your bed.</p>
          <div className="hero-stats" aria-label="Launch content">
            <span><strong>13</strong> Plants</span>
            <span><strong>7</strong> Storm Mutations</span>
            <span><strong>12</strong> Companions</span>
          </div>
          <a className="button primary" href={dailyLink()}>Play Daily Storm <span aria-hidden="true">↗</span></a>
          <small>Try a 30-second storm or {DAILY_STORM.totalSeconds}-second full board practice in your browser · New app players start with a free Welcome Hatch Ticket</small>
        </div>
        <PlantPlate species="stormvein_orchid" caption="Stormvein Orchid · Rare" className="hero-plate" />
      </section>
      <section id="specimens" className="showcase wrap">
        <div className="section-title"><h2>Plants in the Glasshouse</h2><p>13 plants you can grow right now, from Common to Prismatic.</p></div>
        <div className="specimen-grid">
          {homeSpecimens.map(item => (
            <figure key={item.id} className={'plant-plate rarity-' + item.rarity.toLowerCase()}>
              <Arch>
                <div className="plate-orbit" aria-hidden="true" />
                <img className="plate-plant" src={specimenArt(item.id)} alt={item.name} loading="lazy" />
                <img className="plate-filigree" src={art('copper_filigree')} alt="" />
              </Arch>
              <figcaption>
                <span className="plate-head"><strong>{item.name}</strong><em className="rarity-pill">{item.rarity}</em></span>
                <small>{item.note}</small>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>
      <section id="mutations" className="showcase wrap">
        <div className="section-title"><h2>7 Weather Mutations</h2><p>Stack storms on a plant to raise its payout. Push one strike too far and it shatters.</p></div>
        <div className="mutation-grid">
          {homeMutations.map(item => (
            <article key={item.id} className="mutation-card">
              <img src={art(item.id)} alt={item.name} loading="lazy" />
              <div><h3>{item.name}</h3><p>{item.note}</p></div>
            </article>
          ))}
        </div>
      </section>
      <section id="companions" className="showcase wrap">
        <div className="section-title"><h2>12 Companions</h2><p>Hatch storm companions in the Hatchery with Personal Conservatory perks (strictly disabled in Ranked Play modes for zero-P2W parity).</p></div>
        <div className="companion-grid">
          {homeCompanions.map(item => (
            <figure key={item.id} className="companion-card">
              <div className="companion-frame">
                <img src={art(item.id)} alt={item.name} loading="lazy" />
              </div>
              <figcaption><strong>{item.name}</strong><span>{item.family}</span></figcaption>
            </figure>
          ))}
        </div>
      </section>
    </main><Footer /></>;
}

export function PageMessage({ title, children }: { title: string; children: ReactNode }) {
  return <><Header /><main className="wrap prose"><h1>{title}</h1>{children}</main><Footer /></>;
}

export function NotFound({ title = 'Page not found' }: { title?: string }) {
  return <PageMessage title={title}><p>This link is broken or expired. You can still practice the Daily Storm.</p>
    <a className="button primary" href={dailyLink()}>Play Daily Storm</a>
  </PageMessage>;
}

export function InfoPage({ page }: { page: 'privacy' | 'terms' | 'get' }) {
  if (page === 'get') {
    const code = new URLSearchParams(location.search).get('invite');
    const invite = code && validInviteCode(code) ? code : undefined;
    const { playStore, appStore, oneLink } = storeLinks(invite);
    const storeCopy = playStore && appStore
      ? 'Download Bloomshock on Google Play or the App Store.'
      : playStore
        ? 'Join Android Early Access on Google Play.'
        : appStore
          ? 'Download Bloomshock on the App Store.'
          : !oneLink
            ? 'Play the Daily Storm in your browser while Bloomshock gets ready for the app stores.'
            : null;
    return <PageMessage title="Get Bloomshock">
      {storeCopy && <p>{storeCopy}</p>}
      <div className="button-row">
        {invite && <a className="button primary" href={inviteAppLink(invite)}>Open my invite</a>}
        {playStore && <a className="button primary" href={playStore}>Get it on Google Play</a>}
        {appStore && <a className="button primary" href={appStore}>Download on the App Store</a>}
        {!playStore && !appStore && oneLink && <a className="button primary" href={oneLink}>Find my app store</a>}
        <a className="button secondary" href={dailyLink()}>Play Daily Storm</a>
      </div>
    </PageMessage>;
  }
  if (page === 'privacy') return <PageMessage title="Privacy Policy">
    <p><strong>Effective Date:</strong> {policyEffectiveDate}</p>
    <p>This Privacy Policy explains how <strong>{companyName}</strong> (“we,” “us,” or “our”) collects, uses, shares, and protects personal information when you use the <strong>Bloomshock</strong> mobile application and the Bloomshock website (including <strong>bloomshock.app</strong>).</p>
    <a className="button secondary" href="/delete-account">Delete your Bloomshock account</a>

    <h2>1. Guest accounts and game data</h2>
    <p>The app creates a persistent guest account so your garden and progress can be saved without requiring an email or password. We process your account ID, session tokens, player handle, garden state, inventory, progression, and social activity (such as guilds, raids, SOS helps, and Daily Storm rankings) to operate the game. Your handle and game activity can appear to other players in social features, rankings, or shared links according to your privacy settings. We also process player reports and blocks to moderate the community.</p>

    <h2>2. In-app purchases and subscriptions</h2>
    <p>Apple’s App Store and Google Play process all payments and handle payment card or billing details under their own privacy policies; {companyName} never receives your payment card number. RevenueCat helps us verify purchases, manage subscriptions, restore eligible purchases, and deliver virtual items. We and RevenueCat process account and product identifiers, purchase receipts or transaction references, subscription status, and country/currency metadata to fulfill purchases and prevent fraud.</p>

    <h2>3. Rewarded ads and consent</h2>
    <p>Rewarded ads are optional and served through Google AdMob. Google and its advertising partners may process device and advertising identifiers, IP address, coarse location, network information, and ad interactions to deliver, cap, measure, and protect ads against fraud. We receive server-side ad completion notifications to verify and grant your in-game reward.</p>
    <p>Where applicable (including in the EEA, UK, and certain U.S. states), Google’s User Messaging Platform (UMP) presents consent and privacy choices for ads. You can review or change those choices anytime using the app’s ad privacy options when available. On iOS, Apple’s App Tracking Transparency (ATT) controls permission for tracking across other companies’ apps and websites, which you can adjust in device settings. On Android, you can also reset or delete your Advertising ID in system settings. Your choices and region determine whether ads are personalized.</p>

    <h2>4. Analytics, cookies, install measurement, and anti-cheat</h2>
    <p>The app sends us gameplay, performance, and error telemetry. These records may include your account ID, timestamps, device/app version metadata, and game events. We use them to measure performance, fix crashes, balance gameplay, and prevent abuse. Our website sets a first-party cookie with a random identifier to recognize a returning browser and prevent duplicate actions. We record SOS and replay link opens, SOS help attempts, finished practice runs, and clicks on links to get or open the app from SOS, replay, Daily Storm, hold-dare, and invite pages. These records can include the time, link type, share or invite code, and whether an SOS tap counted. Practice runs play in your browser.</p>
    <p>We use network information, cookies, and rate limits to protect the service and check that SOS help is real. On Android, we use Google Play Install Referrer for our own install measurement. When Google Play provides a campaign label and source, the app can send them to Bloomshock to record with your game account and measure where installs came from. If you opt in, the app can also use campaign details from a link that opens the app. Turn off <strong>Share install campaign</strong> under <strong>Display and privacy</strong> in the app’s Settings to stop future sharing. Install links on demo SOS and dare pages omit the share code.</p>
    <p>On Android, we use Google Play Integrity to check that certain game requests come from a genuine app and to help prevent cheating. We may use your IP address or country information derived from it to determine whether Hatchery features are available in your country under local law.</p>

    <h2>5. Push notifications</h2>
    <p>If you opt in to push notifications, we process your device push token (delivered via Google Firebase Cloud Messaging on Android and Apple Push Notification service on iOS) and notification preferences to send game alerts such as storm, raid, or harvest updates. You can change notification preferences in the app or revoke permission at any time in your device settings.</p>

    <h2>6. Service providers and third-party disclosures</h2>
    <p>We share information only with service providers and platform partners necessary to operate Bloomshock, subject to contractual or platform privacy protections:</p>
    <ul>
      <li><strong>Google LLC:</strong> Google AdMob (rewarded ads &amp; UMP consent), Google Firebase Cloud Messaging (push notifications), Google Play Services, Google Play Install Referrer, and Google Play Integrity (<a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>).</li>
      <li><strong>RevenueCat, Inc.:</strong> in-app purchase receipt verification and subscription management (<a href="https://www.revenuecat.com/privacy" target="_blank" rel="noopener noreferrer">RevenueCat Privacy Policy</a>).</li>
      <li><strong>PostHog, Inc.:</strong> product analytics and performance diagnostics (<a href="https://posthog.com/privacy" target="_blank" rel="noopener noreferrer">PostHog Privacy Policy</a>).</li>
      <li><strong>Cloudflare, Inc. &amp; infrastructure hosting providers:</strong> DNS, TLS security, DDoS protection, server hosting, and database storage.</li>
      <li><strong>Legal &amp; safety disclosures:</strong> where required by law, subpoena, or to protect players, enforce our Terms, or prevent fraud.</li>
    </ul>

    <h2>7. Data security</h2>
    <p>We use technical and organizational safeguards (including HTTPS/TLS encryption in transit, signed tokens, access controls, and rate limiting) to protect personal information. No method of electronic transmission or storage is completely secure, and we cannot guarantee absolute security.</p>

    <h2 id="account-deletion">8. Retention and account deletion</h2>
    <p>We retain account and game data for as long as needed to operate your account. Retention for operational logs, telemetry, and support or moderation records depends on their purpose, such as diagnosing bugs, resolving disputes, or preventing repeat abuse. We may retain limited or de-identified records where necessary for purchase audits, chargebacks, tax/accounting, fraud prevention, security, or legal compliance. Apple and Google retain their own transaction records under their policies.</p>
    <p>To delete your account immediately, go to <strong>{accountDeletionSteps}</strong> in the app. You can also <a href="/delete-account">submit a deletion request on the web</a>. We use your contact email, account ID or handle, and any reason you provide to verify and process that request. Deleting your account ends your access, removes your handle, and stops notifications. Personal data is purged within 30 days of account deletion, subject to the limited retention described above. <strong>Deleting your Bloomshock account does not automatically cancel an active Apple App Store or Google Play subscription; cancel subscriptions directly through your store account settings.</strong> Copies of content that others have already shared or saved may remain available outside Bloomshock.</p>

    <h2>9. Children’s privacy</h2>
    <p>Bloomshock is not directed to children under 13 (or under the applicable age of digital consent in the EEA or UK, up to age 16). We do not knowingly collect personal information from children below these ages. If you believe a child under the applicable age has provided personal information to us, contact <a href={'mailto:' + contactEmail}>{contactEmail}</a> and we will promptly investigate and delete the account and associated data.</p>

    <h2>10. Regional privacy rights (EEA/UK, California, Texas, and other U.S. states)</h2>
    <p><strong>EEA and UK residents (GDPR / UK GDPR):</strong> {companyName} is the data controller for personal information processed in Bloomshock. We process personal data based on performance of a contract (providing the game and fulfilling purchases), legitimate interests (security, anti-cheat, moderation, and crash/performance analytics), legal obligation, and your consent (personalized ads via UMP and push notifications). Your data may be transferred to and processed in the United States, where our servers and service providers operate, using appropriate safeguards. You have rights to access, correct, erase, restrict, or port your data, withdraw consent at any time, and lodge a complaint with your local data protection supervisory authority.</p>
    <p><strong>California, Texas, and other U.S. state residents (CCPA/CPRA, Texas TDPSA, and similar laws):</strong> We do not sell your personal information for monetary compensation. Personalized advertising through Google AdMob may be considered “sharing” or “targeted advertising” under state privacy laws; you can opt out using the app’s UMP ad privacy options, your Android Advertising ID settings, or iOS ATT settings. Depending on your state, you may have the right to know/access, correct, or delete personal information, opt out of targeted advertising, and not be discriminated against for exercising your rights. If we decline a privacy request, you may appeal by emailing <a href={'mailto:' + contactEmail}>{contactEmail}</a> with the subject “Privacy Appeal.”</p>

    <h2>11. Changes to this policy and contact</h2>
    <p>We may update this Privacy Policy as the game changes. We will post the revised version here with an updated Effective Date and provide additional notice where required by law. For privacy questions, rights requests, or player safety reports, contact <strong>{companyName}</strong> at <a href={'mailto:' + contactEmail}>{contactEmail}</a>. We may request information needed to verify your identity before completing a request.</p>
  </PageMessage>;
  return <PageMessage title="Terms of Service">
    <p><strong>Effective Date:</strong> {policyEffectiveDate}</p>
    <p>These Terms of Service (“Terms”) are a legal agreement between you and <strong>{companyName}</strong> (“we,” “us,” or “our”) governing your use of the <strong>Bloomshock</strong> mobile application and website (including <strong>bloomshock.app</strong>). By accessing or using Bloomshock, you agree to these Terms.</p>

    <h2>1. Eligibility, accounts, and license</h2>
    <p>You must be at least 13 years old (or the minimum age of digital consent in your country) to use Bloomshock. If you are under the age of majority where you live, you must have a parent or legal guardian’s permission before playing or making purchases. The app creates a persistent guest account to save your progress. You are responsible for keeping access to your device and account secure. Subject to your compliance with these Terms, {companyName} grants you a limited, revocable, non-exclusive, non-transferable, non-commercial license to install and play Bloomshock for personal entertainment.</p>

    <h2>2. In-app purchases, subscriptions, and virtual items</h2>
    <p><strong>Store billing:</strong> All in-app purchases are optional and processed by Google Play or Apple’s App Store under their respective store terms. Bloomshock uses RevenueCat to verify receipts, manage entitlements, and restore eligible purchases. Refunds and billing disputes are handled through Google Play or Apple’s purchase history, without limiting any non-waivable statutory consumer rights.</p>
    <p><strong>Auto-renewing subscriptions (Greenhouse Pass):</strong> If you purchase a recurring subscription such as the Greenhouse Pass, payment is charged to your Google Play or Apple ID account at confirmation of purchase. Subscriptions automatically renew at the stated price and billing interval unless you cancel at least 24 hours before the end of the current billing period. Your store account is charged for renewal within 24 hours prior to the end of the current period. You can manage or cancel your subscription at any time in your Google Play or Apple ID account settings. <strong>Uninstalling the app or deleting your Bloomshock account does not cancel an active store subscription.</strong></p>
    <p><strong>Virtual items and randomized rewards:</strong> Virtual currencies (including Suncoins and Dewdrops), plants, companions, boosts, and cosmetic items are licensed for use exclusively inside Bloomshock, have no cash or real-world monetary value, and cannot be redeemed for money, transferred, or sold outside the app. Some features (such as Hatchery draws) grant randomized virtual items; drop rates and odds are disclosed inside the app before you open or purchase them.</p>

    <h2>3. Rewarded ads, analytics, and notifications</h2>
    <p>Watching a Google AdMob rewarded ad is optional. Ad availability varies by region and inventory, and rewards are granted once we verify completion. Google’s UMP consent choices and Apple’s ATT permission, where applicable, are described in our <a href="/privacy">Privacy Policy</a> alongside how we use analytics, push notifications, and account data. You can manage push notifications in the app or in your device settings.</p>

    <h2>4. Practice, shared links, and SOS help</h2>
    <p>Daily Storm practice on the web uses archived storms or a demo storm. While a friend’s storm is active, you can challenge the Par Ghost on yesterday’s storm. Practice doesn’t count toward rankings. In the app, each account gets one ranked Daily Storm a day. We check that SOS help from the web is real. SOS taps and Standing Guard share the same limits. Demo help never changes a real raid. A Revenge Assist is cosmetic.</p>

    <h2>5. Player conduct and user-generated content</h2>
    <p>You agree not to harass, threaten, or abuse other players; submit unlawful, hateful, obscene, or infringing handles or names; impersonate others; use bots, automation, modified clients, or exploits; or interfere with gameplay, purchases, ads, or rewards. We may remove content, restrict features, or suspend or terminate accounts that violate these Terms. If you choose a player handle, specimen discovery name, or share a replay, you grant {companyName} a non-exclusive, worldwide, royalty-free license to display and transmit that content as needed to operate and promote those in-game and shared features. Report abusive content to <a href={'mailto:' + contactEmail}>{contactEmail}</a>. We act on reports within 24 hours.</p>

    <h2>6. Intellectual property</h2>
    <p>Bloomshock (including all software, code, artwork, plant and companion designs, audio, animations, text, graphics, and trademarks) is owned by {companyName} or its licensors and protected by copyright, trademark, and other intellectual property laws. Except for the limited license in Section 1, no rights are granted to you. You may not copy, modify, reverse engineer, decompile, or redistribute any part of Bloomshock except where expressly permitted by applicable law.</p>

    <h2>7. Account deletion and termination</h2>
    <p>You can delete your account anytime in <strong>{accountDeletionSteps}</strong> or <a href="/delete-account">request deletion on the web</a>. Deletion permanently ends access to your garden, progress, and virtual items. The <a href="/privacy#account-deletion">Privacy Policy</a> describes which limited records may be retained. We may suspend or discontinue Bloomshock (or any feature) or terminate accounts that violate these Terms.</p>

    <h2>8. Disclaimer of warranties</h2>
    <p>To the fullest extent permitted by applicable law, Bloomshock is provided “AS IS” and “AS AVAILABLE,” without warranties of any kind, whether express, implied, or statutory, including implied warranties of merchantability, fitness for a particular purpose, title, and non-infringement. We do not warrant that the service will be uninterrupted, error-free, or free of harmful components.</p>

    <h2>9. Limitation of liability</h2>
    <p>To the fullest extent permitted by applicable law, {companyName} and its officers, members, employees, and contractors will not be liable for any indirect, incidental, special, consequential, or punitive damages, or any loss of data, virtual items, profits, or revenue arising out of or related to your use of Bloomshock. To the fullest extent permitted by law, our total aggregate liability for all claims relating to Bloomshock will not exceed the greater of (a) the total amount you paid to {companyName} for Bloomshock in-app purchases during the 12 months immediately preceding the claim, or (b) fifty U.S. dollars ($50 USD). Nothing in these Terms limits liability where prohibited by applicable consumer law (such as liability for fraud, gross negligence, or willful misconduct).</p>

    <h2>10. Indemnification</h2>
    <p>To the extent permitted by law, you agree to defend, indemnify, and hold harmless {companyName} from any third-party claims, damages, liabilities, and reasonable legal fees arising out of your misuse of Bloomshock or your violation of these Terms or applicable law.</p>

    <h2>11. Governing law and disputes</h2>
    <p>These Terms are governed by the laws of the <strong>State of Texas, USA</strong>, without regard to conflict-of-law rules. Any dispute arising out of or relating to these Terms or Bloomshock will be brought exclusively in the state or federal courts located in Texas, and you consent to personal jurisdiction there, except that if you live in a jurisdiction whose mandatory consumer laws entitle you to bring claims in your local courts or apply local consumer protections, those mandatory rights continue to apply.</p>

    <h2>12. App Store and Google Play notice</h2>
    <p>These Terms are solely between you and {companyName}, not Apple Inc. or Google LLC. Neither Apple nor Google is responsible for Bloomshock, its content, maintenance, support, or any claims relating to your use of the app. If you download Bloomshock from Apple’s App Store, Apple and its subsidiaries are third-party beneficiaries of these Terms and may enforce them against you with respect to your iOS use.</p>

    <h2>13. Changes, severability, and contact</h2>
    <p>We may update features, game balance, events, and these Terms as the game changes. We will post revised Terms here with a new Effective Date and notify you of material changes where required by law. If any provision of these Terms is held unenforceable, the remaining provisions remain in full effect. These Terms and our <a href="/privacy">Privacy Policy</a> form the entire agreement between you and {companyName} regarding Bloomshock. For questions, email <a href={'mailto:' + contactEmail}>{contactEmail}</a>.</p>
  </PageMessage>;
}

export const accountDeletionSteps = 'Gardener Profile (top-left) → Settings → Account and legal → Delete account';

export function InviteLanding({ code }: { code: string }) {
  return <PageMessage title="You’re invited to Bloomshock">
    <p>Your friend wants you in their Conservatory Row. Open the app to claim your free <strong>Welcome Hatch Ticket</strong> and automatic Starter Row seat.</p>
    <p>Invite code <strong className="invite-code">{code}</strong></p>
    <div className="button-row">
      <a className="button primary" href={installLink('invite', code)}
        onClick={() => emit('invite', code, { event: 'install_from_share' })}>Open Bloomshock</a>
      <a className="button secondary" href={dailyLink()}>Play Daily Storm</a>
    </div>
  </PageMessage>;
}

export function Invite({ token, demo, className = 'button primary' }: { token: string; demo: boolean; className?: string }) {
  return <a className={className} href={installLink('sos', demo ? undefined : token)}
    onClick={() => emit('sos', token, { event: 'install_from_share' })}>Get Bloomshock <span aria-hidden="true">↗</span></a>;
}
