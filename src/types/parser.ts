/** Options for turning a route file's path into its URL path. */
export type FilePathToUrlPathOptions = {
  /**
   * The routes directory (default `"routes"`): the URL path is what follows
   * its first occurrence in the file path.
   */
  basePath?: string;
};
