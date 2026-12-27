/**
 * What the route builder's types take and refuse.
 *
 * Every chain sits in a function that is never called: the compiler checks
 * it (`tsc` includes `test/`), Vitest only sees a function. A refused call is
 * an `@ts-expect-error` line saying why; the build fails if it compiles.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { z, type UploadedFile } from "pumice.js";
import { CreatedSchema, server, UserSchema, type User } from "./server.js";

type UserValue = z.infer<typeof UserSchema>;

const ada: User = { id: 1, name: "Ada", role: "user" };

const userProcedure = () =>
  server
    .procedure()
    .params(z.object({ userId: z.coerce.number() }))
    .handle(() => ({ user: ada }));

describe("the route builder's types", () => {
  it("type c.params from the route and its procedures, the route winning", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ postId: z.string() }))
        .procedure(userProcedure()())
        .get()
        .handle((c) => {
          expectTypeOf(c.params).toEqualTypeOf<{
            userId: number;
            postId: string;
          }>();
        });

      // Both declare `userId`: the route's schema validates it at runtime.
      server
        .route()
        .procedure(userProcedure()())
        .params(z.object({ userId: z.string() }))
        .get()
        .handle((c) => {
          expectTypeOf(c.params).toEqualTypeOf<{ userId: string }>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("type c.procedures by the methods a procedure applies on", () => {
    const compiles = () => {
      server
        .route()
        .procedure(userProcedure()(), { applyOnMethods: ["get"] })
        .get()
        .handle((c) => {
          expectTypeOf(c.procedures.user).toEqualTypeOf<User>();
        })
        .post()
        .handle((c) => {
          expectTypeOf(c.procedures).toEqualTypeOf<{}>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("narrow c.auth.data by the effective authentication config", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .handle((c) => {
          expectTypeOf(c.auth.data).toEqualTypeOf<{ user: User }>();
        });
      server
        .route()
        .config({ authentication: { required: false } })
        .get()
        .handle((c) => {
          expectTypeOf(c.auth.data).toEqualTypeOf<{ user: User } | undefined>();
        })
        .post()
        .config({ authentication: { required: true } })
        .handle((c) => {
          expectTypeOf(c.auth.data).toEqualTypeOf<{ user: User }>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("type c.body, c.query and c.headers, and keep them through .schema()", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .body(z.object({ name: z.string() }))
        .query(z.object({ page: z.coerce.number() }))
        .schema({ headers: z.object({ "x-key": z.string() }) })
        .schema({ response: UserSchema })
        .handle((c) => {
          expectTypeOf(c.body).toEqualTypeOf<{ name: string }>();
          expectTypeOf(c.query).toEqualTypeOf<{ page: number }>();
          expectTypeOf(c.headers).toEqualTypeOf<{ "x-key": string }>();
          return { id: 1, name: c.body.name, role: "user" as const };
        });

      server
        .route()
        .post()
        .file()
        .schema({ response: UserSchema })
        .handle((c) => {
          expectTypeOf(c.file).toEqualTypeOf<UploadedFile>();
          return { id: 1, name: c.file.name, role: "user" as const };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("type c.file and c.files", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .file({ required: false })
        .handle((c) => {
          expectTypeOf(c.file).toEqualTypeOf<UploadedFile | undefined>();
        });
      server
        .route()
        .post()
        .files({ maxCount: 3 })
        .handle((c) => {
          expectTypeOf(c.files).toEqualTypeOf<UploadedFile[]>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refuse what a GET route can't have", () => {
    const compiles = () => {
      const get = () => server.route().get();
      // @ts-expect-error a GET route has no body
      get().body(z.object({ name: z.string() }));
      // @ts-expect-error a GET route takes no upload
      get().file();
      // @ts-expect-error a GET route takes no uploads
      get().files();
      // @ts-expect-error a GET route has no body
      get().schema({ body: z.object({ name: z.string() }) });
      get().schema({ query: z.object({ q: z.string() }) });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refuse declarations that stop the route from registering", () => {
    const compiles = () => {
      const post = () => server.route().post();
      // @ts-expect-error .file() and .files() can't be combined
      post().file().files();
      // @ts-expect-error .file() and .files() can't be combined
      post().files().file();
      // @ts-expect-error .file() and .files() can't be combined
      post().file().schema({ files: {} });
      // @ts-expect-error .file() and .files() can't be combined
      post().schema({ file: {}, files: {} });

      const events = { tick: z.object({ n: z.number() }) };
      // @ts-expect-error a route streams events or sends one response
      post().stream(events).response(UserSchema);
      // @ts-expect-error a route streams events or sends one response
      post().response(UserSchema).stream(events);
      // @ts-expect-error a route streams events or sends one response
      post().stream(events).schema({ response: UserSchema });
      // @ts-expect-error a stream declares at least one event
      post().stream({});
      // @ts-expect-error a stream declares at least one event
      post().schema({ stream: {} });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("take params, query and headers schemas an object can pass", () => {
    const compiles = () => {
      server
        .route()
        .params(
          z.object({ id: z.string() }).transform(({ id }) => ({ id: +id })),
        )
        .get()
        .handle((c) => {
          expectTypeOf(c.params).toEqualTypeOf<{ id: number }>();
        });
      server.route().params(z.record(z.string(), z.string()));
      // @ts-expect-error path params arrive as an object
      server.route().params(z.string());

      const get = () => server.route().get();
      get().query(z.object({ page: z.coerce.number() }).optional());
      get().query(z.unknown());
      // @ts-expect-error a query string arrives as an object
      get().query(z.string());
      // @ts-expect-error a query string arrives as an object
      get().query(z.array(z.string()));
      // @ts-expect-error a query string arrives as an object
      get().schema({ query: z.string() });
      // @ts-expect-error headers arrive as an object
      get().headers(z.string());
      // @ts-expect-error headers arrive as an object
      get().schema({ headers: z.number() });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("take 2xx statuses for responses and 4xx for errors only", () => {
    const compiles = () => {
      const post = () => server.route().post();
      post().response({ 200: UserSchema, 201: CreatedSchema });
      // @ts-expect-error a response is 2xx
      post().response({ 404: UserSchema });
      // @ts-expect-error a response is 2xx
      post().schema({ response: { 404: UserSchema } });
      post().throws({ 404: z.void(), 409: { CONFLICT: z.void() } });
      // @ts-expect-error an error is 4xx
      post().throws({ 200: z.void() });
      // @ts-expect-error an error is 4xx
      post().schema({ throws: { 500: z.void() } });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("type c.error from the declared throws", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .throws({
          404: z.void(),
          409: { data: z.object({ id: z.string() }), message: "Taken." },
          422: { INVALID_NAME: z.object({ name: z.string() }) },
        })
        .handle((c) => {
          c.error({ status: 404 });
          c.error({ status: 409, data: { id: "1" } });
          c.error({ status: 422, code: "INVALID_NAME", data: { name: "x" } });
          // @ts-expect-error 400 isn't declared
          c.error({ status: 400 });
          // @ts-expect-error the declared data is missing
          c.error({ status: 409 });
          // @ts-expect-error a code map needs its code
          c.error({ status: 422, data: { name: "x" } });
          return undefined;
        });
      server
        .route()
        .get()
        .handle((c) => {
          c.error({ status: 418, code: "ANY", data: { any: 1 } });
          // @ts-expect-error only a 4xx can be thrown
          c.error({ status: 503 });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("send an implicit return as 200, and anything else through c.response", () => {
    const compiles = () => {
      const user: UserValue = { id: 1, name: "Ada", role: "user" };
      const created = { id: 1, created: true as const };
      server
        .route()
        .get()
        .response(UserSchema)
        .handle(() => user);
      server
        .route()
        .post()
        .response({ 200: UserSchema, 201: CreatedSchema })
        .handle((c) => {
          if (c.req.query("new")) {
            return c.response({ status: 201, data: created });
          }
          return user;
        });
      server
        .route()
        .post()
        .response({ 200: UserSchema, 201: CreatedSchema })
        // @ts-expect-error an implicit return is sent as 200, which is a User
        .handle(() => created);
      server
        .route()
        .post()
        .response({ 201: CreatedSchema })
        // @ts-expect-error no 200 is declared: send the 201 with c.response
        .handle(() => created);
      server
        .route()
        .post()
        .response({ 201: CreatedSchema })
        .handle((c) => {
          // @ts-expect-error 200 isn't declared
          c.response({ status: 200, data: created });
          return c.response({ status: 201, data: created });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("take any return from a route that declares no response", () => {
    const compiles = () => {
      const route = () => server.route().post();
      route().handle(() => {});
      route().handle(() => undefined);
      route().handle(() => null);
      route().handle(() => ({ ok: true }));
      route().handle(async () => {});
      route().handle(() => new Response("raw"));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("chain several methods on one path", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.coerce.number() }))
        .get()
        .response(UserSchema)
        .handle((c) => ({ id: c.params.id, name: "Ada", role: "user" }))
        .delete()
        .response(z.void())
        .handle(() => {})
        .get()
        // @ts-expect-error params are declared before a method is chosen
        .params(z.object({ id: z.string() }));
    };
    expect(compiles).toBeTypeOf("function");
  });
});
