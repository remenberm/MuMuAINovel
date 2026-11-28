import { appRoot } from '@prisma/composer';
import { rawPostgres, variable } from '@prisma/composer-prisma-cloud';
import appService from './service.mjs';

export default appRoot('funny-maroon-seagull', ({ provision }) => {
  const sessionSecret = provision(variable.secret({ name: 'SESSION_SECRET' })); // Signs session cookies.
  const db = provision(rawPostgres({ name: 'db' }));
  provision(appService, { deps: { db }, input: { sessionSecret } });
});
