import type { ReactNode } from 'react';
import { DAILY_STORM } from '@bloomshock/engine';
import { art, specimenArt } from './art';
import { dailyLink, installLink, inviteAppLink, storeLinks, validInviteCode } from './links';
import { emit } from './telemetry';

const contactEmail = 'moderation@bloomshock.the9grounds.com';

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

export function Home() {
  return <><Header home />
    <main>
      <section className="hero wrap">
        <div className="hero-copy">
          <p className="kicker">A garden game with teeth</p>
          <h1>Read the storm.<br />Build the chain.</h1>
          <p className="hero-line">Harvest before it shatters or a rival takes a cut.</p>
          <p>Plant strange flowers and let the weather mutate them. Harvest now, or risk one more storm?</p>
          <a className="button primary" href={dailyLink()}>Play Daily Storm <span aria-hidden="true">↗</span></a>
          <small>30-second Ghost Dare or full {DAILY_STORM.totalSeconds}-second practice in your browser</small>
        </div>
        <PlantPlate species="stormvein_orchid" caption="Stormvein Orchid · Rare specimen" className="hero-plate" />
      </section>
      <section id="specimens" className="showcase wrap">
        <div className="section-title"><h2>Meet the plants</h2><p>Three favorites from the glasshouse.</p></div>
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
  return <PageMessage title={title}><p>This link is broken or expired. You can still practice the Daily Storm.</p>
    <a className="button primary" href={dailyLink()}>Play Daily Storm</a>
  </PageMessage>;
}

