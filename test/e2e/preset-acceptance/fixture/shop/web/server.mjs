// Stands in for the Vite dev server: the fixture installs no packages.
import { createServer } from 'node:http';

const port = Number(process.argv[process.argv.indexOf('--port') + 1] || 5173);
createServer((_req, res) => res.end('shop-web dev server')).listen(port, () => console.log(`ready on http://localhost:${port}`));
