import { routeScreen } from '../../src/links/route-screen';

export default routeScreen(() => import('../../src/hatchery/HatcheryScreen')
  .then(({ HatcheryScreen }) => ({ default: HatcheryScreen })));
