import { AccountDeletion } from './account-deletion';
import { validCode } from './api';
import { Daily } from './daily';
import { Dare } from './dare';
import { validInviteCode } from './links';
import { Replay } from './replay';
import { Sos } from './sos';
import { Home, InfoPage, InviteLanding, NotFound } from './ui';

export function App({ path = location.pathname }: { path?: string }) {
  if (path === '/') return <Home />;
  const [, family, id, code, ...extra] = path.split('/');
  if (extra.length === 0) {
    if (id === undefined && family === 'delete-account') return <AccountDeletion />;
    if (id === undefined && (family === 'privacy' || family === 'terms' || family === 'get')) return <InfoPage page={family} />;
    if (family === 'invite' && id && code === undefined && validInviteCode(id)) return <InviteLanding code={id} />;
    if (id && validCode(id) && code === undefined) {
      if (family === 's') return <Sos key={id} token={id} />;
      if (family === 'r') return <Replay key={id} code={id} />;
      if (family === 'h') return <Dare key={id} code={id} />;
    }
    if (family === 'd' && id && /^\d{1,16}$/.test(id) && (code === undefined || validCode(code))) {
      return <Daily key={path} day={Number(id)} code={code} />;
    }
  }
  return <NotFound />;
}
