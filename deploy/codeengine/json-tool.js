/**
 * Reads the JSON that `ibmcloud ce ... --output json` prints, for deploy.sh and manage.sh.
 *
 *   node json-tool.js build-output FILE        "IMAGE REGISTRY_SECRET" of a build configuration
 *   node json-tool.js app-image FILE           "IMAGE REGISTRY_SECRET" an app runs
 *   node json-tool.js not-ready FILE NAME...   the named apps that are not ready yet (from app list)
 *   node json-tool.js instances FILE           "name ready instances" for every app (from app list)
 */
import { readFileSync } from 'node:fs';

const [command, file, ...names] = process.argv.slice(2);
const data = JSON.parse(readFileSync(file, 'utf8'));

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) walk(value, visit);
}

/** The first value found by pick(node) anywhere in the document. */
function first(pick) {
  let found;
  walk(data, (node) => {
    if (found === undefined) {
      const value = pick(node);
      if (value) found = value;
    }
  });
  return found ?? '';
}

const items = () => (Array.isArray(data) ? data : (data.items ?? data.apps ?? []));
const isReady = (app) => (app.status?.conditions ?? []).some((c) => c.type === 'Ready' && String(c.status) === 'True');
const appName = (app) => app.metadata?.name ?? app.name;

switch (command) {
  case 'build-output': {
    const image = first((n) => (typeof n.output?.image === 'string' ? n.output.image : null)) || first((n) => n.output_image);
    const secret =
      first((n) => n.output?.pushSecret || n.output?.credentials?.name || n.output?.secret) || first((n) => n.output_secret || n.registry_secret);
    console.log(`${image} ${secret}`.trim());
    break;
  }
  case 'app-image': {
    const image = first((n) => (Array.isArray(n.containers) ? n.containers[0]?.image : null)) || first((n) => n.image_reference || n.image);
    const secret = first((n) => (Array.isArray(n.imagePullSecrets) ? n.imagePullSecrets[0]?.name : null)) || first((n) => n.image_secret);
    console.log(`${image} ${secret}`.trim());
    break;
  }
  case 'not-ready': {
    const ready = new Set(items().filter(isReady).map(appName));
    console.log(names.filter((name) => !ready.has(name)).join(' '));
    break;
  }
  case 'instances': {
    for (const app of items()) {
      const instances = app.status?.actualReplicas ?? app.status?.instances ?? app.actual_instances ?? '?';
      console.log(`${appName(app)} ${isReady(app) ? 'ready' : 'not-ready'} ${instances}`);
    }
    break;
  }
  default:
    console.error(`unknown command: ${command}`);
    process.exit(2);
}