export function InfoPage({ page }: { page: 'privacy' | 'terms' | 'get' }) {
  if (page === 'get') {
    const code = new URLSearchParams(location.search).get('invite');
    const invite = code && validInviteCode(code) ? code : undefined;
    const { playStore, appStore, oneLink } = storeLinks(invite);
    return <PageMessage title="Get Bloomshock">
      {playStore ? <p>Join Android Early Access on Google Play.</p>
        : !appStore && !oneLink && <p>Play the Daily Storm in your browser while Android Early Access gets ready.</p>}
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
    <p>This policy explains how Bloomshock handles personal information in the mobile app and on this website.</p>
    <a className="button secondary" href="/delete-account">Delete your Bloomshock account</a>
    <h2>Guest accounts and game data</h2>
    <p>The app creates a persistent guest account so your garden and progress can be saved. We process your account ID, session information, player handle, game progress, inventory, and social activity to operate the game. Your handle and game activity can appear to other players in social features, rankings, or shared links according to your privacy settings. We also process reports and blocks to moderate the community.</p>
    <h2>In-app purchases</h2>
    <p>Apple’s App Store and Google Play process purchases and handle payment details under their own privacy policies. RevenueCat helps us verify purchases, restore eligible purchases, and deliver items. We and RevenueCat process account and product identifiers, purchase receipts or transaction references, and purchase status for those purposes and for fraud prevention.</p>
    <h2>Rewarded ads and consent</h2>
    <p>Rewarded ads are optional and served through Google AdMob. Google and its ad partners may process device and advertising identifiers, network information, and ad interactions to deliver, measure, and protect ads against fraud. We receive ad completion information to verify and issue rewards.</p>
    <p>Where applicable, Google’s User Messaging Platform (UMP) presents consent choices for ads. Use the app’s ad privacy options when they are available to review or change those choices. On iOS, App Tracking Transparency (ATT) controls permission for tracking across other companies’ apps and websites. You can change that permission in your device settings. Your choices and region determine which ads are available and whether they can be personalized.</p>
    <h2>Analytics, cookies, and install tracking</h2>
    <p>The app sends us records of gameplay and errors. These may include your account ID, the time, and what was going on in the game. We use them to measure performance, fix problems, and improve the game. Our website sets its own cookie with a random ID to recognize a returning browser. We record SOS and replay link opens, SOS help attempts, finished practice runs, and clicks on links to get or open the app from SOS, replay, Daily Storm, hold-dare, and invite pages. These records can include the time, link type, share or invite code, and whether an SOS tap counted. Practice runs play in your browser.</p>
    <p>We use network information, cookies, and limits on repeat requests to protect the game and check that SOS help is real. On Android, we use Google Play Install Referrer for our own install measurement. When Google Play provides a campaign label and source, the app can send them to Bloomshock to record with your game account and measure where installs came from. If you opt in, the app can also use campaign details from a link that opens the app. Turn off <strong>Share install campaign</strong> under <strong>Display and privacy</strong> in the app’s Settings to stop future sharing. Install links on demo SOS and dare pages omit the share code.</p>
    <p>On Android, we use Google Play Integrity to check that certain game requests come from a genuine app and to help prevent cheating. We may use your IP address or country information derived from it to determine whether Hatchery features are available in your country.</p>
    <h2>Push notifications</h2>
    <p>If you enable push notifications, we use your device’s notification ID (its push token) and your account preferences to send game updates through notification delivery services. You can change notification preferences in the app or revoke permission in your device settings.</p>
    <h2 id="account-deletion">Retention and account deletion</h2>
    <p>We keep account and game data while we need it to operate your account. Retention for logs, telemetry, and support records depends on their purpose, such as resolving an issue or preventing abuse. We keep limited records where needed for purchases, disputes, fraud prevention, security, or legal obligations. Store providers retain their purchase records under their own policies.</p>
    <p>To delete immediately, go to <strong>{accountDeletionSteps}</strong> in the app. You can also <a href="/delete-account">submit a deletion request on the web</a>. We use your contact email, account ID or handle, and any reason you provide to verify and process that request. Deleting your account ends your access, removes your handle, and stops notifications. Personal data is purged within 30 days of account deletion, subject to the limited retention described above. Copies of content that others have already shared or saved may remain available outside Bloomshock.</p>
    <h2>Children’s privacy</h2>
    <p>Bloomshock is not directed to children under 13.</p>
    <h2>Your privacy choices and contact</h2>
    <p>You can manage player visibility, ad consent, and notifications using the controls above. Depending on where you live, you may also have rights to access, correct, delete, or restrict use of your personal information. Contact <a href={'mailto:' + contactEmail}>{contactEmail}</a> about privacy or player reports. We may ask for details needed to verify your request.</p>
  </PageMessage>;
  return <PageMessage title="Terms of Service">
    <p>These terms govern use of the Bloomshock mobile app and website. By using Bloomshock, you agree to these terms. If you need a parent or guardian’s permission under applicable law, obtain it before playing or making purchases.</p>
    <h2>Accounts and access</h2>
    <p>The app uses a persistent guest account to save your progress. Keep access to your device and account secure. Bloomshock grants you a personal, noncommercial license to use the app and website subject to these terms.</p>
    <h2>In-app purchases and virtual items</h2>
    <p>Purchases are optional. The App Store or Google Play shows the price and processes payments under its store terms. Bloomshock uses RevenueCat to verify purchases and restore eligible items. Use your store’s purchase history to manage payments and request refunds. Applicable consumer rights still apply. Virtual items, currencies, and rewards are for use in Bloomshock and have no cash redemption value.</p>
    <h2>Rewarded ads and notifications</h2>
    <p>Watching a Google AdMob rewarded ad is optional. Availability varies, and you get the reward once we confirm you finished the ad. Google’s UMP consent choices and Apple’s ATT permission, where applicable, are described in the <a href="/privacy">Privacy Policy</a> alongside how we use analytics, notifications, and account data. You can control push notifications through the app or your device settings.</p>
    <h2>Practice and shared links</h2>
    <p>Daily Storm practice on the web uses archived storms or a demo storm. While a friend’s storm is active, you can challenge the Par Ghost on yesterday’s storm. Practice doesn’t count toward rankings. In the app, each account gets one ranked Daily Storm a day.</p>
    <h2>SOS help</h2>
    <p>We check that SOS help from the web is real. SOS taps and Standing Guard share the same limits. Demo help never changes a real raid. A Revenge Assist is cosmetic.</p>
    <h2>Player conduct</h2>
    <p>Do not harass others, post unlawful or abusive content, impersonate other players, cheat, or exploit the game or its purchase, ad, or reward systems. We can remove content or restrict accounts that violate these terms. The game supports reporting, blocking, and privacy controls for player-visible content. Report abusive content to <a href={'mailto:' + contactEmail}>{contactEmail}</a>. We act on reports within 24 hours.</p>
    <h2>Account deletion</h2>
    <p>You can delete your account in <strong>{accountDeletionSteps}</strong> or <a href="/delete-account">request deletion on the web</a>. Deletion ends access to your garden, progress, and virtual items. The <a href="/privacy#account-deletion">Privacy Policy</a> describes which records may be retained. Store refunds and payment arrangements are handled separately by the store.</p>
    <h2>Service changes</h2>
    <p>We may update features, events, and these terms as the game changes. We will post revised terms here and notify you of material changes where required. Your applicable consumer protections continue to apply.</p>
  </PageMessage>;
}

export const accountDeletionSteps = 'Settings (gear icon) → Account and legal → Delete account';

export function InviteLanding({ code }: { code: string }) {
  return <PageMessage title="You’re invited to Bloomshock">
    <p>Your friend wants you in their garden. Join them in the app.</p>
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
