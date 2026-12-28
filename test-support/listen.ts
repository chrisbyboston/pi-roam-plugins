// Where a test's stand-in servers listen.

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Starts `server` on a free local port and answers its address. Neither it nor a connection to it keeps Node running: a
 * page whose wait timed out may fail to close, and its test then never gets to close its servers.
 */
export async function listen(server: Server): Promise<string> {
	server.on("connection", (socket) => socket.unref());
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	server.unref();
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
