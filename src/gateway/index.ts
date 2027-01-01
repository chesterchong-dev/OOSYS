import { pretend } from '../config.ts';
import { pretendGateway } from './pretend.ts';
import { stripeGateway } from './stripe.ts';
import type { Gateway } from './types.ts';
export const gateway: Gateway = pretend ? pretendGateway : stripeGateway;
