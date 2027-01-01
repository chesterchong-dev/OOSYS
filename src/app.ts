import { createServer } from './http.ts';
import { problem } from './pages/layout.ts';
import './pages/public.ts';
import './pages/cases.ts';
import './pages/staff.ts';
export const server = () => createServer(problem);
