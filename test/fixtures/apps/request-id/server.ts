import {
  AuthenticationPlugin,
  CorsPlugin,
  LoggerPlugin,
  RequestIdPlugin,
  Server,
} from "pumice.js";

export const logLines: string[] = [];
export const seenByAuthenticator: string[] = [];

export const server = new Server({ rootDir: import.meta.dirname })
  .use(RequestIdPlugin())
  .use(
    new LoggerPlugin({
      logger: {
        info: (line: string) => logLines.push(line),
        error: (line: string) => logLines.push(line),
      },
    }),
  )
  .use(
    new CorsPlugin({
      origin: "https://app.example",
      exposeHeaders: ["x-total"],
    }),
  )
  .use(
    AuthenticationPlugin({
      authenticator: (c) => {
        const id: unknown = "requestId" in c ? c.requestId : undefined;
        seenByAuthenticator.push(String(id));
        return { authenticated: false };
      },
    }),
  );
