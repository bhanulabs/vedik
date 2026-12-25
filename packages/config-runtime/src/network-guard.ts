import dgram from 'node:dgram';
import net from 'node:net';

/**
 * Refuse network use in this process: TCP connections and servers (http, https, tls, fetch and
 * WebSocket all go through net.Socket), and UDP. The IPC channel to the editor exists before this
 * runs and isn't affected. Best effort, documented as such: it guards Node's APIs, and the
 * permission model already blocks native addons, child processes and workers.
 */
export function guardNetwork(pluginId: string): void {
	const refuse = (what: string) => () => {
		const error = new Error(`${what}: the plugin "${pluginId}" doesn't have the "network.request" permission`) as Error & { code?: string };
		error.code = 'ERR_ACCESS_DENIED';
		throw error;
	};
	net.Socket.prototype.connect = refuse('network connection') as unknown as typeof net.Socket.prototype.connect;
	net.Server.prototype.listen = refuse('network server') as unknown as typeof net.Server.prototype.listen;
	dgram.Socket.prototype.bind = refuse('UDP socket') as unknown as typeof dgram.Socket.prototype.bind;
	dgram.Socket.prototype.send = refuse('UDP socket') as unknown as typeof dgram.Socket.prototype.send;
	const fetchRefused = refuse('fetch');
	globalThis.fetch = (async () => fetchRefused()) as unknown as typeof fetch;
	if ('WebSocket' in globalThis) {
		(globalThis as { WebSocket?: unknown }).WebSocket = function WebSocket() {
			refuse('WebSocket')();
		};
	}
}
