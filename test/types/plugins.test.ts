/**
 * What a plugin adds to a server's types: context fields, config keys and
 * the refinements that depend on a route's config.
 *
 * Every chain sits in a function that is never called: the compiler checks
 * it (`tsc` includes `test/`), Vitest only sees a function.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  AuthenticationPlugin,
  IdempotencyPlugin,
  RatelimitPlugin,
  Server,
  ServerBuilder,
  type AuthState,
  type ContextRefinementRule,
  type InferPluginContext,
  type ServerPlugin,
} from "pumice.js";
import { authPlugin, server, type User } from "./server.js";

describe("plugin types", () => {
  it("name a plugin's context fields with InferPluginContext", () => {
    expectTypeOf<InferPluginContext<typeof authPlugin>>().toEqualTypeOf<{
      auth: AuthState<{ user: User }>;
    }>();
    type SessionPlugin = ReturnType<typeof AuthenticationPlugin<"session">>;
    expectTypeOf<InferPluginContext<SessionPlugin>>().toEqualTypeOf<{
      session: AuthState<unknown>;
    }>();
    expectTypeOf<InferPluginContext<string>>().toBeNever();
  });

  it("add their config keys, and only theirs", () => {
    const compiles = () => {
      server
        .route()
        .config({ authentication: { required: false } })
        .get()
        .config({ ratelimit: { limit: 10, timeframe: 60_000 } })
        .handle(() => {});

      const bare = new Server();
      // @ts-expect-error no plugin added `authentication`
      bare.route().config({ authentication: { required: true } });
      // @ts-expect-error no plugin added `ratelimit`
      new ServerBuilder().config({ routes: { ratelimit: { limit: 1 } } });
      new ServerBuilder()
        .use(RatelimitPlugin())
        .config({ routes: { ratelimit: { limit: 1, timeframe: 1_000 } } });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refuse a key that only acts on writes in a GET or OPTIONS method's config", () => {
    const compiles = () => {
      const app = new ServerBuilder().use(IdempotencyPlugin()).build();
      app.route().post().config({ idempotency: true });
      app
        .route()
        .any()
        .config({ idempotency: { required: true } });
      // The route's config covers its write methods too.
      app.route().config({ idempotency: true }).get();
      app.route().get().config({ idempotency: false });
      const options = () => app.route().options();
      // @ts-expect-error idempotency only acts on writes
      app.route().get().config({ idempotency: true });
      // @ts-expect-error idempotency only acts on writes
      options().config({ idempotency: { required: true } });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refine the context of the routes whose config matches a rule", () => {
    type Trace = { sampled: boolean };
    type ForcedTrace = ContextRefinementRule<
      { trace: { force: true } },
      { trace: { sampled: true } }
    >;
    const tracing = (): ServerPlugin<
      { trace: Trace },
      { trace?: { force?: boolean } },
      ForcedTrace
    > => ({ apply: () => {} });

    const compiles = () => {
      const traced = new ServerBuilder().use(tracing()).build();
      traced
        .route()
        .get()
        .handle((c) => {
          expectTypeOf(c.trace).toEqualTypeOf<Trace>();
        })
        .post()
        .config({ trace: { force: true } })
        .handle((c) => {
          expectTypeOf(c.trace.sampled).toEqualTypeOf<true>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });
});
