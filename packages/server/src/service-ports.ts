import { call, createContext, type Operation } from "effection";
import { isPromise } from "node:util/types";

export type GraphPorts = Readonly<Record<string, readonly number[]>>;

export type GraphPortAllocation = GraphPorts | Promise<GraphPorts>;

export type GraphPortInfo = Readonly<{
  cwd: string;
  services: GraphPorts;
}>;

// Graph startup calls the allocator with its default arguments.
export type AllocatePorts<
  A extends unknown[] = [],
  R extends GraphPortAllocation = GraphPortAllocation,
> = (info: GraphPortInfo, ...args: A | []) => R;

/** The assigned ports for the current service, in declaration order. */
export const ServicePorts = createContext<readonly number[]>("ServicePorts");

export function* resolvePortAllocation(
  allocatePorts: () => GraphPortAllocation,
): Operation<GraphPorts> {
  // call unwraps promises returned by callbacks with a mixed sync and async return type.
  return (yield* call(allocatePorts)) as GraphPorts;
}

export function createPortAllocator<A extends unknown[]>(
  cwd: string,
  services: Record<string, { ports?: readonly number[] }>,
  allocate?: AllocatePorts<A>,
) {
  const preferred: GraphPorts = Object.fromEntries(
    Object.entries(services).flatMap(([name, { ports }]) =>
      ports?.length ? [[name, [...ports]]] : [],
    ),
  );
  const info: GraphPortInfo = { cwd, services: preferred };

  return function allocatePorts(...args: A | []): GraphPortAllocation {
    const assigned = allocate ? allocate(info, ...args) : preferred;
    return isPromise(assigned) ? assigned.then(validatePorts) : validatePorts(assigned);
  };

  function validatePorts(assigned: GraphPorts): GraphPorts {
    return Object.fromEntries(
      Object.entries(preferred).map(([name, declared]) => {
        const ports = Object.hasOwn(assigned, name) ? assigned[name] : undefined;
        if (!Array.isArray(ports) || ports.length !== declared.length) {
          throw new Error(`expected ${declared.length} allocated ports for service '${name}'`);
        }
        const validated = declared.map((_, index) => {
          const port = ports[index];
          if (!Number.isInteger(port) || port < 0 || port > 65535) {
            throw new Error(
              `invalid allocated port for service '${name}' at index ${index}: ${port}`,
            );
          }
          return port;
        });
        return [name, validated];
      }),
    );
  }
}
