/** What `/watch`'s handler is doing, for tests that end its stream. */
export const watchers = {
  running: 0,
  /** Makes the next ones ignore `c.signal`, as a careless handler would. */
  ignoreSignal: false,
};
