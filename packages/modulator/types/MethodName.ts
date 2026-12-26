/** The names of `T`'s functions, without those that start with `_`. */
export type MethodName<T> =
  & {
    [K in keyof T]: K extends `_${string}` ? never
      // deno-lint-ignore no-explicit-any
      : T[K] extends (...args: any[]) => any ? K
      : never;
  }[keyof T]
  & string;
