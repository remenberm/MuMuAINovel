import { compute, rawPostgres } from '@prisma/composer-prisma-cloud';
import node from '@prisma/composer/node';
import { secretString } from '@prisma/composer/arktype';
import { type } from 'arktype';

export default compute({
  name: 'app',
  deps: { db: rawPostgres() },
  input: type({
    sessionSecret: secretString(),
  }),
  build: node({
    module: import.meta.url,
    dir: './dist',
    entry: './server.mjs',
  }),
});
