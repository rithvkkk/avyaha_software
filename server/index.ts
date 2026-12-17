import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3001);
const app = createApp();

app.listen(PORT, () => {
  console.log(`AVYAHA VENTURES Hospitality CRM server running on http://localhost:${PORT}`);
});
