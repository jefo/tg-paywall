import { deletePortAdapter, isPortBound, setPortAdapter } from "./di.v2";
import type { FeatureDef, FeaturePorts } from "./feature";

// A map of feature names to their definitions
type FeaturesMap = Record<string, Record<string, any>>;

// An adapter class constructor
type AdapterClass<T extends Record<string, any>> = new (
	...args: any[]
) => FeaturePorts<T>;

// An adapter factory function
type AdapterFactory<T extends Record<string, any>> = (
	...args: any[]
) => FeaturePorts<T>;

// A ready-to-use adapter instance
type AdapterInstance<T extends Record<string, any>> = FeaturePorts<T>;

/**
 * Anything that can be bound to a feature:
 * - an adapter class (`new () => Impl`)
 * - an adapter class with constructor arguments (`[Adapter, ...args]`)
 * - a factory function (`() => new Adapter(...)`)
 * - an already created instance (`new Adapter(...)`)
 */
export type AdapterSpec<T extends Record<string, any>> =
	| AdapterClass<T>
	| AdapterFactory<T>
	| AdapterInstance<T>
	| [AdapterClass<T> | AdapterFactory<T>, ...any[]];

export type FeatureBinder<T extends Record<string, any>> = {
	bind(adapter: AdapterSpec<T>): void;
};

export type FeatureBinders<TFeatures extends FeaturesMap> = {
	[K in keyof TFeatures]: FeatureBinder<TFeatures[K]>;
};

export type Bindings<TFeatures extends FeaturesMap> = Partial<{
	[K in keyof TFeatures]: AdapterSpec<TFeatures[K]>;
}>;

export interface Core<TFeatures extends FeaturesMap> {
	/**
	 * Binds concrete adapter implementations to the features defined in the core.
	 * Use this for conditional/environment-specific wiring.
	 */
	bindFeatures(binder: (features: FeatureBinders<TFeatures>) => void): void;

	/**
	 * Declarative binding for the common case.
	 *
	 * @example
	 * core.bind({
	 *   booking: InMemoryBookingAdapter,
	 *   payment: [YookassaAdapter, { shopId, secret }],
	 *   logging: new ConsoleLoggerAdapter(),
	 *   telegram: () => new TelegramAdapter(process.env.BOT_TOKEN!),
	 * });
	 */
	bind(bindings: Bindings<TFeatures>): Core<TFeatures>;

	/**
	 * Checks that every port of every feature is bound.
	 * Call it at application startup, before serving traffic.
	 * Throws with the list of unbound `feature.port` pairs.
	 */
	validate(): void;

	/**
	 * Unbinds all feature ports and disposes created adapters.
	 * Calls `dispose()` or `close()` on each adapter when present.
	 */
	dispose(): Promise<void>;
}

function instantiate<T>(
	spec: AdapterClass<any> | AdapterFactory<any> | AdapterInstance<any>,
	args: any[] = [],
): T {
	if (typeof spec !== "function") {
		return spec as T;
	}

	const fn = spec as any;

	// Class constructors have a prototype with `constructor` pointing to themselves.
	// Arrow functions (factories) do not.
	if (fn.prototype && fn.prototype.constructor === fn) {
		return new fn(...args);
	}

	return fn(...args);
}

function resolveAdapter<T>(spec: AdapterSpec<any>): T {
	if (Array.isArray(spec)) {
		const [adapter, ...args] = spec;
		return instantiate<T>(adapter, args);
	}

	return instantiate<T>(spec);
}

function bindImplementation<T extends Record<string, any>>(
	featureName: string | number | symbol,
	featureDef: T,
	implementation: FeaturePorts<T>,
): void {
	for (const portName in featureDef) {
		const port = featureDef[portName] as any;
		const adapterMethod = (implementation as any)[portName];

		if (typeof adapterMethod !== "function") {
			throw new Error(
				`Adapter class for feature '${String(featureName)}' is missing method '${portName}'.`,
			);
		}

		// Bind the method to its instance to preserve `this` context
		setPortAdapter(port, adapterMethod.bind(implementation));
	}
}

