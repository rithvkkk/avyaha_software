import { createApp } from '../server/app.js';

// Vercel runs the whole Express app as one function; vercel.json sends every /api request here.
export default createApp();
