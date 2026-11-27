/**
 * Entry point of the all-in-one image (deploy/codeengine/Dockerfile): starts the component named by
 * the COMPONENT environment variable. Each Code Engine app sets its own COMPONENT, so the eight apps
 * share one image but run separately, exactly as with one image per component.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENTRY_POINTS = {
  registry: 'registry/src/index.js', // REGISTRY_ROLE=primary|backup chooses the role
  's1-account': 's1-account/src/index.js',
  's2-stock': 's2-stock/src/index.js',
  's3-trading': 's3-trading/src/index.js',
  's4-portfolio': 's4-portfolio/src/index.js',
  's5-analytics': 's5-analytics/src/index.js',
  'consumer-ui': 'consumer-ui/server.js',
};

const component = process.env.COMPONENT;
const entry = ENTRY_POINTS[component];
if (!entry) {
  console.error(`COMPONENT must be one of: ${Object.keys(ENTRY_POINTS).join(', ')} (got ${component ? `"${component}"` : 'nothing'}).`);
  process.exit(1);
}

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(join(root, entry.split('/')[0])); // same working directory as the component's own image
await import(pathToFileURL(join(root, entry)).href);