function bindFeature<T extends Record<string, any>>(
	featureName: string | number | symbol,
	featureDef: T,
	spec: AdapterSpec<T>,
): FeaturePorts<T> {
	const implementation = resolveAdapter<FeaturePorts<T>>(spec);
	bindImplementation(featureName, featureDef, implementation);
	return implementation;
}

async function disposeAdapter(adapter: unknown): Promise<void> {
	if (!adapter || typeof adapter !== "object") return;

	const disposable = adapter as { dispose?: () => unknown; close?: () => unknown };

	if (typeof disposable.dispose === "function") {
		await disposable.dispose();
		return;
	}

	if (typeof disposable.close === "function") {
		await disposable.close();
	}
}

/**
 * Defines the application core — the explicit composition root.
 *
 * `core` collects all features of the application and is the only place that
 * knows the complete feature set. Adapters are wired explicitly via
 * `bind()` (simple case) or `bindFeatures()` (conditional/environment case).
 *
 * There is no auto-discovery, decorator scanning or dependency graph here:
 * composition lives in dedicated composition files (see ADR 0001).
 *
 * SotaJS uses one DI store per process: run one application instance per
 * process. Tests that need different configurations should use resetDI()
 * or separate processes, not ambient scopes.
 *
 * @param features - A map of feature names to their definitions created by `defineFeature`.
 * @returns A core object with `bind` / `bindFeatures` / `validate` / `dispose` methods.
 */
export const defineCore = <TFeatures extends FeaturesMap>(
	features: TFeatures,
): Core<TFeatures> => {
	const coreInstances = new Set<FeaturePorts<any>>();

	const assertKnownFeature = (key: string): void => {
		if (!(key in features)) {
			throw new Error(`Unknown feature '${key}'.`);
		}
	};

	const bindOne = (key: string, spec: AdapterSpec<FeatureDef>): void => {
		assertKnownFeature(key);
		const implementation = bindFeature(key, features[key], spec);
		coreInstances.add(implementation);
	};

	const featureBinders = (): FeatureBinders<TFeatures> => {
		const binders: any = {};

		for (const key in features) {
			binders[key] = {
				bind: (spec: AdapterSpec<FeatureDef>) => {
					bindOne(key, spec);
				},
			};
		}

		return binders;
	};

	const applyBindings = (bindings: Bindings<TFeatures>): void => {
		for (const key of Object.keys(bindings)) {
			const spec = bindings[key];
			if (spec === undefined) continue;
			bindOne(key, spec);
		}
	};

	const assertFeaturesBound = (): void => {
		const missing: string[] = [];

		for (const key in features) {
			const featureDef = features[key];

			for (const portName in featureDef) {
				if (!isPortBound(featureDef[portName])) {
					missing.push(`${String(key)}.${portName}`);
				}
			}
		}

		if (missing.length > 0) {
			throw new Error(
				`Unbound ports: ${missing.join(", ")}. Bind them in the composition root or scope.`,
			);
		}
	};

	const disposeInstances = async (
		instances: Iterable<FeaturePorts<any>>,
	): Promise<void> => {
		const unique = new Set(instances);
		await Promise.all([...unique].map(disposeAdapter));
	};

	const core: Core<TFeatures> = {
		bindFeatures: (binder) => {
			binder(featureBinders());
		},

		bind: (bindings) => {
			applyBindings(bindings);
			return core;
		},

		validate: () => {
			assertFeaturesBound();
		},

		dispose: async () => {
			for (const key in features) {
				const featureDef = features[key];
				for (const portName in featureDef) {
					deletePortAdapter(featureDef[portName]);
				}
			}

			const toDispose = [...coreInstances];
			coreInstances.clear();
			await disposeInstances(toDispose);
		},
	};

	return core;
};
