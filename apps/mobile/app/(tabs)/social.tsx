import { routeScreen } from '../../src/links/route-screen';

export default routeScreen(() => import('../../src/social/SocialScreen')
  .then(({ SocialScreen }) => ({ default: SocialScreen })));
