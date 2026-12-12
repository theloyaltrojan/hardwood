// Register the '/shared/…' resolve hook. Use with `node --import ./tests/v3/alias.mjs …`, or import
// it first and load client modules with dynamic import().
import { register } from 'node:module';
register('./alias-hooks.mjs', import.meta.url);
