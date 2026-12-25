import { http } from './http';
import { cache } from './cache';
export const repo = () => cache(http());
