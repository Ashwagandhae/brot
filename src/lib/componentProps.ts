import type { Component } from "svelte";

const withPropsBrand: unique symbol = Symbol("withPropsBrand");

/// a component with some props pre-bound: render it with the stored
/// `props` spread plus the props in `Needs`
export type WithProps<Needs extends Record<string, unknown>> = {
	Component: Component<Needs>;
	props: object;
	[withPropsBrand]: void;
};

export function withProps<
	Props extends Record<string, unknown>,
	Given extends Partial<Props>,
>(
	component: Component<Props>,
	props: Given,
): WithProps<Omit<Props, keyof Given>> {
	return {
		// sound because the stored props supply exactly what Omit removed:
		// an existential pairing the type system can't express directly
		Component: component as unknown as Component<Omit<Props, keyof Given>>,
		props,
		[withPropsBrand]: undefined,
	};
}
