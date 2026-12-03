// Coders (كودرز) — local launcher. Vercel uses api/index.js instead.
import app, { ready } from './app.js';

const PORT = Number(process.env.PORT || 3000);
// Wait for the first-boot seed so the first request never sees an empty DB.
await ready;
app.listen(PORT, () => console.log(`Coders listening on :${PORT}`));
