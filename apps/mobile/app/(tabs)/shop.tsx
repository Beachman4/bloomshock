import { routeScreen } from '../../src/links/route-screen';

export default routeScreen(() => import('../../src/shop/SeedExchange')
  .then(({ SeedExchange }) => ({ default: SeedExchange })));
