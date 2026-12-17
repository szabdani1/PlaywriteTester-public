// What the launcher runs when the daemon stopped without cleaning up (it
// crashed, or its process was ended): kills the process trees it left behind
// (the app's services, test runs) and stops its Docker Compose stacks. The next
// start does the same, as a fallback.
import { ProcessRegistry } from './env/proc.ts';
import { EventBus } from './events.ts';
import { LogHub } from './logs.ts';
import { resolvePaths } from './paths.ts';

const paths = resolvePaths();
const logs = new LogHub(new EventBus());
await new ProcessRegistry(paths.run, logs, logs.scoped('cleanup')).reapOrphans();
