// Entry point of the config host process (child_process.fork target).
import { runHost } from './host.js';
import type { ChildMessage, ParentMessage } from './protocol.js';

process.setSourceMapsEnabled(true); // stack traces point into the user's config.ts

if (!process.send) {
	console.error('config host must be started with an IPC channel');
	process.exit(1);
}

process.on('unhandledRejection', (reason) => {
	process.send?.({ t: 'log', message: `Unhandled rejection in config: ${String((reason as Error)?.stack ?? reason)}` } satisfies ChildMessage);
});
process.on('disconnect', () => process.exit(0));

runHost({
	send: (message) => process.send!(message),
	onMessage: (handler) => process.on('message', (message) => handler(message as ParentMessage)),
});
