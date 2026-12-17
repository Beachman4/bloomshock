import { routeScreen } from '../../src/links/route-screen';

export default routeScreen(() => import('../../src/conservatory/ConservatoryScreen')
  .then(({ ConservatoryScreen }) => ({ default: ConservatoryScreen })));
