// Import first: registers the '/shared/' resolve hook, then client modules load with dynamic import().
import { register } from 'node:module';
register('./_hooks.mjs', import.meta.url);
export const ROOT = new URL('../../../', import.meta.url);
export const load = (rel) => import(new URL(rel, ROOT).href);
