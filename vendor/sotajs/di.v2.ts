// The function signature as the user writes it (without Promise in return)
type PortFn = (...args: any[]) => any;

// The actual signature of the port and its adapter (with Promise)
export type AdapterFn<T extends PortFn> = (
	...args: Parameters<T>
) => Promise<ReturnType<T>>;

// The Port type. It holds the original function type in `T` for inference.
export type Port<T extends PortFn> = {
	symbol: symbol;
	T: T; // Keep original type for inference
} & AdapterFn<T>;

// SotaJS DI runtime is a service locator, not a full IoC container:
// use cases explicitly pull dependencies via usePort / Feature.use().
//
// There is one store per process. SotaJS is designed around one application
// instance per process; tests reset the store with resetDI().
const store = new Map<symbol, any>();

// Internal primitive. Public API uses `port` inside `defineFeature`.
export function createPort<T extends PortFn>(name?: string): Port<T> {
	const symbol = Symbol(name);
	const fn: any = () => {
		throw new Error(`Port with symbol ${symbol.toString()} was not provided`);
	};
	fn.symbol = symbol;
	return fn as Port<T>;
}

/**
 * Short alias for `createPort`. Intended for inline port declarations
 * inside `defineFeature`.
 *
 * An optional name improves diagnostics for unbound ports.
 *
 * @example
 * const BookingFeature = defineFeature({
 *   save: port<(booking: Booking) => void>("booking.save"),
 * });
 */
export const port = createPort;

// Internal primitive. Public API resolves a whole feature via `Feature.use()`.
export function usePort<T extends PortFn>(port: Port<T>): AdapterFn<T> {
	const adapter = store.get(port.symbol);

	if (!adapter) {
		const name = port.symbol.description ?? port.symbol.toString();
		throw new Error(`Adapter for port '${name}' is not set`);
	}
	return adapter;
}

/**
 * Returns whether a port has an adapter in the global store.
 */
export function isPortBound(port: Port<any>): boolean {
	return store.has(port.symbol);
}

// Internal primitive. Public API binds adapters through `core.bind()`.
export function setPortAdapter<T extends PortFn>(
	port: Port<T>,
	adapter: AdapterFn<T>,
): void {
	store.set(port.symbol, adapter);
}

export function setPortAdapters(adapters: [Port<any>, any][]): void {
	for (const [port, adapter] of adapters) {
		setPortAdapter(port, adapter);
	}
}

/**
 * Removes an adapter from the store. Used by `core.dispose()` so that
 * disposed adapters are not resolved after shutdown.
 */
export function deletePortAdapter(port: Port<any>): void {
	store.delete(port.symbol);
}

/**
 * Internal helper used by `Feature.use()`. Not part of the public package API.
 *
 * Resolves multiple ports provided as an object and returns the same keys
 * mapped to adapter implementations.
 */
export function usePorts<T extends Record<string, Port<any>>>(
	ports: T,
): { [K in keyof T]: T[K] extends Port<infer U> ? AdapterFn<U> : never } {
	const result: any = {};
	for (const key in ports) {
		try {
			result[key] = usePort(ports[key]);
		} catch {
			throw new Error(`Adapter for port '${key}' is not set`);
		}
	}
	return result;
}

export function resetDI(): void {
	store.clear();
}
