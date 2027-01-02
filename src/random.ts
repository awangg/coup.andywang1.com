import { randomInt } from 'node:crypto';

/** Like Math.random, but nobody can work out what comes next from what they have seen. */
export const random = () => randomInt(2 ** 32) / 2 ** 32;
