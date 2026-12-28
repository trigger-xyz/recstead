/** Stands in for the function that shadcn puts into a project. */
export const cn = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(' ');
