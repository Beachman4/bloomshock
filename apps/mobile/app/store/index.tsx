import { routeScreen } from '../../src/links/route-screen';

export default routeScreen(() => import('../../src/shop/StoreScreen')
  .then(({ StoreScreen }) => ({ default: StoreScreen })));
