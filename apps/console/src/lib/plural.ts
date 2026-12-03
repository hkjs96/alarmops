/** "1 customer", "0 customers", "14 customers": one noun form per count. */
export const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? "" : "s"}`;
